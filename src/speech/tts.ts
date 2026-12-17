/**
 * Text-to-speech abstraction.
 *
 * The default implementation uses the browser's Web Speech API. Swapping in a
 * higher-fidelity engine (e.g. a streaming neural TTS) only requires providing
 * another `TtsEngine` — nothing else in the app changes.
 *
 * Honesty note: browser speechSynthesis cannot "scream", and voice availability
 * differs per browser/OS. Intensity is expressed through wording and pacing,
 * never through artificial loudness.
 */

export interface TtsVoice {
  uri: string;
  name: string;
  lang: string;
  local: boolean;
}

export interface SpeakOptions {
  voiceURI?: string | null;
  /** 0.5 – 2.0 */
  rate: number;
  pitch?: number;
  /** 0 – 1 */
  volume: number;
}

export type SpeakOutcome = 'ended' | 'cancelled' | 'error' | 'unsupported';

export interface TtsEngine {
  readonly id: string;
  readonly label: string;
  isSupported(): boolean;
  getVoices(): TtsVoice[];
  /** Subscribe to voice-list changes; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  speak(text: string, options: SpeakOptions): Promise<SpeakOutcome>;
  cancel(): void;
}

interface SpeechSynthesisLike {
  speak(utterance: SpeechSynthesisUtterance): void;
  cancel(): void;
  pause(): void;
  resume(): void;
  getVoices(): SpeechSynthesisUtterance['voice'][];
  addEventListener(type: 'voiceschanged', listener: () => void): void;
  removeEventListener(type: 'voiceschanged', listener: () => void): void;
}

const MAX_CHARS = 1200;
const KEEPALIVE_MS = 8000;

export class BrowserTts implements TtsEngine {
  readonly id = 'browser';
  readonly label = 'Browser speech';

  private synth: SpeechSynthesisLike | null = null;
  private voices: TtsVoice[] = [];
  private listeners = new Set<() => void>();
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private pendingResolve: ((outcome: SpeakOutcome) => void) | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private bound = false;

  constructor() {
    if (typeof window === 'undefined') return;
    const synth = (window as unknown as { speechSynthesis?: SpeechSynthesisLike }).speechSynthesis;
    if (!synth) return;
    this.synth = synth;
    this.refreshVoices();
    if (!this.bound) {
      this.bound = true;
      const onChange = () => {
        this.refreshVoices();
        this.listeners.forEach((l) => l());
      };
      try {
        synth.addEventListener('voiceschanged', onChange);
      } catch {
        // Older engines do not emit voiceschanged; the initial list still works.
      }
      // Safari populates voices asynchronously without a reliable event.
      let polls = 0;
      const timer = setInterval(() => {
        this.refreshVoices();
        this.listeners.forEach((l) => l());
        polls += 1;
        if (this.voices.length > 0 || polls >= 10) clearInterval(timer);
      }, 400);
    }
  }

  isSupported(): boolean {
    return this.synth !== null;
  }

  private refreshVoices(): void {
    if (!this.synth) return;
    try {
      const list = this.synth.getVoices() ?? [];
      this.voices = list
        .filter((v): v is SpeechSynthesisVoice => Boolean(v))
        .map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang, local: v.localService }));
    } catch {
      this.voices = [];
    }
  }

  getVoices(): TtsVoice[] {
    return this.voices;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private settle(outcome: SpeakOutcome): void {
    this.stopKeepalive();
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    this.activeUtterance = null;
    resolve?.(outcome);
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    this.keepalive = setInterval(() => {
      try {
        this.synth?.resume();
      } catch {
        /* ignore */
      }
    }, KEEPALIVE_MS);
  }

  private stopKeepalive(): void {
    if (this.keepalive) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
  }

  async speak(text: string, options: SpeakOptions): Promise<SpeakOutcome> {
    const trimmed = text.trim().slice(0, MAX_CHARS);
    if (!this.synth) return 'unsupported';
    if (!trimmed) return 'cancelled';

    // Never allow two utterances to overlap.
    this.cancel();

    const utterance = new SpeechSynthesisUtterance(trimmed);
    utterance.rate = Math.min(2, Math.max(0.5, options.rate));
    utterance.pitch = Math.min(2, Math.max(0, options.pitch ?? 1));
    utterance.volume = Math.min(1, Math.max(0, options.volume));

    const voice =
      (options.voiceURI
        ? this.voices.find((v) => v.uri === options.voiceURI)
        : undefined) ?? null;
    if (voice) {
      const raw = (this.synth.getVoices() ?? []).find((v) => v?.voiceURI === voice.uri);
      if (raw) utterance.voice = raw;
    }

    return new Promise<SpeakOutcome>((resolve) => {
      this.pendingResolve = resolve;
      this.activeUtterance = utterance;

      utterance.onend = () => {
        if (this.activeUtterance === utterance) this.settle('ended');
      };
      utterance.onerror = (event) => {
        if (this.activeUtterance !== utterance) return;
        // 'interrupted'/'canceled' are the normal result of cancel().
        const reason = String((event as SpeechSynthesisErrorEvent).error ?? '');
        this.settle(reason === 'interrupted' || reason === 'canceled' ? 'cancelled' : 'error');
      };

      this.startKeepalive();
      try {
        this.synth!.speak(utterance);
      } catch {
        this.settle('error');
      }
    });
  }

  cancel(): void {
    if (!this.synth) return;
    const wasSpeaking = this.activeUtterance !== null;
    try {
      this.synth.cancel();
    } catch {
      /* ignore */
    }
    if (wasSpeaking) this.settle('cancelled');
    else this.stopKeepalive();
  }
}

export const browserTts = new BrowserTts();
