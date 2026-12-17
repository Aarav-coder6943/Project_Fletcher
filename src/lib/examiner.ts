/**
 * The examination engine, running entirely in the browser.
 *
 * One turn = validate the request → build the prompt → call Gemini's
 * Generative Language API directly with a learner-supplied key → validate
 * the model output → reconcile the rubric → apply the mastery guard rails.
 *
 * Every network call goes through an injected `fetch` so tests can mock the
 * provider; the running app always uses the real configured backend
 * (https://generativelanguage.googleapis.com).
 */
import { LIMITS, type ErrorCode } from '@shared/limits';
import { applyMasteryPolicy, normaliseKind, reconcileCriteria } from '@shared/mastery';
import {
  EXAMINER_RESPONSE_SCHEMA,
  buildMemoryBlock,
  buildSystemInstruction,
  buildTimeContext,
  buildUserPayload,
} from '@shared/prompt';
import { examRequestSchema, examResponseSchema, parseModelJson } from '@shared/schemas';
import type { ValidatedExamRequest } from '@shared/schemas';
import type { ExamRequest, ExamResponse } from '@shared/types';
import { stripUntrustedMarkers } from '@shared/untrusted';

const BASE =
  ((import.meta.env.VITE_GEMINI_BASE as string | undefined) ?? 'https://generativelanguage.googleapis.com/v1beta').replace(
    /\/+$/,
    '',
  );

/** Exact REST endpoint for one structured generation. */
export function generateContentUrl(model: string): string {
  return `${BASE}/models/${encodeURIComponent(model)}:generateContent`;
}

/** Lists the models a key may call — validates the key, costs no tokens. */
export const LIST_MODELS_URL = `${BASE}/models`;

export type FailureKind = Exclude<ErrorCode, 'internal'> | 'cancelled';

export interface ExaminerErrorInfo {
  status?: number;
  retryable?: boolean;
  retryAfterSec?: number;
  detail?: string;
}

export class ExaminerError extends Error {
  readonly kind: FailureKind;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSec?: number;
  /** Safe-to-display extra context (provider messages are sanitised). */
  readonly detail?: string;

  constructor(kind: FailureKind, message: string, info: ExaminerErrorInfo = {}) {
    super(message);
    this.name = 'ExaminerError';
    this.kind = kind;
    this.status = info.status ?? 0;
    this.retryable = info.retryable ?? false;
    if (info.retryAfterSec !== undefined) this.retryAfterSec = info.retryAfterSec;
    if (info.detail !== undefined) this.detail = info.detail;
  }
}

export interface TurnContext {
  fetchImpl?: typeof fetch;
  apiKey: string;
  model: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Current local date/time, injected as context (Jarvis-style). Tests pin it. */
  now?: Date;
  /** Pre-formatted learner-profile text; empty means the profile is empty. */
  learnerMemory?: string;
}

/** Strips anything key-shaped and bounds length before a message reaches the UI. */
function sanitise(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const clean = text
    .replace(/AIza[A-Za-z0-9_-]{10,}/g, '[redacted]')
    .replace(/AQ\.[A-Za-z0-9._-]{10,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > 180 ? `${clean.slice(0, 177)}…` : clean || undefined;
}

/** Parses Gemini's RetryInfo.retryDelay ("45s", "1.5s", "500ms"). */
function parseRetryDelay(raw: unknown): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s)?$/.exec(raw.trim());
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return match[2] === 'ms' ? Math.ceil(value) : Math.ceil(value * 1000);
}

interface GeminiErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<Record<string, unknown>>;
  };
}

/** Maps an HTTP failure from Gemini onto a stable, non-leaking classification. */
function classifyFailure(
  httpStatus: number,
  body: GeminiErrorBody | null,
  response: Response,
): ExaminerError {
  const err = body?.error;
  const gStatus = typeof err?.status === 'string' ? err.status : '';
  const message = sanitise(err?.message);

  let retryAfterMs: number | undefined;
  const header = response.headers.get('retry-after');
  if (header) {
    const seconds = Number.parseFloat(header);
    if (Number.isFinite(seconds) && seconds > 0) retryAfterMs = Math.ceil(seconds * 1000);
  }
  if (retryAfterMs === undefined && Array.isArray(err?.details)) {
    const retryInfo = err.details.find((d) => d['@type'] === 'type.googleapis.com/google.rpc.RetryInfo');
    retryAfterMs = parseRetryDelay(retryInfo?.retryDelay);
  }
  const retryAfterSec = retryAfterMs !== undefined ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : undefined;

  // Quota exhaustion — HTTP 429 normally, but Google also uses 403 with
  // RESOURCE_EXHAUSTED. Either way the key is fine, it is just throttled.
  if (httpStatus === 429 || gStatus === 'RESOURCE_EXHAUSTED') {
    return new ExaminerError('rate_limited', 'Gemini rate limit reached for this key.', {
      status: httpStatus,
      retryable: true,
      ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
      ...(message ? { detail: message } : {}),
    });
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return new ExaminerError('unauthorized', 'Gemini rejected this API key.', {
      status: httpStatus,
      retryable: false,
      ...(message ? { detail: message } : {}),
    });
  }

  if (httpStatus === 400) {
    if (/API[_ ]key/i.test(message ?? '')) {
      return new ExaminerError('unauthorized', 'Gemini rejected this API key.', {
        status: httpStatus,
        retryable: false,
        ...(message ? { detail: message } : {}),
      });
    }
    return new ExaminerError('bad_request', 'Gemini rejected the request as invalid.', {
      status: httpStatus,
      retryable: false,
      ...(message ? { detail: message } : {}),
    });
  }

  if (httpStatus >= 500) {
    return new ExaminerError('provider_unavailable', 'Gemini is temporarily unavailable.', {
      status: httpStatus,
      retryable: true,
      ...(message ? { detail: message } : {}),
    });
  }

  return new ExaminerError('provider_error', 'Gemini returned an error.', {
    status: httpStatus,
    retryable: false,
    ...(message ? { detail: message } : {}),
  });
}

interface HttpOutcome {
  data?: unknown;
  error?: ExaminerError;
}

/** One HTTP round-trip with timeout + outer-abort handling. */
async function requestJson(
  url: string,
  init: RequestInit,
  ctx: TurnContext,
): Promise<HttpOutcome> {
  const fetchImpl = ctx.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ctx.timeoutMs);
  const onOuterAbort = () => controller.abort();
  ctx.signal?.addEventListener('abort', onOuterAbort, { once: true });

  try {
    const response = await fetchImpl(url, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': ctx.apiKey,
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      let body: GeminiErrorBody | null = null;
      try {
        body = (await response.json()) as GeminiErrorBody;
      } catch {
        body = null;
      }
      return { error: classifyFailure(response.status, body, response) };
    }

    try {
      return { data: await response.json() };
    } catch {
      return {
        error: new ExaminerError('invalid_ai_response', 'Gemini returned a non-JSON body.', {
          status: response.status,
          retryable: false,
        }),
      };
    }
  } catch (error) {
    if (ctx.signal?.aborted) {
      return {
        error: new ExaminerError('cancelled', 'The request was cancelled.', { retryable: false }),
      };
    }
    if (timedOut) {
      return {
        error: new ExaminerError('timeout', 'Gemini took too long to respond.', { retryable: true }),
      };
    }
    const message = sanitise((error as Error | undefined)?.message);
    return {
      error: new ExaminerError('network', 'Could not reach Gemini.', {
        retryable: true,
        ...(message ? { detail: message } : {}),
      }),
    };
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** Rejects malformed examination turns before anything is sent anywhere. */
export function validateExamRequest(request: ExamRequest): ValidatedExamRequest {
  const parsed = examRequestSchema.safeParse(request);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = (issue?.path ?? []).join('.') || 'root';
    throw new ExaminerError('bad_request', 'The examination request is invalid.', {
      status: 400,
      retryable: false,
      detail: `${path}: ${issue.message ?? 'invalid value'}`,
    });
  }
  // Defence in depth: the schema already bounds every field, the clamps keep
  // the prompt within budget even if a limit changes.
  const value = parsed.data;
  return {
    ...value,
    concept: { ...value.concept, notes: value.concept.notes?.slice(0, LIMITS.maxConceptNotes) },
    referenceNotes: value.referenceNotes?.slice(0, LIMITS.maxReferenceNotes),
    answer: value.answer?.slice(0, LIMITS.maxAnswerChars),
    question: value.question?.slice(0, LIMITS.maxQuestionChars),
    history: value.history.slice(-LIMITS.maxHistoryTurns),
    criteria: value.criteria.slice(0, LIMITS.maxCriteria),
    session: { concepts: value.session.concepts.slice(0, LIMITS.maxSessionConcepts) },
  };
}

function geminiBody(systemInstruction: string, prompt: string): Record<string, unknown> {
  return {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: EXAMINER_RESPONSE_SCHEMA,
      maxOutputTokens: LIMITS.maxOutputTokens,
    },
  };
}

interface CandidateShape {
  content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  finishReason?: string;
}
interface GenerateShape {
  candidates?: CandidateShape[];
  promptFeedback?: { blockReason?: string };
}

/** Pulls the raw text out of a generateContent payload. */
function extractText(data: unknown): { text: string; blockedReason?: string } {
  const payload = data as GenerateShape | null;
  const candidate = payload?.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    // A thinking model's private reasoning arrives as parts flagged
    // `thought: true`, ahead of the answer. Joining them would put that
    // reasoning in front of the JSON — Mark-LVI's _ReasoningFilter exists
    // for the same reason at the prose layer: a model's private thinking is
    // never content the reader asked for.
    .filter((part) => part.thought !== true)
    .map((part) => part.text ?? '')
    .join('');
  const blockedReason = payload?.promptFeedback?.blockReason ?? candidate?.finishReason;
  return {
    text,
    ...(text.trim() ? {} : blockedReason ? { blockedReason } : {}),
  };
}

function validateOutput(raw: string): { ok: true; value: ExamResponse } | { ok: false; error: string } {
  if (!raw.trim()) return { ok: false, error: 'The model returned no text.' };
  // Pasted study material goes out wrapped for the model; if any marker
  // echoes back into the reply it is machinery, not content — strip it
  // before parsing so it can never reach the screen or the voice.
  const text = stripUntrustedMarkers(raw);
  let parsed: unknown;
  try {
    parsed = parseModelJson(text);
  } catch {
    return { ok: false, error: 'Model output was not valid JSON.' };
  }
  const result = examResponseSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    return {
      ok: false,
      error: `Model output failed schema validation at ${(issue?.path ?? []).join('.') || 'root'}: ${issue?.message ?? 'unknown'}`,
    };
  }
  return { ok: true, value: result.data as ExamResponse };
}

async function generate(ctx: TurnContext, body: Record<string, unknown>): Promise<string> {
  const outcome = await requestJson(
    generateContentUrl(ctx.model),
    { method: 'POST', body: JSON.stringify(body) },
    ctx,
  );
  if (outcome.error) throw outcome.error;

  const { text, blockedReason } = extractText(outcome.data);
  if (!text.trim() && blockedReason) {
    throw new ExaminerError(
      'invalid_ai_response',
      'The model refused to answer this turn.',
      { retryable: false, detail: `Reason: ${sanitise(blockedReason) ?? 'blocked'}.` },
    );
  }
  return text;
}

/**
 * Runs one examination turn end to end.
 *
 * Throws `ExaminerError` on every failure path — it never resolves with an
 * unvalidated or unpolicy-checked payload.
 */
export async function runTurn(request: ExamRequest, ctx: TurnContext): Promise<ExamResponse> {
  const input = validateExamRequest(request);
  const systemInstruction = [
    ctx.now ? buildTimeContext(ctx.now) : null,
    ctx.learnerMemory?.trim() ? buildMemoryBlock(ctx.learnerMemory) : null,
    buildSystemInstruction(input.intensity),
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n');
  const prompt = buildUserPayload(input);

  let raw = await generate(ctx, geminiBody(systemInstruction, prompt));
  let outcome = validateOutput(raw);

  if (!outcome.ok) {
    // One bounded repair attempt: re-ask with the exact rejection reason.
    raw = await generate(
      ctx,
      geminiBody(
        systemInstruction,
        `${prompt}\n\nYour previous reply was rejected: ${outcome.error}\nReturn ONLY the JSON object, fully conforming to the schema.`,
      ),
    );
    outcome = validateOutput(raw);
  }

  if (!outcome.ok) {
    throw new ExaminerError('invalid_ai_response', 'The examiner produced an unusable response.', {
      status: 502,
      retryable: false,
      detail: outcome.error,
    });
  }

  const reconciled: ExamResponse = {
    ...outcome.value,
    criteria: reconcileCriteria(input.criteria, outcome.value.criteria),
  };
  const normalised = normaliseKind(reconciled);
  const { response } = applyMasteryPolicy(normalised, {
    action: input.action,
    conceptTitle: input.concept.title,
  });
  return response;
}

export type KeyCheck = 'valid' | 'invalid' | 'unknown';

export interface KeyVerification {
  status: KeyCheck;
  /** Generation models this key may call (empty when throttled/unknown). */
  models: string[];
}

/**
 * Extracts usable model ids from a `models.list` payload.
 *
 * Defensive by design: entries that declare `supportedGenerationMethods` must
 * include `generateContent` to be offered; entries without the field are
 * assumed usable. If nothing survives the filter, every name is returned
 * rather than an empty catalogue.
 */
export function parseModelIds(data: unknown): string[] {
  const raw = (data as { models?: unknown } | null)?.models;
  if (!Array.isArray(raw)) return [];

  const entries = raw.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    if (typeof record.name !== 'string') return [];
    const name = record.name.replace(/^models\//, '');
    if (!name) return [];
    const methods = Array.isArray(record.supportedGenerationMethods) ? record.supportedGenerationMethods : null;
    return [{ name, generate: methods === null || methods.includes('generateContent') }];
  });
  if (entries.length === 0) return [];

  const generative = entries.filter((entry) => entry.generate).map((entry) => entry.name);
  const chosen = generative.length > 0 ? generative : entries.map((entry) => entry.name);
  return Array.from(new Set(chosen)).sort().slice(0, 80);
}

/**
 * Verifies an API key AND lists the models it can use, in one request to
 * Google's models endpoint — no tokens are spent either way.
 * Network failures return status 'unknown' so an offline learner can still
 * save a key for later.
 */
export async function verifyKey(
  key: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<KeyVerification> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  const onOuterAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    const response = await fetchImpl(LIST_MODELS_URL, {
      method: 'GET',
      headers: { 'x-goog-api-key': key },
      signal: controller.signal,
    });
    // Throttled still proves the credential exists.
    if (response.status === 429) return { status: 'valid', models: [] };
    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        return { status: 'invalid', models: [] };
      }
      return { status: 'unknown', models: [] };
    }
    try {
      return { status: 'valid', models: parseModelIds(await response.json()) };
    } catch {
      return { status: 'valid', models: [] };
    }
  } catch {
    return { status: 'unknown', models: [] };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onOuterAbort);
  }
}
