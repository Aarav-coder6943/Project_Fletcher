import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS } from '@shared/limits';
import {
  DEFAULT_SETTINGS,
  clearActiveExam,
  clearSessions,
  deleteSession,
  listSessions,
  loadActiveExam,
  loadSettings,
  saveActiveExam,
  saveSession,
  saveSettings,
  type StoredSession,
} from '@lib/storage';
import { buildSessionRecord, toStoredConcepts } from '@lib/records';
import { startExam, respond, questionResponse, settleToInput, submitAnswer, masteredResponse } from './fixtures';

function session(id: string, updatedAt: number): StoredSession {
  return {
    id,
    createdAt: updatedAt,
    updatedAt,
    intensity: 'strict',
    concepts: [{ id: '0-a', title: `Concept ${id}`, status: 'active', questionCount: 1 }],
    turns: { '0-a': [{ q: 'Q', a: 'A' }] },
    completed: false,
    totalQuestions: 1,
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('session records', () => {
  it('saves, lists newest first, and deletes individually', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    saveSession(session('one', 1000));
    vi.setSystemTime(2000);
    saveSession(session('two', 2000));
    vi.useRealTimers();

    const listed = listSessions();
    expect(listed.map((s) => s.id)).toEqual(['two', 'one']);

    const remaining = deleteSession('two');
    expect(remaining.map((s) => s.id)).toEqual(['one']);
    expect(listSessions()).toHaveLength(1);
  });

  it('updates an existing record instead of duplicating it', () => {
    saveSession(session('one', 1000));
    saveSession({ ...session('one', 1000), completed: true, totalQuestions: 9 });

    expect(listSessions()).toHaveLength(1);
    expect(listSessions()[0].completed).toBe(true);
    expect(listSessions()[0].totalQuestions).toBe(9);
  });

  it('caps how many records are kept', () => {
    for (let i = 0; i < LIMITS.maxStoredSessions + 5; i += 1) {
      saveSession(session(`s-${i}`, i));
    }
    expect(listSessions()).toHaveLength(LIMITS.maxStoredSessions);
  });

  it('deletes everything on request', () => {
    saveSession(session('one', 1));
    clearSessions();
    expect(listSessions()).toEqual([]);
  });

  it('survives corrupt storage without throwing', () => {
    localStorage.setItem('fletcher.sessions.v1', '{not json');
    expect(listSessions()).toEqual([]);
  });
});

describe('settings', () => {
  it('round-trips valid settings', () => {
    saveSettings({ intensity: 'intense', inputMode: 'text', voiceURI: 'uri', rate: 1.25, muted: true });
    expect(loadSettings()).toEqual({
      intensity: 'intense',
      inputMode: 'text',
      voiceURI: 'uri',
      rate: 1.25,
      muted: true,
    });
  });

  it('falls back to safe defaults for invalid stored values', () => {
    localStorage.setItem(
      'fletcher.settings.v1',
      JSON.stringify({ intensity: 'hostile', inputMode: 'telepathy', rate: 99, muted: 'yes' }),
    );
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
});

describe('in-progress examination', () => {
  const active = {
    referenceNotes: '',
    intensity: 'adaptive' as const,
    inputMode: 'both' as const,
    muted: false,
    voiceURI: null,
    rate: 1,
    concepts: [{ id: '0-alpha', title: 'Alpha', status: 'active' as const, questionCount: 1 }],
    currentIndex: 0,
    currentQuestion: 'Explain Alpha.',
    hintsUsed: 0,
    startedAt: 123,
    savedAt: 456,
  };

  it('round-trips so a reload can resume', () => {
    saveActiveExam(active);
    expect(loadActiveExam()).toEqual(active);
    clearActiveExam();
    expect(loadActiveExam()).toBeNull();
  });

  it('ignores an empty or corrupt record', () => {
    expect(loadActiveExam()).toBeNull();
    localStorage.setItem('fletcher.active.v1', '{"concepts":"nope"}');
    expect(loadActiveExam()).toBeNull();
    localStorage.setItem('fletcher.active.v1', 'broken');
    expect(loadActiveExam()).toBeNull();
  });
});

describe('buildSessionRecord', () => {
  it('captures statuses, transcript and question totals', () => {
    let state = startExam(['Alpha', 'Beta']);
    state = settleToInput(respond(state, questionResponse()));
    state = submitAnswer(state, 'my first answer');
    state = respond(state, masteredResponse());

    const record = buildSessionRecord(state, true);
    expect(record.completed).toBe(true);
    expect(record.intensity).toBe('strict');
    expect(record.concepts[0].status).toBe('mastered');
    expect(record.turns['0-alpha']).toEqual([
      { q: expect.any(String) as unknown as string, a: 'my first answer' },
    ]);
    expect(record.totalQuestions).toBe(1);
    expect(record.concepts[0].criteria?.length).toBeGreaterThan(0);
  });

  it('marks an abandoned run as partial', () => {
    const state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    const record = buildSessionRecord(state, false);
    expect(record.completed).toBe(false);
    expect(record.concepts).toHaveLength(1);
    expect(toStoredConcepts(state)[0].title).toBe('Alpha');
  });

  it('includes the written report once the examiner produced one', () => {
    const state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    const record = buildSessionRecord({ ...state, summary: null }, true);
    expect(record.summary).toBeUndefined();
  });
});
