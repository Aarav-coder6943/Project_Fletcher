import { describe, expect, it } from 'vitest';
import {
  applyMasteryPolicy,
  essentialsSatisfied,
  normaliseKind,
  openEssentials,
  reconcileCriteria,
} from '@shared/mastery';
import { LIMITS } from '@shared/limits';
import type { ExamResponse } from '@shared/types';
import { baseCriteria, criterion, masteredResponse, questionResponse } from './fixtures';

describe('essential criteria', () => {
  it('is never satisfied by an empty rubric', () => {
    expect(essentialsSatisfied([])).toBe(false);
    expect(openEssentials([])).toEqual([]);
  });

  it('requires every essential criterion to be demonstrated', () => {
    const rubric = [
      criterion({ id: 'a', weight: 'essential', status: 'demonstrated' }),
      criterion({ id: 'b', weight: 'essential', status: 'partial' }),
      criterion({ id: 'c', weight: 'supporting', status: 'failed' }),
    ];
    expect(essentialsSatisfied(rubric)).toBe(false);
    expect(openEssentials(rubric).map((c) => c.id)).toEqual(['b']);

    rubric[1].status = 'demonstrated';
    expect(essentialsSatisfied(rubric)).toBe(true);
    expect(openEssentials(rubric)).toEqual([]);
  });
});

describe('rubric reconciliation', () => {
  it('keeps criteria the model dropped and de-duplicates ids', () => {
    const previous = [
      criterion({ id: 'keep', label: 'Carried forward', status: 'partial' }),
      criterion({ id: 'dupe', label: 'Old wording' }),
    ];
    const returned = [criterion({ id: 'dupe', label: 'New wording' }), criterion({ id: 'new' })];

    const merged = reconcileCriteria(previous, returned);
    expect(merged.map((c) => c.id)).toEqual(['dupe', 'new', 'keep']);
    expect(merged.find((c) => c.id === 'dupe')?.label).toBe('New wording');
    expect(merged.find((c) => c.id === 'keep')?.status).toBe('partial');
  });
});

describe('mastery guard rails', () => {
  const accepting = (response: ExamResponse) =>
    applyMasteryPolicy(response, { action: 'answer', conceptTitle: 'Photosynthesis' });

  it('passes a correct, complete, confident answer', () => {
    const decision = accepting(masteredResponse({ confidence: 0.9 }));
    expect(decision.response.kind).toBe('mastered');
    expect(decision.response.mastered).toBe(true);
    expect(decision.adjusted).toBe(false);
  });

  it('rejects mastery when an essential criterion failed (incorrect answer)', () => {
    const decision = accepting(
      masteredResponse({
        confidence: 0.95,
        criteria: [
          criterion({ id: 'a', weight: 'essential', status: 'failed' }),
          criterion({ id: 'b', weight: 'supporting', status: 'demonstrated' }),
        ],
        diagnosis: { correct: [], incorrect: ['Chlorophyll is not the only pigment'], missing: [], misconceptions: [] },
      }),
    );
    expect(decision.response.mastered).toBe(false);
    expect(decision.response.kind).toBe('question');
    expect(decision.response.question).toContain('Photosynthesis');
    expect(decision.adjusted).toBe(true);
    expect(decision.reason).toBe('essential_criteria_unmet');
  });

  it('rejects mastery when the answer is only partially complete', () => {
    const decision = accepting(
      masteredResponse({
        confidence: 0.9,
        criteria: baseCriteria('partial'),
        diagnosis: { correct: [], incorrect: [], missing: ['No worked example'], misconceptions: [] },
      }),
    );
    expect(decision.response.kind).toBe('question');
    expect(decision.adjusted).toBe(true);
    expect(decision.response.question).toContain('States the definition');
    expect(decision.response.acknowledgment).toBe('');
  });

  it('rejects mastery when evaluator confidence is too low', () => {
    const decision = accepting(masteredResponse({ confidence: LIMITS.masteryMinConfidence - 0.01 }));
    expect(decision.response.mastered).toBe(false);
    expect(decision.response.kind).toBe('question');
    expect(decision.reason).toBe('confidence_too_low');
    expect(decision.response.question.length).toBeGreaterThan(0);
  });

  it('never lets the opening turn master a concept', () => {
    const decision = applyMasteryPolicy(masteredResponse(), {
      action: 'start',
      conceptTitle: 'Big-O',
    });
    expect(decision.response.mastered).toBe(false);
    expect(decision.response.kind).toBe('question');
    expect(decision.response.question).toContain('Big-O');
    expect(decision.reason).toBe('start_action_cannot_master');
  });

  it('leaves a genuine follow-up question untouched', () => {
    const decision = accepting(questionResponse({ confidence: 0.4 }));
    expect(decision.adjusted).toBe(false);
    expect(decision.response.kind).toBe('question');
    expect(decision.response.mastered).toBe(false);
  });
});

describe('kind/mastered consistency', () => {
  it('promotes mastered:true to kind "mastered"', () => {
    expect(normaliseKind(questionResponse({ mastered: true })).kind).toBe('mastered');
  });

  it('demotes kind "mastered" when mastered is false', () => {
    const response = questionResponse({ kind: 'mastered', mastered: false });
    expect(normaliseKind(response).kind).toBe('question');
  });
});
