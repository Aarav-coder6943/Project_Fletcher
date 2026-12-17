import { useState } from 'react';
import type { Examination } from '@hooks/useExamination';
import { deleteSession, type StoredSession } from '@lib/storage';
import { Button, Eyebrow, Panel } from './ui';

function statusLabel(status: string): { text: string; tone: string } {
  if (status === 'mastered') return { text: 'Mastered', tone: 'text-moss' };
  if (status === 'skipped') return { text: 'Skipped', tone: 'text-ember' };
  if (status === 'active') return { text: 'Stopped here', tone: 'text-signal' };
  return { text: 'Not reached', tone: 'text-ash-dim' };
}

export function SummaryScreen({
  examination,
  session,
  onDone,
}: {
  examination: Examination;
  session: StoredSession | null;
  onDone: () => void;
}) {
  const { state } = examination;
  const summary = state.summary;
  const [showTranscript, setShowTranscript] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleted, setDeleted] = useState(false);

  const totalQuestions = state.concepts.reduce((total, c) => total + c.questionCount, 0);
  const mastered = state.concepts.filter((c) => c.status === 'mastered').length;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-5 pb-24 pt-8 sm:px-8">
      <header className="rise">
        <Eyebrow>Examination complete</Eyebrow>
        <h1 className="mt-3 font-serif text-3xl leading-tight text-bone sm:text-4xl">
          {summary?.headline ?? 'Your report is ready.'}
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ash">
          {summary?.narrative ??
            'The examiner could not compose a written narrative for this session, but your answers and rubric were recorded locally.'}
        </p>
        <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.18em] text-ash-dim">
          {state.intensity.toUpperCase()} · {mastered}/{state.concepts.length} concept(s) mastered ·{' '}
          {totalQuestions} question(s)
        </p>
      </header>

      {summary && (summary.strengths.length > 0 || summary.remainingGaps.length > 0) ? (
        <div className="grid gap-5 sm:grid-cols-2">
          <Panel className="p-5">
            <Eyebrow className="text-moss">What held up</Eyebrow>
            <ul className="mt-3 space-y-2 text-sm leading-relaxed text-bone-dim">
              {summary.strengths.length > 0 ? (
                summary.strengths.map((item) => <li key={item}>✓ {item}</li>)
              ) : (
                <li className="text-ash-dim">Nothing was recorded as secure.</li>
              )}
            </ul>
          </Panel>
          <Panel className="p-5">
            <Eyebrow className="text-ember">Still open</Eyebrow>
            <ul className="mt-3 space-y-2 text-sm leading-relaxed text-bone-dim">
              {summary.remainingGaps.length > 0 ? (
                summary.remainingGaps.map((item) => <li key={item}>→ {item}</li>)
              ) : (
                <li className="text-ash-dim">No remaining gaps were recorded.</li>
              )}
            </ul>
          </Panel>
        </div>
      ) : null}

      {summary && summary.nextSteps.length > 0 ? (
        <Panel className="p-5">
          <Eyebrow>Next steps</Eyebrow>
          <ol className="mt-3 space-y-2 text-sm leading-relaxed text-bone-dim">
            {summary.nextSteps.map((item, i) => (
              <li key={item}>
                <span className="mr-2 font-mono text-[11px] text-ash-dim">
                  {String(i + 1).padStart(2, '0')}
                </span>
                {item}
              </li>
            ))}
          </ol>
        </Panel>
      ) : null}

      <section aria-label="Concept report">
        <Eyebrow>Concept by concept</Eyebrow>
        <ul className="mt-3 flex flex-col gap-3">
          {state.concepts.map((concept) => {
            const label = statusLabel(concept.status);
            return (
              <li key={concept.id}>
                <Panel className="p-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="font-serif text-lg text-bone">{concept.title}</h2>
                    <span className={`font-mono text-[11px] uppercase tracking-wider ${label.tone}`}>
                      {label.text}
                    </span>
                  </div>

                  <p className="mt-1 font-mono text-[11px] text-ash-dim">
                    {concept.questionCount} question(s) asked
                  </p>

                  {concept.masteryStatement ? (
                    <p className="mt-3 text-sm leading-relaxed text-bone-dim">
                      {concept.masteryStatement}
                    </p>
                  ) : null}

                  {concept.limitations.length > 0 ? (
                    <div className="mt-3">
                      <Eyebrow className="text-ember">Limitations</Eyebrow>
                      <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-bone-dim">
                        {concept.limitations.map((item) => (
                          <li key={item}>→ {item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {concept.misconceptions.length > 0 ? (
                    <div className="mt-3">
                      <Eyebrow className="text-signal">Misconceptions caught</Eyebrow>
                      <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-bone-dim">
                        {concept.misconceptions.map((item) => (
                          <li key={item}>✕ {item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </Panel>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-label="Transcript">
        <Button variant="ghost" onClick={() => setShowTranscript((value) => !value)} aria-expanded={showTranscript}>
          {showTranscript ? 'Hide transcript' : 'Show transcript'}
        </Button>
        {showTranscript ? (
          <div className="mt-4 flex flex-col gap-4">
            {state.concepts.map((concept) =>
              concept.turns.length === 0 ? null : (
                <Panel key={concept.id} className="p-5">
                  <Eyebrow>{concept.title}</Eyebrow>
                  <ol className="mt-3 flex flex-col gap-4">
                    {concept.turns.map((turn, i) => (
                      <li key={`${concept.id}-${i}`}>
                        <p className="text-sm leading-relaxed text-bone">{turn.q}</p>
                        <p className="mt-1.5 border-l-2 border-line pl-3 text-sm leading-relaxed text-ash">
                          {turn.a || <span className="text-ash-dim">— no answer recorded —</span>}
                        </p>
                      </li>
                    ))}
                  </ol>
                </Panel>
              ),
            )}
            {state.concepts.every((concept) => concept.turns.length === 0) ? (
              <p className="text-sm text-ash-dim">No answers were recorded in this session.</p>
            ) : null}
          </div>
        ) : null}
      </section>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-6">
        <Button variant="primary" className="min-h-12 px-6" onClick={onDone}>
          Start another examination
        </Button>
        {session && !deleted ? (
          <Button
            variant="danger"
            onClick={() => {
              if (confirmDelete) {
                deleteSession(session.id);
                setDeleted(true);
                setConfirmDelete(false);
                return;
              }
              setConfirmDelete(true);
            }}
            onBlur={() => setConfirmDelete(false)}
          >
            {confirmDelete ? 'Confirm delete' : 'Delete this record'}
          </Button>
        ) : null}
        {deleted ? (
          <p role="status" className="text-xs text-moss">
            Deleted from this device.
          </p>
        ) : null}
      </div>

      <p className="font-mono text-[11px] leading-relaxed text-ash-dim">
        {session && !deleted
          ? `Saved in this browser on this device only${session.completed ? '' : ' (partial session)'} — it does not sync to any other device.`
          : 'Nothing from this session is stored.'}
      </p>
    </div>
  );
}
