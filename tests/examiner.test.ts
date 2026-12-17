import { describe, expect, it, vi } from 'vitest';
import {
  ExaminerError,
  parseModelIds,
  runTurn,
  generateContentUrl,
  validateExamRequest,
  verifyKey,
} from '@lib/examiner';
import type { ExamRequest } from '@shared/types';
import { LIMITS } from '@shared/limits';
import { baseCriteria, masteredResponse, questionResponse, summaryResponse } from './fixtures';

const MODEL = 'gemini-3.8-flash';
const API_KEY = `AIza${'A'.repeat(35)}`;

const VALID_REQUEST: ExamRequest = {
  action: 'start',
  intensity: 'strict',
  concept: { id: '0-alpha', title: 'Alpha' },
  criteria: [],
  history: [],
  questionCount: 0,
  session: { concepts: [{ title: 'Alpha', status: 'active' }] },
};

function ctx(fetchImpl: typeof fetch, overrides: Partial<Parameters<typeof runTurn>[1]> = {}) {
  return { fetchImpl, apiKey: API_KEY, model: MODEL, timeoutMs: 2000, ...overrides };
}

/** A successful Gemini generateContent payload carrying `text` as output. */
function geminiText(text: string): Response {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function geminiHttp(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

async function expectFailure(promise: Promise<unknown>, kind: ExaminerError['kind']): Promise<ExaminerError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ExaminerError);
  expect((error as ExaminerError).kind).toBe(kind);
  return error as ExaminerError;
}

describe('request validation', () => {
  it('rejects an answer turn with no answer before any network call', async () => {
    const fetchImpl = vi.fn();
    const error = await expectFailure(
      runTurn({ ...VALID_REQUEST, action: 'answer' }, ctx(fetchImpl as unknown as typeof fetch)),
      'bad_request',
    );
    expect(error.detail).toContain('answer');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects a summary with no concepts', async () => {
    const fetchImpl = vi.fn();
    await expectFailure(
      runTurn(
        { ...VALID_REQUEST, action: 'summary', session: { concepts: [] } },
        ctx(fetchImpl as unknown as typeof fetch),
      ),
      'bad_request',
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects an unknown intensity with the failing path in the detail', async () => {
    const error = await expectFailure(
      Promise.resolve().then(() =>
        validateExamRequest({ ...VALID_REQUEST, intensity: 'hostile' as 'strict' }),
      ),
      'bad_request',
    );
    expect(error.detail).toContain('intensity');
  });

  it('rejects oversized fields instead of shipping them to the model', () => {
    expect(() =>
      validateExamRequest({
        ...VALID_REQUEST,
        answer: 'x'.repeat(LIMITS.maxAnswerChars + 1),
      }),
    ).toThrow(ExaminerError);
  });
});

describe('successful turn', () => {
  it('calls Gemini directly with the key, schema and prompt, and returns a validated response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(geminiText(JSON.stringify(questionResponse())));

    const result = await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));

    expect(result.kind).toBe('question');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(generateContentUrl(MODEL));
    expect(url).toContain('/models/gemini-3.8-flash:generateContent');
    expect(init.method).toBe('POST');
    expect(init.headers['x-goog-api-key']).toBe(API_KEY);
    expect(init.headers['content-type']).toBe('application/json');

    const body = JSON.parse(init.body);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseSchema).toBeTruthy();
    expect(body.systemInstruction.parts[0].text).toContain('FLETCHER');
    expect(body.contents[0].parts[0].text).toContain('Alpha');
    // The raw key never appears in the prompt itself.
    expect(init.body).not.toContain(API_KEY);
  });

  it('accepts JSON wrapped in a code fence', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(geminiText('```json\n' + JSON.stringify(questionResponse()) + '\n```'));

    const result = await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));
    expect(result.kind).toBe('question');
  });

  it('injects time and learner-memory context ahead of the persona, Jarvis-style', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiText(
        JSON.stringify(
          questionResponse({
            memories: [{ category: 'goals', key: 'exam_date', value: 'February mock' }],
          }),
        ),
      ),
    );

    const result = await runTurn(
      VALID_REQUEST,
      ctx(fetchImpl as unknown as typeof fetch, {
        now: new Date('2030-03-20T10:00:00Z'),
        learnerMemory:
          '[WHAT YOU KNOW ABOUT THIS LEARNER — use naturally, never recite like a list]\nAbout the learner:\n  - name: Aarav',
      }),
    );

    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    const instruction = body.systemInstruction.parts[0].text;
    // Order matters: time first, then memory, then the examiner persona.
    expect(instruction).toContain('[CURRENT DATE & TIME]');
    expect(instruction).toContain('WHAT YOU KNOW ABOUT THIS LEARNER');
    expect(instruction).toContain('FLETCHER');
    expect(instruction.indexOf('[CURRENT DATE')).toBeLessThan(instruction.indexOf('FLETCHER'));
    // The memory save rides through the pipeline untouched (the app applies it).
    expect(result.memories).toEqual([
      { category: 'goals', key: 'exam_date', value: 'February mock' },
    ]);
  });

  it('omits the memory and time blocks when none is supplied', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(geminiText(JSON.stringify(questionResponse())));

    await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));

    const instruction = JSON.parse(fetchImpl.mock.calls[0][1].body).systemInstruction.parts[0]
      .text;
    expect(instruction).not.toContain('[CURRENT DATE & TIME]');
    expect(instruction).not.toContain('WHAT YOU KNOW ABOUT THIS LEARNER');
  });
});

describe('mastery guard rails in the pipeline', () => {
  it('downgrades an over-claimed mastery to a targeted follow-up question', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiText(
        JSON.stringify(
          masteredResponse({ confidence: 0.95, criteria: baseCriteria('failed') }),
        ),
      ),
    );

    const result = await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));
    expect(result.kind).toBe('question');
    expect(result.mastered).toBe(false);
    expect(result.question).toContain('Alpha');
  });

  it('downgrades low-confidence mastery even when the rubric is green', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(geminiText(JSON.stringify(masteredResponse({ confidence: 0.3 }))));

    const result = await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));
    expect(result.kind).toBe('question');
    expect(result.mastered).toBe(false);
  });

  it('never masters a concept on the opening turn', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(geminiText(JSON.stringify(masteredResponse())));

    const result = await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));
    expect(result.kind).toBe('question');
    expect(result.mastered).toBe(false);
    expect(result.question).toContain('Alpha');
  });

  it('produces a summary only for an explicit summary action', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(geminiText(JSON.stringify(summaryResponse())));

    const result = await runTurn(
      { ...VALID_REQUEST, action: 'summary' },
      ctx(fetchImpl as unknown as typeof fetch),
    );
    expect(result.kind).toBe('summary');
  });
});

describe('unusable model output', () => {
  it('repairs once, then fails loudly instead of returning junk', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => geminiText('this is not json'));

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'invalid_ai_response',
    );
    expect(error.retryable).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(JSON.parse(fetchImpl.mock.calls[1][1].body).contents[0].parts[0].text)).toContain(
      'rejected',
    );
  });

  it('fails when the model returns valid JSON that breaks the schema', async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementation(() => geminiText(JSON.stringify({ kind: 'question' })));

    await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'invalid_ai_response',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reports a safety refusal without wasting a repair attempt', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'invalid_ai_response',
    );
    expect(error.detail).toContain('SAFETY');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects a non-JSON success body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response('<html>gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    );

    await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'invalid_ai_response',
    );
  });
});

describe('Gemini failure classification', () => {
  it('maps HTTP 429 to a retryable rate limit with the retry-after hint', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiHttp(
        429,
        { error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } },
        { 'retry-after': '45' },
      ),
    );

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'rate_limited',
    );
    expect(error.retryable).toBe(true);
    expect(error.retryAfterSec).toBe(45);
  });

  it('treats a 403 RESOURCE_EXHAUSTED as quota, reading RetryInfo for the wait', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiHttp(403, {
        error: {
          code: 403,
          message: 'Quota exceeded',
          status: 'RESOURCE_EXHAUSTED',
          details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '30s' }],
        },
      }),
    );

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'rate_limited',
    );
    expect(error.retryAfterSec).toBe(30);
  });

  it('maps a rejected credential to unauthorized', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiHttp(403, {
        error: { code: 403, message: 'API key not valid. Please pass a valid API key.', status: 'PERMISSION_DENIED' },
      }),
    );

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'unauthorized',
    );
    expect(error.retryable).toBe(false);
    // Key material never leaks into the surfaced message.
    expect(error.detail ?? '').not.toContain(API_KEY);
  });

  it('redacts key-shaped material in either format from provider messages', async () => {
    const leakyKey = `AQ.${'A'.repeat(30)}`;
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiHttp(403, {
        error: {
          code: 403,
          message: `API key ${leakyKey} was rejected for this project`,
          status: 'PERMISSION_DENIED',
        },
      }),
    );

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'unauthorized',
    );
    expect(error.detail).toContain('[redacted]');
    expect(error.detail ?? '').not.toContain(leakyKey);
  });

  it('classifies a 400 with an API-key complaint as unauthorized, other 400s as bad_request', async () => {
    const badKey = vi.fn().mockResolvedValue(
      geminiHttp(400, { error: { code: 400, message: 'API key invalid', status: 'INVALID_ARGUMENT' } }),
    );
    await expectFailure(
      runTurn(VALID_REQUEST, ctx(badKey as unknown as typeof fetch)),
      'unauthorized',
    );

    const badRequest = vi.fn().mockResolvedValue(
      geminiHttp(400, { error: { code: 400, message: 'Model not found', status: 'INVALID_ARGUMENT' } }),
    );
    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(badRequest as unknown as typeof fetch)),
      'bad_request',
    );
    expect(error.detail).toContain('Model not found');
  });

  it('maps 5xx to a retryable provider failure', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(geminiHttp(503, { error: { message: 'backend' } }));

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'provider_unavailable',
    );
    expect(error.retryable).toBe(true);
  });

  it('maps a network failure to a retryable network error', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch)),
      'network',
    );
    expect(error.retryable).toBe(true);
  });

  it('times out when Gemini hangs, honouring the per-request timeout', async () => {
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

    const error = await expectFailure(
      runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch, { timeoutMs: 20 })),
      'timeout',
    );
    expect(error.retryable).toBe(true);
  });

  it('distinguishes an outer cancellation from a timeout', async () => {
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

    const promise = runTurn(
      VALID_REQUEST,
      ctx(fetchImpl as unknown as typeof fetch, { signal: controller.signal }),
    );
    setTimeout(() => controller.abort(), 5);

    const error = await expectFailure(promise, 'cancelled');
    expect(error.retryable).toBe(false);
  });
});

describe('verifyKey (verification + model discovery)', () => {
  it('reports valid on a 200 and parses the usable models, without spending tokens', async () => {
    const payload = {
      models: [
        { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
        { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/some-embedder', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/methodless-model' },
      ],
    };
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const result = await verifyKey(API_KEY, { fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(result.status).toBe('valid');
    expect(result.models).toEqual(['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'methodless-model']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].headers['x-goog-api-key']).toBe(API_KEY);
    expect(String(fetchImpl.mock.calls[0][0])).toContain('/models');
  });

  it('treats throttling as proof the key exists (no catalogue yet)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(geminiHttp(429, {}));
    await expect(
      verifyKey(API_KEY, { fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).resolves.toEqual({ status: 'valid', models: [] });
  });

  it('reports invalid on 400/401/403 and unknown when offline', async () => {
    for (const status of [400, 401, 403]) {
      const fetchImpl = vi.fn().mockResolvedValue(geminiHttp(status, {}));
      await expect(
        verifyKey(API_KEY, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      ).resolves.toEqual({ status: 'invalid', models: [] });
    }
    const offline = vi.fn().mockRejectedValue(new TypeError('network down'));
    await expect(
      verifyKey(API_KEY, { fetchImpl: offline as unknown as typeof fetch }),
    ).resolves.toEqual({ status: 'unknown', models: [] });
  });

  it('parseModelIds tolerates garbage and never returns duplicates', () => {
    expect(parseModelIds(null)).toEqual([]);
    expect(parseModelIds({})).toEqual([]);
    expect(parseModelIds({ models: 'nope' })).toEqual([]);
    expect(parseModelIds({ models: [null, 42, {}, { name: '' }] })).toEqual([]);
    // Method-less entries are kept; duplicates collapse; order is stable.
    expect(
      parseModelIds({
        models: [
          { name: 'models/b-model' },
          { name: 'models/a-model' },
          { name: 'models/b-model' },
        ],
      }),
    ).toEqual(['a-model', 'b-model']);
    // When no entry declares methods, fall back to every name rather than an empty list.
    expect(parseModelIds({ models: [{ name: 'models/x' }, { name: 'models/y' }] })).toEqual([
      'x',
      'y',
    ]);
  });
});

describe('thinking models and wrapper echoes', () => {
  it("ignores a thinking model's private reasoning parts", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'The learner defined alpha correctly; the real gap is transfer.',
                    thought: true,
                  },
                  { text: JSON.stringify(questionResponse()) },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const result = await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));

    // Reasoning ahead of the answer would corrupt the JSON; filtering it is
    // what keeps the turn to a single, clean parse.
    expect(result.kind).toBe('question');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('strips untrusted markers echoed back inside the reply', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      geminiText(
        JSON.stringify(
          questionResponse({
            question: 'Compare <<<UNTRUSTED source=reference>>> this claim to the evidence.',
          }),
        ),
      ),
    );

    const result = await runTurn(VALID_REQUEST, ctx(fetchImpl as unknown as typeof fetch));

    expect(result.question).not.toContain('<<<UNTRUSTED');
    expect(result.question).not.toContain('<<<END UNTRUSTED');
    expect(result.question).toContain('this claim to the evidence');
  });
});
