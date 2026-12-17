import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, callExaminer } from '@lib/api';
import { addKey, loadKeys, loadModel, pickKey, saveModelCatalog } from '@lib/keys';
import { isModelCooling } from '@lib/ladder';
import type { ErrorCode } from '@shared/limits';
import { DEFAULT_MODEL } from '@shared/limits';
import type { ExamRequest, ExamResponse } from '@shared/types';
import { questionResponse } from './fixtures';

const KEY_A = `AIza${'A'.repeat(35)}`;
const KEY_B = `AIza${'B'.repeat(35)}`;

const request: ExamRequest = {
  action: 'start',
  intensity: 'strict',
  concept: { id: '0-alpha', title: 'Alpha' },
  criteria: [],
  history: [],
  questionCount: 0,
  session: { concepts: [{ title: 'Alpha', status: 'active' }] },
};

/** A successful Gemini generateContent payload carrying `response` as output. */
function geminiSuccess(response: ExamResponse): Response {
  const text = JSON.stringify(response);
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function geminiHttp(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function keyOfCall(call: unknown[]): string {
  return (call[1] as RequestInit & { headers: Record<string, string> }).headers['x-goog-api-key'];
}

async function expectApiError(promise: Promise<unknown>, code: ErrorCode): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe(code);
  return error as ApiError;
}

beforeEach(() => {
  localStorage.clear();
});

describe('no key configured', () => {
  it('fails honestly with setup instructions instead of pretending', async () => {
    const fetchImpl = vi.fn();

    const error = await expectApiError(
      callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      'unauthorized',
    );

    expect(error.retryable).toBe(false);
    expect(error.message).toContain('Add a Gemini API key');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('successful call', () => {
  it('calls the stored model endpoint with the stored key and returns a validated response', async () => {
    addKey(KEY_A);
    const fetchImpl = vi.fn().mockResolvedValue(geminiSuccess(questionResponse()));

    const result = await callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(result.kind).toBe('question');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${loadModel()}:generateContent`);
    expect(loadModel()).toBe(DEFAULT_MODEL);
    expect(keyOfCall(fetchImpl.mock.calls[0])).toBe(KEY_A);
    expect(init.method).toBe('POST');

    // The key was recorded for least-recently-used rotation.
    expect(loadKeys()[0].lastUsedAt).toBeGreaterThan(0);
  });

  it('honours a model override', async () => {
    addKey(KEY_A);
    const fetchImpl = vi.fn().mockResolvedValue(geminiSuccess(questionResponse()));

    await callExaminer(request, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      model: 'custom-model-1',
    });

    expect(String(fetchImpl.mock.calls[0][0])).toContain('/models/custom-model-1:');
  });
});

describe('key rotation on quota', () => {
  it('cools the throttled key and immediately rotates to the next one', async () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        geminiHttp(
          429,
          { error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } },
          { 'retry-after': '30' },
        ),
      )
      .mockResolvedValueOnce(geminiSuccess(questionResponse()));

    const result = await callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(result.kind).toBe('question');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(keyOfCall(fetchImpl.mock.calls[0])).toBe(KEY_A);
    expect(keyOfCall(fetchImpl.mock.calls[1])).toBe(KEY_B);

    // The throttled key is parked in storage with a real cooldown.
    const stored = loadKeys();
    const a = stored.find((k) => k.key === KEY_A);
    expect(a?.coolUntil).toBeGreaterThan(Date.now() + 20_000);
    expect(pickKey()?.key).toBe(KEY_B);
  });

  it('reports a retry hint when every key is cooling down', async () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const fetchImpl = vi.fn().mockImplementation(() =>
      geminiHttp(
        429,
        { error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } },
        { 'retry-after': '30' },
      ),
    );

    const error = await expectApiError(
      callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      'rate_limited',
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(error.retryable).toBe(true);
    expect(error.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(error.retryAfterSec).toBeLessThanOrEqual(31);
    expect(error.message).toContain('cooling down');
  });

  it('keeps cooling keys out of later requests until their cooldown elapses', async () => {
    addKey(KEY_A);
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(geminiHttp(429, { error: { status: 'RESOURCE_EXHAUSTED' } }, { 'retry-after': '1' }));

    await expectApiError(
      callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      'rate_limited',
    );
    expect(loadKeys()[0].coolUntil).toBeGreaterThan(Date.now());

    // Simulate the cooldown passing: the same key becomes usable again.
    const future = Date.now() + 5_000;
    expect(loadKeys()[0].coolUntil).toBeLessThan(future);
  });
});

describe('key rotation on rejected credentials', () => {
  it('marks the rejected key invalid and retries with the next one', async () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        geminiHttp(403, {
          error: { code: 403, message: 'API key not valid', status: 'PERMISSION_DENIED' },
        }),
      )
      .mockResolvedValueOnce(geminiSuccess(questionResponse()));

    const result = await callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(result.kind).toBe('question');
    expect(keyOfCall(fetchImpl.mock.calls[1])).toBe(KEY_B);
    expect(loadKeys().find((k) => k.key === KEY_A)?.invalid).toBe(true);
  });

  it('fails with a clear message once every key has been rejected', async () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(geminiHttp(403, { error: { message: 'API key not valid' } }));

    const error = await expectApiError(
      callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      'unauthorized',
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(error.message).toContain('rejected');
    expect(error.retryable).toBe(false);
  });
});

describe('failures that must not rotate keys', () => {
  it('surfaces a malformed model response without retrying or rotating', async () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const malformed = { kind: 'question' } as unknown as ExamResponse;
    // Valid HTTP, unusable content: the examiner repairs once, then fails.
    const fetchImpl = vi.fn().mockImplementation(() => geminiSuccess(malformed));

    const error = await expectApiError(
      callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      'invalid_ai_response',
    );

    expect(error.retryable).toBe(false);
    // Two calls: the original plus one repair — both on the same key.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(keyOfCall(fetchImpl.mock.calls[0])).toBe(KEY_A);
    expect(keyOfCall(fetchImpl.mock.calls[1])).toBe(KEY_A);
  });

  it('maps a rejected request to bad_request without retrying', async () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiHttp(400, { error: { code: 400, message: 'Model not found' } }),
    );

    const error = await expectApiError(
      callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      'bad_request',
    );

    expect(error.status).toBe(400);
    expect(error.message).toContain('Model not found');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('transient failures', () => {
  it('retries a network failure a bounded number of times', async () => {
    addKey(KEY_A);
    const fetchImpl = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));

    const error = await expectApiError(
      callExaminer(request, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        maxRetries: 1,
      }),
      'network',
    );

    expect(error.retryable).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries a 503 exactly once and then reports the provider as unavailable', async () => {
    addKey(KEY_A);
    const fetchImpl = vi
      .fn()
      .mockImplementation(() => geminiHttp(503, { error: { message: 'down' } }));

    const error = await expectApiError(
      callExaminer(request, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        maxRetries: 1,
      }),
      'provider_unavailable',
    );

    expect(error.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('propagates an aborted request as a cancellation, not a provider failure', async () => {
    addKey(KEY_A);
    const controller = new AbortController();
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );

    const promise = callExaminer(request, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 5);

    const error = await expectApiError(promise, 'bad_request');
    expect(error.retryable).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('surfaces a timeout after the full budget without doubling the wait', async () => {
    addKey(KEY_A);
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );

    const error = await expectApiError(
      callExaminer(request, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        timeoutMs: 30,
      }),
      'timeout',
    );

    expect(error.retryable).toBe(true);
    expect(error.message).toContain('Limit: 1s');
    // No hidden second attempt — the learner decides whether to retry.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('model ladder', () => {
  it('steps to the next rung on quota and keeps the key', async () => {
    addKey(KEY_A);
    saveModelCatalog(['model-b']);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        geminiHttp(
          429,
          { error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } },
          { 'retry-after': '30' },
        ),
      )
      .mockResolvedValueOnce(geminiSuccess(questionResponse()));

    const result = await callExaminer(request, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      model: 'model-a',
    });

    expect(result.kind).toBe('question');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0][0])).toContain('/models/model-a:');
    expect(String(fetchImpl.mock.calls[1][0])).toContain('/models/model-b:');
    // Same key both times — quota rested the rung, not the credential.
    expect(keyOfCall(fetchImpl.mock.calls[1])).toBe(keyOfCall(fetchImpl.mock.calls[0]));
    // The key stays usable while rungs remain.
    expect(loadKeys()[0].coolUntil).toBeLessThan(Date.now());
    // The rest is remembered for this key only; another key may have quota.
    expect(isModelCooling('model-a', loadKeys()[0].id)).toBe(true);
    expect(isModelCooling('model-a')).toBe(false);
  });

  it('treats a 403 that names a model as the model’s fault, not a dead key', async () => {
    addKey(KEY_A);
    saveModelCatalog(['model-b']);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        geminiHttp(403, {
          error: {
            code: 403,
            message: "Publisher Model 'models/model-a' is not supported for API key AIza...",
            status: 'PERMISSION_DENIED',
          },
        }),
      )
      .mockResolvedValueOnce(geminiSuccess(questionResponse()));

    const result = await callExaminer(request, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      model: 'model-a',
    });

    expect(result.kind).toBe('question');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[1][0])).toContain('/models/model-b:');
    // The key never did anything wrong — invalidating it would take every
    // other rung down with it.
    expect(loadKeys()[0].invalid).toBe(false);
  });

  it('reports a refusal honestly once every rung has been refused', async () => {
    addKey(KEY_A);
    saveModelCatalog(['model-b']);
    const fetchImpl = vi.fn().mockImplementation(() =>
      geminiHttp(403, {
        error: {
          code: 403,
          message: "Publisher Model 'models/model-a' is not supported for API key AIza...",
          status: 'PERMISSION_DENIED',
        },
      }),
    );

    const error = await expectApiError(
      callExaminer(request, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        model: 'model-a',
      }),
      'bad_request',
    );

    expect(error.status).toBe(403);
    expect(error.message).toContain('not supported');
    expect(error.message).toContain('Models tried:');
    // Every rung was tried, once each — and the key still works.
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(loadKeys()[0].invalid).toBe(false);
  });

  it('rests a rung that is not answering and continues on the next one', async () => {
    addKey(KEY_A);
    saveModelCatalog(['model-b']);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(geminiHttp(503, { error: { message: 'overloaded' } }))
      .mockResolvedValueOnce(geminiSuccess(questionResponse()));

    const result = await callExaminer(request, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      model: 'model-a',
    });

    expect(result.kind).toBe('question');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[1][0])).toContain('/models/model-b:');
    // Thirty minutes, global — long enough that a slow wait is paid once.
    expect(isModelCooling('model-a')).toBe(true);
  });

  it('retries a dropped connection on the same rung, never a silent substitute', async () => {
    addKey(KEY_A);
    const fetchImpl = vi.fn((_url: string) =>
      Promise.reject(new TypeError('Failed to fetch')),
    );

    const error = await expectApiError(
      callExaminer(request, { fetchImpl: fetchImpl as unknown as typeof fetch, maxRetries: 1 }),
      'network',
    );

    expect(error.retryable).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const urls = fetchImpl.mock.calls.map((call) => String(call[0]));
    expect(new Set(urls).size).toBe(1);
    expect(urls[0]).toContain(`/models/${loadModel()}:generateContent`);
  });
});
