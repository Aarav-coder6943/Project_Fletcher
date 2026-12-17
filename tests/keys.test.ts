import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_KEYS,
  addKey,
  coolKey,
  hasUsableKey,
  invalidateKey,
  keyStatus,
  loadKeys,
  loadModel,
  loadModelCatalog,
  maskKey,
  markKeyUsed,
  looksLikeGeminiKey,
  pickKey,
  removeKey,
  resetKeyStatuses,
  saveModel,
  saveModelCatalog,
  soonestRetryMs,
} from '@lib/keys';
import { DEFAULT_MODEL } from '@shared/limits';

const KEY_A = `AIza${'A'.repeat(35)}`;
const KEY_B = `AIza${'B'.repeat(35)}`;
/** Synthetic example of the newer `AQ.` key generation. */
const NEW_FORMAT_KEY = `AQ.${'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9'}`;

function makeKey(i: number): string {
  return `AIza${String(i).padStart(2, '0')}${'x'.repeat(33)}`;
}

const STORAGE_KEY = 'fletcher.keys.v1';

beforeEach(() => {
  localStorage.clear();
});

describe('key validation and masking', () => {
  it('recognises Gemini-shaped keys and rejects junk', () => {
    expect(looksLikeGeminiKey(KEY_A)).toBe(true);
    expect(looksLikeGeminiKey(NEW_FORMAT_KEY)).toBe(true);
    expect(looksLikeGeminiKey('sk-something-not-google')).toBe(false);
    expect(looksLikeGeminiKey('AIza short')).toBe(false);
    expect(looksLikeGeminiKey('')).toBe(false);
  });

  it('masks keys so the UI can tell them apart without exposing them', () => {
    expect(maskKey(KEY_A)).toBe('AIzaAAA…AAAA');
    expect(maskKey('short')).not.toContain('short');
  });

  it('rejects empty, malformed and duplicate keys with human-readable errors', () => {
    expect(addKey('   ')).toMatchObject({ ok: false, error: expect.stringContaining('Enter') });
    expect(addKey('nope')).toMatchObject({ ok: false, error: expect.stringContaining('AIza') });

    const first = addKey(KEY_A);
    expect(first.ok).toBe(true);
    const dup = addKey(`  ${KEY_A}  `);
    expect(dup).toMatchObject({ ok: false, error: expect.stringContaining('already') });
    expect(loadKeys()).toHaveLength(1);
  });

  it('accepts both key generations when adding', () => {
    expect(addKey(NEW_FORMAT_KEY)).toMatchObject({ ok: true });
    expect(addKey(KEY_A)).toMatchObject({ ok: true });
    expect(loadKeys()).toHaveLength(2);
    // The duplicate rule applies across generations too.
    expect(addKey(NEW_FORMAT_KEY)).toMatchObject({ ok: false });
  });

  it('caps the number of stored keys', () => {
    for (let i = 0; i < MAX_KEYS; i += 1) {
      expect(addKey(makeKey(i)).ok).toBe(true);
    }
    expect(addKey(makeKey(MAX_KEYS))).toMatchObject({
      ok: false,
      error: expect.stringContaining('at most'),
    });
    expect(loadKeys()).toHaveLength(MAX_KEYS);
  });
});

describe('storage resilience', () => {
  it('returns an empty list when storage holds garbage', () => {
    localStorage.setItem(STORAGE_KEY, 'not-json{');
    expect(loadKeys()).toEqual([]);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ evil: true }));
    expect(loadKeys()).toEqual([]);
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{ id: 1 }, 'x', null]));
    expect(loadKeys()).toEqual([]);
  });

  it('drops hand-edited entries missing required fields', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { id: 'ok', key: KEY_A, addedAt: 1, lastUsedAt: 0, coolUntil: 0, invalid: false },
        { id: 'bad', key: '' },
      ]),
    );
    const keys = loadKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0].id).toBe('ok');
  });
});

describe('rotation', () => {
  it('picks keys least-recently-used first', () => {
    addKey(KEY_A);
    addKey(KEY_B);
    expect(pickKey()?.key).toBe(KEY_A);

    markKeyUsed(loadKeys()[0].id, 100);
    expect(pickKey()?.key).toBe(KEY_B);
  });

  it('skips cooling keys and picks them up again after expiry', () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const a = loadKeys()[0];

    coolKey(a.id, Date.now() + 60_000);
    const cooled = loadKeys()[0];
    expect(keyStatus(cooled, Date.now())).toBe('cooling');
    expect(pickKey()?.key).toBe(KEY_B);
    expect(hasUsableKey()).toBe(true);

    // Same key becomes usable once its cooldown has elapsed.
    expect(pickKey(Date.now() + 120_000)?.key).toBe(KEY_A);
  });

  it('skips rejected keys until their statuses are reset', () => {
    addKey(KEY_A);
    addKey(KEY_B);
    const a = loadKeys()[0];

    invalidateKey(a.id);
    expect(keyStatus(loadKeys()[0])).toBe('rejected');
    expect(pickKey()?.key).toBe(KEY_B);

    resetKeyStatuses();
    expect(loadKeys().every((k) => k.coolUntil === 0 && !k.invalid)).toBe(true);
    expect(hasUsableKey()).toBe(true);
  });

  it('reports no usable key when everything is cooling or rejected', () => {
    addKey(KEY_A);
    addKey(KEY_B);
    loadKeys().forEach((k) => coolKey(k.id, Date.now() + 30_000));
    expect(pickKey()).toBeNull();
    expect(hasUsableKey()).toBe(false);
    expect(soonestRetryMs()).toBeGreaterThan(0);
    expect(soonestRetryMs()).toBeLessThanOrEqual(31_000);
  });

  it('removes keys', () => {
    addKey(KEY_A);
    removeKey(loadKeys()[0].id);
    expect(loadKeys()).toHaveLength(0);
    expect(hasUsableKey()).toBe(false);
  });
});

describe('model setting', () => {
  it('falls back to the default model and rejects malformed ids', () => {
    expect(loadModel()).toBe(DEFAULT_MODEL);
    expect(saveModel('gemini-3.5-flash')).toBe(true);
    expect(loadModel()).toBe('gemini-3.5-flash');

    expect(saveModel('bad model id!')).toBe(false);
    expect(loadModel()).toBe('gemini-3.5-flash');

    localStorage.setItem('fletcher.model.v1', '  <script>  ');
    expect(loadModel()).toBe(DEFAULT_MODEL);
  });
});

describe('model catalogue', () => {
  it('round-trips a catalogue and tolerates corrupted storage', () => {
    expect(loadModelCatalog()).toBeNull();
    saveModelCatalog(['gemini-a', 'gemini-b']);
    const catalog = loadModelCatalog();
    expect(catalog?.models).toEqual(['gemini-a', 'gemini-b']);
    expect(catalog?.fetchedAt).toBeGreaterThan(0);

    localStorage.setItem('fletcher.modelCatalog.v1', 'not-json{');
    expect(loadModelCatalog()).toBeNull();
    localStorage.setItem('fletcher.modelCatalog.v1', JSON.stringify({ fetchedAt: 'x', models: 3 }));
    expect(loadModelCatalog()).toBeNull();
    localStorage.setItem(
      'fletcher.modelCatalog.v1',
      JSON.stringify({ fetchedAt: 1, models: ['ok', 7, null, ''] }),
    );
    expect(loadModelCatalog()?.models).toEqual(['ok']);
  });

  it('never overwrites a known list with an empty one', () => {
    saveModelCatalog(['gemini-a']);
    saveModelCatalog([]);
    expect(loadModelCatalog()?.models).toEqual(['gemini-a']);
  });
});
