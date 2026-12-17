import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { buildRequest, initialState, machine, shouldFire, HINT_BUDGET } from '@engine/machine';
import type { MachineState } from '@engine/machine';
import { ApiError, callExaminer } from '@lib/api';
import { applyMemoryCandidates } from '@lib/memory';
import { restoreState } from '@engine/restore';
import type { ActiveExam } from '@lib/storage';
import { browserStt, type SttEngine, type SttEndReason } from '@speech/stt';
import { browserTts, type SpeakOutcome, type TtsEngine } from '@speech/tts';
import type { Intensity, InputMode } from '@shared/types';

export interface SetupConfig {
  referenceNotes: string;
  intensity: Intensity;
  inputMode: InputMode;
  muted: boolean;
  voiceURI: string | null;
  rate: number;
}

export type ExaminerApi = typeof callExaminer;

export interface UseExaminationOptions {
  api?: ExaminerApi;
  tts?: TtsEngine;
  stt?: SttEngine;
}

/** Intensity changes pacing, never artificial loudness. */
const RATE_BY_INTENSITY: Record<Intensity, number> = {
  strict: 1,
  intense: 1.08,
  adaptive: 1,
};

export function useExamination(options: UseExaminationOptions = {}) {
  const [state, dispatch] = useReducer(machine, initialState);

  const api = useMemo(() => options.api ?? callExaminer, [options.api]);
  const tts = useMemo(() => options.tts ?? browserTts, [options.tts]);
  const stt = useMemo(() => options.stt ?? browserStt, [options.stt]);

  const abortRef = useRef<AbortController | null>(null);
  const abortIntentRef = useRef(false);
  const requestLiveRef = useRef(false);
  const speakingRef = useRef(false);
  const listenKeyRef = useRef(-1);
  const sttNoticeRef = useRef<string | null>(null);
  const pausedByVisibilityRef = useRef(false);

  const [sttNotice, setSttNotice] = useState<string | null>(null);
  const [voices, setVoices] = useState(() => tts.getVoices());
  const [ttsOutcome, setTtsOutcome] = useState<SpeakOutcome | null>(null);

  /* ------------------------------ voices ------------------------------ */
  useEffect(() => {
    if (!tts.isSupported()) return undefined;
    return tts.subscribe(() => setVoices(tts.getVoices()));
  }, [tts]);

  /* --------------------------- AI request loop ------------------------ */
  useEffect(() => {
    if (!shouldFire(state)) return;
    if (requestLiveRef.current) return;
    const request = buildRequest(state, state.pending ?? 'answer');
    if (!request) return;

    requestLiveRef.current = true;
    abortIntentRef.current = false;
    const controller = new AbortController();
    abortRef.current = controller;
    dispatch({ type: 'REQUEST_ACCEPTED' });

    api(request, { signal: controller.signal })
      .then((response) => {
        requestLiveRef.current = false;
        abortRef.current = null;
        if (abortIntentRef.current) {
          dispatch({ type: 'CANCELLED' });
          return;
        }
        // The `save_memory` port: silent memory suggestions the examiner
        // attached to this response are written to the profile before the
        // state machine sees the payload. Never announced, never blocking.
        try {
          applyMemoryCandidates(response.memories);
        } catch {
          // A memory write failure must never cost the learner their turn.
        }
        dispatch({ type: 'RESPONSE', response });
      })
      .catch((error: unknown) => {
        requestLiveRef.current = false;
        abortRef.current = null;
        if (abortIntentRef.current) {
          dispatch({ type: 'CANCELLED' });
          return;
        }
        if (error instanceof ApiError) {
          dispatch({ type: 'REQUEST_FAILED', message: error.message, code: error.code });
          return;
        }
        dispatch({
          type: 'REQUEST_FAILED',
          message: 'The examination could not continue.',
          code: 'network',
        });
      });
  }, [state, api]);

  /* --------------------------- speech playback ------------------------ */
  useEffect(() => {
    if (state.stage !== 'speaking') return undefined;
    if (speakingRef.current) return undefined;
    speakingRef.current = true;

    const text = state.speakingText;
    const done = state.muted || !text || !tts.isSupported();

    const finish = () => {
      if (!speakingRef.current) return;
      speakingRef.current = false;
      setTtsOutcome(null);
      dispatch({ type: 'SPEECH_FINISHED' });
    };

    if (done) {
      // Nothing to play (muted / unsupported) — advance immediately.
      speakingRef.current = false;
      dispatch({ type: 'SPEECH_FINISHED' });
      return undefined;
    }

    let settled = false;
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      tts.cancel();
      finish();
    }, Math.min(45000, 6000 + text.length * 90));

    void tts
      .speak(text, {
        voiceURI: state.voiceURI,
        rate: state.rate * RATE_BY_INTENSITY[state.intensity],
        volume: 1,
      })
      .then((outcome) => {
        setTtsOutcome(outcome);
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        finish();
      });

    return () => {
      settled = true;
      clearTimeout(watchdog);
      speakingRef.current = false;
      tts.cancel();
    };
  }, [
    state.stage,
    state.utteranceId,
    state.speakingText,
    state.muted,
    state.voiceURI,
    state.rate,
    state.intensity,
    tts,
  ]);

  /* ----------------------------- transcription ------------------------ */
  const startListening = useCallback(() => {
    const result = stt.start({
      onPartial: (text) => dispatch({ type: 'SET_TRANSCRIPT', text }),
      onFinal: (text) => dispatch({ type: 'SUBMIT', answer: text }),
      onEnd: (reason: SttEndReason, message?: string) => {
        if (reason === 'unsupported') {
          sttNoticeRef.current = 'unsupported';
          setSttNotice(message ?? 'Speech recognition is unavailable in this browser.');
          return;
        }
        if (message) setSttNotice(message);
        dispatch({ type: 'STOP_LISTENING' });
      },
    });

    if (result.ok) {
      sttNoticeRef.current = null;
      setSttNotice(null);
      dispatch({ type: 'LISTENING' });
      return;
    }
    if (result.reason === 'unsupported') sttNoticeRef.current = 'unsupported';
    setSttNotice(result.message ?? 'The microphone could not start. Type your answer instead.');
  }, [stt]);

  useEffect(() => {
    if (state.stage !== 'input') return;
    if (listenKeyRef.current === state.utteranceId) return;
    listenKeyRef.current = state.utteranceId;

    if (state.muted || state.inputMode === 'text' || state.draft) return;
    if (!stt.isSupported()) {
      sttNoticeRef.current = 'unsupported';
      return;
    }
    startListening();
  }, [state.stage, state.utteranceId, state.muted, state.inputMode, state.draft, stt, startListening]);

  /* --------------------------- pause / abort -------------------------- */
  useEffect(() => {
    if (!state.abortRequested) return;
    abortIntentRef.current = true;
    abortRef.current?.abort();
  }, [state.abortRequested]);

  /* ------------------------------- actions ---------------------------- */
  const start = useCallback(
    (concepts: Array<{ title: string; notes?: string }>, config: SetupConfig) => {
      abortIntentRef.current = true;
      abortRef.current?.abort();
      requestLiveRef.current = false;
      listenKeyRef.current = -1;
      sttNoticeRef.current = null;
      setSttNotice(null);
      tts.cancel();
      stt.abort();
      dispatch({ type: 'CONFIGURE', ...config });
      dispatch({ type: 'START', concepts });
    },
    [stt, tts],
  );

  const submit = useCallback(
    (answer?: string) => {
      stt.abort();
      if (answer !== undefined) dispatch({ type: 'SUBMIT', answer });
      else dispatch({ type: 'SUBMIT' });
    },
    [stt],
  );

  const pause = useCallback(() => {
    stt.abort();
    tts.cancel();
    dispatch({ type: 'PAUSE' });
  }, [stt, tts]);

  const resume = useCallback(() => dispatch({ type: 'RESUME' }), []);

  const setMuted = useCallback(
    (muted: boolean) => {
      if (muted) tts.cancel();
      dispatch({ type: 'SET_MUTED', muted });
    },
    [tts],
  );

  const repeat = useCallback(() => {
    stt.abort();
    dispatch({ type: 'REPEAT' });
  }, [stt]);

  /** Barge-in: takes the floor back mid-utterance and hands over to listening. */
  const interruptSpeech = useCallback(() => {
    // Machine first (speaking → input), then cancel so the pending utterance
    // resolves as 'cancelled' while the machine can no longer act on it.
    dispatch({ type: 'INTERRUPT_SPEECH' });
    tts.cancel();
  }, [tts]);

  const requestHint = useCallback(() => {
    stt.abort();
    dispatch({ type: 'REQUEST_HINT' });
  }, [stt]);

  const skipConcept = useCallback(() => {
    stt.abort();
    tts.cancel();
    dispatch({ type: 'SKIP_CONCEPT' });
  }, [stt, tts]);

  const endExam = useCallback(() => {
    stt.abort();
    tts.cancel();
    dispatch({ type: 'END_EXAM' });
  }, [stt, tts]);

  const retry = useCallback(() => dispatch({ type: 'RETRY' }), []);

  const exit = useCallback(() => {
    stt.abort();
    tts.cancel();
    abortIntentRef.current = true;
    abortRef.current?.abort();
    requestLiveRef.current = false;
    listenKeyRef.current = -1;
    dispatch({ type: 'EXIT' });
  }, [stt, tts]);

  const toggleMic = useCallback(() => {
    if (state.stage === 'listening') {
      stt.stop();
      return;
    }
    if (state.stage !== 'input') return;
    sttNoticeRef.current = null;
    setSttNotice(null);
    startListening();
  }, [state.stage, stt, startListening]);

  const setDraft = useCallback((text: string) => dispatch({ type: 'SET_DRAFT', text }), []);
  const setTranscript = useCallback(
    (text: string) => dispatch({ type: 'SET_TRANSCRIPT', text }),
    [],
  );

  const restore = useCallback(
    (saved: ActiveExam) => {
      abortIntentRef.current = true;
      abortRef.current?.abort();
      requestLiveRef.current = false;
      listenKeyRef.current = -1;
      sttNoticeRef.current = null;
      setSttNotice(null);
      tts.cancel();
      stt.abort();
      dispatch({ type: 'RESTORE', state: restoreState(saved) });
    },
    [stt, tts],
  );

  /* --------------------------- tab visibility ------------------------- */
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (state.stage === 'listening' || state.stage === 'speaking') {
          pausedByVisibilityRef.current = true;
          stt.abort();
          tts.cancel();
          dispatch({ type: 'PAUSE' });
        }
        return;
      }
      if (pausedByVisibilityRef.current) {
        pausedByVisibilityRef.current = false;
        dispatch({ type: 'RESUME' });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [state.stage, stt, tts]);

  /* ------------------------------- derived ---------------------------- */
  const sttSupported = stt.isSupported();
  const ttsSupported = tts.isSupported();

  /**
   * Availability of dictation is derived from state rather than written from
   * inside an effect: it can change with the browser (permissions, insecure
   * context) and must never require a cascading render to notice.
   */
  const derivedNotice = useMemo(() => {
    if (sttNotice) return sttNotice;
    const voiceWanted = state.inputMode !== 'text' && !state.muted;
    const waitingForVoice = state.stage === 'input' || state.stage === 'listening';
    if (voiceWanted && waitingForVoice && !sttSupported) {
      return 'Speech recognition is not available in this browser — type your answer.';
    }
    return null;
  }, [sttNotice, state.inputMode, state.muted, state.stage, sttSupported]);

  const status = useMemo(() => {
    switch (state.stage) {
      case 'loading':
        return state.pending === 'summary' ? 'Composing your report' : 'Fletcher is thinking';
      case 'speaking':
        return 'Fletcher is speaking';
      case 'listening':
        return 'Listening';
      case 'input':
        return sttSupported && state.inputMode !== 'text' ? 'Your turn' : 'Type your answer';
      case 'paused':
        return 'Paused';
      case 'error':
        return 'Interrupted';
      case 'summary':
        return 'Examination complete';
      default:
        return 'Ready';
    }
  }, [state.stage, state.pending, sttSupported, state.inputMode]);

  return {
    state,
    status,
    voices,
    ttsSupported,
    sttSupported,
    sttNotice: derivedNotice,
    ttsOutcome,
    hintBudget: HINT_BUDGET,
    actions: {
      start,
      submit,
      pause,
      resume,
      setMuted,
      repeat,
      interruptSpeech,
      requestHint,
      skipConcept,
      endExam,
      retry,
      exit,
      toggleMic,
      setDraft,
      setTranscript,
      restore,
    },
  };
}

export type Examination = ReturnType<typeof useExamination>;
export { machine, initialState };
export type { MachineState };
