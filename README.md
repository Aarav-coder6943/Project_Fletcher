# FLETCHER

A demanding AI oral-examination tutor that runs **entirely in your browser**. List the concepts
you need to master, and FLETCHER examines you one focused question at a time — pressing on every
gap, offering hints when you ask, and moving on only when you can actually explain the material.

There is **no backend**: the app is a static site that calls Google's Gemini API directly with
API keys you enter yourself in the UI. Multiple keys rotate automatically when one hits its quota.

---


## Screenshots

![FLETCHER - viva examination interface](docs/screenshots/project_fletcher.png)

## Quick start

**Option A — double-click**

1. Double-click **`Start Fletcher.bat`** (Windows).
2. It installs dependencies on first run, starts the dev server, and opens
   http://localhost:5173.
3. Paste one or more Gemini API keys (free at <https://aistudio.google.com/apikey>) into the
   **Gemini API keys** panel, then start your examination.

**Option B — npm**

```bash
npm install
npm run dev        # → http://localhost:5173
```

Requirements: Node.js ≥ 20.19 (LTS recommended). No other setup, no `.env` file, no accounts.

---

## How keys work

- Keys are added **in the app** (Setup screen → *Gemini API keys*) and stored in this browser's
  localStorage. They are never part of the build, never committed, and never sent anywhere except
  directly to `https://generativelanguage.googleapis.com`.
- Each new key is verified against Gemini's model list (costs no tokens) before it is saved, and
  the models it may use are collected into the **Model** dropdown below.
- **Rotation:** every request uses the least-recently-used key that is available. When a key hits
  its quota (429 / `RESOURCE_EXHAUSTED`) it is put into a cooldown (using Google's own
  `Retry-After`/`RetryInfo` when provided) and the next request immediately uses the next key.
  Keys rejected as invalid (401/403) are marked *Rejected* and skipped until you re-enable them.
  With no usable key left, the app says so plainly — it never pretends to succeed.
- Rotation spreads **your keys'** quota. It does not, and cannot, evade Google's quotas.
- The **model** field (default `gemini-3.8-flash`) offers every model Google reported for your
  keys — pick any free-tier model your account allows. Each turn gets a **60-second** time
  budget; free-tier models can be slow at peak times, and a timeout tells you the limit
  explicitly instead of silently waiting again.

> **Privacy honesty:** keys live in your browser profile. Anyone with access to that profile
> (your own devtools, malware, or a shared computer's saved profile) can read them. Configure
> keys only on a machine you control. Anyone you *deploy* the site to enters their own keys —
> the build contains none.

---

## Commands

| Command | What it does |
|---|---|
| `Start Fletcher.bat` | Double-click launcher: install if needed → dev server → opens the browser |
| `npm run dev` | Vite dev server on http://localhost:5173 (fixed port) |
| `npm run build` | Typecheck + production build into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm test` | Vitest — 141 tests across 9 files |
| `npm run test:watch` | Vitest in watch mode |

### Environment variables

**None are required.** There is no server component. (`VITE_GEMINI_BASE` exists as an optional
override of the Gemini REST origin for testing; leave it unset.)

---

## What's covered by the tests

All external APIs are mocked in tests; the running app always calls the real configured backend.

- **Mastery engine** — transitions, guard rails (essential criteria + confidence ≥ 0.7, never on
  the opening turn), correct / incomplete / incorrect answers, multi-concept progression.
- **Examiner pipeline** — request validation (empty/malformed/oversized), prompt + schema wiring,
  fenced-JSON tolerance, repair-then-fail on unusable output, safety refusals, error
  classification (429 incl. 403-quota, 401/403 keys, 400s, 5xx, network, timeout, cancellation).
- **Key rotation** — LRU selection, quota cooldowns, rejected-key marking, "all keys unusable"
  reporting with a retry hint, storage corruption tolerance, model-id validation, key
  verification + model-catalogue discovery (defensive parsing), catalogue persistence.
- **Client orchestration** — no-key failure, rotation mid-call, bounded transient retries,
  no retry/rotation for permanent errors, abort propagation.
- **Learner memory** — silent memory saves (validation, budget trimming, hardening against
  hostile/blank entries, storage corruption tolerance, subscriber isolation), prompt injection
  of the profile, per-fact forget and full reset from the setup panel.
- **Speech & UI** — STT fallback to typing, pause/resume/mute/exit, speech interruption
  (barge-in), one question at a time, session persistence across reloads, start-gating without
  a key, mobile layout and basic a11y (labels, accessible names, landmarks).

Latest run: `typecheck` ✅ · `lint` ✅ · `141/141 tests` ✅ · `build` ✅.

---

## Project structure

```
Project Fletcher/
├── Start Fletcher.bat          # double-click launcher (Windows)
├── src/
│   ├── App.tsx                 # routing + local persistence wiring
│   ├── components/             # SetupScreen, KeyManager, MemoryPanel, ExamScreen,
│   │                           # SummaryScreen, SessionHistory, ui, Waveform, error
│   ├── engine/                 # pure exam state machine (machine.ts, restore.ts)
│   ├── hooks/useExamination.ts # request loop, speech, memory-save application,
│   │                           # pause/abort orchestration
│   ├── lib/
│   │   ├── api.ts              # callExaminer: key rotation + bounded retries
│   │   ├── examiner.ts         # one turn: validate → Gemini REST → validate → guard rails
│   │   ├── keys.ts             # localStorage key store, cooldowns, LRU rotation, model id
│   │   ├── memory.ts           # the learner memory store: silent saves, forget(), edit
│   │   ├── storage.ts          # sessions / settings / in-progress exam
│   │   └── records.ts          # structured session records
│   └── speech/                 # STT + TTS provider abstraction
├── shared/                     # pure logic used by client AND tests
│   ├── schemas.ts              # zod: request + AI-response validation
│   ├── prompt.ts               # examiner system instruction, rubric directives, output schema
│   ├── mastery.ts              # rubric reconciliation + mastery guard rails
│   ├── memory.ts               # learner-memory categories, budget trim, prompt formatter
│   ├── limits.ts               # hard limits, error codes/messages
│   └── types.ts
├── tests/                      # vitest suites (mocked network only)
├── netlify.toml                # static deploy config + security headers (incl. CSP)
├── vite.config.ts / vitest.config.ts / tsconfig.json / eslint.config.js
└── README.md
```

---

## What Fletcher remembers about you

Every turn, the examiner's system instruction is composed the same way the original Jarvis
composed its session config: **current date/time, then the learner profile, then the examiner
persona**.

- The profile is a categorized record kept in this browser (`fletcher.memory.v1` in
  localStorage): *about you, how you like to study, subject history, goals and exams,
  misconceptions caught before, other notes.* The whole record is capped at 2,200 characters
  with the oldest facts trimmed first.
- Facts are saved **silently**: when a response reveals something durable (your name, an exam
  date, a confirmed misconception), the examiner attaches a `memories` proposal to that
  response (schema-validated, max 3 per turn, never spoken aloud) and the app writes it to
  the store. This costs nothing extra and never interrupts the examination.
- Everything is **editable in the setup screen** — *What Fletcher remembers* lists every fact
  with a per-fact **Forget** (confirmation required) and a **Forget everything** reset.
  Deleted facts are unrecoverable.
- Same honest caveat as the keys: the profile stays on this device and is
  sent only inside examination prompts to `generativelanguage.googleapis.com`. It never syncs.

## Taking the floor back

While Fletcher is speaking you can interrupt at any time with **Interrupt — answer now**. The
speaking→listening handoff is a single clean transition in the state machine — the utterance
is cancelled, the question stays on screen, and the microphone (or the answer box) is ready
exactly once.

---

## Deploying

The build is **fully static** — `npm run build` produces `dist/`, which any static host can serve.

**Netlify (UI):** push the repo to Git → <https://app.netlify.com> → *Add new site* → *Import an
existing project* → build command `npm run build`, publish directory `dist` → Deploy. No functions,
no environment variables to configure.

**Netlify (CLI):**

```bash
npm run build
netlify login
netlify init
netlify deploy --prod
```

**Any other host** (Apache, nginx, GitHub Pages, Cloudflare Pages, …): publish `dist/` as the site
root. Because it is a single-page app, configure an SPA fallback (serve `index.html` for unknown
paths) — `netlify.toml` already contains that redirect for Netlify.

**Security headers:** `netlify.toml` ships `Content-Security-Policy` (only `self` and
`generativelanguage.googleapis.com` may be contacted), `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Cross-Origin-Opener-Policy` and
`Cross-Origin-Resource-Policy`. On a non-Netlify host, set equivalent headers yourself — the
CSP is what stops injected script from reading your keys.

After deploying, open the site, add your keys, and check the browser devtools network tab: exam
turns go to `generativelanguage.googleapis.com` and nowhere else.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| “No usable Gemini API key” when starting | Add at least one key in the *Gemini API keys* panel. |
| “Gemini rejected that key” | The key is wrong/expired — create a fresh one at aistudio.google.com/apikey. |
| Every key says *Cooling down* | Your quota is exhausted; wait for the shown countdown or add another key. |
| “Examiner took too long to respond (60s limit)” | The turn exceeded the 60s budget. Press Retry (free-tier models are slower at peak times), or pick a lighter model from the **Model** dropdown. If it *always* times out while other sites load fine, a proxy/extension may be stalling long requests to `generativelanguage.googleapis.com`. |
| `Model not found` / bad_request naming the model | Open the panel and pick a model from the dropdown — that list is what your keys can actually use. |
| Requests fail with `network` | Check connectivity/adblockers/extensions; corporate proxies may block `generativelanguage.googleapis.com`. |
| “Speech recognition is not available” | Chrome/Edge support the Web Speech API; Firefox/Safari may not — typing always works. |
| Port 5173 is already in use | A previous server is still running: close its window, or free the port. |
| `node` is not recognized | Install Node.js LTS from nodejs.org, then re-run `Start Fletcher.bat`. |
| Double-click opens a blank page | Wait for “ready” in the server window, then refresh http://localhost:5173. |

---

## Known limitations

1. **No live Gemini call was made from the development environment** (no API key was available
   there). The full pipeline is covered by mocked-network tests and the error paths were verified
   against real HTTP-shaped responses, but your first run with a real key is the remaining
   end-to-end confirmation.
2. **Client-side keys are a personal-use design.** Anyone who can open devtools on your browser
   profile can read your keys. This is the explicit trade-off for having no backend; do not
   configure keys on shared machines.
3. **Browser speech varies.** Web Speech API support and recognition quality differ across
   browsers, accents, and microphones; the typed fallback covers unsupported cases.
4. **History is per-browser.** Sessions and keys live in localStorage — clearing site data erases
   them, and nothing syncs between devices.
5. **Security headers ship for Netlify only.** Other hosts must apply the same headers themselves.
6. **The examiner asks one question per turn by design** — no multi-part or audio-question delivery.

---

**About the author:** I'm Aarav, a 15-year-old developer, and this project is one of my self-taught experiments. Found a bug or have an idea? Open an issue — I'd love to hear it.