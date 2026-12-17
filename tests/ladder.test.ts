import { beforeEach, describe, expect, it } from 'vitest';
import {
  MODEL_GONE_MS,
  MODEL_QUOTA_MS,
  MODEL_UNAVAILABLE_MS,
  buildLadder,
  clearModelCooldowns,
  coolModel,
  goneIsKeyScoped,
  isModelCooling,
  isModelGone,
  pickRung,
} from '@lib/ladder';
import { DEFAULT_MODEL } from '@shared/limits';

beforeEach(() => {
  localStorage.clear();
});

describe('buildLadder', () => {
  it('puts the learner’s chosen model first and the default last', () => {
    expect(buildLadder('chosen-model', ['other-model'])).toEqual([
      'chosen-model',
      'other-model',
      DEFAULT_MODEL,
    ]);
  });

  it('ranks cheap flash-lite rungs ahead of heavier ones', () => {
    expect(buildLadder('chosen', ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'])).toEqual([
      'chosen',
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.5-pro',
    ]);
  });

  it('deduplicates and never exceeds the rung cap', () => {
    expect(buildLadder(DEFAULT_MODEL, [DEFAULT_MODEL, 'second'])).toEqual([
      DEFAULT_MODEL,
      'second',
    ]);
    expect(buildLadder('a', ['b', 'c', 'd', 'e', 'f'])).toHaveLength(4);
  });
});

describe('model cooldowns', () => {
  it('scopes a keyed rest to that key only', () => {
    coolModel('m1', Date.now() + 60_000, 'key-1');
    expect(isModelCooling('m1', 'key-1')).toBe(true);
    expect(isModelCooling('m1', 'key-2')).toBe(false);
    // A scoped rest is invisible to an unscoped query: some other key may
    // still be allowed to call it.
    expect(isModelCooling('m1')).toBe(false);
  });

  it('applies an unscoped rest to every key', () => {
    coolModel('m1', Date.now() + 60_000);
    expect(isModelCooling('m1', 'key-1')).toBe(true);
    expect(isModelCooling('m1', 'key-2')).toBe(true);
  });

  it('lets an expired rest clear itself', () => {
    coolModel('m1', Date.now() - 1);
    expect(isModelCooling('m1', 'key-1')).toBe(false);
  });

  it('clears every rest on reset', () => {
    coolModel('m1', Date.now() + 60_000);
    coolModel('m2', Date.now() + 60_000, 'key-1');
    clearModelCooldowns();
    expect(isModelCooling('m1')).toBe(false);
    expect(isModelCooling('m2', 'key-1')).toBe(false);
  });

  it('tiers the waits the way the failures come back', () => {
    // Documented in the module header; asserted so a stray edit cannot
    // quietly shorten them.
    expect(MODEL_QUOTA_MS).toBe(5 * 60 * 1000);
    expect(MODEL_UNAVAILABLE_MS).toBe(30 * 60 * 1000);
    expect(MODEL_GONE_MS).toBe(6 * 60 * 60 * 1000);
  });
});

describe('pickRung', () => {
  const ladder = ['m1', 'm2'];

  it('walks the ladder in order for one key', () => {
    const attempted = new Set<string>();
    expect(pickRung(ladder, attempted, 'k1')).toBe('m1');
    attempted.add('k1::m1');
    expect(pickRung(ladder, attempted, 'k1')).toBe('m2');
    attempted.add('k1::m2');
    expect(pickRung(ladder, attempted, 'k1')).toBeNull();
  });

  it('prefers a rung that is neither attempted nor resting', () => {
    coolModel('m1', Date.now() + 60_000, 'k1');
    expect(pickRung(ladder, new Set(), 'k1')).toBe('m2');
    // ...but another key's rest does not hide it from this one.
    expect(pickRung(ladder, new Set(), 'k2')).toBe('m1');
  });

  it('uses a fully rested ladder from the top rather than refusing to call', () => {
    coolModel('m1', Date.now() + 60_000, 'k1');
    coolModel('m2', Date.now() + 60_000, 'k1');
    expect(pickRung(ladder, new Set(), 'k1')).toBe('m1');
  });
});

describe('isModelGone', () => {
  it('accepts a 404 outright', () => {
    expect(isModelGone({ kind: 'provider_error', status: 404 })).toBe(true);
  });

  it('accepts a bad request that names a missing model', () => {
    expect(isModelGone({ kind: 'bad_request', status: 400, detail: 'Model not found' })).toBe(
      true,
    );
  });

  it('accepts a 403 that refuses THIS model to THIS key — the key is not the problem', () => {
    expect(
      isModelGone({
        kind: 'unauthorized',
        status: 403,
        detail: "Publisher Model 'models/experimental-x' is not supported for API key AIza...",
      }),
    ).toBe(true);
  });

  it('leaves an ordinary rejected credential to the key branch', () => {
    expect(isModelGone({ kind: 'unauthorized', status: 403, detail: 'API key not valid' })).toBe(
      false,
    );
    expect(isModelGone({ kind: 'unauthorized', status: 401, detail: 'models/x not found' })).toBe(
      false,
    );
  });

  it('ignores failures that never name a model, or kinds the ladder must not touch', () => {
    expect(
      isModelGone({ kind: 'bad_request', status: 400, detail: 'Request contains an invalid argument' }),
    ).toBe(false);
    expect(isModelGone({ kind: 'timeout', status: 0, detail: 'models/x not found' })).toBe(false);
    expect(isModelGone({ kind: 'rate_limited', status: 429, detail: 'model quota' })).toBe(false);
  });
});

describe('goneIsKeyScoped', () => {
  it('keeps a missing model id global', () => {
    expect(goneIsKeyScoped({ status: 404, detail: '' })).toBe(false);
    expect(goneIsKeyScoped({ status: 400, detail: 'Model not found' })).toBe(false);
  });

  it('scopes a refusal that named the key — another project may be allowed it', () => {
    expect(
      goneIsKeyScoped({
        status: 403,
        detail: "Publisher Model 'models/x' is not supported for API key AIza...",
      }),
    ).toBe(true);
    expect(goneIsKeyScoped({ status: 403, detail: 'Permission denied on model' })).toBe(true);
  });
});
