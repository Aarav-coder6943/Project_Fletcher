import type { MachineState } from '@engine/machine';
import type { StoredConcept, StoredSession } from '@lib/storage';

function toStoredConcept(concept: MachineState['concepts'][number]): StoredConcept {
  return {
    id: concept.id,
    title: concept.title,
    ...(concept.notes ? { notes: concept.notes } : {}),
    status: concept.status,
    questionCount: concept.questionCount,
    ...(concept.masteryStatement ? { masteryStatement: concept.masteryStatement } : {}),
    ...(concept.limitations.length ? { limitations: concept.limitations } : {}),
    ...(concept.misconceptions.length ? { misconceptions: concept.misconceptions } : {}),
    criteria: concept.criteria,
    turns: concept.turns,
  };
}

export function toStoredConcepts(state: MachineState): StoredConcept[] {
  return state.concepts.map(toStoredConcept);
}

/**
 * Builds the durable, local record of an examination. `completed` is true only
 * when the examiner actually produced a report; an abandoned run is still kept
 * but is clearly marked partial.
 */
export function buildSessionRecord(state: MachineState, completed: boolean): StoredSession {
  const turns: StoredSession['turns'] = {};
  for (const concept of state.concepts) turns[concept.id] = concept.turns;

  return {
    id: `session-${state.startedAt || Date.now()}`,
    createdAt: state.startedAt || Date.now(),
    updatedAt: Date.now(),
    intensity: state.intensity,
    concepts: toStoredConcepts(state),
    turns,
    ...(state.summary ? { summary: state.summary } : {}),
    completed,
    totalQuestions: state.concepts.reduce((total, c) => total + c.questionCount, 0),
  };
}
