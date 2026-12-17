import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserStt } from '@speech/stt';

type Listener = ((event: unknown) => void) | null;

class FakeRecognition {
  static instances: FakeRecognition[] = [];

  continuous = false;
  interimResults = false;
  lang = '';
  maxAlternatives = 1;
  onresult: Listener = null;
  onerror: Listener = null;
  onend: (() => void) | null = null;

  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start(): void {
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
    this.onend?.();
  }

  abort(): void {
    this.aborted = true;
  }

  emit(partial: string, finalText: string): void {
    const results = [
      { isFinal: false, 0: { transcript: partial } },
      { isFinal: true, 0: { transcript: finalText } },
    ];
    this.onresult?.({ resultIndex: 0, results });
  }

  emitError(code: string): void {
    this.onerror?.({ error: code, message: '' });
  }
}

function install(): void {
  FakeRecognition.instances = [];
  vi.stubGlobal('SpeechRecognition', FakeRecognition);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('BrowserStt without speech recognition support', () => {
  it('reports itself unsupported and never starts the microphone', () => {
    const stt = new BrowserStt();
    expect(stt.isSupported()).toBe(false);

    const result = stt.start({
      onPartial: () => {},
      onFinal: () => {},
      onEnd: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('unsupported');
    expect(result.message).toContain('not available');
  });

  it('falls back to typed answers rather than throwing', () => {
    const stt = new BrowserStt();
    const ended = vi.fn();
    const result = stt.start({ onPartial: () => {}, onFinal: () => {}, onEnd: ended });

    expect(result.ok).toBe(false);
    expect(ended).not.toHaveBeenCalled();
    // A second attempt behaves identically instead of crashing the session.
    expect(stt.start({ onPartial: () => {}, onFinal: () => {}, onEnd: ended }).ok).toBe(false);
  });
});

describe('BrowserStt with a speech engine', () => {
  it('streams partial results and submits a final transcript', () => {
    install();
    const stt = new BrowserStt();
    const partial = vi.fn();
    const final = vi.fn();
    const end = vi.fn();

    const result = stt.start({ onPartial: partial, onFinal: final, onEnd: end });
    expect(result.ok).toBe(true);
    expect(stt.isSupported()).toBe(true);

    const recognition = FakeRecognition.instances[0];
    recognition.emit('light dep', 'light dependent reactions');

    expect(partial).toHaveBeenCalledWith('light dep');
    expect(final).toHaveBeenCalledWith('light dependent reactions');
    expect(end).toHaveBeenCalledWith('stopped');
    expect(recognition.stopped).toBe(true);
    stt.abort();
  });

  it('maps a denied microphone permission to a readable fallback message', () => {
    install();
    const stt = new BrowserStt();
    const end = vi.fn();

    stt.start({ onPartial: () => {}, onFinal: () => {}, onEnd: end });
    FakeRecognition.instances[0].emitError('not-allowed');

    expect(end).toHaveBeenCalledTimes(1);
    const [reason, message] = end.mock.calls[0];
    expect(reason).toBe('error');
    expect(String(message)).toContain('permission');
    stt.abort();
  });

  it('reports silence as no-speech so the learner can type instead', () => {
    install();
    const stt = new BrowserStt();
    const end = vi.fn();

    stt.start({ onPartial: () => {}, onFinal: () => {}, onEnd: end });
    FakeRecognition.instances[0].emitError('no-speech');

    expect(end.mock.calls[0][0]).toBe('no-speech');
    stt.abort();
  });

  it('ends cleanly when the learner stops the microphone manually', () => {
    install();
    const stt = new BrowserStt();
    const end = vi.fn();

    stt.start({ onPartial: () => {}, onFinal: () => {}, onEnd: end });
    stt.stop();

    expect(end).toHaveBeenCalledWith('stopped', undefined);
    expect(FakeRecognition.instances[0].stopped).toBe(true);
  });

  it('aborting is silent — no callbacks, so a pause never submits a half answer', () => {
    install();
    const stt = new BrowserStt();
    const end = vi.fn();
    const final = vi.fn();

    stt.start({ onPartial: () => {}, onFinal: final, onEnd: end });
    stt.abort();

    expect(end).not.toHaveBeenCalled();
    expect(final).not.toHaveBeenCalled();
    expect(FakeRecognition.instances[0].aborted).toBe(true);
  });

  it('restarts safely, replacing the previous engine instance', () => {
    install();
    const stt = new BrowserStt();
    stt.start({ onPartial: () => {}, onFinal: () => {}, onEnd: () => {} });
    stt.start({ onPartial: () => {}, onFinal: () => {}, onEnd: () => {} });

    expect(FakeRecognition.instances).toHaveLength(2);
    expect(FakeRecognition.instances[0].aborted).toBe(true);
    expect(FakeRecognition.instances[1].started).toBe(true);
    stt.abort();
  });
});
