import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useExamination } from '@hooks/useExamination';
import { ExamScreen } from '@components/ExamScreen';
import { SetupScreen } from '@components/SetupScreen';
import { SummaryScreen } from '@components/SummaryScreen';
import { buildSessionRecord, toStoredConcepts } from '@lib/records';
import {
  clearActiveExam,
  loadActiveExam,
  saveActiveExam,
  saveSession,
  type ActiveExam,
  type StoredSession,
} from '@lib/storage';

/**
 * Screen routing plus local persistence.
 *
 * Everything written here stays in this browser on this device: an in-progress
 * examination (so a reload can resume it) and finished session records.
 */
export default function App() {
  const examination = useExamination();
  const { state, actions } = examination;

  const [activeExam, setActiveExam] = useState<ActiveExam | null>(() => loadActiveExam());
  const [restoredSession, setRestoredSession] = useState<StoredSession | null>(null);
  const savedForRef = useRef<number | null>(null);

  const stage = state.stage;
  const inExam = stage !== 'setup' && stage !== 'summary';

  const summarySession = useMemo(
    () => (stage === 'summary' ? buildSessionRecord(state, state.ended) : null),
    [stage, state],
  );

  /* ---------------- keep the in-progress run on this device --------------- */
  useEffect(() => {
    if (!inExam || stage === 'loading') return;
    if (state.concepts.length === 0) return;

    const payload: ActiveExam = {
      referenceNotes: state.referenceNotes,
      intensity: state.intensity,
      inputMode: state.inputMode,
      muted: state.muted,
      voiceURI: state.voiceURI,
      rate: state.rate,
      concepts: toStoredConcepts(state),
      currentIndex: state.currentIndex,
      currentQuestion: state.currentQuestion,
      hintsUsed: state.hintsUsed,
      startedAt: state.startedAt,
      savedAt: Date.now(),
    };
    saveActiveExam(payload);
  }, [inExam, stage, state]);

  /* --------------------- persist the finished record once ----------------- */
  useEffect(() => {
    if (stage !== 'summary' || !summarySession) return;
    if (savedForRef.current === state.startedAt) return;
    savedForRef.current = state.startedAt;
    saveSession(summarySession);
    clearActiveExam();
    setRestoredSession(summarySession);
    setActiveExam(null);
  }, [stage, summarySession, state.startedAt]);

  const handleExit = useCallback(() => {
    if (state.concepts.length > 0 && savedForRef.current !== state.startedAt) {
      savedForRef.current = state.startedAt;
      saveSession(buildSessionRecord(state, false));
    }
    clearActiveExam();
    setActiveExam(null);
    actions.exit();
  }, [actions, state]);

  const handleDone = useCallback(() => {
    setRestoredSession(null);
    actions.exit();
  }, [actions]);

  const handleResume = useCallback(() => {
    if (!activeExam) return;
    actions.restore(activeExam);
    setActiveExam(null);
  }, [actions, activeExam]);

  const handleDiscardActive = useCallback(() => {
    clearActiveExam();
    setActiveExam(null);
  }, []);

  if (stage === 'setup') {
    return (
      <main>
        <SetupScreen
          examination={examination}
          activeExam={activeExam}
          onResume={handleResume}
          onDiscardActive={handleDiscardActive}
        />
      </main>
    );
  }

  if (stage === 'summary') {
    return (
      <main>
        <SummaryScreen
          examination={examination}
          session={summarySession ?? restoredSession}
          onDone={handleDone}
        />
      </main>
    );
  }

  return (
    <main>
      <ExamScreen examination={examination} onExit={handleExit} />
    </main>
  );
}
