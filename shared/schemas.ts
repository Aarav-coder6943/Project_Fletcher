import { z } from 'zod';
import { LIMITS } from './limits';
import { MEMORY_CATEGORIES, MAX_MEMORIES_PER_TURN } from './memory';

/* ------------------------------------------------------------------ *
 * Request validation — every payload hitting the Netlify function.
 *
 * Enum members are written as literal tuples (not derived from shared
 * arrays) so `z.infer` keeps precise types; tests assert they stay in
 * sync with the exported constants in shared/types.ts.
 * ------------------------------------------------------------------ */

export const criterionSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(400),
  dimension: z.enum(['correctness', 'completeness', 'reasoning', 'application', 'transfer']),
  weight: z.enum(['essential', 'supporting']),
  status: z.enum(['pending', 'demonstrated', 'partial', 'failed']),
});

export const turnSchema = z.object({
  q: z.string().min(1).max(2000),
  // Empty answers occur for examiner-initiated marker turns (e.g. a hint).
  a: z.string().max(LIMITS.maxAnswerChars),
});

const sessionConceptSchema = z.object({
  title: z.string().min(1).max(LIMITS.maxConceptTitle),
  status: z.enum(['pending', 'active', 'mastered', 'skipped']),
  masteryStatement: z.string().max(1600).optional(),
  limitations: z.array(z.string().max(400)).max(8).optional(),
  misconceptions: z.array(z.string().max(400)).max(8).optional(),
});

export const examRequestSchema = z
  .object({
    action: z.enum(['start', 'answer', 'hint', 'summary']),
    intensity: z.enum(['strict', 'intense', 'adaptive']),
    concept: z.object({
      id: z.string().min(1).max(64),
      title: z.string().min(1).max(LIMITS.maxConceptTitle),
      notes: z.string().max(LIMITS.maxConceptNotes).optional(),
    }),
    referenceNotes: z.string().max(LIMITS.maxReferenceNotes).optional(),
    criteria: z.array(criterionSchema).max(LIMITS.maxCriteria),
    history: z.array(turnSchema).max(LIMITS.maxHistoryTurns),
    answer: z.string().max(LIMITS.maxAnswerChars).optional(),
    question: z.string().max(4000).optional(),
    questionCount: z.number().int().min(0).max(60),
    session: z.object({
      concepts: z.array(sessionConceptSchema).max(LIMITS.maxSessionConcepts),
    }),
  })
  .superRefine((value, ctx) => {
    if (value.action === 'answer' && !value.answer?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['answer'],
        message: '`answer` is required and must not be empty for action "answer".',
      });
    }
    if (value.action === 'start' && value.history.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['history'],
        message: 'A newly started concept must not carry history.',
      });
    }
    if (value.action === 'summary' && value.session.concepts.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['session', 'concepts'],
        message: 'A summary requires at least one concept.',
      });
    }
  });

export type ValidatedExamRequest = z.infer<typeof examRequestSchema>;

/* ------------------------------------------------------------------ *
 * AI response validation — every Gemini payload is parsed with this.
 * ------------------------------------------------------------------ */

export const diagnosisSchema = z.object({
  correct: z.array(z.string().max(500)).max(10),
  incorrect: z.array(z.string().max(500)).max(10),
  missing: z.array(z.string().max(500)).max(10),
  misconceptions: z.array(z.string().max(500)).max(8),
});

export const sessionSummarySchema = z.object({
  headline: z.string().min(1).max(300),
  narrative: z.string().min(1).max(2500),
  strengths: z.array(z.string().max(500)).max(10),
  remainingGaps: z.array(z.string().max(500)).max(10),
  nextSteps: z.array(z.string().max(500)).max(10),
});

/** Silent memory saves the examiner may propose alongside a response. */
export const memoryCandidateSchema = z.object({
  category: z.enum(MEMORY_CATEGORIES),
  key: z.string().min(1).max(60),
  value: z.string().min(1).max(380),
});

export const examResponseSchema = z
  .object({
    kind: z.enum(['question', 'mastered', 'hint', 'summary']),
    question: z.string().max(4000),
    diagnosis: diagnosisSchema,
    criteria: z.array(criterionSchema).max(LIMITS.maxCriteria),
    confidence: z.number().min(0).max(1),
    mastered: z.boolean(),
    acknowledgment: z.string().max(2000),
    limitations: z.array(z.string().max(500)).max(8),
    hint: z.string().max(2000),
    summary: sessionSummarySchema.optional(),
    memories: z.array(memoryCandidateSchema).max(MAX_MEMORIES_PER_TURN).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'question' && !value.question.trim()) {
      ctx.addIssue({ code: 'custom', path: ['question'], message: 'A question requires text.' });
    }
    if (value.kind === 'hint' && !value.hint.trim() && !value.question.trim()) {
      ctx.addIssue({ code: 'custom', path: ['hint'], message: 'A hint requires text.' });
    }
    if (value.kind === 'mastered' && !value.acknowledgment.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['acknowledgment'],
        message: 'Mastery requires a written acknowledgement.',
      });
    }
    if (value.kind === 'summary' && !value.summary) {
      ctx.addIssue({
        code: 'custom',
        path: ['summary'],
        message: 'A summary action must return a summary object.',
      });
    }
    if (value.mastered && value.kind !== 'mastered') {
      ctx.addIssue({
        code: 'custom',
        path: ['mastered'],
        message: '`mastered: true` must be paired with `kind: "mastered"`.',
      });
    }
  });

export type ValidatedExamResponse = z.infer<typeof examResponseSchema>;

/**
 * Strips code fences / surrounding prose that models occasionally emit even
 * when constrained output is requested, then parses JSON.
 */
export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  const candidate = start >= 0 && end > start ? unfenced.slice(start, end + 1) : unfenced;
  return JSON.parse(candidate);
}
