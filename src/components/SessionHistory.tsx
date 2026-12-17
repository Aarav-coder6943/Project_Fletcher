import { useState } from 'react';
import { clearSessions, deleteSession, listSessions, type StoredSession } from '@lib/storage';
import { Button, Eyebrow, Panel } from './ui';

function statusTone(status: StoredSession['concepts'][number]['status']) {
  if (status === 'mastered') return 'text-moss';
  if (status === 'skipped') return 'text-ember';
  return 'text-ash-dim';
}

export function SessionHistory() {
  const [sessions, setSessions] = useState<StoredSession[]>(() => listSessions());
  const [confirming, setConfirming] = useState<string | null>(null);

  if (sessions.length === 0) return null;

  const mastered = sessions.reduce(
    (total, session) => total + session.concepts.filter((c) => c.status === 'mastered').length,
    0,
  );

  return (
    <Panel className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Eyebrow>Session history</Eyebrow>
          <p className="mt-1.5 text-xs leading-relaxed text-ash-dim">
            {sessions.length} session(s) · {mastered} concept(s) marked mastered · stored only in
            this browser on this device.
          </p>
        </div>
        <Button
          variant="danger"
          onClick={() => {
            if (confirming === 'all') {
              clearSessions();
              setSessions([]);
              setConfirming(null);
              return;
            }
            setConfirming('all');
          }}
        >
          {confirming === 'all' ? 'Confirm delete all' : 'Delete all'}
        </Button>
      </div>

      <ul className="mt-5 flex flex-col divide-y divide-[var(--color-line)]">
        {sessions.map((session) => (
          <li key={session.id} className="flex flex-wrap items-start gap-3 py-3.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm text-bone-dim">
                {session.intensity.toUpperCase()} ·{' '}
                {new Date(session.createdAt).toLocaleString()}
                {session.completed ? '' : ' · in progress'}
              </p>
              <p className="mt-1 text-xs text-ash-dim">
                {session.concepts.map((c) => (
                  <span key={c.id} className={`${statusTone(c.status)} mr-3`}>
                    {c.status === 'mastered' ? '✓' : c.status === 'skipped' ? '→' : '·'} {c.title}
                  </span>
                ))}
              </p>
              <p className="mt-1 font-mono text-[11px] text-ash-dim">
                {session.totalQuestions} question(s) · {Object.values(session.turns).flat().length}{' '}
                recorded answer(s)
              </p>
            </div>
            <Button
              variant="quiet"
              onClick={() => {
                if (confirming === session.id) {
                  setSessions(deleteSession(session.id));
                  setConfirming(null);
                  return;
                }
                setConfirming(session.id);
              }}
            >
              {confirming === session.id ? 'Confirm' : 'Delete'}
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
