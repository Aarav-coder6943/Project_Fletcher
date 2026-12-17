import { useEffect, useState } from 'react';
import { DEFAULT_MODEL } from '@shared/limits';
import { verifyKey } from '@lib/examiner';
import {
  MAX_KEYS,
  addKey,
  keyStatus,
  loadKeys,
  loadModel,
  loadModelCatalog,
  removeKey,
  resetKeyStatuses,
  saveModel,
  saveModelCatalog,
  type StoredKey,
} from '@lib/keys';
import { clearModelCooldowns } from '@lib/ladder';
import { Button, Eyebrow, Field, Panel, inputClass } from './ui';

type Notice = { tone: 'ok' | 'error' | 'info'; text: string };

/** Module-level so render-time calls stay traceable as pure wrappers. */
function nowMs(): number {
  return Date.now();
}

const STATUS_COPY = {
  active: { label: 'Ready', className: 'text-signal' },
  cooling: { label: 'Cooling down', className: 'text-ash-dim' },
  rejected: { label: 'Rejected', className: 'text-ember' },
} as const;

/**
 * Add / inspect / remove the Gemini API keys this browser will use.
 * Keys never leave the device except in requests to Google's own API.
 */
export function KeyManager() {
  const [keys, setKeys] = useState<StoredKey[]>(() => loadKeys());
  const [draft, setDraft] = useState('');
  const [model, setModel] = useState(() => loadModel());
  const [catalog, setCatalog] = useState(() => loadModelCatalog());
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [now, setNow] = useState(() => nowMs());

  const hasCooling = keys.some((k) => keyStatus(k, now) === 'cooling');

  // Only ticks while something is actually cooling down.
  useEffect(() => {
    if (!hasCooling) return undefined;
    const timer = setInterval(() => setNow(nowMs()), 1000);
    return () => clearInterval(timer);
  }, [hasCooling]);

  const refresh = () => {
    setKeys(loadKeys());
    setNow(nowMs());
  };

  async function handleAdd() {
    setNotice(null);
    const result = addKey(draft);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setDraft('');
    setChecking(true);
    try {
      const verdict = await verifyKey(result.key.key);
      if (verdict.status === 'invalid') {
        removeKey(result.key.id);
        refresh();
        setNotice({ tone: 'error', text: 'Gemini rejected that key — it was not saved.' });
        return;
      }
      if (verdict.models.length > 0) {
        saveModelCatalog(verdict.models);
        setCatalog(loadModelCatalog());
      }
      refresh();
      if (verdict.status === 'valid') {
        setNotice({
          tone: 'ok',
          text:
            verdict.models.length > 0
              ? `Key verified — ${verdict.models.length} models available to it, offered under "Model".`
              : 'Key verified and saved.',
        });
      } else {
        setNotice({
          tone: 'info',
          text: 'Saved, but it could not be verified while offline. It will be tried on your next question.',
        });
      }
    } finally {
      setChecking(false);
    }
  }

  function handleRemove(id: string) {
    removeKey(id);
    refresh();
    setNotice({ tone: 'info', text: 'Key removed from this browser.' });
  }

  function handleResetStatuses() {
    resetKeyStatuses();
    // The button promises "cooldowns cleared" — the ladder rests models too,
    // and a reset that left them parked would quietly keep stepping rungs.
    clearModelCooldowns();
    refresh();
    setNotice({ tone: 'info', text: 'Cooldowns and rejected marks cleared.' });
  }

  function handleModelBlur() {
    if (saveModel(model)) {
      setNotice({ tone: 'ok', text: 'Model saved.' });
    } else {
      setModel(loadModel());
      setNotice({ tone: 'error', text: 'That model id is not valid — kept the previous one.' });
    }
  }

  const usable = keys.filter((k) => keyStatus(k, now) === 'active').length;

  return (
    <Panel className="p-5" aria-label="Gemini API keys">
      <div className="flex items-center justify-between gap-3">
        <Eyebrow>Gemini API keys</Eyebrow>
        <span className="font-mono text-[11px] text-ash-dim">
          {usable}/{keys.length || 0} ready
        </span>
      </div>

      {keys.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-ember">
          No keys yet. Add at least one Gemini API key — get one free at
          aistudio.google.com/apikey — otherwise examinations cannot run.
        </p>
      ) : null}

      <div className="mt-4 flex flex-col gap-3">
        <Field
          label="Add a key"
          htmlFor="gemini-key"
          hint="Multiple keys rotate automatically when one hits its quota."
        >
          <div className="flex gap-2">
            <input
              id="gemini-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && draft.trim() && !checking) void handleAdd();
              }}
              placeholder="AIza… or AQ.…"
              className={`${inputClass} min-h-11 font-mono`}
            />
            <Button
              variant="primary"
              onClick={() => void handleAdd()}
              disabled={checking || !draft.trim()}
            >
              {checking ? 'Checking…' : 'Add'}
            </Button>
          </div>
        </Field>

        {keys.length > 0 ? (
          <ul className="flex flex-col gap-2" aria-label="Saved Gemini API keys">
            {keys.map((entry) => {
              const status = keyStatus(entry, now);
              const copy = STATUS_COPY[status];
              const remaining =
                status === 'cooling' ? Math.max(1, Math.ceil((entry.coolUntil - now) / 1000)) : 0;
              return (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-3 border border-line bg-panel-2 px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs text-bone-dim">{entry.key.slice(0, 7)}…{entry.key.slice(-4)}</p>
                    <p className={`text-[11px] ${copy.className}`}>
                      {copy.label}
                      {status === 'cooling' ? ` — ready in ${remaining}s` : ''}
                    </p>
                  </div>
                  <Button
                    variant="danger"
                    className="min-h-9 shrink-0 px-3 text-xs"
                    onClick={() => handleRemove(entry.id)}
                    aria-label={`Remove key ${entry.key.slice(0, 7)}…${entry.key.slice(-4)}`}
                  >
                    Remove
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}

        {keys.some((k) => keyStatus(k, now) !== 'active') ? (
          <div>
            <Button variant="quiet" className="px-0" onClick={handleResetStatuses}>
              Reset cooldowns and rejected marks
            </Button>
          </div>
        ) : null}

        <Field
          label="Model"
          htmlFor="gemini-model"
          hint={
            catalog && catalog.models.length > 0
              ? `${catalog.models.length} models detected for your keys — pick any; free-tier models consume your free quota.`
              : `Defaults to ${DEFAULT_MODEL}. Add a key above to detect exactly which models your account can use.`
          }
        >
          <input
            id="gemini-model"
            type="text"
            list="fletcher-model-catalog"
            autoComplete="off"
            spellCheck={false}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            onBlur={handleModelBlur}
            className={`${inputClass} min-h-11 font-mono`}
          />
          <datalist id="fletcher-model-catalog">
            {catalog?.models.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          {catalog && catalog.models.length > 0 && !catalog.models.includes(model.trim()) ? (
            <p className="text-xs leading-relaxed text-ember">
              “{model.trim()}” was not among the models your keys can use — choose one from the
              suggestions (or re-verify a key to refresh the list).
            </p>
          ) : null}
        </Field>

        {notice ? (
          <p
            role="status"
            aria-live="polite"
            className={`text-xs leading-relaxed ${
              notice.tone === 'error' ? 'text-ember' : notice.tone === 'ok' ? 'text-signal' : 'text-ash-dim'
            }`}
          >
            {notice.text}
          </p>
        ) : null}

        <p className="text-[11px] leading-relaxed text-ash-dim">
          Keys are stored only in this browser (localStorage) and sent only to Google's API.
          Anyone with access to this browser profile can read them — do not configure keys on a
          shared or public machine. You can store up to {MAX_KEYS}.
        </p>
      </div>
    </Panel>
  );
}
