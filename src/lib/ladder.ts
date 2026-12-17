/**
 * The model ladder — which model answers a turn when the chosen one cannot.
 *
 * WHY THIS EXISTS (ported from Mark-LVI's `core/gemini.py`)
 *     Fletcher used to call exactly one model id. When that id went stale
 *     ("Model not found"), or its quota pool for this key ran dry (429), the
 *     examination dead-ended and the learner had to open the panel and pick a
 *     different model by hand. Mark-LVI's ladder exists for the same fault in
 *     the other direction: "one model a day means one daily limit, a ladder
 *     means the sum of them."
 *
 *     The ladder is the learner's chosen model FIRST — a user's choice is
 *     honoured — followed by models from their own verified catalogue (the
 *     list Google reported for their keys, so they are known-callable), and
 *     the default model as a last resort when the catalogue is empty.
 *
 * WHEN A RUNG IS RESTED, AND FOR HOW LONG
 *     Tiered exactly like Mark-LVI, because different failures come back on
 *     different schedules:
 *
 *       quota       429 / RESOURCE_    5 minutes (or Google's own
 *                   EXHAUSTED          Retry-After/RetryInfo when it is
 *                                      longer), scoped to the KEY that hit
 *                                      it — quota is per project per model,
 *                                      so another key may still answer on
 *                                      that rung.
 *       unavailable 5xx, "unavailable", 30 minutes, global. A504 measured
 *                   "deadline exceeded" fourteen seconds in Mark-LVI; the
 *                   tier exists so that wait is paid once, not in front of
 *                   every later turn. The ladder steps past the rung, and
 *                   when no rung is left Fletcher's bounded retry runs —
 *                   never a hidden walk through every model.
 *       gone        404, or a message   6 hours — "this key does not have
 *                   naming a missing    it, and won't in a minute". Global
 *                   model               when the id itself is absent (no
 *                                      key has it); scoped to the key when
 *                                      the refusal named THIS key
 *                                      ("not supported for API key") —
 *                                      another project may be allowed it.
 *
 * WHAT DELIBERATELY DOES NOT STEP THE LADDER
 *     Timeout and network failures keep Fletcher's existing behaviour: a
 *     bounded retry on the SAME rung, then an honest error. A turn has a
 *     60-second budget and the README promises "one clear, honest wait —
 *     never a hidden second one"; walking the ladder after a timeout would
 *     silently spend another full budget. A dropped connection is not the
 *     model's fault either — the next rung would reach the same wall.
 */
import { DEFAULT_MODEL } from '@shared/limits';

/** Quota tier: Mark-LVI's measured default when the provider names no wait. */
export const MODEL_QUOTA_MS = 5 * 60 * 1000;
/** Unavailable tier: long enough that a fourteen-second wait is paid once. */
export const MODEL_UNAVAILABLE_MS = 30 * 60 * 1000;
/** Gone tier: a missing model id is not coming back in five minutes. */
export const MODEL_GONE_MS = 6 * 60 * 60 * 1000;

/** Chosen model + fallbacks. Bounded so a failing turn cannot walk forever. */
export const MAX_LADDER_RUNGS = 4;

const STORAGE_KEY = 'fletcher.modelCooldown.v1';
const MAX_ENTRIES = 100;

interface CooldownEntry {
  model: string;
  /** Absent = applies to every key (a gone model id). */
  keyId?: string;
  /** Epoch ms until which this rung must not be used. */
  until: number;
}

function readEntries(): CooldownEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed
      .filter((entry): entry is CooldownEntry => {
        if (typeof entry !== 'object' || entry === null) return false;
        const record = entry as Record<string, unknown>;
        return (
          typeof record.model === 'string' &&
          record.model.length > 0 &&
          (record.keyId === undefined || typeof record.keyId === 'string') &&
          typeof record.until === 'number' &&
          record.until > now
        );
      })
      .slice(-MAX_ENTRIES);
  } catch {
    return [];
  }
}

function writeEntries(entries: CooldownEntry[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    // Storage unavailable — the ladder simply re-tries rungs it has cooled.
  }
}

/** Parks a rung until `until` (epoch ms), optionally only for one key. */
export function coolModel(model: string, until: number, keyId?: string): void {
  const entries = readEntries().filter(
    (entry) => !(entry.model === model && entry.keyId === keyId),
  );
  entries.push(keyId === undefined ? { model, until } : { model, keyId, until });
  writeEntries(entries);
}

/**
 * Is this rung resting — for everybody (gone), or for this key (quota)?
 * Expired entries clear themselves on read.
 */
export function isModelCooling(model: string, keyId?: string, now = Date.now()): boolean {
  return readEntries().some(
    (entry) =>
      entry.model === model &&
      (entry.keyId === undefined || entry.keyId === keyId) &&
      entry.until > now,
  );
}

/** Drops every model cooldown — used when the learner resets key statuses. */
export function clearModelCooldowns(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

/**
 * The models to try for one turn, in order: the learner's choice first, then
 * their own verified catalogue (flash-lite preferred — these turns are small
 * structured-JSON requests), then the default model as a safety net.
 * Deduplicated, capped at `MAX_LADDER_RUNGS`.
 */
export function buildLadder(chosen: string, catalogue: readonly string[]): string[] {
  const rungs: string[] = [];
  const push = (candidate: string): void => {
    const value = candidate.trim();
    if (value && !rungs.includes(value) && rungs.length < MAX_LADDER_RUNGS) rungs.push(value);
  };

  push(chosen);

  // Rank, don't re-sort away: Array.sort is stable, so the catalogue keeps its
  // own order inside each band. We cannot measure latency in a browser the way
  // Mark-LVI did, so "small and cheap first" is the stand-in for measurement.
  const rank = (model: string): number => {
    if (/flash-lite/i.test(model)) return 0;
    if (/flash/i.test(model)) return 1;
    return 2;
  };
  [...catalogue].sort((a, b) => rank(a) - rank(b)).forEach(push);

  push(DEFAULT_MODEL);
  return rungs;
}

/** `${keyId}::${model}` — quota fails per key AND per model, never one alone. */
function scope(keyId: string, model: string): string {
  return `${keyId}::${model}`;
}

/**
 * The next rung to try for this key, or null when every rung has already been
 * attempted with it during this turn.
 *
 * Pass 1 prefers a rung that is neither attempted nor resting for this key.
 * Pass 2 falls back to an unattempted rung that IS resting — Mark-LVI's rule
 * that "if every one is resting the ladder is used from the top anyway;
 * refusing to connect at all is never the better answer."
 */
export function pickRung(
  ladder: readonly string[],
  attempted: ReadonlySet<string>,
  keyId: string,
  now = Date.now(),
): string | null {
  for (const model of ladder) {
    if (!attempted.has(scope(keyId, model)) && !isModelCooling(model, keyId, now)) return model;
  }
  for (const model of ladder) {
    if (!attempted.has(scope(keyId, model))) return model;
  }
  return null;
}

/**
 * Is this failure the MODEL's fault rather than the key's or the service's?
 *
 * Google reports a missing model as 404 NOT_FOUND, or as a message that names
 * it ("Model not found", "Publisher Model 'models/x' is not supported for API
 * key"); all of those mean the id itself is wrong, retired, or not this key's
 * to call. A message that does NOT name a model (bad field, bad schema, a
 * genuinely dead credential) is somebody else's fault and must not walk the
 * ladder — retrying the same body elsewhere would only repeat it.
 *
 * The403 case is the one that used to hurt: a model refusal arrives with a
 * key-shaped status, and treating it as a dead credential would invalidate a
 * perfectly good key over the model the learner happened to pick — taking
 * every other rung down with it. Mark-LVI folds403/permission into "gone"
 * for the same reason.
 */
export function isModelGone(error: {
  kind: string;
  status: number;
  detail?: string;
}): boolean {
  if (error.status === 404) return true;
  const text = (error.detail ?? '').toLowerCase();
  // The message must NAME the model. "Permission denied" about anything else
  // is the key's business, not this rung's.
  if (!text.includes('model')) return false;
  if (!/not found|not supported|unsupported|not allowed|permission/.test(text)) return false;
  if (error.status === 401) return false; // a401 is a dead credential, full stop.
  return (
    error.kind === 'bad_request' ||
    error.kind === 'provider_error' ||
    error.kind === 'unauthorized'
  );
}

/**
 * Should the rest be for THIS key alone?
 *
 * A404 is a model id that does not exist — no key has it, so the rest is
 * global. A refusal that named the key ("not supported for API key",
 * "permission") is a project's allow-list: another key, another project,
 * may still be allowed to call it, so only the key that saw it rests.
 */
export function goneIsKeyScoped(error: { status: number; detail?: string }): boolean {
  if (error.status === 404) return false;
  return /for\s+api\s+key|permission/.test((error.detail ?? '').toLowerCase());
}
