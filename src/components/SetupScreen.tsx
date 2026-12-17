import { useMemo, useState } from 'react';
import { LIMITS } from '@shared/limits';
import type { Intensity, InputMode } from '@shared/types';
import { Button, Eyebrow, Field, Panel, Segmented, inputClass } from './ui';
import { KeyManager } from './KeyManager';
import { MemoryPanel } from './MemoryPanel';
import { SessionHistory } from './SessionHistory';
import { loadSettings, saveSettings, type ActiveExam, type Settings } from '@lib/storage';
import { hasUsableKey } from '@lib/keys';
import type { Examination } from '@hooks/useExamination';

const INTENSITY_OPTIONS: Array<{ value: Intensity; label: string; hint: string }> = [
  { value: 'strict', label: 'Strict', hint: 'Firm and direct. States plainly what is missing.' },
  { value: 'intense', label: 'Intense', hint: 'Theatrical and forceful. Sharp, relentless follow-ups.' },
  {
    value: 'adaptive',
    label: 'Adaptive',
    hint: 'Calibrates to your answers. Raises the bar when you are strong.',
  },
];

const MODE_OPTIONS: Array<{ value: InputMode; label: string; hint: string }> = [
  { value: 'voice', label: 'Spoken', hint: 'Fletcher speaks; you answer out loud.' },
  { value: 'text', label: 'Typed', hint: 'No microphone required at all.' },
  { value: 'both', label: 'Both', hint: 'Speak or type, whenever you prefer.' },
];

function parseConcepts(raw: string): string[] {
  return raw
    .split(/\r?\n|;/)
    .map((line) => line.trim().replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((line) => line.length > 0);
}

export function SetupScreen({
  examination,
  activeExam,
  onResume,
  onDiscardActive,
}: {
  examination: Examination;
  activeExam: ActiveExam | null;
  onResume: () => void;
  onDiscardActive: () => void;
}) {
  const initial = useMemo(() => loadSettings(), []);
  const [conceptText, setConceptText] = useState('');
  const [referenceNotes, setReferenceNotes] = useState('');
  const [intensity, setIntensity] = useState<Intensity>(initial.intensity);
  const [inputMode, setInputMode] = useState<InputMode>(initial.inputMode);
  const [voiceURI, setVoiceURI] = useState<string | null>(initial.voiceURI);
  const [rate, setRate] = useState(initial.rate);
  const [muted, setMuted] = useState(initial.muted);
  const [showVoice, setShowVoice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const concepts = useMemo(() => parseConcepts(conceptText), [conceptText]);
  const oversize = concepts.filter((c) => c.length > LIMITS.maxConceptTitle);
  const { ttsSupported, voices, sttSupported } = examination;

  const canSpeak = inputMode !== 'text';
  const voiceUnavailable = canSpeak && !ttsSupported;

  function handleStart() {
    if (concepts.length === 0) {
      setError('Enter at least one concept to be examined on.');
      return;
    }
    if (concepts.length > LIMITS.maxConcepts) {
      setError(`Too many concepts — the limit is ${LIMITS.maxConcepts} per session.`);
      return;
    }
    if (oversize.length > 0) {
      setError(`A concept is longer than ${LIMITS.maxConceptTitle} characters: "${oversize[0].slice(0, 60)}…"`);
      return;
    }
    if (!hasUsableKey()) {
      setError(
        'No usable Gemini API key — add one in the "Gemini API keys" panel above before starting.',
      );
      return;
    }

    const next: Settings = { intensity, inputMode, voiceURI, rate, muted };
    saveSettings(next);
    setError(null);
    examination.actions.start(
      concepts.map((title) => ({ title })),
      {
        referenceNotes: referenceNotes.trim().slice(0, LIMITS.maxReferenceNotes),
        intensity,
        inputMode,
        muted,
        voiceURI,
        rate,
      },
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-5 pb-24 pt-8 sm:px-8">
      {activeExam ? (
        <Panel className="rise flex flex-col gap-4 border-signal-soft/70 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <Eyebrow className="text-signal">Unfinished examination</Eyebrow>
            <p className="mt-1.5 truncate text-sm text-bone-dim">
              {activeExam.concepts.map((c) => c.title).join(' · ') || 'Session in progress'}
            </p>
            <p className="mt-1 text-xs text-ash-dim">
              Saved locally on this device · {new Date(activeExam.savedAt).toLocaleString()}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button variant="primary" onClick={onResume}>
              Resume
            </Button>
            <Button variant="quiet" onClick={onDiscardActive}>
              Discard
            </Button>
          </div>
        </Panel>
      ) : null}

      <header className="rise">
        <Eyebrow>New examination</Eyebrow>
        <h1 className="mt-3 font-serif text-3xl leading-tight text-bone sm:text-4xl">
          What are we going to get right today?
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ash">
          List the concepts you need to master. FLETCHER will examine you on each one in turn,
          press on every gap, and only move on when you can actually explain it.
        </p>
      </header>

      <div className="grid gap-8 lg:grid-cols-[1.15fr_1fr]">
        <div className="flex flex-col gap-8">
          <Field
            label="Concepts"
            htmlFor="concepts"
            hint="One per line. Each becomes a separate oral examination in order."
            counter={`${concepts.length}/${LIMITS.maxConcepts}`}
          >
            <textarea
              id="concepts"
              value={conceptText}
              onChange={(e) => setConceptText(e.target.value)}
              rows={7}
              spellCheck={false}
              placeholder={'Photosynthesis\nThe Krebs cycle\nBig-O notation: amortised analysis'}
              className={`${inputClass} min-h-44 resize-y leading-relaxed`}
            />
          </Field>

          {concepts.length > 0 ? (
            <ul className="flex flex-wrap gap-2" aria-label="Parsed concepts">
              {concepts.map((concept, i) => (
                <li
                  key={`${concept}-${i}`}
                  className="max-w-full truncate border border-line bg-panel-2 px-3 py-1.5 font-mono text-xs text-bone-dim"
                >
                  <span className="mr-2 text-ash-dim">{String(i + 1).padStart(2, '0')}</span>
                  {concept}
                </li>
              ))}
            </ul>
          ) : null}

          <Field
            label="Reference material (optional)"
            htmlFor="reference"
            hint="Your notes, a textbook excerpt, or your own explanation. Used to calibrate the rubric — it is never quoted back at you verbatim."
            counter={`${referenceNotes.length}/${LIMITS.maxReferenceNotes}`}
          >
            <textarea
              id="reference"
              value={referenceNotes}
              onChange={(e) => setReferenceNotes(e.target.value)}
              rows={5}
              placeholder="Paste anything that should inform the questions…"
              className={`${inputClass} resize-y leading-relaxed`}
            />
          </Field>
        </div>

        <div className="flex flex-col gap-8">
          <KeyManager />

          <MemoryPanel />

          <div className="flex flex-col gap-3">
            <Eyebrow>Intensity</Eyebrow>
            <Segmented
              label="Examination intensity"
              value={intensity}
              options={INTENSITY_OPTIONS}
              onChange={setIntensity}
            />
            <p className="text-xs leading-relaxed text-ash-dim">
              Intensity changes how hard the questions are and how the examiner speaks. It never
              changes volume, and it never permits insults.
            </p>
          </div>

          <div className="flex flex-col gap-3">
            <Eyebrow>Response mode</Eyebrow>
            <Segmented
              label="Response mode"
              value={inputMode}
              options={MODE_OPTIONS}
              onChange={setInputMode}
            />
            {!sttSupported && canSpeak ? (
              <p className="text-xs leading-relaxed text-ember">
                This browser has no speech recognition, so answers will have to be typed. Typing
                works everywhere.
              </p>
            ) : null}
          </div>

          <Panel className="p-5">
            <div className="flex items-center justify-between gap-3">
              <Eyebrow>Voice</Eyebrow>
              <Button variant="quiet" onClick={() => setShowVoice((v) => !v)} aria-expanded={showVoice}>
                {showVoice ? 'Hide' : 'Configure'}
              </Button>
            </div>

            {voiceUnavailable ? (
              <p className="mt-3 text-xs leading-relaxed text-ember">
                Speech synthesis is not available in this browser. Questions will still appear on
                screen.
              </p>
            ) : null}

            {showVoice && !voiceUnavailable ? (
              <div className="mt-4 flex flex-col gap-5">
                <Field label="Voice" htmlFor="voice" hint={`Detected ${voices.length} system voice(s).`}>
                  <select
                    id="voice"
                    value={voiceURI ?? ''}
                    onChange={(e) => setVoiceURI(e.target.value || null)}
                    className={`${inputClass} min-h-11 py-2.5`}
                  >
                    <option value="">Default system voice</option>
                    {voices.map((voice) => (
                      <option key={voice.uri} value={voice.uri}>
                        {voice.name} — {voice.lang}
                      </option>
                    ))}
                  </select>
                </Field>

                <Field
                  label="Speech rate"
                  htmlFor="rate"
                  counter={`${rate.toFixed(2)}×`}
                  hint="Intensity nudges this slightly; the examiner never shouts."
                >
                  <input
                    id="rate"
                    type="range"
                    min={0.6}
                    max={1.6}
                    step={0.05}
                    value={rate}
                    onChange={(e) => setRate(Number(e.target.value))}
                    className="h-11 w-full accent-[var(--color-signal)]"
                  />
                </Field>

                <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-bone-dim">
                  <input
                    type="checkbox"
                    checked={muted}
                    onChange={(e) => setMuted(e.target.checked)}
                    className="size-4 accent-[var(--color-signal)]"
                  />
                  Start muted (questions shown on screen only)
                </label>
              </div>
            ) : null}
          </Panel>

          <div className="flex flex-col gap-3">
            <Button
              variant="primary"
              className="min-h-12 text-base"
              onClick={handleStart}
              disabled={concepts.length === 0}
            >
              Begin examination
            </Button>
            {error ? (
              <p role="alert" className="text-sm text-signal">
                {error}
              </p>
            ) : null}
            <p className="text-xs leading-relaxed text-ash-dim">
              Session history is stored only in this browser. It does not sync between devices and
              can be deleted at any time below.
            </p>
          </div>
        </div>
      </div>

      <SessionHistory />
      <p className="border-t border-line pt-6 font-mono text-[11px] leading-relaxed text-ash-dim">
        {intensity.toUpperCase()} · {inputMode.toUpperCase()} · stored locally on this device only
      </p>
    </div>
  );
}
