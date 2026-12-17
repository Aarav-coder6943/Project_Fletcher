import { LIMITS } from './limits';
import type { Criterion, ExamAction, ExamResponse, SessionConcept } from './types';

/** Every `essential` criterion must be demonstrated before a concept may pass. */
export function essentialsSatisfied(criteria: readonly Criterion[]): boolean {
  const essential = criteria.filter((c) => c.weight === 'essential');
  if (essential.length === 0) return false; // an empty rubric is never sufficient evidence
  return essential.every((c) => c.status === 'demonstrated');
}

/** Criteria that still stand between the learner and mastery, most important first. */
export function openEssentials(criteria: readonly Criterion[]): Criterion[] {
  return criteria.filter((c) => c.weight === 'essential' && c.status !== 'demonstrated');
}

/**
 * Keeps the rubric stable across turns: criteria the model omits are carried
 * forward unchanged, and ids are de-duplicated (first occurrence wins).
 */
export function reconcileCriteria(
  previous: readonly Criterion[],
  returned: readonly Criterion[],
): Criterion[] {
  const seen = new Set<string>();
  const merged: Criterion[] = [];
  for (const item of returned) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  for (const item of previous) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

/** A targeted, non-answer-revealing question used when the model over-claims mastery. */
export function buildFallbackQuestion(
  conceptTitle: string,
  criteria: readonly Criterion[],
  diagnosisMissing: readonly string[],
): string {
  const open = openEssentials(criteria);
  if (open.length > 0) {
    return (
      `We are not finished with "${conceptTitle}". ` +
      `You have not yet demonstrated: ${open[0].label}. ` +
      `Explain that in your own words, and give me a concrete example.`
    );
  }
  if (diagnosisMissing.length > 0) {
    return `You left this out: ${diagnosisMissing[0]}. Close that gap — explain it in your own words.`;
  }
  return (
    `Take "${conceptTitle}" and explain it as one continuous argument, ` +
    `connecting each part to the next. No repetition of earlier wording — make it yours.`
  );
}

export interface MasteryDecision {
  response: ExamResponse;
  adjusted: boolean;
  reason?: string;
}

/**
 * Server-side guard rail. The model decides, this function verifies:
 * a concept can only pass when every essential criterion is demonstrated and
 * the evaluator is sufficiently confident. Failures degrade to a real
 * follow-up question instead of a false success.
 */
export function applyMasteryPolicy(
  input: ExamResponse,
  context: { action: ExamAction; conceptTitle: string },
): MasteryDecision {
  const response: ExamResponse = { ...input, criteria: [...input.criteria] };

  // A concept cannot be "mastered" before the learner has even answered.
  if (context.action === 'start') {
    response.mastered = false;
    if (response.kind === 'mastered') {
      response.kind = 'question';
      response.question = response.question.trim()
        ? response.question
        : `Explain "${context.conceptTitle}" to me from the beginning, in your own words.`;
      return { response, adjusted: true, reason: 'start_action_cannot_master' };
    }
    return { response, adjusted: false };
  }

  if (!response.mastered && response.kind !== 'mastered') {
    return { response, adjusted: false };
  }

  const reasons: string[] = [];
  if (!essentialsSatisfied(response.criteria)) reasons.push('essential_criteria_unmet');
  if (response.confidence < LIMITS.masteryMinConfidence) reasons.push('confidence_too_low');

  if (reasons.length === 0) {
    response.mastered = true;
    response.kind = 'mastered';
    // Nothing was altered — the model's claim passed every guard rail.
    return { response, adjusted: false };
  }

  response.mastered = false;
  response.kind = 'question';
  response.question = buildFallbackQuestion(
    context.conceptTitle,
    response.criteria,
    response.diagnosis.missing,
  );
  response.acknowledgment = '';
  response.limitations = [];
  return { response, adjusted: true, reason: reasons.join('+') };
}

/** Ensures `kind` and `mastered` never disagree after parsing. */
export function normaliseKind(response: ExamResponse): ExamResponse {
  if (response.mastered && response.kind !== 'mastered') {
    return { ...response, kind: 'mastered' };
  }
  if (!response.mastered && response.kind === 'mastered') {
    return { ...response, kind: 'question' };
  }
  return response;
}

export function masteryProgress(concepts: readonly SessionConcept[]): {
  mastered: number;
  skipped: number;
  total: number;
} {
  return {
    mastered: concepts.filter((c) => c.status === 'mastered').length,
    skipped: concepts.filter((c) => c.status === 'skipped').length,
    total: concepts.length,
  };
}
