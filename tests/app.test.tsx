import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import { addKey } from '@lib/keys';
import type { ExamRequest, ExamResponse } from '@shared/types';
import { masteredResponse, questionResponse, summaryResponse } from './fixtures';

const { examiner } = vi.hoisted(() => ({ examiner: vi.fn() }));

vi.mock('@lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/api')>();
  return { ...actual, callExaminer: examiner };
});

const SEED_KEY = `AIza${'A'.repeat(35)}`;

/** Scripts the examiner: one response per call, last response repeats. */
function script(responses: ExamResponse[]): ExamRequest[] {
  const requests: ExamRequest[] = [];
  examiner.mockImplementation(async (request: ExamRequest) => {
    requests.push(request);
    return responses[Math.min(requests.length - 1, responses.length - 1)];
  });
  return requests;
}

const FIRST_QUESTION = questionResponse({
  question: 'Explain the mechanism behind osmosis, then give me a concrete example.',
});
const SECOND_QUESTION = questionResponse({
  question: 'Now apply that to a plant cell placed in pure water.',
});

async function beginExamination(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Concepts'), 'Osmosis{enter}Turgor pressure');
  await user.click(screen.getByRole('button', { name: /begin examination/i }));
  return screen.findByRole('heading', { level: 2, name: /osmosis/i });
}

beforeEach(() => {
  examiner.mockReset();
  // Every flow below assumes a configured Gemini key; storage is wiped
  // between tests by the global setup.
  addKey(SEED_KEY);
});

describe('starting an examination', () => {
  it('validates that at least one concept is entered', async () => {
    const user = userEvent.setup();
    render(<App />);

    const begin = screen.getByRole('button', { name: /begin examination/i });
    expect(begin).toBeDisabled();

    await user.type(screen.getByLabelText('Concepts'), '   \n  ');
    expect(begin).toBeDisabled();
    expect(examiner).not.toHaveBeenCalled();
  });

  it('refuses to start without a Gemini key and says where to add one', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByLabelText('Concepts'), 'Osmosis');
    localStorage.removeItem('fletcher.keys.v1');
    await user.click(screen.getByRole('button', { name: /begin examination/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(/gemini api key/i);
    expect(examiner).not.toHaveBeenCalled();
  });

  it('asks one focused question at a time and falls back to typing without a microphone', async () => {
    const requests = script([FIRST_QUESTION]);
    const user = userEvent.setup();
    render(<App />);

    const question = await beginExamination(user);

    // Exactly one question is on screen.
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
    expect(question).toHaveTextContent('osmosis');

    // No speech recognition in this environment → the text path is offered.
    expect(screen.getByText(/speech recognition is not available/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Your answer')).toBeEnabled();

    // The question takes focus so a screen reader announces it.
    expect(question).toHaveFocus();
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');

    expect(requests).toHaveLength(1);
    expect(requests[0].action).toBe('start');
    expect(requests[0].concept.title).toBe('Osmosis');
    expect(requests[0].intensity).toBe('strict');
  });

  it('submits a typed answer and asks the next question', async () => {
    const requests = script([FIRST_QUESTION, SECOND_QUESTION]);
    const user = userEvent.setup();
    render(<App />);

    await beginExamination(user);
    await waitFor(() => expect(screen.getByLabelText('Your answer')).toBeEnabled());
    await user.type(screen.getByLabelText('Your answer'), 'Water moves to the hypertonic side{enter}');

    const next = await screen.findByRole('heading', { level: 2, name: /plant cell/i });
    expect(next).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);

    expect(requests).toHaveLength(2);
    expect(requests[1].action).toBe('answer');
    expect(requests[1].answer).toBe('Water moves to the hypertonic side');
    expect(requests[1].question).toContain('osmosis');
    expect(requests[1].history).toEqual([]);
  });
});

describe('pause, mute and leave', () => {
  it('pauses, resumes, mutes and leaves with confirmation', async () => {
    script([FIRST_QUESTION]);
    const user = userEvent.setup();
    render(<App />);

    await beginExamination(user);

    await user.click(screen.getByRole('button', { name: /^pause$/i }));
    const dialog = await screen.findByRole('dialog', { name: /examination paused/i });
    expect(within(dialog).getByText(/nothing is being recorded/i)).toBeInTheDocument();
    // The answer field is unavailable while paused.
    expect(screen.queryByLabelText('Your answer')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /^resume$/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 2, name: /osmosis/i })).toBeInTheDocument();

    const mute = screen.getByRole('button', { name: /mute voice/i });
    await user.click(mute);
    expect(screen.getByRole('button', { name: /unmute voice/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const leave = screen.getByRole('button', { name: /^leave$/i });
    await user.click(leave);
    expect(screen.getByRole('button', { name: /confirm — leave/i })).toBeInTheDocument();
    // A single click must never destroy the session.
    expect(screen.getByRole('heading', { level: 2, name: /osmosis/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /confirm — leave/i }));
    expect(
      await screen.findByRole('heading', { level: 1, name: /what are we going to get right/i }),
    ).toBeInTheDocument();

    // The abandoned run is still recorded locally, marked partial.
    expect(await screen.findByRole('button', { name: /delete all/i })).toBeInTheDocument();
    expect(screen.getByText(/Osmosis/)).toBeInTheDocument();
    expect(localStorage.getItem('fletcher.active.v1')).toBeNull();
    const stored = JSON.parse(localStorage.getItem('fletcher.sessions.v1') ?? '{"sessions":[]}');
    expect(stored.sessions[0].completed).toBe(false);
    expect(stored.sessions[0].concepts[0].title).toBe('Osmosis');
  });

  it('can end the examination early and still produce a report', async () => {
    script([FIRST_QUESTION, summaryResponse()]);
    const user = userEvent.setup();
    render(<App />);

    await beginExamination(user);
    await user.click(screen.getByRole('button', { name: /end now/i }));

    expect(await screen.findByRole('heading', { level: 1, name: /solid foundations/i })).toBeInTheDocument();
    expect(screen.getByText(/concept\(s\) mastered/)).toHaveTextContent('0/2 concept(s) mastered');
    expect(localStorage.getItem('fletcher.active.v1')).toBeNull();
  });
});

describe('local persistence', () => {
  it('saves an in-progress examination and resumes it after a reload', async () => {
    script([FIRST_QUESTION]);
    const user = userEvent.setup();
    const first = render(<App />);

    await beginExamination(user);
    await waitFor(() => {
      expect(localStorage.getItem('fletcher.active.v1')).not.toBeNull();
    });

    const saved = JSON.parse(localStorage.getItem('fletcher.active.v1') ?? 'null');
    expect(saved.concepts).toHaveLength(2);
    expect(saved.currentQuestion).toContain('osmosis');

    // Simulate a reload: unmount everything, then boot from local storage.
    first.unmount();
    examiner.mockClear();
    render(<App />);

    expect(await screen.findByText(/unfinished examination/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^resume$/i }));

    expect(
      await screen.findByRole('heading', { level: 2, name: /osmosis/i }),
    ).toBeInTheDocument();
    // Restoring must not fabricate a new examiner call.
    expect(examiner).not.toHaveBeenCalled();
  });

  it('discards a saved examination on request', async () => {
    script([FIRST_QUESTION]);
    const user = userEvent.setup();
    const first = render(<App />);

    await beginExamination(user);
    await waitFor(() => expect(localStorage.getItem('fletcher.active.v1')).not.toBeNull());
    first.unmount();

    render(<App />);
    await user.click(await screen.findByRole('button', { name: /^discard$/i }));

    expect(screen.queryByText(/unfinished examination/i)).not.toBeInTheDocument();
    expect(localStorage.getItem('fletcher.active.v1')).toBeNull();
  });

  it('stores a completed session with its transcript and clears the in-progress copy', async () => {
    script([
      FIRST_QUESTION,
      SECOND_QUESTION,
      masteredResponse(),
      questionResponse({ question: 'Define turgor pressure, then predict what happens in a flaccid cell.' }),
      masteredResponse(),
      summaryResponse(),
    ]);
    const user = userEvent.setup();
    render(<App />);

    await beginExamination(user);
    await waitFor(() => expect(screen.getByLabelText('Your answer')).toBeEnabled());
    await user.type(screen.getByLabelText('Your answer'), 'first answer{enter}');

    await screen.findByRole('heading', { level: 2, name: /plant cell/i });
    await waitFor(() => expect(screen.getByLabelText('Your answer')).toBeEnabled());
    await user.type(screen.getByLabelText('Your answer'), 'second answer{enter}');

    // The second turn on the same concept carries the first exchange as history.
    await waitFor(() => expect(examiner.mock.calls).toHaveLength(3));
    expect(examiner.mock.calls[2][0].history).toHaveLength(1);
    expect(examiner.mock.calls[2][0].history[0].a).toBe('first answer');

    // The examination then moves on to the second concept and finishes.
    await waitFor(() => expect(examiner.mock.calls).toHaveLength(4));
    await screen.findByRole('heading', { level: 2, name: /turgor pressure/i });
    await waitFor(() => expect(screen.getByLabelText('Your answer')).toBeEnabled());
    await user.type(screen.getByLabelText('Your answer'), 'third answer{enter}');

    expect(await screen.findByRole('heading', { level: 1, name: /solid foundations/i })).toBeInTheDocument();
    expect(screen.getByText(/concept\(s\) mastered/)).toHaveTextContent('2/2 concept(s) mastered');

    const stored = JSON.parse(localStorage.getItem('fletcher.sessions.v1') ?? '{"sessions":[]}');
    expect(stored.sessions).toHaveLength(1);
    expect(stored.sessions[0].completed).toBe(true);
    expect(stored.sessions[0].totalQuestions).toBe(3);
    expect(Object.values(stored.sessions[0].turns).flat()).toHaveLength(3);
    expect(localStorage.getItem('fletcher.active.v1')).toBeNull();

    // The transcript is available on request.
    await user.click(screen.getByRole('button', { name: /show transcript/i }));
    expect(screen.getByText('first answer')).toBeInTheDocument();
    expect(screen.getByText('second answer')).toBeInTheDocument();
    expect(screen.getByText('third answer')).toBeInTheDocument();
  });
});

describe('learner memory (silent saves + editable profile)', () => {
  it('applies the examiner\'s silent memory saves and lets the learner delete them', async () => {
    script([
      questionResponse({
        question: FIRST_QUESTION.question,
        memories: [{ category: 'goals', key: 'exam_date', value: 'Mock exam in February' }],
      }),
    ]);
    const user = userEvent.setup();
    const view = render(<App />);

    await beginExamination(user);
    // The save is applied as the response arrives — no action taken.
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem('fletcher.memory.v1') ?? '{}');
      expect(stored.goals?.exam_date?.value).toBe('Mock exam in February');
    });

    // Leaving brings the learner back to setup, where memory is editable.
    await user.click(screen.getByRole('button', { name: /^leave$/i }));
    await user.click(screen.getByRole('button', { name: /confirm — leave/i }));
    await screen.findByRole('heading', { level: 1, name: /what are we going to get right/i });

    const panel = screen.getByRole('region', { name: /what fletcher remembers/i });
    const facts = within(panel).getByRole('list', { name: /remembered facts/i });
    expect(within(facts).getByText('exam date')).toBeInTheDocument();
    expect(facts).toHaveTextContent('Mock exam in February');

    // forget() requires confirmation, then the fact is gone for good.
    // The aria-label stays stable through the visible Confirm swap.
    const forgetButton = within(facts).getByRole('button', { name: /forget: exam date/i });
    await user.click(forgetButton);
    expect(forgetButton).toHaveTextContent('Confirm');
    await user.click(forgetButton);
    expect(within(panel).getByText(/nothing yet/i)).toBeInTheDocument();
    expect(localStorage.getItem('fletcher.memory.v1')).toContain('"goals":{}');

    view.unmount();
  });

  it('carries no memory block when the profile is empty', async () => {
    const requests = script([FIRST_QUESTION]);
    const user = userEvent.setup();
    render(<App />);

    await beginExamination(user);
    expect(requests).toHaveLength(1);
    // Memory is part of the system instruction client-side, not the payload —
    // and an empty profile contributes nothing either way.
    expect(requests[0]).not.toHaveProperty('learnerMemory');
  });
});

describe('mobile layout and accessibility', () => {
  it('keeps the primary controls reachable in a narrow viewport', async () => {
    script([FIRST_QUESTION]);
    const user = userEvent.setup();
    window.innerWidth = 375;
    window.innerHeight = 667;
    render(<App />);

    // One landmark, one top-level heading, no orphaned content.
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);

    const begin = await (async () => {
      await user.type(screen.getByLabelText('Concepts'), 'Osmosis{enter}Turgor pressure');
      const button = screen.getByRole('button', { name: /begin examination/i });
      await user.click(button);
      return screen.findByRole('heading', { level: 2, name: /osmosis/i });
    })();
    expect(begin).toBeInTheDocument();

    // Critical controls stay in the flow — no overflow menu, no hidden actions.
    for (const name of [/^pause$/i, /^leave$/i, /end now/i, /repeat the question/i, /mute voice/i]) {
      expect(screen.getByRole('button', { name })).toBeVisible();
    }

    // The header wraps instead of forcing a fixed-width row.
    const header = document.querySelector('header');
    expect(header?.className).toContain('flex-wrap');

    // No inline pixel widths that would force horizontal scrolling.
    const fixedWidth = Array.from(document.querySelectorAll('[style]')).filter((el) =>
      (el.getAttribute('style') ?? '').includes('width'),
    );
    expect(fixedWidth).toHaveLength(0);

    // Concept list is a real list, so screen readers announce position.
    const rail = screen.getByRole('list', { name: /concepts in this examination/i });
    expect(within(rail).getAllByRole('listitem')).toHaveLength(2);
  });

  it('gives every control an accessible name and labels every field', async () => {
    script([FIRST_QUESTION]);
    const user = userEvent.setup();
    render(<App />);

    const buttons = screen.getAllByRole('button');
    buttons.forEach((button) => expect(button).toHaveAccessibleName());

    const fields = screen.getAllByRole('textbox');
    fields.forEach((field) => expect(field).toHaveAccessibleName());

    await beginExamination(user);

    screen.getAllByRole('button').forEach((button) => expect(button).toHaveAccessibleName());
    const answer = screen.getByRole('textbox', { name: /your answer/i });
    expect(answer).toHaveAccessibleName();
  });
});
