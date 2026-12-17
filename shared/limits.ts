/** Hard limits enforced while building and validating examination turns. */

export const LIMITS = {
  /** Max concepts per examination. */
  maxConcepts: 24,
  /** Max characters for a single concept title. */
  maxConceptTitle: 300,
  /** Max characters for per-concept learner notes. */
  maxConceptNotes: 6000,
  /** Max characters for shared reference notes / textbook excerpt. */
  maxReferenceNotes: 8000,
  /** Max characters of a learner answer accepted per turn. */
  maxAnswerChars: 8000,
  /** Max Q/A turns replayed to the model for the current concept. */
  maxHistoryTurns: 12,
  /** Max criteria in a rubric. */
  maxCriteria: 12,
  /** Max concepts replayed to the model as session context. */
  maxSessionConcepts: 40,
  /** Max characters of the question echoed back for evaluation. */
  maxQuestionChars: 4000,
  /** Max tokens the model may spend on one evaluation. */
  maxOutputTokens: 1800,
  /** Per-turn time budget against Gemini. Free-tier models can be slow. */
  defaultTurnTimeoutMs: 60_000,
  /** A concept cannot be mastered with evaluator confidence below this. */
  masteryMinConfidence: 0.7,
  /** Max sessions kept in localStorage. */
  maxStoredSessions: 20,
  /** Max turns persisted per concept. */
  maxStoredTurnsPerConcept: 40,
} as const;

export const DEFAULT_MODEL = 'gemini-3.8-flash';

/** Maps a raw provider/HTTP failure onto a stable, non-leaking error code. */
export type ErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'provider_error'
  | 'invalid_ai_response'
  | 'timeout'
  | 'network'
  | 'internal';

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  bad_request: 'The request was rejected as invalid.',
  unauthorized: 'No usable Gemini API key. Add one on the setup screen to continue.',
  rate_limited: 'Every configured Gemini key is rate-limited right now.',
  provider_unavailable: 'Gemini is temporarily unavailable. Please retry.',
  provider_error: 'Gemini returned an error. Please retry.',
  invalid_ai_response: 'The examiner produced an unusable response. Please retry.',
  timeout: 'The examiner took too long to respond. Please retry.',
  network: 'Could not reach Gemini. Check your connection and retry.',
  internal: 'Something went wrong. Please retry.',
};
