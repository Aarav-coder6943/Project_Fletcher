import { describe, expect, it } from 'vitest';
import { examResponseSchema } from '@shared/schemas';
import {
  MEMORY_MAX_CHARS,
  MAX_MEMORIES_PER_TURN,
  emptyMemory,
  forgetMemory,
  formatMemoryForPrompt,
  isMemoryCategory,
  mergeMemoryUpdate,
  normaliseMemory,
  trimMemory,
  type LearnerMemory,
} from '@shared/memory';
import {
  applyMemoryCandidates,
  forgetAllMemory,
  forgetMemory as forgetStored,
  loadMemory,
  saveMemoryEntry,
  subscribeMemory,
} from '@lib/memory';
import { questionResponse } from './fixtures';

export {};

function memoryWith(
  entries: Array<{ category: keyof LearnerMemory; key: string; value: string }>,
  updated = '2030-01-01',
): LearnerMemory {
  const memory = emptyMemory();
  for (const entry of entries) {
    memory[entry.category][entry.key] = { value: entry.value, updated };
  }
  return memory;
}

describe('shared memory logic', () => {
  it('normalises garbage into a valid empty profile', () => {
    expect(normaliseMemory(null)).toEqual(emptyMemory());
    expect(normaliseMemory('nope')).toEqual(emptyMemory());
    expect(normaliseMemory({ profile: 'not-an-object' })).toEqual(emptyMemory());
    expect(normaliseMemory({ subjects: { goal: 42, blank: '   ', ok: 'kept' } })).toEqual({
      ...emptyMemory(),
      subjects: { ok: { value: 'kept', updated: '0000-00-00' } },
    });
  });

  it('keeps plain string entries from older storage shapes', () => {
    const parsed = normaliseMemory({ profile: { name: 'Aarav' } });
    expect(parsed.profile.name).toEqual({ value: 'Aarav', updated: '0000-00-00' });
  });

  it('merges updates, skips blanks, timestamps changes and keeps unchanged facts', () => {
    const base = memoryWith([{ category: 'profile', key: 'name', value: 'Aarav' }], '2030-01-01');

    const merged = mergeMemoryUpdate(base, {
      profile: { name: 'Aarav', exam: '  ' },
      goals: { exam_focus: 'Pass the JavaScript live coding round' },
    });

    // Unchanged facts keep their original timestamp.
    expect(merged.profile.name.updated).toBe('2030-01-01');
    // Blanks never survive.
    expect(merged.profile.exam).toBeUndefined();
    // New categories are written.
    expect(merged.goals.exam_focus?.value).toBe('Pass the JavaScript live coding round');
  });

  it('rejects unknown categories from updates', () => {
    const merged = mergeMemoryUpdate(emptyMemory(), {
      // @ts-expect-error — runtime must tolerate a hostile key, not just the type.
      calendar: { date: '2030-05-01' },
    });
    expect(merged).toEqual(emptyMemory());
  });

  it('renders the profile as a prompt block with the natural-use header', () => {
    const memory = memoryWith([
      { category: 'profile', key: 'name', value: 'Aarav' },
      { category: 'goals', key: 'exam_date', value: 'Mock exam in February' },
    ]);

    const formatted = formatMemoryForPrompt(memory);
    expect(formatted).toContain('use naturally, never recite');
    expect(formatted).toContain('About the learner');
    expect(formatted).toContain('name: Aarav');
    expect(formatted).toContain('exam date: Mock exam in February');
  });

  it('returns an empty prompt block for an empty profile', () => {
    expect(formatMemoryForPrompt(emptyMemory())).toBe('');
    expect(formatMemoryForPrompt(null)).toBe('');
  });

  it('trims from the oldest fact until the profile fits its budget', () => {
    const fact = 'x'.repeat(200);
    const count = Math.ceil((MEMORY_MAX_CHARS * 2) / 220);
    const entries = Array.from({ length: count }, (_, i) => ({
      category: 'notes' as const,
      key: `fact_${String(i).padStart(3, '0')}`,
      value: fact,
    }));
    const memory = memoryWith(entries, '2030-01-01');
    memory.notes.fact_002.updated = '2028-01-01'; // oldest
    const youngest = `fact_${String(count - 1).padStart(3, '0')}`;
    memory.notes[youngest].updated = '2040-01-01'; // freshest

    const trimmed = trimMemory(memory);
    expect(JSON.stringify(trimmed).length).toBeLessThanOrEqual(MEMORY_MAX_CHARS);
    // The oldest fact was dropped first, the freshest never is.
    expect(trimmed.notes.fact_002).toBeUndefined();
    expect(trimmed.notes[youngest]).toBeDefined();
  });

  it('forgets one fact and leaves the rest', () => {
    const memory = memoryWith([
      { category: 'profile', key: 'name', value: 'Aarav' },
      { category: 'profile', key: 'city', value: 'London' },
    ]);
    const next = forgetMemory(memory, 'profile', 'name');
    expect(next.profile.name).toBeUndefined();
    expect(next.profile.city).toBeDefined();
  });

  it('validates the memories field on the examiner response schema', () => {
    const ok = questionResponse({
      memories: [{ category: 'goals', key: 'exam_date', value: 'February mock' }],
    });
    expect(examResponseSchema.safeParse(ok).success).toBe(true);

    // More than the per-turn budget is rejected before it reaches the app loop.
    const bloated = questionResponse({
      memories: Array.from({ length: MAX_MEMORIES_PER_TURN + 1 }, (_, i) => ({
        category: 'notes' as const,
        key: `k${i}`,
        value: 'v',
      })),
    });
    expect(examResponseSchema.safeParse(bloated).success).toBe(false);

    // An unknown category never parses.
    const hostile = questionResponse({
      memories: [{ category: 'calendar' as never, key: 'x', value: 'y' }],
    });
    expect(examResponseSchema.safeParse(hostile).success).toBe(false);
  });

  it('treats only real categories as valid', () => {
    expect(isMemoryCategory('subjects')).toBe(true);
    expect(isMemoryCategory('calendar')).toBe(false);
    expect(isMemoryCategory(42)).toBe(false);
  });
});

describe('local memory store', () => {
  it('round-trips saves through localStorage and reads them back', () => {
    const seen: unknown[] = [];
    const unsubscribe = subscribeMemory((memory) => seen.push(memory));

    saveMemoryEntry('goals', 'exam_date', 'February mock');

    expect(loadMemory().goals.exam_date?.value).toBe('February mock');
    expect(seen).toHaveLength(1);
    unsubscribe();
  });

  it('applies examiner memory proposals silently, validating each one', () => {
    applyMemoryCandidates([
      { category: 'profile', key: 'name', value: 'Aarav' },
      // Hostile entries are dropped individually, never crash the turn.
      { category: 'calendar' } as never,
      { category: 'notes', key: '   ', value: 'blank key' },
    ]);

    const memory = loadMemory();
    expect(memory.profile.name?.value).toBe('Aarav');
    expect(memory.notes).toEqual({});
  });

  it('never writes anything for an empty proposal list', () => {
    const before = JSON.stringify(loadMemory());
    applyMemoryCandidates([]);
    applyMemoryCandidates(undefined);
    expect(JSON.stringify(loadMemory())).toBe(before);
  });

  it('forgets a single fact and clears the whole profile on request', () => {
    saveMemoryEntry('profile', 'name', 'Aarav');
    saveMemoryEntry('goals', 'exam_date', 'February mock');

    forgetStored('goals', 'exam_date');
    expect(loadMemory().goals.exam_date).toBeUndefined();
    expect(loadMemory().profile.name?.value).toBe('Aarav');

    forgetAllMemory();
    expect(loadMemory()).toEqual(emptyMemory());
  });

  it('is safe to call when localStorage is unavailable', () => {
    const original = window.localStorage;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('storage blocked');
      },
    });
    try {
      expect(loadMemory()).toEqual(emptyMemory());
      expect(() => saveMemoryEntry('profile', 'name', 'Aarav')).not.toThrow();
    } finally {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: original,
      });
    }
  });

  it('tolerates a failing subscriber without breaking saves', () => {
    const unsubscribe = subscribeMemory(() => {
      throw new Error('bad listener');
    });
    expect(() => saveMemoryEntry('notes', 'k', 'v')).not.toThrow();
    expect(loadMemory().notes.k?.value).toBe('v');
    unsubscribe();
  });
});
