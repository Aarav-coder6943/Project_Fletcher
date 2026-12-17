/**
 * Speech-to-text abstraction.
 *
 * The default implementation uses the browser SpeechRecognition API. Where it
 * is unavailable (Firefox, many in-app browsers, non-HTTPS contexts) the app
 * falls back to typed answers — the microphone is never mandatory.
 */

export type SttEndReason = 'stopped' | 'no-speech' | 'unsupported' | 'error';

export interface SttHandlers {
  onPartial(text: string): void;
  onFinal(text: string): void;
  onEnd(reason: SttEndReason, message?: string): void;
}

export interface SttStartResult {
  ok: boolean;
  reason?: SttEndReason;
  message?: string;
}

export interface SttEngine {
  readonly id: string;
  readonly label: string;
  isSupported(): boolean;
  /** Never throws; returns diagnostics when the microphone cannot start. */
  start(handlers: SttHandlers): SttStartResult;
  stop(): void;
  abort(): void;
}

interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}

interface RecognitionErrorEvent {
  error: string;
  message?: string;
}

interface RecognitionCtor {
  new (): RecognitionLike;
}

/** Continuous mode avoids cutting off thoughtful speakers; we stop on quiet. */
const SILENCE_STOP_MS = 5000;

const ERROR_MESSAGES: Record<string, string> = {
  'not-allowed': 'Microphone permission was denied. Allow it in your browser, or type instead.',
  service_not_allowed: 'Speech recognition is blocked by this browser. Type your answer instead.',
  'audio-capture': 'No microphone was found. Type your answer instead.',
  network: 'Speech recognition lost its connection. Type your answer instead.',
  language_not_supported: 'This browser has no speech language available. Type instead.',
};

function getCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as RecognitionCtor | undefined;
  return typeof ctor === 'function' ? ctor : null;
}

export class BrowserStt implements SttEngine {
  readonly id = 'browser';
  readonly label = 'Browser dictation';

  private recognition: RecognitionLike | null = null;
  private handlers: SttHandlers | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private gotResult = false;

  isSupported(): boolean {
    return getCtor() !== null;
  }

  private clearSilence(): void {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  private armSilence(): void {
    this.clearSilence();
    this.silenceTimer = setTimeout(() => {
      this.clearSilence();
      if (!this.recognition) return;
      if (this.gotResult) {
        try {
          this.recognition.stop();
        } catch {
          /* ignore */
        }
      } else {
        this.finish('no-speech');
        try {
          this.recognition.abort();
        } catch {
          /* ignore */
        }
      }
    }, SILENCE_STOP_MS);
  }

  private finish(reason: SttEndReason, message?: string): void {
    this.clearSilence();
    const handler = this.handlers;
    this.handlers = null;
    this.started = false;
    handler?.onEnd(reason, message);
  }

  start(handlers: SttHandlers): SttStartResult {
    const Ctor = getCtor();
    if (!Ctor) {
      return {
        ok: false,
        reason: 'unsupported',
        message: 'Speech recognition is not available in this browser.',
      };
    }
    this.abort();

    const recognition = new Ctor();
    this.handlers = handlers;
    this.started = true;
    this.gotResult = false;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.lang = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';

    recognition.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) finalText += transcript;
        else interim += transcript;
      }
      if (interim || finalText) this.gotResult = true;
      if (interim) this.handlers?.onPartial(interim);
      this.armSilence();

      if (finalText.trim()) {
        const handler = this.handlers;
        this.handlers = null;
        this.started = false;
        this.clearSilence();
        handler?.onFinal(finalText.trim());
        handler?.onEnd('stopped');
        try {
          recognition.stop();
        } catch {
          /* ignore */
        }
      }
    };

    recognition.onerror = (event) => {
      const error = String(event.error ?? 'unknown');
      if (error === 'aborted') return;
      const message = ERROR_MESSAGES[error] ?? `Speech recognition failed (${error}).`;
      this.finish(error === 'no-speech' ? 'no-speech' : 'error', message);
      try {
        recognition.abort();
      } catch {
        /* ignore */
      }
    };

    recognition.onend = () => {
      if (!this.started) return;
      this.finish(this.gotResult ? 'stopped' : 'no-speech');
    };

    try {
      recognition.start();
    } catch (error) {
      this.handlers = null;
      this.started = false;
      return {
        ok: false,
        reason: 'error',
        message: `Could not start the microphone (${(error as Error).message}). Type instead.`,
      };
    }

    this.recognition = recognition;
    this.armSilence();
    return { ok: true };
  }

  stop(): void {
    const recognition = this.recognition;
    this.recognition = null;
    const wasStarted = this.started;
    this.clearSilence();
    this.started = false;
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        /* ignore */
      }
    }
    if (wasStarted) this.finish('stopped');
  }

  abort(): void {
    const recognition = this.recognition;
    this.recognition = null;
    this.clearSilence();
    this.started = false;
    this.handlers = null;
    if (recognition) {
      try {
        recognition.abort();
      } catch {
        /* ignore */
      }
    }
  }
}

export const browserStt = new BrowserStt();
