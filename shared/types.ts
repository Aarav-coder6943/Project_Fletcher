/**
 * Domain types shared by the browser client and the Gemini turn pipeline.
 * Nothing in this file may reference DOM, Node, or provider SDK APIs.
 */
import type { MemoryCandidate } from './memory';

export type Intensity = 'strict' | 'intense' | 'adaptive';

export type InputMode = 'voice' | 'text' | 'both';

export type CriterionDimension =
  | 'correctness'
  | 'completeness'
  | 'reasoning'
  | 'application'
  | 'transfer';

export type CriterionWeight = 'essential' | 'supporting';

export type CriterionStatus = 'pending' | 'demonstrated' | 'partial' | 'failed';

export interface Criterion {
  id: string;
  label: string;
  dimension: CriterionDimension;
  weight: CriterionWeight;
  status: CriterionStatus;
}

export interface Turn {
  q: string;
  a: string;
}

export type ExamAction = 'start' | 'answer' | 'hint' | 'summary';

export type ConceptStatus = 'pending' | 'active' | 'mastered' | 'skipped';

export interface SessionConcept {
  title: string;
  status: ConceptStatus;
  masteryStatement?: string;
  limitations?: string[];
  misconceptions?: string[];
}

/** Everything the examiner needs to evaluate exactly one concept. */
export interface ExamRequest {
  action: ExamAction;
  intensity: Intensity;
  concept: {
    id: string;
    title: string;
    notes?: string;
  };
  /** Optional learner-supplied reference material (notes / textbook excerpt). */
  referenceNotes?: string;
  criteria: Criterion[];
  /** Bounded question→answer history for the current concept. */
  history: Turn[];
  /** The learner's latest response. Required for `answer`. */
  answer?: string;
  /** The exact question the learner was just asked (so the evaluator can judge the answer against it). */
  question?: string;
  /** How many questions have already been asked on this concept. */
  questionCount: number;
  /** What has happened so far in the wider session. */
  session: {
    concepts: SessionConcept[];
  };
}

export interface Diagnosis {
  correct: string[];
  incorrect: string[];
  missing: string[];
  misconceptions: string[];
}

export interface SessionSummary {
  headline: string;
  narrative: string;
  strengths: string[];
  remainingGaps: string[];
  nextSteps: string[];
}

export type ResponseKind = 'question' | 'mastered' | 'hint' | 'summary';

export interface ExamResponse {
  kind: ResponseKind;
  /** The single next question. Empty unless kind is `question` or `hint`. */
  question: string;
  diagnosis: Diagnosis;
  criteria: Criterion[];
  /** 0..1 — how confident the evaluator is in its judgement of this answer. */
  confidence: number;
  mastered: boolean;
  /** Calm, specific acknowledgement spoken once the concept is mastered. */
  acknowledgment: string;
  limitations: string[];
  hint: string;
  summary?: SessionSummary;
  /** Silent memory saves proposed by the examiner (applied client-side). */
  memories?: MemoryCandidate[];
}

export const INTENSITIES: readonly Intensity[] = ['strict', 'intense', 'adaptive'];
export const INPUT_MODES: readonly InputMode[] = ['voice', 'text', 'both'];
export const DIMENSIONS: readonly CriterionDimension[] = [
  'correctness',
  'completeness',
  'reasoning',
  'application',
  'transfer',
];
export const WEIGHTS: readonly CriterionWeight[] = ['essential', 'supporting'];
export const STATUSES: readonly CriterionStatus[] = [
  'pending',
  'demonstrated',
  'partial',
  'failed',
];
export const ACTIONS: readonly ExamAction[] = ['start', 'answer', 'hint', 'summary'];
export const CONCEPT_STATUSES: readonly ConceptStatus[] = [
  'pending',
  'active',
  'mastered',
  'skipped',
];
