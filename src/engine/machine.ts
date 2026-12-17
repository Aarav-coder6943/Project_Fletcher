import { ERROR_MESSAGES, LIMITS, type ErrorCode } from '@shared/limits';
import type {
  Criterion,
  Diagnosis,
  ExamAction,
  ExamRequest,
  ExamResponse,
  Intensity,
  InputMode,
  SessionSummary,
  Turn,
} from '@shared/types';

export type Stage =
  | 'setup'
  | 'loading'
  | 'speaking'
  | 'input'
  | 'listening'
  | 'paused'
  | 'error'
  | 'summary';

export const HINT_BUDGET = 3;

export interface ConceptState {
  id: string;
  title: string;
  notes?: string;
  status: 'pending' | 'active' | 'mastered' | 'skipped';
  questionCount: number;
  criteria: Criterion[];
  turns: Turn[];
  misconceptions: string[];
  limitations: string[];
  masteryStatement?: string;
}

export interface MachineState {
  stage: Stage;
  /** Stage to return to after a pause. */
  resumeStage: Stage | null;

  referenceNotes: string;
  intensity: Intensity;
  inputMode: InputMode;
  muted: boolean;
  voiceURI: string | null;
  rate: number;

  concepts: ConceptState[];
  currentIndex: number;
  currentQuestion: string;

  speakingText: string;
  speakingPurpose: 'question' | 'acknowledgment' | 'hint' | null;
  /** Incremented every time a new utterance is queued; used to auto-listen once. */
  utteranceId: number;

  transcript: string;
  draft: string;
  diagnosis: Diagnosis | null;
  lastResponse: ExamResponse | null;

  pending: ExamAction | null;
  submitted: Turn | null;
  inFlight: boolean;
  abortRequested: boolean;

  hintsUsed: number;
  error: string | null;
  errorCode: ErrorCode | null;
  summary: SessionSummary | null;
  startedAt: number;
  ended: boolean;
}

export const initialState: MachineState = {
  stage: 'setup',
  resumeStage: null,
  referenceNotes: '',
  intensity: 'strict',
  inputMode: 'both',
  muted: false,
  voiceURI: null,
  rate: 1,
  concepts: [],
  currentIndex: 0,
  currentQuestion: '',
  speakingText: '',
  speakingPurpose: null,
  utteranceId: 0,
  transcript: '',
  draft: '',
  diagnosis: null,
  lastResponse: null,
  pending: null,
  submitted: null,
  inFlight: false,
  abortRequested: false,
  hintsUsed: 0,
  error: null,
  errorCode: null,
  summary: null,
  startedAt: 0,
  ended: false,
};

export type ExamEvent =
  | {
      type: 'CONFIGURE';
      referenceNotes: string;
      intensity: Intensity;
      inputMode: InputMode;
      muted: boolean;
      voiceURI: string | null;
      rate: number;
    }
  | { type: 'START'; concepts: Array<{ title: string; notes?: string }> }
  | { type: 'RESTORE'; state: MachineState }
  | { type: 'REQUEST_ACCEPTED' }
  | { type: 'RESPONSE'; response: ExamResponse }
  | { type: 'REQUEST_FAILED'; message: string; code: ErrorCode }
  | { type: 'CANCELLED' }
  | { type: 'SPEECH_FINISHED' }
  | { type: 'INTERRUPT_SPEECH' }
  | { type: 'SET_TRANSCRIPT'; text: string }
  | { type: 'SET_DRAFT'; text: string }
  | { type: 'SUBMIT'; answer?: string }
  | { type: 'LISTENING' }
  | { type: 'STOP_LISTENING' }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'SET_MUTED'; muted: boolean }
  | { type: 'REPEAT' }
  | { type: 'REQUEST_HINT' }
  | { type: 'SKIP_CONCEPT' }
  | { type: 'END_EXAM' }
  | { type: 'RETRY' }
  | { type: 'EXIT' };

function slug(index: number, title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base ? `${index}-${base}` : String(index);
}

function makeConcepts(items: Array<{ title: string; notes?: string }>): ConceptState[] {
  return items.map((item, index) => ({
    id: slug(index, item.title),
    title: item.title,
    ...(item.notes ? { notes: item.notes } : {}),
    status: index === 0 ? ('active' as const) : ('pending' as const),
    questionCount: 0,
    criteria: [],
    turns: [],
    misconceptions: [],
    limitations: [],
  }));
}

function activeConcept(state: MachineState): ConceptState | null {
  return state.concepts[state.currentIndex] ?? null;
}

function beginLoading(state: MachineState, action: ExamAction): MachineState {
  return {
    ...state,
    stage: 'loading',
    pending: action,
    inFlight: false,
    abortRequested: false,
    error: null,
    errorCode: null,
    resumeStage: null,
  };
}

function advance(state: MachineState): MachineState {
  const nextIndex = state.currentIndex + 1;
  const cleared = {
    currentQuestion: '',
    speakingText: '',
    speakingPurpose: null,
    diagnosis: null,
    transcript: '',
    draft: '',
    hintsUsed: 0,
    submitted: null,
    lastResponse: null,
  };

  if (nextIndex < state.concepts.length) {
    const concepts = state.concepts.map((c, i) =>
      i === nextIndex ? { ...c, status: 'active' as const } : c,
    );
    return beginLoading({ ...state, ...cleared, concepts, currentIndex: nextIndex }, 'start');
  }

  return beginLoading({ ...state, ...cleared, ended: true }, 'summary');
}

function mergeUnique(existing: string[], incoming: string[]): string[] {
  const out = [...existing];
  for (const item of incoming) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!out.some((x) => x.toLowerCase() === trimmed.toLowerCase())) out.push(trimmed);
  }
  return out.slice(0, 40);
}

/**
 * Pure examination state machine.
 *
 * Invariants:
 *  - at most one AI request in flight (`stage === 'loading' && inFlight`);
 *  - at most one utterance spoken at a time (`stage === 'speaking'`);
 *  - a concept becomes `mastered` only from an examiner response;
 *  - pausing and exiting are always available and always win.
 */
export function machine(state: MachineState, event: ExamEvent): MachineState {
  switch (event.type) {
    case 'CONFIGURE':
      return {
        ...state,
        referenceNotes: event.referenceNotes,
        intensity: event.intensity,
        inputMode: event.inputMode,
        muted: event.muted,
        voiceURI: event.voiceURI,
        rate: event.rate,
      };

    case 'START': {
      if (state.inFlight || event.concepts.length === 0) return state;
      const concepts = makeConcepts(event.concepts);
      return beginLoading(
        {
          ...state,
          concepts,
          currentIndex: 0,
          currentQuestion: '',
          speakingText: '',
          speakingPurpose: null,
          utteranceId: state.utteranceId + 1,
          diagnosis: null,
          lastResponse: null,
          summary: null,
          transcript: '',
          draft: '',
          hintsUsed: 0,
          submitted: null,
          error: null,
          errorCode: null,
          ended: false,
          startedAt: Date.now(),
          resumeStage: null,
        },
        'start',
      );
    }

    case 'RESTORE':
      return { ...event.state };

    case 'REQUEST_ACCEPTED':
      if (state.stage !== 'loading' || state.inFlight) return state;
      return { ...state, inFlight: true, abortRequested: false };

    case 'RESPONSE': {
      if (!state.inFlight) return state;
      if (state.abortRequested) {
        return { ...state, inFlight: false, stage: 'paused' };
      }
      const response = event.response;
      const concept = activeConcept(state);

      const base: MachineState = {
        ...state,
        inFlight: false,
        abortRequested: false,
        pending: null,
        submitted: null,
        lastResponse: response,
        error: null,
        errorCode: null,
        transcript: '',
        draft: '',
        diagnosis: response.diagnosis,
      };

      if (response.kind === 'summary') {
        return { ...base, stage: 'summary', summary: response.summary ?? null };
      }

      let concepts = state.concepts;
      if (concept) {
        let turns = concept.turns;
        let questionCount = concept.questionCount;
        if (state.submitted) {
          turns = [...turns, state.submitted];
          questionCount += 1;
        }
        if (response.kind === 'hint') {
          const marker = response.question.trim() || response.hint.trim() || 'Hint requested';
          turns = [...turns, { q: marker, a: '' }];
          questionCount += 1;
        }
        turns = turns.slice(-LIMITS.maxStoredTurnsPerConcept);
        const updated: ConceptState = {
          ...concept,
          turns,
          questionCount,
          criteria: response.criteria,
          misconceptions: mergeUnique(concept.misconceptions, response.diagnosis.misconceptions),
        };
        concepts = state.concepts.map((c, i) => (i === state.currentIndex ? updated : c));
      }

      const committed: MachineState = { ...base, concepts };

      if (response.kind === 'mastered') {
        return {
          ...committed,
          concepts: concepts.map((c, i) =>
            i === state.currentIndex
              ? {
                  ...c,
                  status: 'mastered',
                  criteria: response.criteria,
                  masteryStatement: response.acknowledgment,
                  limitations: response.limitations,
                }
              : c,
          ),
          currentQuestion: '',
          speakingText: response.acknowledgment,
          speakingPurpose: 'acknowledgment',
          utteranceId: state.utteranceId + 1,
          stage: 'speaking',
        };
      }

      if (response.kind === 'hint') {
        const hint = response.hint.trim();
        const question = response.question.trim();
        if (!hint && !question) {
          return {
            ...committed,
            stage: 'error',
            error: ERROR_MESSAGES.invalid_ai_response,
            errorCode: 'invalid_ai_response',
          };
        }
        return {
          ...committed,
          hintsUsed: state.hintsUsed + 1,
          currentQuestion: question,
          speakingText: hint && question ? `${hint} ${question}` : hint || question,
          speakingPurpose: 'hint',
          utteranceId: state.utteranceId + 1,
          stage: 'speaking',
        };
      }

      const question = response.question.trim();
      if (!question) {
        // Never strand the learner on an empty prompt — surface a retryable
        // error instead of a dead screen.
        return {
          ...committed,
          stage: 'error',
          error: ERROR_MESSAGES.invalid_ai_response,
          errorCode: 'invalid_ai_response',
        };
      }

      return {
        ...committed,
        currentQuestion: question,
        speakingText: question,
        speakingPurpose: 'question',
        utteranceId: state.utteranceId + 1,
        stage: 'speaking',
      };
    }

    case 'REQUEST_FAILED': {
      if (!state.inFlight) return state;
      // A pause/exit cancelled the call — clear the flags and leave the stage
      // alone so a fast "resume" can re-fire the pending request.
      if (state.abortRequested) return { ...state, inFlight: false, abortRequested: false };
      return {
        ...state,
        inFlight: false,
        stage: 'error',
        error: event.message,
        errorCode: event.code,
      };
    }

    case 'CANCELLED':
      if (!state.inFlight) return state;
      return { ...state, inFlight: false, abortRequested: false };

    case 'SPEECH_FINISHED': {
      if (state.stage !== 'speaking') return state;
      if (state.speakingPurpose === 'acknowledgment') return advance(state);
      return { ...state, stage: 'input', speakingText: '', speakingPurpose: null };
    }

    case 'INTERRUPT_SPEECH': {
      // Clean speaking→listening handoff (the original Jarvis's relay
      // discipline): the learner takes the floor mid-utterance. Bumping the
      // utterance id lets the auto-listen effect fire exactly once on arrival.
      if (state.stage !== 'speaking') return state;
      return {
        ...state,
        stage: 'input',
        speakingText: '',
        speakingPurpose: null,
        utteranceId: state.utteranceId + 1,
        transcript: '',
      };
    }

    case 'SET_TRANSCRIPT':
      if (state.stage !== 'listening') return state;
      return { ...state, transcript: event.text };

    case 'SET_DRAFT':
      return { ...state, draft: event.text };

    case 'SUBMIT': {
      if (state.stage !== 'input' && state.stage !== 'listening') return state;
      if (state.inFlight) return state;
      const provided = event.answer?.trim();
      const answer = (provided || state.draft.trim() || state.transcript.trim()).slice(
        0,
        LIMITS.maxAnswerChars,
      );
      if (!answer || !state.currentQuestion) return state;
      return beginLoading(
        { ...state, submitted: { q: state.currentQuestion, a: answer }, transcript: '', draft: '' },
        'answer',
      );
    }

    case 'LISTENING':
      if (state.stage !== 'input') return state;
      return { ...state, stage: 'listening' };

    case 'STOP_LISTENING':
      if (state.stage !== 'listening') return state;
      return { ...state, stage: 'input' };

    case 'PAUSE': {
      if (state.stage === 'paused' || state.stage === 'setup' || state.stage === 'summary') {
        return state;
      }
      if (state.inFlight) {
        return { ...state, stage: 'paused', resumeStage: 'loading', abortRequested: true };
      }
      // Remember exactly where we were: resuming mid-question replays the
      // utterance, resuming mid-listen restarts the microphone once.
      return { ...state, stage: 'paused', resumeStage: state.stage };
    }

    case 'RESUME': {
      if (state.stage !== 'paused') return state;
      const target = state.resumeStage ?? 'input';
      if (target === 'listening') {
        // Re-enter through `input` so the auto-listen effect runs exactly once.
        return {
          ...state,
          stage: 'input',
          utteranceId: state.utteranceId + 1,
          resumeStage: null,
        };
      }
      if (target === 'loading' && !state.pending) {
        return { ...state, stage: 'input', resumeStage: null };
      }
      return { ...state, stage: target, resumeStage: null };
    }

    case 'SET_MUTED':
      return { ...state, muted: event.muted };

    case 'REPEAT': {
      if (state.stage !== 'input' && state.stage !== 'listening') return state;
      if (!state.currentQuestion) return state;
      return {
        ...state,
        stage: 'speaking',
        speakingText: state.currentQuestion,
        speakingPurpose: 'question',
        utteranceId: state.utteranceId + 1,
        transcript: '',
      };
    }

    case 'REQUEST_HINT': {
      if (state.stage !== 'input' && state.stage !== 'listening') return state;
      if (state.inFlight || state.hintsUsed >= HINT_BUDGET || !state.currentQuestion) return state;
      return beginLoading({ ...state, transcript: '', draft: '' }, 'hint');
    }

    case 'SKIP_CONCEPT': {
      if (state.inFlight || state.stage === 'loading') return state;
      const concept = activeConcept(state);
      if (!concept) return state;
      const concepts = state.concepts.map((c, i) =>
        i === state.currentIndex && c.status !== 'mastered'
          ? { ...c, status: 'skipped' as const }
          : c,
      );
      return advance({ ...state, concepts, submitted: null });
    }

    case 'END_EXAM': {
      if (state.stage === 'loading' || state.stage === 'summary') return state;
      const concepts = state.concepts.map((c) =>
        c.status === 'active' ? { ...c, status: 'pending' as const } : c,
      );
      return beginLoading(
        {
          ...state,
          concepts,
          ended: true,
          transcript: '',
          draft: '',
          submitted: null,
          currentQuestion: '',
        },
        'summary',
      );
    }

    case 'RETRY':
      if (state.stage !== 'error' || !state.pending) return state;
      return { ...state, stage: 'loading', error: null, errorCode: null, inFlight: false };

    case 'EXIT':
      return { ...initialState };

    default:
      return state;
  }
}

/* ------------------------------------------------------------------ *
 * Request construction — pure, so tests can assert exactly what the
 * server receives.
 * ------------------------------------------------------------------ */

export function sessionSnapshot(state: MachineState) {
  return {
    concepts: state.concepts.map((c) => ({
      title: c.title,
      status: c.status,
      ...(c.masteryStatement ? { masteryStatement: c.masteryStatement } : {}),
      ...(c.limitations.length ? { limitations: c.limitations } : {}),
      ...(c.misconceptions.length ? { misconceptions: c.misconceptions } : {}),
    })),
  };
}

export function buildRequest(state: MachineState, action: ExamAction): ExamRequest | null {
  const concept = activeConcept(state);
  if (!concept && action !== 'summary') return null;

  const answer =
    action === 'answer'
      ? (state.submitted?.a ?? state.draft.trim())
      : undefined;
  const question = state.currentQuestion.trim().slice(0, 4000);

  return {
    action,
    intensity: state.intensity,
    concept: {
      id: concept?.id ?? 'session',
      title: concept?.title ?? 'Whole session',
      ...(concept?.notes ? { notes: concept.notes } : {}),
    },
    ...(state.referenceNotes.trim()
      ? { referenceNotes: state.referenceNotes.trim().slice(0, LIMITS.maxReferenceNotes) }
      : {}),
    criteria: (concept?.criteria ?? []).slice(0, LIMITS.maxCriteria),
    history: (concept?.turns ?? []).slice(-LIMITS.maxHistoryTurns),
    ...(answer !== undefined ? { answer } : {}),
    ...(question ? { question } : {}),
    questionCount: concept?.questionCount ?? 0,
    session: sessionSnapshot(state),
  };
}

/** True while an AI request should be dispatched exactly once. */
export function shouldFire(state: MachineState): boolean {
  return state.stage === 'loading' && !state.inFlight && state.pending !== null;
}
