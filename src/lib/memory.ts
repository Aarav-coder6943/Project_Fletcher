/**
 * The local, on-device learner-memory store — the port of Mark-XXXIX's
 * `long_term.json` reader/writer, but in this browser's localStorage.
 *
 * The examiner reads this profile through the API client (it is formatted
 * into the system instruction) and may *propose* silent saves with a
 * response; the app writes those proposals here. The learner can edit
 * everything from the setup screen — nothing is hidden or un-deletable.
 */
import {
  emptyMemory,
  isMemoryCategory,
  mergeMemoryUpdate,
  forgetMemory as forgetInMemory,
  normaliseMemory,
  type LearnerMemory,
  type MemoryCandidate,
  type MemoryCategory,
} from '@shared/memory';

const MEMORY_STORAGE_KEY = 'fletcher.memory.v1';

function store(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const probe = '__fletcher_memory_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

const listeners = new Set<(memory: LearnerMemory) => void>();

function notify(memory: LearnerMemory): void {
  for (const listener of listeners) {
    try {
      listener(memory);
    } catch {
      // A broken subscriber must never break the store.
    }
  }
}

/** Reads the learner profile, tolerating corrupted or hand-edited storage. */
export function loadMemory(): LearnerMemory {
  const s = store();
  if (!s) return emptyMemory();
  try {
    const raw = s.getItem(MEMORY_STORAGE_KEY);
    if (!raw) return emptyMemory();
    return normaliseMemory(JSON.parse(raw));
  } catch {
    return emptyMemory();
  }
}

function saveMemory(memory: LearnerMemory): void {
  const s = store();
  if (!s) return;
  try {
    s.setItem(MEMORY_STORAGE_KEY, JSON.stringify(memory));
  } catch {
    // Storage full or unavailable — the session still works without memory.
  }
}

/** Applies one or more silent memory saves from the examiner. */
export function applyMemoryCandidates(candidates: readonly MemoryCandidate[] | undefined): void {
  if (!candidates || candidates.length === 0) return;
  const updates: Partial<Record<MemoryCategory, Record<string, string>>> = {};
  for (const candidate of candidates) {
    if (!isMemoryCategory(candidate?.category)) continue;
    if (!candidate.key.trim() || !candidate.value.trim()) continue;
    const bucket = updates[candidate.category] ?? {};
    bucket[candidate.key.trim().slice(0, 60)] = candidate.value;
    updates[candidate.category] = bucket;
  }
  if (Object.keys(updates).length === 0) return;
  const next = mergeMemoryUpdate(loadMemory(), updates);
  saveMemory(next);
  notify(next);
}

/** Direct save, used by the UI when the learner edits a fact. */
export function saveMemoryEntry(
  category: MemoryCategory,
  key: string,
  value: string,
): void {
  const next = mergeMemoryUpdate(loadMemory(), { [category]: { [key]: value } });
  saveMemory(next);
  notify(next);
}

/** The `forget()` port — removes a single remembered fact. */
export function forgetMemory(category: MemoryCategory, key: string): void {
  const next = forgetInMemory(loadMemory(), category, key);
  saveMemory(next);
  notify(next);
}

/** Clears the whole profile. The learner always drives this. */
export function forgetAllMemory(): void {
  const s = store();
  if (s) {
    try {
      s.removeItem(MEMORY_STORAGE_KEY);
    } catch {
      // Fall through to the empty in-memory result either way.
    }
  }
  notify(emptyMemory());
}

/** Notifies whenever the profile changes (silent saves included). */
export function subscribeMemory(listener: (memory: LearnerMemory) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
