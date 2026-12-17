import { initialState, machine, type MachineState } from '@engine/machine';
import type { Criterion, ExamResponse, Intensity, InputMode, Turn } from '@shared/types';

export const CONFIG = {
  referenceNotes: '',
  intensity: 'strict' as Intensity,
  inputMode: 'both' as InputMode,
  muted: false,
  voiceURI: null,
  rate: 1,
};

export function criterion(
  overrides: Partial<Criterion> & { id: string },
): Criterion {
  return {
    label: overrides.id,
    dimension: 'correctness',
    weight: 'essential',
    status: 'demonstrated',
    ...overrides,
  };
}

export function baseCriteria(status: Criterion['status'] = 'demonstrated'): Criterion[] {
  return [
    criterion({ id: 'c1', label: 'States the definition', status }),
    criterion({ id: 'c2', label: 'Gives a worked example', weight: 'supporting', status }),
  ];
}

export function questionResponse(overrides: Partial<ExamResponse> = {}): ExamResponse {
  return {
    kind: 'question',
    question: 'Explain the mechanism behind this, then give me a concrete example.',
    diagnosis: { correct: [], incorrect: [], missing: [], misconceptions: [] },
    criteria: baseCriteria('pending'),
    confidence: 0.8,
    mastered: false,
    acknowledgment: '',
    limitations: [],
    hint: '',
    ...overrides,
  };
}

export function masteredResponse(overrides: Partial<ExamResponse> = {}): ExamResponse {
  return questionResponse({
    kind: 'mastered',
    mastered: true,
    // A mastered turn carries no question (per the response schema).
    question: '',
    acknowledgment: 'That holds up. Moving on.',
    confidence: 0.92,
    criteria: baseCriteria('demonstrated'),
    ...overrides,
  });
}

export function summaryResponse(overrides: Partial<ExamResponse> = {}): ExamResponse {
  return questionResponse({
    kind: 'summary',
    question: '',
    mastered: false,
    summary: {
      headline: 'Solid foundations, two open gaps.',
      narrative: 'You reasoned cleanly and applied the idea under pressure.',
      strengths: ['Definition and mechanism'],
      remainingGaps: ['Transfer to a new setting'],
      nextSteps: ['Redo two past-paper questions'],
    },
    ...overrides,
  });
}

export function hintResponse(overrides: Partial<ExamResponse> = {}): ExamResponse {
  return questionResponse({
    kind: 'hint',
    hint: 'Think about what changes when the substrate runs out.',
    question: 'So what happens to the rate at that point?',
    ...overrides,
  });
}

/** CONFIGURE + START + REQUEST_ACCEPTED — the state right before a response. */
export function startExam(titles: string[]): MachineState {
  let state = machine(initialState, { type: 'CONFIGURE', ...CONFIG });
  state = machine(state, {
    type: 'START',
    concepts: titles.map((title) => ({ title })),
  });
  return machine(state, { type: 'REQUEST_ACCEPTED' });
}

/** Accepts the pending request (if any) and delivers an examiner response. */
export function respond(state: MachineState, response: ExamResponse): MachineState {
  const accepted =
    state.stage === 'loading' && !state.inFlight
      ? machine(state, { type: 'REQUEST_ACCEPTED' })
      : state;
  return machine(accepted, { type: 'RESPONSE', response });
}

/** SUBMIT an answer (moving to `loading`) and accept the resulting request. */
export function submitAnswer(state: MachineState, answer: string): MachineState {
  const loading = machine(state, { type: 'SUBMIT', answer });
  return machine(loading, { type: 'REQUEST_ACCEPTED' });
}

/** Speak the current question through to the point where the learner answers. */
export function settleToInput(state: MachineState): MachineState {
  let next = state;
  let guard = 0;
  while (next.stage !== 'input' && guard < 5) {
    if (next.stage === 'speaking') next = machine(next, { type: 'SPEECH_FINISHED' });
    else break;
    guard += 1;
  }
  return next;
}

export function turnsOf(state: MachineState, index = 0): Turn[] {
  return state.concepts[index]?.turns ?? [];
}
