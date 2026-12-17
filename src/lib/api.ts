/**
 * The typed examination client.
 *
 * Orchestrates one turn of the exam against Gemini, running directly in the
 * browser with the learner's own keys:
 *
 *  - picks the least-recently-used usable key (`@lib/keys`),
 *  - picks the next model rung for that key (`@lib/ladder`) — the learner's
 *    chosen model first, then their own verified catalogue,
 *  - rotates on quota (429 / RESOURCE_EXHAUSTED) and rejects (401/403),
 *  - steps the ladder when the MODEL is at fault (missing id, dry quota
 *    pool, a rung not answering) and keeps Fletcher's bounded retry — on
 *    the same rung — for everything else,
 *  - bounds retries for transient network / 5xx failures,
 *  - never resolves on failure — every path returns a validated ExamResponse
 *    or throws a typed ApiError.
 */
import { ERROR_MESSAGES, LIMITS, type ErrorCode } from '@shared/limits';
import { formatMemoryForPrompt } from '@shared/memory';
import type { ExamRequest, ExamResponse } from '@shared/types';
import { ExaminerError, runTurn } from '@lib/examiner';
import { loadMemory } from '@lib/memory';
import {
  DEFAULT_COOL_DOWN_MS,
  MAX_KEYS,
  coolKey,
  invalidateKey,
  loadKeys,
  loadModel,
  loadModelCatalog,
  markKeyUsed,
  pickKey,
  soonestRetryMs,
} from '@lib/keys';
import {
  MODEL_GONE_MS,
  MODEL_QUOTA_MS,
  MODEL_UNAVAILABLE_MS,
  buildLadder,
  coolModel,
  goneIsKeyScoped,
  isModelGone,
  pickRung,
} from '@lib/ladder';

export interface ApiErrorInfo {
  code: ErrorCode;
  status: number;
  retryable: boolean;
  retryAfterSec?: number;
  detail?: string;
}

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSec?: number;
  /** Sanitised provider context, kept separate from the message. */
  readonly detail?: string;

  constructor(info: ApiErrorInfo) {
    super(info.detail ? `${ERROR_MESSAGES[info.code]} ${info.detail}` : ERROR_MESSAGES[info.code]);
    this.name = 'ApiError';
    this.code = info.code;
    this.status = info.status;
    this.retryable = info.retryable;
    if (info.retryAfterSec !== undefined) this.retryAfterSec = info.retryAfterSec;
    if (info.detail !== undefined) this.detail = info.detail;
  }
}

export interface CallOptions {
  fetchImpl?: typeof fetch;
  /** Per-request timeout against Gemini. */
  timeoutMs?: number;
  /** Bounded retries for transient network / 5xx failures only. */
  maxRetries?: number;
  signal?: AbortSignal;
  /** Overrides the stored model id (tests / advanced use). */
  model?: string;
}

const DEFAULT_TIMEOUT_MS = LIMITS.defaultTurnTimeoutMs;
const DEFAULT_MAX_RETRIES = 1;

/**
 * Failures worth retrying automatically without changing anything else.
 * `timeout` is deliberately absent: silently waiting another full turn budget
 * compounds the delay — the learner sees a Retry button instead.
 */
const TRANSIENT_KINDS = new Set(['network', 'provider_unavailable']);

function toApiError(error: ExaminerError): ApiError {
  const info: ApiErrorInfo = {
    code: error.kind === 'cancelled' ? 'bad_request' : (error.kind as ErrorCode),
    status: error.status,
    retryable: error.retryable,
  };
  if (error.retryAfterSec !== undefined) info.retryAfterSec = error.retryAfterSec;
  if (error.detail !== undefined) info.detail = error.detail;
  return new ApiError(info);
}

function cancelled(): ApiError {
  return new ApiError({ code: 'bad_request', status: 0, retryable: false });
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Everything unusable means something specific — never a generic failure. */
function noUsableKeyError(): ApiError {
  const keys = loadKeys();
  if (keys.length === 0) {
    return new ApiError({
      code: 'unauthorized',
      status: 0,
      retryable: false,
      detail: 'Add a Gemini API key on the setup screen to begin.',
    });
  }
  if (keys.every((k) => k.invalid)) {
    return new ApiError({
      code: 'unauthorized',
      status: 0,
      retryable: false,
      detail: `All ${keys.length} configured key(s) were rejected by Gemini. Replace them on the setup screen.`,
    });
  }
  const retryAfterSec = Math.max(1, Math.ceil(soonestRetryMs() / 1000));
  const cooling = keys.filter((k) => !k.invalid).length;
  return new ApiError({
    code: 'rate_limited',
    status: 429,
    retryable: true,
    retryAfterSec,
    detail: `All ${cooling} key(s) are cooling down — try again in about ${retryAfterSec}s, or add another key.`,
  });
}

/**
 * Names the models a stepped ladder actually tried, on the final error only.
 * A single-rung turn comes back untouched — nothing changes for a learner
 * whose chosen model simply failed.
 */
function withTriedModels(error: ApiError, tried: readonly string[]): ApiError {
  if (tried.length < 2) return error;
  return new ApiError({
    code: error.code,
    status: error.status,
    retryable: error.retryable,
    ...(error.retryAfterSec !== undefined ? { retryAfterSec: error.retryAfterSec } : {}),
    detail: `${error.detail ? `${error.detail} ` : ''}Models tried: ${tried.join(', ')}.`,
  });
}

export async function callExaminer(
  request: ExamRequest,
  options: CallOptions = {},
): Promise<ExamResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const chosenModel = options.model ?? loadModel();

  // The ladder: the learner's choice first, then their verified catalogue.
  // Built once per turn — the cooldown store inside it is what changes
  // between turns, not the order of the rungs.
  const ladder = buildLadder(chosenModel, loadModelCatalog()?.models ?? []);
  /** `${keyId}::${model}` pairs already tried during THIS turn. */
  const attempted = new Set<string>();
  const triedModels: string[] = [];
  let lastModelFailure: ExaminerError | null = null;

  let transientAttempts = 0;
  // Safety net: every rotation marks a key unusable or a rung rested, so the
  // loop is already bounded by keys × rungs — this makes the bound explicit.
  let rotations = 0;

  for (;;) {
    if (options.signal?.aborted) throw cancelled();

    const key = pickKey();
    if (!key) throw noUsableKeyError();

    markKeyUsed(key.id);

    const rung = pickRung(ladder, attempted, key.id);
    if (!rung) {
      // Defensive: every rung was already attempted with this key.
      throw lastModelFailure
        ? withTriedModels(toApiError(lastModelFailure), triedModels)
        : noUsableKeyError();
    }
    attempted.add(`${key.id}::${rung}`);
    if (!triedModels.includes(rung)) triedModels.push(rung);
    if (rung !== ladder[0]) {
      console.warn(`[Fletcher] ${ladder[0]} is resting — continuing on ${rung}.`);
    }

    try {
      return await runTurn(request, {
        fetchImpl: options.fetchImpl,
        apiKey: key.key,
        model: rung,
        timeoutMs,
        signal: options.signal,
        // The learner profile rides into the system instruction, not the
        // request payload — mirroring how the original Jarvis composes its
        // session config (time context + memory + core prompt).
        now: new Date(),
        learnerMemory: formatMemoryForPrompt(loadMemory()),
      });
    } catch (error) {
      if (!(error instanceof ExaminerError)) {
        const wrapped = new ApiError({
          code: 'internal',
          status: 0,
          retryable: false,
          detail: 'The examination could not continue.',
        });
        throw wrapped;
      }

      if (error.kind === 'cancelled') throw cancelled();

      if (error.kind === 'rate_limited') {
        // Google's own wait when it names one; Mark-LVI's five-minute quota
        // tier when it does not. Scoped to THIS key — quota is per project
        // per model, so the same rung may still answer for another key.
        const modelWaitMs =
          error.retryAfterSec !== undefined ? error.retryAfterSec * 1000 : MODEL_QUOTA_MS;
        coolModel(rung, Date.now() + modelWaitMs, key.id);
        rotations += 1;
        if (rotations > MAX_KEYS) throw withTriedModels(toApiError(error), triedModels);
        lastModelFailure = error;
        // The key is parked only once this key's ladder is exhausted; with
        // rungs left, the next attempt continues on the next model.
        if (!ladder.some((model) => !attempted.has(`${key.id}::${model}`))) {
          const waitMs =
            error.retryAfterSec !== undefined ? error.retryAfterSec * 1000 : DEFAULT_COOL_DOWN_MS;
          coolKey(key.id, Date.now() + waitMs);
        }
        continue; // straight on to the next usable key or rung
      }

      if (isModelGone(error)) {
        // The MODEL is at fault, not the key — checked before the key branch
        // because a403 that names a model wears a key-shaped status. A
        // missing id rests for everybody; a refusal THIS key received rests
        // for this key only (see goneIsKeyScoped). Step aside when a rung
        // remains, otherwise say what was tried.
        const keyScoped = goneIsKeyScoped(error);
        coolModel(rung, Date.now() + MODEL_GONE_MS, keyScoped ? key.id : undefined);
        rotations += 1;
        lastModelFailure = error;
        const moreRungs = ladder.some((model) => !attempted.has(`${key.id}::${model}`));
        if (moreRungs && rotations <= MAX_KEYS) continue;
        // A model refusal is not a dead credential: reporting it as "no usable
        // key" would send the learner to re-add keys that were never the
        // problem.
        if (error.kind === 'unauthorized') {
          throw withTriedModels(
            new ApiError({ code: 'bad_request', status: error.status, retryable: false, detail: error.detail }),
            triedModels,
          );
        }
        throw withTriedModels(toApiError(error), triedModels);
      }

      if (error.kind === 'unauthorized') {
        // Not model-shaped: the credential itself was rejected.
        invalidateKey(key.id);
        rotations += 1;
        if (rotations > MAX_KEYS) throw withTriedModels(toApiError(error), triedModels);
        continue; // the credential is the problem — rotate
      }

      if (error.kind === 'timeout') {
        // One clear, honest wait — never a hidden second one. The ladder
        // deliberately does not step here: another rung would spend another
        // full turn budget in secret.
        throw withTriedModels(
          new ApiError({
            code: 'timeout',
            status: error.status,
            retryable: true,
            detail: `Limit: ${Math.ceil(timeoutMs / 1000)}s. Free-tier models can be slow at peak times — wait a moment and retry, or pick a lighter model in setup.`,
          }),
          triedModels,
        );
      }

      if (TRANSIENT_KINDS.has(error.kind)) {
        if (error.kind === 'provider_unavailable') {
          // Mark-LVI rests a rung that is not answering for thirty minutes —
          // a504 measured fourteen seconds, and paying that in front of every
          // later turn is what the tier exists to prevent. With a fresh rung
          // left the ladder steps past it; 5xx is usually service-wide, so
          // the rest is global.
          coolModel(rung, Date.now() + MODEL_UNAVAILABLE_MS);
          const nextRung = ladder.some((model) => !attempted.has(`${key.id}::${model}`));
          if (nextRung) {
            rotations += 1;
            lastModelFailure = error;
            if (rotations <= MAX_KEYS) continue;
            throw withTriedModels(toApiError(error), triedModels);
          }
        }
        // No fresh rung — or a dropped connection, which is nobody's model's
        // fault. Release this rung so the bounded retry re-uses the SAME one:
        // a retry that silently changes model is not a retry.
        attempted.delete(`${key.id}::${rung}`);
        if (transientAttempts >= maxRetries) throw withTriedModels(toApiError(error), triedModels);
        transientAttempts += 1;
        await delay(Math.min(2000, 400 * transientAttempts), options.signal);
        continue;
      }

      // bad_request / provider_error / invalid_ai_response: retrying with the
      // same request would only repeat the failure.
      throw withTriedModels(toApiError(error), triedModels);
    }
  }
}
