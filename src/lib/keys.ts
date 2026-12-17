/**
 * Local Gemini API key store with automatic rotation state.
 *
 * Keys are entered by the learner in the browser and stay on this device
 * (localStorage). They are sent only to Google's Generative Language API —
 * never to any server of ours, never logged, never bundled into the build.
 *
 * Rotation model:
 *  - `pickKey` always returns the least-recently-used key that is usable
 *    (not rejected, not cooling down), so quota is spread across keys.
 *  - A 429/quota answer cools that key (`coolUntil`) and the caller
 *    immediately rotates to the next one.
 *  - A 401/403 answer marks the key rejected; it is skipped until the
 *    learner re-enables it from the setup screen.
 */
import { DEFAULT_MODEL } from '@shared/limits';

export interface StoredKey {
  id: string;
  /** The raw API key. Visible only to this browser profile. */
  key: string;
  addedAt: number;
  /** Used for least-recently-used rotation. */
  lastUsedAt: number;
  /** Epoch ms until which this key must not be used (quota cooldown). 0 = ready. */
  coolUntil: number;
  /** True once Gemini rejected the credential itself (401/403). */
  invalid: boolean;
}

export type KeyStatus = 'active' | 'cooling' | 'rejected';

export const MAX_KEYS = 10;

/** Fallback cooldown when Gemini does not tell us how long to wait. */
export const DEFAULT_COOL_DOWN_MS = 60_000;

const KEYS_STORAGE_KEY = 'fletcher.keys.v1';

/**
 * Structural check only — the authoritative check is `checkApiKey`, which
 * verifies the key against Google's endpoint before saving it.
 * Accepts both key generations: classic `AIza…` and newer `AQ.…` keys.
 */
const KEY_PATTERNS = [/^AIza[A-Za-z0-9_-]{30,}$/, /^AQ\.[A-Za-z0-9._-]{15,}$/];

export function looksLikeGeminiKey(raw: string): boolean {
  return KEY_PATTERNS.some((pattern) => pattern.test(raw));
}

/** `AIzaSyA…wxyz` — enough to tell keys apart, not enough to use them. */
export function maskKey(key: string): string {
  if (key.length <= 12) return `${key.slice(0, 2)}…${key.slice(-2)}`;
  return `${key.slice(0, 7)}…${key.slice(-4)}`;
}

function makeId(): string {
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isStoredKey(value: unknown): value is StoredKey {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.key === 'string' &&
    v.key.length > 0 &&
    typeof v.addedAt === 'number' &&
    typeof v.lastUsedAt === 'number' &&
    typeof v.coolUntil === 'number' &&
    typeof v.invalid === 'boolean'
  );
}

function store(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const probe = '__fletcher_key_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

/** Reads stored keys, tolerating corrupted or hand-edited storage. */
export function loadKeys(): StoredKey[] {
  const s = store();
  if (!s) return [];
  try {
    const raw = s.getItem(KEYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredKey).slice(0, MAX_KEYS);
  } catch {
    return [];
  }
}

function saveKeys(keys: StoredKey[]): void {
  const s = store();
  if (!s) return;
  try {
    s.setItem(KEYS_STORAGE_KEY, JSON.stringify(keys.slice(0, MAX_KEYS)));
  } catch {
    // Storage full or unavailable — the in-memory caller still has its copy.
  }
}

export type AddKeyResult = { ok: true; key: StoredKey } | { ok: false; error: string };

/** Validates and stores a new key. Rejects empty, malformed and duplicate keys. */
export function addKey(raw: string): AddKeyResult {
  const key = raw.trim();
  if (!key) return { ok: false, error: 'Enter a Gemini API key.' };
  if (!looksLikeGeminiKey(key)) {
    return {
      ok: false,
      error: 'That does not look like a Gemini API key — they start with "AIza" or "AQ.".',
    };
  }
  const keys = loadKeys();
  if (keys.some((k) => k.key === key)) {
    return { ok: false, error: 'That key is already in the list.' };
  }
  if (keys.length >= MAX_KEYS) {
    return { ok: false, error: `You can store at most ${MAX_KEYS} keys.` };
  }
  const now = Date.now();
  const stored: StoredKey = { id: makeId(), key, addedAt: now, lastUsedAt: 0, coolUntil: 0, invalid: false };
  saveKeys([...keys, stored]);
  return { ok: true, key: stored };
}

export function removeKey(id: string): void {
  saveKeys(loadKeys().filter((k) => k.id !== id));
}

/** Records that a key was just used, so rotation spreads load evenly. */
export function markKeyUsed(id: string, now = Date.now()): void {
  saveKeys(loadKeys().map((k) => (k.id === id ? { ...k, lastUsedAt: now } : k)));
}

/** Sends a key into quota cooldown until `until` (epoch ms). */
export function coolKey(id: string, until: number): void {
  saveKeys(loadKeys().map((k) => (k.id === id ? { ...k, coolUntil: Math.max(k.coolUntil, until) } : k)));
}

/** Marks a key as rejected by Gemini (bad credential). It stops being used. */
export function invalidateKey(id: string): void {
  saveKeys(loadKeys().map((k) => (k.id === id ? { ...k, invalid: true } : k)));
}

/** Clears cooldowns and rejected marks — lets the learner re-try every key. */
export function resetKeyStatuses(): void {
  saveKeys(loadKeys().map((k) => ({ ...k, coolUntil: 0, invalid: false })));
}

export function keyStatus(key: StoredKey, now = Date.now()): KeyStatus {
  if (key.invalid) return 'rejected';
  if (key.coolUntil > now) return 'cooling';
  return 'active';
}

/** Usable keys in least-recently-used order. */
export function usableKeys(now = Date.now()): StoredKey[] {
  return loadKeys()
    .filter((k) => keyStatus(k, now) === 'active')
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.addedAt - b.addedAt);
}

/** The key to use for the next request, or null when every key is unusable. */
export function pickKey(now = Date.now()): StoredKey | null {
  return usableKeys(now)[0] ?? null;
}

export function hasUsableKey(now = Date.now()): boolean {
  return pickKey(now) !== null;
}

/** Milliseconds until the soonest cooling key becomes usable again. */
export function soonestRetryMs(now = Date.now()): number {
  const cooling = loadKeys().filter((k) => !k.invalid && k.coolUntil > now);
  if (cooling.length === 0) return DEFAULT_COOL_DOWN_MS;
  return Math.max(1000, Math.min(...cooling.map((k) => k.coolUntil)) - now);
}

/* ------------------------------ model choice ----------------------------- */

const MODEL_STORAGE_KEY = 'fletcher.model.v1';
const MODEL_PATTERN = /^[A-Za-z0-9._/-]{1,100}$/;

/** The Gemini model id to call. Overridable from the setup screen. */
export function loadModel(): string {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MODEL_STORAGE_KEY) : null;
    if (raw && MODEL_PATTERN.test(raw)) return raw;
  } catch {
    // fall through to the default
  }
  return DEFAULT_MODEL;
}

export function saveModel(model: string): boolean {
  const value = model.trim();
  if (!MODEL_PATTERN.test(value)) return false;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(MODEL_STORAGE_KEY, value);
    return true;
  } catch {
    return false;
  }
}

/* --------------------------- model catalogue ---------------------------- */

const CATALOG_STORAGE_KEY = 'fletcher.modelCatalog.v1';
export const MAX_CATALOG_MODELS = 80;

export interface ModelCatalog {
  fetchedAt: number;
  models: string[];
}

/**
 * The generation models Google reported when a key was last verified,
 * so the Model field can offer real options instead of guesses.
 */
export function loadModelCatalog(): ModelCatalog | null {
  try {
    const raw =
      typeof localStorage !== 'undefined' ? localStorage.getItem(CATALOG_STORAGE_KEY) : null;
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.fetchedAt !== 'number' || !Array.isArray(record.models)) return null;
    const models = record.models
      .filter((m): m is string => typeof m === 'string' && m.length > 0)
      .slice(0, MAX_CATALOG_MODELS);
    return { fetchedAt: record.fetchedAt, models };
  } catch {
    return null;
  }
}

/** Never clobbers a known list with an empty one (throttled/offline fetches). */
export function saveModelCatalog(models: string[]): void {
  if (models.length === 0) return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        CATALOG_STORAGE_KEY,
        JSON.stringify({
          fetchedAt: Date.now(),
          models: models.slice(0, MAX_CATALOG_MODELS),
        }),
      );
    }
  } catch {
    // Storage unavailable — the dropdown simply stays empty.
  }
}
