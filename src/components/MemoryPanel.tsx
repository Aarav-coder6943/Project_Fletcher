import { useEffect, useState } from 'react';
import { MEMORY_CATEGORIES, type LearnerMemory, type MemoryCategory } from '@shared/memory';
import {
  forgetAllMemory,
  forgetMemory,
  loadMemory,
  subscribeMemory,
} from '@lib/memory';
import { Button, Eyebrow, Panel } from './ui';

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  profile: 'About you',
  preferences: 'How you like to study',
  subjects: 'Subject history',
  goals: 'Goals and exams',
  misconceptions: 'Misconceptions caught before',
  notes: 'Other notes',
};

/**
 * What Fletcher remembers about you, on this device. The examiner reads this
 * every turn and saves quietly as facts surface (dates, subjects, confirmed
 * misconceptions) — but everything here is visible and deletable, so nothing
 * is remembered behind your back.
 */
export function MemoryPanel() {
  const [memory, setMemory] = useState<LearnerMemory>(() => loadMemory());
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(
    () => subscribeMemory((next) => setMemory(next)),
    [],
  );

  const entries = MEMORY_CATEGORIES.flatMap((category) =>
    Object.entries(memory[category]).map(([key, entry]) => ({ category, key, value: entry.value })),
  );

  const key = (category: string, k: string) => `${category}/${k}`;

  return (
    <Panel className="p-5" aria-label="What Fletcher remembers">
      <div className="flex items-center justify-between gap-3">
        <Eyebrow>What Fletcher remembers</Eyebrow>
        <span className="font-mono text-[11px] text-ash-dim">{entries.length} fact(s)</span>
      </div>

      <p className="mt-3 text-xs leading-relaxed text-ash-dim">
        Fletcher saves durable facts quietly as they surface — your name, an exam date, what
        you are studying, a misconception it caught — and reads them back next time. Everything
        is listed here and nothing is hidden.
      </p>

      {entries.length === 0 ? (
        <p className="mt-4 text-xs text-ash-dim">
          Nothing yet. Facts appear here after your first examinations.
        </p>
      ) : (
        <>
          <ul className="mt-4 flex flex-col gap-2" aria-label="Remembered facts">
            {entries.map((entry) => {
              const k = key(entry.category, entry.key);
              return (
                <li
                  key={k}
                  className="flex items-start justify-between gap-3 border border-line bg-panel-2 px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[11px] uppercase tracking-wider text-ash-dim">
                      {CATEGORY_LABELS[entry.category]}
                    </p>
                    <p className="mt-0.5 break-words text-xs leading-relaxed text-bone-dim">
                      <span className="text-bone">{entry.key.replace(/_/g, ' ')}</span> —{' '}
                      {entry.value}
                    </p>
                  </div>
                  <Button
                    variant="danger"
                    className="min-h-9 shrink-0 px-3 text-xs"
                    onClick={() => {
                      if (confirmingKey === k) {
                        forgetMemory(entry.category, entry.key);
                        setConfirmingKey(null);
                        return;
                      }
                      setConfirmingKey(k);
                    }}
                    onBlur={() => {
                      if (confirmingKey === k) setConfirmingKey(null);
                    }}
                    aria-label={`Forget: ${entry.key.replace(/_/g, ' ')}`}
                  >
                    {confirmingKey === k ? 'Confirm' : 'Forget'}
                  </Button>
                </li>
              );
            })}
          </ul>

          <div className="mt-4">
            <Button
              variant="quiet"
              className="px-0"
              onClick={() => {
                if (confirmClear) {
                  forgetAllMemory();
                  setConfirmClear(false);
                  return;
                }
                setConfirmClear(true);
              }}
              onBlur={() => setConfirmClear(false)}
            >
              {confirmClear ? 'Confirm — forget everything' : 'Forget everything'}
            </Button>
          </div>
        </>
      )}

      <p className="mt-4 text-[11px] leading-relaxed text-ash-dim">
        Stored only in this browser (localStorage) and sent only in examination prompts to
        Google's API. Deleted facts are unrecoverable — no sync, no backup.
      </p>
    </Panel>
  );
}
