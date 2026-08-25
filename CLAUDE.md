# Kcal — project memory

Self-hosted calorie tracker built around **estimates, not precision**. Users
describe food in casual German ("Leberkässemmel und ein Kaffee") and get a
calorie *range* back from the Claude API. Runs on a home LAN for 2-5 users.

Full spec: @docs/spec.md — read it before proposing architecture. It is the
source of truth; this file is the summary that survives context compaction.
Build plan and progress: @docs/plan.md. Decisions from earlier stages:
@docs/log.md.

## Non-negotiables

- **No HTTPS/TLS, no service workers, no PWA plugins.** LAN-only over plain
  HTTP is a deliberate, documented decision (spec §0.1). iOS home screen
  install works over HTTP via Apple meta tags (spec §6.1). Do not raise this,
  do not add it "while it's easy", do not leave TODOs about it. The deferred
  work is already written up in spec §9.
- **Never sum kcal ranges naively.** min+min / max+max produces a useless band.
  Use the PERT + variance approach in spec §2, with both named constants:
  `RANGE_TO_SD_DIVISOR = 2.56` (not 6 — the prompt asks for p10/p90 bounds) and
  `CORRELATION_FACTOR = 1.3`. All resolution goes through `@kcal/core` — no
  inline kcal math anywhere else, frontend included.
- **No gamification.** No streaks, badges, goal-met counters, or warning colours
  for eating more. Rolling averages only. This is a product requirement, not a
  style preference.
- **`log_date` is explicit, never derived from a timestamp.** No timezone logic
  anywhere in the system.
- **Meals propagate, portions don't.** Editing a meal's base estimate updates
  all non-pinned entries; `portion` lives on the entry. See spec §1.

## Decisions

Four spec-level questions were settled before Stage 1. The full list, plus ~20
smaller defaults that the spec left open, is in @docs/plan.md → Decisions.

- **TypeScript throughout**, npm workspaces: `@kcal/core` (pure kcal math, no
  I/O), `@kcal/server` (Fastify + better-sqlite3), `@kcal/web` (React + Vite).
  `core` is imported by both server and web — that is what makes "no inline kcal
  math anywhere else" enforceable in the stats screen rather than aspirational.
- **`RANGE_TO_SD_DIVISOR = 2.56`**, separate from `CORRELATION_FACTOR = 1.3`.
  The spec's original `/6` assumed absolute bounds while §4's prompt asks for
  p10/p90, which made a five-item day come back narrower than one of its items.
- **Partial overrides scale the existing range** around the new likely; a manual
  entry typed as a single number is a point estimate (`min = likely = max`).
- **`portion` multiplies the `analyzed` branch too**, not just `meal`; it is
  ignored when an override is set. It still never propagates.

Two consequences worth keeping in mind while building: **the client owns
"today"** — the server never derives a date from a clock — and the determinism
principle depends on the model in use (below).

### Temperature is model-dependent

`temperature: 0` **works on Claude Haiku 4.5**, the spec's default model, and is
what carries the determinism principle. It is *not* universally rejected. What is
true: temperature must be 1 or unset whenever thinking is enabled, and on Claude
4.7 and later models temperature is deprecated entirely — non-default values
return a 400 even with thinking off.

Consequences for the client:

- Send `temperature` only for models that accept it. A capability lookup keyed on
  model ID, not an unconditional parameter. Swapping `CLAUDE_MODEL` to
  `claude-sonnet-5` or `claude-opus-5` must not 400.
- On Claude 5 models, thinking is **on by default** when the `thinking` parameter
  is omitted. For this task that is unwanted latency and cost — set effort low
  explicitly if ever switching.
- If the model is ever switched to a 4.7+ model, the analyses cache becomes the
  only determinism mechanism. That is a real degradation of a stated product
  principle, not a footnote — record it in @docs/log.md if it happens.

Spec §1, §2, §3 and §4 have been amended to match. The spec remains the source of
truth: if code and spec disagree, fix the spec first.

## Stack

Single Docker container. SQLite (WAL) at `/data/app.db`. Backend serves the
built frontend as static files from the same process. No second service.

## Commands

<!-- fill these in once scaffolded, then keep them accurate -->
- Test: `npm test` (Vitest, from the repo root; `npm run test:watch` to watch)
- Lint/typecheck: `npm run lint` (ESLint 10 flat config, not type-aware) and
  `npm run typecheck` (`tsc -b`). `npm run lint:fix` autofixes.
- API dev server: `npm run dev` (watch) / `npm run start`. Needs `SESSION_SECRET`
  (32+ chars) plus `ADMIN_USER`/`ADMIN_PASSWORD` on an empty DB, and either
  `ANTHROPIC_API_KEY` or `KCAL_ANALYSIS=stub`.
- Web dev server: `npm run dev:web` (Vite on `:5173`, `/api` proxied to
  `http://127.0.0.1:8080` — override with `KCAL_API_URL`). Run the API too; it
  is a separate process only in development. `npm run build:web` builds the
  bundle Stage 15's image will serve.
- Demo the kcal math: `npm run demo -w @kcal/core`
- Seed a fixture DB: `npm run seed`; inspect a day: `npm run show-day 2026-08-20`
- **Tune the prompt: `npm run tune`. This is the only command that spends
  money** — one API call per line of `fixtures/logs.txt`, no cache in front of
  it. `KCAL_ANALYSIS=stub npm run tune` is a free dry run that exercises the
  harness against fixtures and tunes nothing.

`KCAL_ANALYSIS` selects the estimator: unset means the real client and a missing
`ANTHROPIC_API_KEY` is a boot failure, not a fall back to the stub. Stub numbers
are indistinguishable from estimates once they are in a food log, so that
asymmetry is deliberate.

## Working agreement

- Work one stage at a time (see @docs/plan.md). At the end of each stage, append
  a short entry to `docs/log.md`: what was built, decisions made and why,
  anything guessed or deferred, and known gaps. Keep it terse — this file is
  read at the start of every later session, so it must stay skimmable. Then
  report the same in chat and stop. Do not start the next stage without being
  asked.
- **Never run git write commands.** No `git commit`, `git add`, `git checkout`,
  `git reset`, or anything else that changes the repo or index state. The user
  reviews and commits each stage manually. A stage is finished when tests pass,
  the `docs/log.md` entry is written, and the report is given — then stop.
  Suggesting a commit message in the report is welcome; running it is not.
- Write tests before implementation for anything involving kcal arithmetic or
  the resolution order. These are the parts that are expensive to get wrong and
  cheap to test.
- Use a stubbed Claude client until the stage that explicitly builds the real
  one. Do not make live API calls to get earlier stages working.
- If something in the spec seems wrong or underspecified, say so and stop —
  don't silently pick an interpretation.
