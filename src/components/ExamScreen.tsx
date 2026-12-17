import { useEffect, useMemo, useRef, useState } from 'react';
import { LIMITS } from '@shared/limits';
import type { Criterion } from '@shared/types';
import type { Examination } from '@hooks/useExamination';
import { Button, Eyebrow, IconButton, Panel, inputClass } from './ui';
import { Waveform } from './Waveform';

const STATUS_TONE: Record<string, string> = {
  demonstrated: 'border-moss/40 text-moss',
  partial: 'border-ember/40 text-ember',
  failed: 'border-signal/40 text-signal',
  pending: 'border-line text-ash-dim',
};

function CriterionChip({ criterion }: { criterion: Criterion }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 border px-2 py-1 font-mono text-[10px] uppercase tracking-wider ${STATUS_TONE[criterion.status] ?? STATUS_TONE.pending}`}
      title={`${criterion.dimension} · ${criterion.weight}`}
    >
      <span aria-hidden="true">
        {criterion.status === 'demonstrated'
          ? '✓'
          : criterion.status === 'partial'
            ? '~'
            : criterion.status === 'failed'
              ? '✕'
              : '·'}
      </span>
      {criterion.label}
    </span>
  );
}

function conceptTone(status: string): string {
  if (status === 'mastered') return 'text-moss';
  if (status === 'skipped') return 'text-ember';
  if (status === 'active') return 'text-bone';
  return 'text-ash-dim';
}

export function ExamScreen({
  examination,
  onExit,
}: {
  examination: Examination;
  onExit: () => void;
}) {
  const { state, status, actions, sttSupported, sttNotice, hintBudget, ttsSupported } = examination;
  const concept = state.concepts[state.currentIndex];
  const questionRef = useRef<HTMLHeadingElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [useText, setUseText] = useState(() => !sttSupported || state.inputMode === 'text');
  const [confirmExit, setConfirmExit] = useState(false);
  const [hintConfirm, setHintConfirm] = useState(false);

  const busy = state.stage === 'loading';
  const listening = state.stage === 'listening';
  const speaking = state.stage === 'speaking';
  const paused = state.stage === 'paused';
  const failed = state.stage === 'error';
  const canAnswer = state.stage === 'input' || listening;
  const hintsLeft = Math.max(0, hintBudget - state.hintsUsed);

  const criteria = useMemo(
    () => (state.lastResponse?.criteria?.length ? state.lastResponse.criteria : (concept?.criteria ?? [])),
    [state.lastResponse, concept],
  );

  const diagnosis = state.diagnosis;
  const hasDiagnosis =
    Boolean(diagnosis) &&
    ((diagnosis?.correct.length ?? 0) +
      (diagnosis?.incorrect.length ?? 0) +
      (diagnosis?.missing.length ?? 0) >
      0);

  /* Move focus to the new question so screen-reader users hear the change. */
  useEffect(() => {
    if (!state.currentQuestion) return;
    if (state.stage !== 'input' && state.stage !== 'speaking') return;
    questionRef.current?.focus();
  }, [state.currentQuestion, state.stage]);

  useEffect(() => {
    if (!useText) return;
    if (state.stage !== 'input') return;
    textareaRef.current?.focus();
  }, [useText, state.stage]);

  const masteredCount = state.concepts.filter((c) => c.status === 'mastered').length;
  const answeredTurns = state.concepts.reduce((total, c) => total + c.turns.length, 0);

  function handleMic() {
    if (listening) {
      actions.setDraft(state.transcript || state.draft);
      actions.toggleMic();
      setUseText(true);
      return;
    }
    actions.toggleMic();
  }

  function handleSend() {
    const answer = state.draft.trim() || state.transcript.trim();
    if (!answer) return;
    actions.submit(answer);
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 pb-28 pt-5 sm:px-8 sm:pt-8">
      {/* ------------------------------- header ------------------------------- */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Eyebrow>
            Concept {state.currentIndex + 1} of {state.concepts.length} ·{' '}
            {state.intensity.toUpperCase()}
          </Eyebrow>
          <h1 className="mt-2 truncate font-serif text-2xl leading-tight text-bone sm:text-3xl">
            {concept?.title ?? 'Examination'}
          </h1>
          <p className="mt-1 font-mono text-[11px] text-ash-dim">
            {masteredCount} mastered · {answeredTurns} answer(s) recorded · this device only
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <IconButton label={state.muted ? 'Unmute voice' : 'Mute voice'} onClick={() => actions.setMuted(!state.muted)} active={state.muted}>
            {state.muted ? '🔇' : '🔊'}
          </IconButton>
          <IconButton label="Repeat the question" onClick={actions.repeat} disabled={!state.currentQuestion}>
            ↻
          </IconButton>
          {paused ? (
            <Button variant="primary" onClick={actions.resume}>
              Resume
            </Button>
          ) : (
            <Button variant="ghost" onClick={actions.pause}>
              Pause
            </Button>
          )}
          {speaking && !state.muted ? (
            <Button variant="quiet" onClick={actions.interruptSpeech}>
              Interrupt — answer now
            </Button>
          ) : null}
          <Button variant="quiet" onClick={actions.endExam} disabled={busy}>
            End now
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              if (confirmExit) onExit();
              else setConfirmExit(true);
            }}
            onBlur={() => setConfirmExit(false)}
          >
            {confirmExit ? 'Confirm — leave' : 'Leave'}
          </Button>
        </div>
      </header>

      {/* ----------------------------- concept rail --------------------------- */}
      <ol className="flex flex-wrap gap-2" aria-label="Concepts in this examination">
        {state.concepts.map((c, i) => (
          <li
            key={c.id}
            className={`border px-2.5 py-1 font-mono text-[11px] ${
              i === state.currentIndex
                ? 'border-signal/60 bg-signal-deep/40 text-bone'
                : `border-line ${conceptTone(c.status)}`
            }`}
          >
            <span aria-hidden="true" className="mr-1.5">
              {c.status === 'mastered' ? '✓' : c.status === 'skipped' ? '→' : '·'}
            </span>
            {c.title}
            <span className="sr-only"> — {c.status}</span>
          </li>
        ))}
      </ol>

      {/* ------------------------------- question ----------------------------- */}
      <Panel className="rise relative overflow-hidden p-5 sm:p-7">
        <div className="flex items-center justify-between gap-3">
          <Eyebrow>
            {speaking
              ? 'Fletcher is speaking'
              : listening
                ? 'Listening — speak now'
                : busy
                  ? 'Fletcher is thinking'
                  : failed
                    ? 'Interrupted'
                    : 'Question'}
          </Eyebrow>
          <Waveform active={speaking || listening} tone={listening ? 'ash' : 'signal'} height={20} />
        </div>

        <h2
          ref={questionRef}
          tabIndex={-1}
          className="mt-4 font-serif text-xl leading-snug text-bone outline-none sm:text-2xl"
        >
          {state.currentQuestion || (busy ? '…' : 'The examination will continue when you resume.')}
        </h2>

        {hasDiagnosis && diagnosis ? (
          <div className="mt-5 grid gap-3 border-t border-line pt-4 sm:grid-cols-3">
            {diagnosis.correct.length > 0 ? (
              <div>
                <Eyebrow className="text-moss">Held up</Eyebrow>
                <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-bone-dim">
                  {diagnosis.correct.slice(0, 3).map((item) => (
                    <li key={item}>✓ {item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {diagnosis.incorrect.length > 0 ? (
              <div>
                <Eyebrow className="text-signal">Wrong</Eyebrow>
                <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-bone-dim">
                  {diagnosis.incorrect.slice(0, 3).map((item) => (
                    <li key={item}>✕ {item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {diagnosis.missing.length > 0 ? (
              <div>
                <Eyebrow className="text-ember">Missing</Eyebrow>
                <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-bone-dim">
                  {diagnosis.missing.slice(0, 3).map((item) => (
                    <li key={item}>→ {item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        {criteria.length > 0 ? (
          <div className="mt-5 border-t border-line pt-4">
            <Eyebrow>Rubric</Eyebrow>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {criteria.map((criterion) => (
                <CriterionChip key={criterion.id} criterion={criterion} />
              ))}
            </div>
          </div>
        ) : null}
      </Panel>

      {/* -------------------------------- status ------------------------------ */}
      <div
        className="flex flex-wrap items-center justify-between gap-3"
        role="status"
        aria-live="polite"
      >
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-ash-dim">
          {busy
            ? state.pending === 'summary'
              ? 'Composing your report'
              : state.pending === 'hint'
                ? 'Preparing a hint'
                : 'Fletcher is thinking'
            : status}
        </p>
        {state.errorCode === 'rate_limited' && failed ? (
          <p className="text-xs text-ember">Rate limited — wait a few seconds before retrying.</p>
        ) : null}
      </div>

      {sttNotice && !failed ? (
        <p role="alert" className="border border-ember/40 bg-ember/5 px-3 py-2 text-xs text-ember">
          {sttNotice}
        </p>
      ) : null}

      {/* -------------------------------- answer ------------------------------ */}
      {failed ? (
        <Panel className="border-signal-soft/60 p-5" role="alert">
          <Eyebrow className="text-signal">The examination stopped</Eyebrow>
          <p className="mt-2 text-sm leading-relaxed text-bone-dim">
            {state.error ?? 'Something went wrong.'}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="primary" onClick={actions.retry}>
              Try again
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setUseText(true);
                actions.resume();
              }}
            >
              Type instead
            </Button>
            <Button variant="quiet" onClick={actions.pause}>
              Pause
            </Button>
          </div>
        </Panel>
      ) : null}

      {!failed && (state.stage === 'input' || listening || speaking || busy) ? (
        <div className="flex flex-col gap-4">
          {listening ? (
            <div className="border border-line bg-panel/60 p-4">
              <Eyebrow>Live transcript</Eyebrow>
              <p className="mt-2 min-h-12 text-sm leading-relaxed text-bone">
                {state.transcript || <span className="text-ash-dim">Listening… say your answer.</span>}
              </p>
            </div>
          ) : null}

          {useText ? (
            <div className="flex flex-col gap-2">
              <label htmlFor="answer" className="text-sm font-medium text-bone-dim">
                Your answer
              </label>
              <textarea
                id="answer"
                ref={textareaRef}
                value={state.draft}
                onChange={(e) => actions.setDraft(e.target.value.slice(0, LIMITS.maxAnswerChars))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                rows={4}
                disabled={!canAnswer || busy}
                placeholder="Type your answer, then press Enter…"
                className={`${inputClass} min-h-28 resize-y leading-relaxed`}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {sttSupported && state.inputMode !== 'text' ? (
              <Button
                variant={listening ? 'danger' : 'primary'}
                className="min-h-12 px-6"
                onClick={handleMic}
                disabled={busy || paused || speaking}
                aria-pressed={listening}
              >
                {listening ? 'Stop listening' : speaking ? 'Speaking…' : 'Answer by voice'}
              </Button>
            ) : null}

            {useText ? (
              <Button
                variant="primary"
                className="min-h-12 px-6"
                onClick={handleSend}
                disabled={busy || (!state.draft.trim() && !state.transcript.trim())}
              >
                Send answer
              </Button>
            ) : null}

            {sttSupported && state.inputMode !== 'text' && useText ? (
              <Button variant="quiet" onClick={() => setUseText(false)} disabled={busy}>
                Use the microphone
              </Button>
            ) : !useText && sttSupported ? (
              <Button variant="quiet" onClick={() => setUseText(true)} disabled={busy}>
                Type instead
              </Button>
            ) : null}

            <Button
              variant="ghost"
              onClick={() => {
                if (hintConfirm) {
                  actions.requestHint();
                  setHintConfirm(false);
                } else {
                  setHintConfirm(true);
                }
              }}
              onBlur={() => setHintConfirm(false)}
              disabled={busy || hintsLeft === 0}
            >
              {hintConfirm
                ? 'Confirm — give me a hint'
                : hintsLeft > 0
                  ? `Hint (${hintsLeft} left)`
                  : 'No hints left'}
            </Button>

            <Button variant="ghost" onClick={actions.repeat} disabled={busy || speaking || !state.currentQuestion}>
              Repeat
            </Button>

            <Button variant="quiet" onClick={actions.skipConcept} disabled={busy}>
              Skip concept
            </Button>
          </div>

          {!ttsSupported && !state.muted ? (
            <p className="text-xs text-ash-dim">
              Speech synthesis is unavailable here — questions are shown on screen only.
            </p>
          ) : null}
        </div>
      ) : null}

      {/* -------------------------------- paused ------------------------------ */}
      {paused ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-void/85 px-5 backdrop-blur-sm">
          <Panel className="rise w-full max-w-md p-6" role="dialog" aria-modal="true" aria-label="Examination paused">
            <Eyebrow>Paused</Eyebrow>
            <p className="mt-3 font-serif text-2xl text-bone">The examination is paused.</p>
            <p className="mt-2 text-sm leading-relaxed text-ash">
              Nothing is being recorded, spoken, or sent while paused. Resume whenever you are
              ready — or end the session and keep what you have done so far.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="primary" className="min-h-12" onClick={actions.resume} autoFocus>
                Resume
              </Button>
              <Button variant="ghost" onClick={actions.endExam}>
                End examination
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  if (confirmExit) onExit();
                  else setConfirmExit(true);
                }}
              >
                {confirmExit ? 'Confirm — leave' : 'Leave'}
              </Button>
            </div>
          </Panel>
        </div>
      ) : null}

      {/* ------------------------------- footer bar --------------------------- */}
      <p className="border-t border-line pt-5 font-mono text-[11px] leading-relaxed text-ash-dim">
        {state.inputMode.toUpperCase()} · answers and session history stay on this device · you can
        pause or leave at any time
      </p>
    </div>
  );
}
