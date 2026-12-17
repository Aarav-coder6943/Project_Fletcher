import { LIMITS } from '@shared/limits';
import type { ActiveExam, StoredConcept } from '@lib/storage';
import { initialState, type ConceptState, type MachineState } from './machine';

/**
 * Rebuilds a runnable machine from a locally persisted session so a reload
 * never loses an examination in progress. Session data stays on this device.
 */
export function restoreState(saved: ActiveExam): MachineState {
  const concepts: ConceptState[] = saved.concepts.map((c: StoredConcept) => ({
    id: c.id,
    title: c.title,
    ...(c.notes ? { notes: c.notes } : {}),
    status: c.status,
    questionCount: c.questionCount,
    criteria: Array.isArray(c.criteria) ? c.criteria.slice(0, LIMITS.maxCriteria) : [],
    turns: Array.isArray(c.turns)
      ? c.turns.slice(-LIMITS.maxStoredTurnsPerConcept)
      : [],
    misconceptions: c.misconceptions ?? [],
    limitations: c.limitations ?? [],
    ...(c.masteryStatement ? { masteryStatement: c.masteryStatement } : {}),
  }));

  const index = Math.max(0, Math.min(saved.currentIndex, concepts.length - 1));
  const concept = concepts[index];
  const hasQuestion =
    Boolean(concept) && concept.status !== 'mastered' && concept.status !== 'skipped'
      ? saved.currentQuestion.trim().length > 0
      : false;
  const needsOpening = Boolean(concept) && concept.status === 'active' && !hasQuestion;
  const exhausted = !concept || concept.status === 'mastered' || concept.status === 'skipped';

  let stage: MachineState['stage'];
  let pending: MachineState['pending'] = null;

  if (exhausted) {
    stage = 'loading';
    pending = 'summary';
  } else if (hasQuestion) {
    stage = 'input';
  } else {
    stage = 'loading';
    pending = needsOpening || !concept.criteria.length ? 'start' : 'answer';
  }

  return {
    ...initialState,
    referenceNotes: saved.referenceNotes,
    intensity: saved.intensity,
    inputMode: saved.inputMode,
    muted: saved.muted,
    voiceURI: saved.voiceURI,
    rate: saved.rate,
    concepts,
    currentIndex: index,
    currentQuestion: hasQuestion ? saved.currentQuestion : '',
    hintsUsed: saved.hintsUsed,
    startedAt: saved.startedAt,
    utteranceId: Date.now(),
    stage,
    pending,
    inFlight: false,
  };
}
