/**
 * The learner-memory mainframe, ported from Mark-XXXIX's `memory_manager`.
 *
 * A categorized, timestamped, size-budgeted profile of the learner that
 * persists between examinations on this device and is injected into the
 * examiner's system instruction — so the tutor stops re-learning who you are
 * every session.
 *
 * Every entry is a `{ value, updated }` pair; the store trims the oldest
 * entries when the whole profile exceeds the char budget, exactly like the
 * original. All functions here are pure — the local-storage side lives in
 * `@lib/memory`.
 */

/** Exam-tutor categories, mapped 1:1 from Jarvis's six memory buckets. */
export const MEMORY_CATEGORIES = [
  'profile',
  'preferences',
  'subjects',
  'goals',
  'misconceptions',
  'notes',
] as const;

export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export interface MemoryEntry {
  value: string;
  /** ISO date of the last update, used to trim from the oldest end. */
  updated: string;
}

export type LearnerMemory = Record<MemoryCategory, Record<string, MemoryEntry>>;

/** One silent memory save the examiner proposes with a response. */
export interface MemoryCandidate {
  category: MemoryCategory;
  key: string;
  value: string;
}

/** Whole-profile char budget — the prompt block must stay small. */
export const MEMORY_MAX_CHARS = 2200;
/** One remembered fact must stay short enough to be a fact. */
export const MAX_MEMORY_VALUE_LENGTH = 380;
export const MAX_MEMORY_KEY_LENGTH = 60;
/** Max memory saves the examiner may propose with a single response. */
export const MAX_MEMORIES_PER_TURN = 3;

export function emptyMemory(): LearnerMemory {
  return {
    profile: {},
    preferences: {},
    subjects: {},
    goals: {},
    misconceptions: {},
    notes: {},
  };
}

export function isMemoryCategory(value: unknown): value is MemoryCategory {
  return (
    typeof value === 'string' && (MEMORY_CATEGORIES as readonly string[]).includes(value)
  );
}

/** Structural check — storage may hold hand-edited or older data. */
export function normaliseMemory(value: unknown): LearnerMemory {
  const base = emptyMemory();
  if (typeof value !== 'object' || value === null) return base;
  const source = value as Record<string, unknown>;
  for (const category of MEMORY_CATEGORIES) {
    const entries = source[category];
    if (typeof entries !== 'object' || entries === null) continue;
    for (const [key, entry] of Object.entries(entries as Record<string, unknown>)) {
      if (!key) continue;
      if (typeof entry === 'object' && entry !== null) {
        const record = entry as Record<string, unknown>;
        const text = typeof record.value === 'string' ? record.value.trim() : '';
        if (!text) continue;
        base[category][key] = {
          value: text.slice(0, MAX_MEMORY_VALUE_LENGTH),
          updated:
            typeof record.updated === 'string' && record.updated
              ? record.updated
              : '0000-00-00',
        };
      } else if (typeof entry === 'string' && entry.trim()) {
        base[category][key] = {
          value: entry.trim().slice(0, MAX_MEMORY_VALUE_LENGTH),
          updated: '0000-00-00',
        };
      }
    }
  }
  return base;
}

function memorySize(memory: LearnerMemory): number {
  return JSON.stringify(memory).length;
}

/** All entries, so over-budget trimming drops the oldest fact. */
function allEntries(memory: LearnerMemory): Array<{ category: MemoryCategory; key: string }> {
  const out: Array<{ category: MemoryCategory; key: string }> = [];
  for (const category of MEMORY_CATEGORIES) {
    for (const key of Object.keys(memory[category])) {
      out.push({ category, key });
    }
  }
  return out;
}

/** Drops oldest entries until the profile fits its budget. Never trims fresh. */
export function trimMemory(memory: LearnerMemory): LearnerMemory {
  if (memorySize(memory) <= MEMORY_MAX_CHARS) return memory;
  const trimmed = normaliseMemory(JSON.parse(JSON.stringify(memory)));

  const entries = allEntries(trimmed).sort((a, b) => {
    const first = trimmed[a.category][a.key]?.updated ?? '0000-00-00';
    const second = trimmed[b.category][b.key]?.updated ?? '0000-00-00';
    return first.localeCompare(second);
  });

  for (const { category, key } of entries) {
    if (memorySize(trimmed) <= MEMORY_MAX_CHARS) break;
    delete trimmed[category][key];
  }
  return trimmed;
}

/** Jarvis's `_recursive_update`: merge, skip blanks, timestamp, keep old when unchanged. */
export function mergeMemoryUpdate(
  memory: LearnerMemory,
  updates: Partial<Record<MemoryCategory, Record<string, string>>>,
): LearnerMemory {
  const next = normaliseMemory(JSON.parse(JSON.stringify(memory)));
  const today = new Date().toISOString().slice(0, 10);

  for (const [category, entries] of Object.entries(updates ?? {})) {
    if (!isMemoryCategory(category) || typeof entries !== 'object' || entries === null) {
      continue;
    }
    for (const [key, rawValue] of Object.entries(entries)) {
      const value = (rawValue ?? '').toString().trim();
      if (!key || !value) continue;
      const cleaned = value.slice(0, MAX_MEMORY_VALUE_LENGTH);
      const existing = next[category][key];
      if (existing?.value !== cleaned) {
        next[category][key] = { value: cleaned, updated: today };
      }
    }
  }
  return trimMemory(next);
}

/** Removes one remembered fact. */
export function forgetMemory(
  memory: LearnerMemory,
  category: MemoryCategory,
  key: string,
): LearnerMemory {
  const next = normaliseMemory(JSON.parse(JSON.stringify(memory)));
  delete next[category]?.[key];
  return next;
}

/**
 * Renders the profile for the examiner's system instruction. The header
 * tells the model to use this naturally instead of reciting it — the same
 * contract as the original.
 */
export function formatMemoryForPrompt(memory: LearnerMemory | null): string {
  if (!memory) return '';

  const lines: string[] = [];
  for (const category of MEMORY_CATEGORIES) {
    const entries = memory[category] ?? {};
    if (Object.keys(entries).length === 0) continue;
    lines.push('');
    lines.push(`${LABELS[category]}:`);
    for (const [key, entry] of Object.entries(entries).slice(0, 15)) {
      if (!entry?.value) continue;
      lines.push(`  - ${prettyKey(key)}: ${entry.value}`);
    }
  }

  if (lines.length === 0) return '';

  const header =
    '[WHAT YOU KNOW ABOUT THIS LEARNER — use naturally, never recite like a list]';
  const result = `${header}\n${lines.join('\n')}`;
  return result.length > 2000 ? result.slice(0, 1997) + '…' : result;
}

const LABELS: Record<MemoryCategory, string> = {
  profile: 'About the learner',
  preferences: 'How they like to study',
  subjects: 'Subject history',
  goals: 'Active goals and exams',
  misconceptions: 'Misconceptions caught before',
  notes: 'Other notes',
};

function prettyKey(key: string): string {
  return key.replace(/_/g, ' ');
}
