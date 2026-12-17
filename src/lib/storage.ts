import { LIMITS } from '@shared/limits';
import {
  INPUT_MODES,
  INTENSITIES,
  type Criterion,
  type Intensity,
  type InputMode,
  type SessionSummary,
  type Turn,
} from '@shared/types';

const SESSIONS_KEY = 'fletcher.sessions.v1';
const SETTINGS_KEY = 'fletcher.settings.v1';
const ACTIVE_KEY = 'fletcher.active.v1';

export interface StoredConcept {
  id: string;
  title: string;
  notes?: string;
  status: 'pending' | 'active' | 'mastered' | 'skipped';
  questionCount: number;
  masteryStatement?: string;
  limitations?: string[];
  misconceptions?: string[];
  /** Rubric as it stood when saved, so a resumed session keeps its criteria. */
  criteria?: Criterion[];
  /** Bounded Q/A history for this concept, so the model keeps its context. */
  turns?: Turn[];
}

export interface StoredSession {
  id: string;
  createdAt: number;
  updatedAt: number;
  intensity: Intensity;
  concepts: StoredConcept[];
  turns: Record<string, Turn[]>;
  summary?: SessionSummary;
  completed: boolean;
  totalQuestions: number;
}

export interface Settings {
  intensity: Intensity;
  inputMode: InputMode;
  voiceURI: string | null;
  rate: number;
  muted: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  intensity: 'strict',
  inputMode: 'both',
  voiceURI: null,
  rate: 1,
  muted: false,
};

/** The in-progress examination, so a reload does not lose the session. */
export interface ActiveExam {
  referenceNotes: string;
  intensity: Intensity;
  inputMode: InputMode;
  muted: boolean;
  voiceURI: string | null;
  rate: number;
  concepts: StoredConcept[];
  currentIndex: number;
  currentQuestion: string;
  hintsUsed: number;
  startedAt: number;
  savedAt: number;
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const probe = '__fletcher_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(key: string): T | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/* ----------------------------- sessions ----------------------------- */

export function listSessions(): StoredSession[] {
  const raw = readJson<{ sessions?: StoredSession[] }>(SESSIONS_KEY);
  const sessions = Array.isArray(raw?.sessions) ? raw.sessions : [];
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveSession(session: StoredSession): StoredSession {
  const sessions = listSessions().filter((s) => s.id !== session.id);
  sessions.push({ ...session, updatedAt: Date.now() });
  while (sessions.length > LIMITS.maxStoredSessions) {
    sessions.sort((a, b) => a.updatedAt - b.updatedAt);
    sessions.shift();
  }
  writeJson(SESSIONS_KEY, { sessions });
  return session;
}

export function deleteSession(id: string): StoredSession[] {
  const remaining = listSessions().filter((s) => s.id !== id);
  writeJson(SESSIONS_KEY, { sessions: remaining });
  return remaining;
}

export function clearSessions(): void {
  const store = storage();
  store?.removeItem(SESSIONS_KEY);
}

/* ----------------------------- settings ----------------------------- */

export function loadSettings(): Settings {
  const raw = readJson<Partial<Settings>>(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  const intensity = INTENSITIES.find((value) => value === raw.intensity);
  const inputMode = INPUT_MODES.find((value) => value === raw.inputMode);
  return {
    intensity: intensity ?? DEFAULT_SETTINGS.intensity,
    inputMode: inputMode ?? DEFAULT_SETTINGS.inputMode,
    voiceURI: typeof raw.voiceURI === 'string' ? raw.voiceURI : null,
    rate: typeof raw.rate === 'number' && raw.rate >= 0.5 && raw.rate <= 2 ? raw.rate : 1,
    muted: raw.muted === true,
  };
}

export function saveSettings(settings: Settings): void {
  writeJson(SETTINGS_KEY, settings);
}

/* --------------------------- active session -------------------------- */

export function loadActiveExam(): ActiveExam | null {
  const raw = readJson<ActiveExam>(ACTIVE_KEY);
  if (!raw || !Array.isArray(raw.concepts) || raw.concepts.length === 0) return null;
  return raw;
}

export function saveActiveExam(exam: ActiveExam): void {
  writeJson(ACTIVE_KEY, exam);
}

export function clearActiveExam(): void {
  const store = storage();
  store?.removeItem(ACTIVE_KEY);
}
