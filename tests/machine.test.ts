import { describe, expect, it } from 'vitest';
import {
  HINT_BUDGET,
  buildRequest,
  initialState,
  machine,
  shouldFire,
} from '@engine/machine';
import { restoreState } from '@engine/restore';
import type { ActiveExam } from '@lib/storage';
import {
  CONFIG,
  baseCriteria,
  masteredResponse,
  questionResponse,
  respond,
  settleToInput,
  startExam,
  submitAnswer,
  summaryResponse,
  hintResponse,
} from './fixtures';

describe('opening a session', () => {
  it('issues exactly one start request with no history', () => {
    let state = machine(initialState, { type: 'CONFIGURE', ...CONFIG });
    state = machine(state, { type: 'START', concepts: [{ title: 'Photosynthesis' }, { title: 'Krebs cycle' }] });

    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('start');
    expect(shouldFire(state)).toBe(true);

    const request = buildRequest(state, 'start');
    expect(request?.action).toBe('start');
    expect(request?.history).toEqual([]);
    expect(request?.concept.title).toBe('Photosynthesis');
    expect(state.concepts.map((c) => c.status)).toEqual(['active', 'pending']);

    // Accepting the request must not allow a second concurrent one.
    const inFlight = machine(state, { type: 'REQUEST_ACCEPTED' });
    expect(inFlight.inFlight).toBe(true);
    expect(shouldFire(inFlight)).toBe(false);
  });
});

describe('answering', () => {
  it('moves a correct answer through to mastery and on to the next concept', () => {
    let state = respond(startExam(['Photosynthesis', 'Krebs cycle']), questionResponse());
    state = settleToInput(state);
    expect(state.stage).toBe('input');

    state = submitAnswer(state, 'Light-dependent reactions split water.');
    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('answer');
    expect(state.submitted?.a).toBe('Light-dependent reactions split water.');

    const request = buildRequest(state, 'answer');
    expect(request?.answer).toBe('Light-dependent reactions split water.');
    expect(request?.question).toBe(state.currentQuestion);
    expect(request?.history).toEqual([]);

    state = respond(state, masteredResponse());
    expect(state.concepts[0].status).toBe('mastered');
    expect(state.concepts[0].masteryStatement).toContain('holds up');
    expect(state.stage).toBe('speaking');

    // The acknowledgement is spoken once, then the machine advances.
    state = machine(state, { type: 'SPEECH_FINISHED' });
    expect(state.currentIndex).toBe(1);
    expect(state.concepts[1].status).toBe('active');
    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('start');
    expect(state.hintsUsed).toBe(0);
    expect(state.concepts[0].turns).toHaveLength(1);
  });

  it('keeps the concept open after an incorrect answer', () => {
    let state = settleToInput(respond(startExam(['Photosynthesis']), questionResponse()));
    state = submitAnswer(state, 'It happens in the mitochondria.');
    state = respond(
      state,
      questionResponse({
        criteria: [
          { id: 'c1', label: 'Locates the process', dimension: 'correctness', weight: 'essential', status: 'failed' },
        ],
        diagnosis: {
          correct: [],
          incorrect: ['Photosynthesis is not mitochondrial'],
          missing: [],
          misconceptions: ['The process happens in the mitochondria'],
        },
      }),
    );

    expect(state.concepts[0].status).toBe('active');
    expect(state.concepts[0].questionCount).toBe(1);
    expect(state.concepts[0].criteria[0].status).toBe('failed');
    expect(state.concepts[0].misconceptions).toContain('The process happens in the mitochondria');
    expect(state.stage).toBe('speaking');
    expect(state.currentIndex).toBe(0);
  });

  it('keeps the concept open after an incomplete answer and records the gap', () => {
    let state = settleToInput(respond(startExam(['Photosynthesis']), questionResponse()));
    state = submitAnswer(state, 'It uses sunlight.');
    state = respond(
      state,
      questionResponse({
        criteria: baseCriteria('partial'),
        diagnosis: { correct: ['Names the energy source'], incorrect: [], missing: ['No mechanism'], misconceptions: [] },
      }),
    );

    expect(state.concepts[0].status).toBe('active');
    expect(state.concepts[0].criteria.every((c) => c.status === 'partial')).toBe(true);
    expect(state.concepts[0].turns).toHaveLength(1);
    expect(state.concepts[0].turns[0].a).toBe('It uses sunlight.');
  });

  it('replays earlier turns as history while sending the current answer separately', () => {
    let state = settleToInput(
      respond(startExam(['Alpha']), questionResponse({ question: 'Q1 — define it.' })),
    );
    state = submitAnswer(state, 'A1');
    state = settleToInput(respond(state, questionResponse({ question: 'Q2 — now apply it.' })));
    expect(state.concepts[0].turns).toEqual([{ q: 'Q1 — define it.', a: 'A1' }]);

    state = submitAnswer(state, 'A2');
    const secondTurn = buildRequest(state, 'answer');
    expect(secondTurn?.question).toBe('Q2 — now apply it.');
    expect(secondTurn?.answer).toBe('A2');
    expect(secondTurn?.history).toEqual([{ q: 'Q1 — define it.', a: 'A1' }]);
    expect(secondTurn?.questionCount).toBe(1);
  });

  it('never submits an empty answer', () => {
    const state = settleToInput(respond(startExam(['Photosynthesis']), questionResponse()));
    expect(machine(state, { type: 'SUBMIT', answer: '   ' }).stage).toBe('input');
    expect(machine(state, { type: 'SUBMIT' }).stage).toBe('input');
  });

  it('refuses to progress past an empty examiner question', () => {
    const loading = submitAnswer(
      settleToInput(respond(startExam(['Photosynthesis']), questionResponse())),
      'answer',
    );
    const failed = respond(
      loading,
      questionResponse({ kind: 'question', question: '   ' }),
    );
    expect(failed.stage).toBe('error');
    expect(failed.errorCode).toBe('invalid_ai_response');
  });
});

describe('multi-concept progression', () => {
  it('walks every concept and then requests a summary', () => {
    const titles = ['Alpha', 'Beta', 'Gamma'];
    let state = startExam(titles);

    for (let i = 0; i < titles.length; i += 1) {
      state = respond(state, questionResponse({ question: `Question for ${titles[i]}` }));
      state = settleToInput(state);
      expect(state.concepts[i].status).toBe('active');
      state = submitAnswer(state, `Answer for ${titles[i]}`);
      state = respond(state, masteredResponse());
      state = machine(state, { type: 'SPEECH_FINISHED' });
    }

    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('summary');
    expect(state.ended).toBe(true);
    expect(state.concepts.map((c) => c.status)).toEqual(['mastered', 'mastered', 'mastered']);

    const request = buildRequest(state, 'summary');
    expect(request?.action).toBe('summary');
    expect(request?.session.concepts.every((c) => c.status === 'mastered')).toBe(true);

    state = respond(state, summaryResponse());
    expect(state.stage).toBe('summary');
    expect(state.summary?.headline).toContain('Solid foundations');
  });

  it('skips a concept without losing the rest of the session', () => {
    let state = settleToInput(respond(startExam(['Alpha', 'Beta']), questionResponse()));
    state = machine(state, { type: 'SKIP_CONCEPT' });
    expect(state.concepts[0].status).toBe('skipped');
    expect(state.currentIndex).toBe(1);
    expect(state.pending).toBe('start');
  });

  it('skipping the final concept goes straight to the summary request', () => {
    let state = settleToInput(respond(startExam(['Solo']), questionResponse()));
    state = machine(state, { type: 'SKIP_CONCEPT' });
    expect(state.pending).toBe('summary');
    expect(state.ended).toBe(true);
  });
});

describe('hints', () => {
  it('grants a bounded number of hints and then refuses', () => {
    let state = settleToInput(respond(startExam(['Alpha']), questionResponse()));

    for (let i = 0; i < HINT_BUDGET; i += 1) {
      state = machine(state, { type: 'REQUEST_HINT' });
      expect(state.pending).toBe('hint');
      state = settleToInput(respond(state, hintResponse()));
      expect(state.hintsUsed).toBe(i + 1);
    }

    const exhausted = machine(state, { type: 'REQUEST_HINT' });
    expect(exhausted.stage).toBe('input');
    expect(exhausted.hintsUsed).toBe(HINT_BUDGET);
  });
});

describe('pause, resume, mute and exit', () => {
  it('pauses and resumes from the input stage', () => {
    let state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    state = machine(state, { type: 'PAUSE' });
    expect(state.stage).toBe('paused');
    expect(state.resumeStage).toBe('input');

    state = machine(state, { type: 'RESUME' });
    expect(state.stage).toBe('input');
    expect(state.resumeStage).toBeNull();
  });

  it('aborts an in-flight request on pause and re-fires it on resume', () => {
    let state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    state = submitAnswer(state, 'my answer');
    state = machine(state, { type: 'PAUSE' });

    expect(state.stage).toBe('paused');
    expect(state.abortRequested).toBe(true);
    expect(state.inFlight).toBe(true);

    // The aborted call reports back as cancelled, not as a failure.
    state = machine(state, { type: 'CANCELLED' });
    expect(state.inFlight).toBe(false);
    expect(state.stage).toBe('paused');

    state = machine(state, { type: 'RESUME' });
    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('answer');
    expect(shouldFire(state)).toBe(true);
    expect(buildRequest(state, 'answer')?.answer).toBe('my answer');
  });

  it('pauses while the examiner is speaking without losing the question', () => {
    let state = respond(startExam(['Alpha']), questionResponse());
    expect(state.stage).toBe('speaking');
    state = machine(state, { type: 'PAUSE' });
    expect(state.stage).toBe('paused');
    expect(state.resumeStage).toBe('speaking');
    state = machine(state, { type: 'RESUME' });
    expect(state.stage).toBe('speaking');
    state = machine(state, { type: 'SPEECH_FINISHED' });
    expect(state.stage).toBe('input');
  });

  it('lets the learner interrupt speech and take the floor immediately', () => {
    const spoken = respond(startExam(['Alpha']), questionResponse());
    expect(spoken.stage).toBe('speaking');

    const interrupted = machine(spoken, { type: 'INTERRUPT_SPEECH' });
    expect(interrupted.stage).toBe('input');
    expect(interrupted.speakingText).toBe('');
    expect(interrupted.utteranceId).toBe(spoken.utteranceId + 1);
    expect(interrupted.currentQuestion).toBe(spoken.currentQuestion);
    // The utterance bump is what arms the auto-listen effect exactly once.
    expect(interrupted.utteranceId).toBeGreaterThan(spoken.utteranceId);

    // Submitting out of the taken turn still works normally.
    const answered = submitAnswer(interrupted, 'my answer');
    expect(answered.stage).toBe('loading');
    expect(answered.pending).toBe('answer');
  });

  it('refuses to interrupt outside the speaking stage', () => {
    const base = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    expect(base.stage).toBe('input');
    const denied = machine(base, { type: 'INTERRUPT_SPEECH' });
    expect(denied).toBe(base);
  });

  it('mutes and unmutes without touching the transcript', () => {
    let state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    state = machine(state, { type: 'SET_MUTED', muted: true });
    expect(state.muted).toBe(true);
    state = machine(state, { type: 'SET_MUTED', muted: false });
    expect(state.muted).toBe(false);
    expect(state.stage).toBe('input');
  });

  it('exits at any time and returns to a clean slate', () => {
    let state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    state = machine(state, { type: 'PAUSE' });
    state = machine(state, { type: 'EXIT' });
    expect(state).toEqual(initialState);
    expect(state.stage).toBe('setup');
  });
});

describe('failed requests', () => {
  it('surfaces a rate limit and can retry the same turn', () => {
    let state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    state = submitAnswer(state, 'my answer');
    state = machine(state, { type: 'REQUEST_FAILED', message: 'Too many requests', code: 'rate_limited' });

    expect(state.stage).toBe('error');
    expect(state.errorCode).toBe('rate_limited');
    expect(state.error).toContain('Too many requests');

    state = machine(state, { type: 'RETRY' });
    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('answer');
    expect(state.error).toBeNull();
    expect(shouldFire(state)).toBe(true);
    expect(buildRequest(state, 'answer')?.answer).toBe('my answer');
  });

  it('keeps the pending turn when a pause cancels the request', () => {
    let state = settleToInput(respond(startExam(['Alpha']), questionResponse()));
    state = submitAnswer(state, 'my answer');
    state = machine(state, { type: 'PAUSE' });
    state = machine(state, { type: 'REQUEST_FAILED', message: 'aborted', code: 'network' });
    expect(state.stage).toBe('paused');
    expect(state.error).toBeNull();
  });
});

describe('local restore', () => {
  const saved: ActiveExam = {
    referenceNotes: '',
    intensity: 'adaptive',
    inputMode: 'text',
    muted: true,
    voiceURI: null,
    rate: 1,
    concepts: [
      {
        id: '0-alpha',
        title: 'Alpha',
        status: 'active',
        questionCount: 2,
        criteria: baseCriteria('partial'),
        turns: [{ q: 'Q1', a: 'A1' }],
        misconceptions: ['old idea'],
      },
      { id: '1-beta', title: 'Beta', status: 'pending', questionCount: 0 },
    ],
    currentIndex: 0,
    currentQuestion: 'Explain Alpha in your own words.',
    hintsUsed: 1,
    startedAt: 1_700_000_000_000,
    savedAt: 1_700_000_000_500,
  };

  it('rebuilds a runnable session with its rubric and history intact', () => {
    const state = restoreState(saved);
    expect(state.stage).toBe('input');
    expect(state.currentQuestion).toContain('Explain Alpha');
    expect(state.intensity).toBe('adaptive');
    expect(state.muted).toBe(true);
    expect(state.concepts[0].criteria).toHaveLength(2);
    expect(state.concepts[0].turns).toEqual([{ q: 'Q1', a: 'A1' }]);
    expect(state.hintsUsed).toBe(1);

    const request = buildRequest(state, 'answer');
    expect(request?.history).toEqual([{ q: 'Q1', a: 'A1' }]);
    expect(request?.intensity).toBe('adaptive');
  });

  it('re-opens a session that was saved before a question arrived', () => {
    const state = restoreState({ ...saved, currentQuestion: '' });
    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('start');
    expect(shouldFire(state)).toBe(true);
  });

  it('finishes a session whose concepts were exhausted', () => {
    const state = restoreState({
      ...saved,
      concepts: [{ ...saved.concepts[0], status: 'mastered' }],
      currentQuestion: '',
    });
    expect(state.stage).toBe('loading');
    expect(state.pending).toBe('summary');
  });
});
