# Kcal — staged build plan

## Context

`docs/spec.md` is a complete v1 design for an estimate-first calorie tracker, but
nothing has been built — the repo contains only the two docs. This plan turns the
spec into an ordered sequence of stages, each one independently runnable or
testable, with the risky arithmetic first and the UI last.

Four spec-level decisions were resolved before planning (see **Decisions**). Three
of them change the kcal module's contract, which is why they had to be settled
before Stage 1 rather than discovered inside it. The rest of the spec's gaps are
recorded below as defaults so no stage has to stop and guess.

The ordering principle: **anything that can silently produce a wrong number comes
first and gets tests written before implementation.** Kcal arithmetic, resolution
order, meal propagation, and cache determinism are all cheap to test and expensive
to get wrong. Screens are last because a wrong pixel is visible and a wrong total
is not.

---

## Stage 0 — record the decisions (do this first, it is five minutes)

- [ ] Write this plan to `docs/plan.md` (CLAUDE.md's working agreement references it)
- [ ] Amend `docs/spec.md` so it stays the source of truth:
  - §2: `sd = (kmax - kmin) / RANGE_TO_SD_DIVISOR`, `RANGE_TO_SD_DIVISOR = 2.56`,
        with a sentence explaining it follows from the p10/p90 framing in §4
  - §2: define the range-aware rolling average (average the σs, not RSS)
  - §1: resolution order gains a `portion` multiplier on the `analyzed` branch and
        an explicit error on fall-through
  - §1: schema deltas listed in **Decisions → Schema changes** below
  - §4: `temperature` is model-dependent — accepted on Haiku 4.5 (where it carries
        principle 3) and on 4.6, rejected with a 400 on 4.7+ including Sonnet 5 and
        Opus 5. Send it from a capability lookup, never unconditionally. Determinism
        degrades to cache-only if the model is ever swapped up
  - Add the missing `## 1. Data model` heading (CLAUDE.md cites "spec §1" twice)
- [ ] Add a `## Decisions` section to `CLAUDE.md` pointing at this file

---

## Decisions

Baked into every stage below. Recorded here because they are not derivable from
the spec as written.

### Answered

1. **Stack: TypeScript throughout.** npm workspaces — `@kcal/core` (pure kcal
   math, no I/O), `@kcal/server` (Fastify + better-sqlite3), `@kcal/web`
   (React + Vite). `core` is imported by both server and web, which is what makes
   CLAUDE.md's "no inline kcal math anywhere else" enforceable in the stats screen.
   Tests: Vitest.
2. **`RANGE_TO_SD_DIVISOR = 2.56`**, separate from `CORRELATION_FACTOR = 1.3`.
   The prompt asks for p10/p90 bounds; `/6` assumes ±3σ bounds and understates σ
   by 2.34×, which makes a five-item day narrower than one of its items.
3. **Partial override:** correcting an analyzed/meal entry scales its existing
   min/max around the new likely, preserving relative width. A manual entry typed
   as a single number is a point estimate (`min = likely = max`).
4. **`portion` multiplies the `analyzed` branch too**, not just `meal`. Ignored
   when an override is set. Portion still never propagates — it lives on the entry.

### Schema changes vs. spec §1

- `analyses`: add `prompt_version TEXT NOT NULL`, `model TEXT NOT NULL`
  (denormalised from `analysis_runs` so the cache is a single-table lookup).
  Cache index becomes `(user_id, input_hash, prompt_version, model)`.
- `analysis_runs`: add `cache_hit INTEGER NOT NULL DEFAULT 0`.
- `corrections`: `entry_id` becomes nullable with `ON DELETE SET NULL` —
  `CASCADE` destroys the calibration data the table exists to collect.
- CHECK constraints making the resolution order's fall-through unwritable:
  `manual` entries require `kcal_likely`; `analyzed` requires `analysis_id`;
  `meal` requires `meal_id`; meals require `base_analysis_id` OR `manual_kcal`.

### Defaults (change these now if you disagree; they are load-bearing)

- `resolve()` throws on an unresolvable entry. It never returns zeros.
- `meals.manual_kcal` resolves as a point estimate; it wins over `base_analysis_id`.
- `corrections.original_*` always records **the analysis's** numbers, never the
  previously-corrected ones, so repeat edits don't measure your own last edit.
- A correction row is also written when the review modal's kcal is edited before
  confirm — same signal as a PATCH.
- `/api/analyze` **does** persist `analysis_runs` + `analyses` (only entries are
  deferred). A fully cache-served call still writes a run row with `cache_hit = 1`.
- An item with `kcal_likely > 5000` is replaced by a flagged manual proposal
  carrying its raw text; sibling items survive.
- Days with no entries are **null, not 0**, everywhere in stats.
- Rolling averages of ranges average the σs (bias is correlated across days).
- Macro totals return `macro_covered_kcal` so the UI can hide the line when it
  describes a minority of the day.
- After a kcal override, macros scale proportionally for display; the analysis row
  is never mutated.
- `copy-from` **appends**, never replaces, and copies overrides verbatim.
- `position` orders within `(user_id, log_date, slot)`; NULL-slot entries render
  last as an unsorted group.
- **"Today" is computed by the client and sent explicitly.** The server never
  derives a date from a clock. This is the one place the "no timezone logic" rule
  needs a stated owner.
- Sessions: stateless signed cookie, `HttpOnly`, `SameSite=Lax`, 1-year expiry.
- `DELETE /api/admin/users/:id` returns 409 for a user with data.
- Migrations from day one: `PRAGMA user_version` + numbered SQL files.
- `max_tokens: 4000` (not 2000) and an explicit `stop_reason === 'max_tokens'`
  check — a truncated structured output is a broken response, not a short one.

---

## Stage 1 — kcal core module

Nothing else. No DB, no HTTP, no framework. Pure functions over plain objects.

- [x] Workspace skeleton: root `package.json` with workspaces, `@kcal/core`, tsconfig, Vitest
- [x] **Tests first** (`core/src/kcal.test.ts`), table-driven:
  - every resolution branch: override / meal×portion / analyzed×portion
  - pinned meal entry ignores a changed meal base
  - partial override scales min/max around the new likely, preserving width
  - manual single number → point estimate, σ = 0
  - fall-through cases throw `UnresolvableEntryError`
  - `pert()` against hand-computed values
  - the worked five-item example: 5 × (400/550/700) → 2750 (2409–3091)
  - empty day → (0, 0, 0), not a crash
  - properties: total mean = sum of item means; adding an entry never narrows the
    band; result is permutation-invariant
  - rolling average over a gapped series skips null days and averages σs
- [x] Implement `resolveEntry`, `applyOverride`, `scale`, `pert`, `combineDay`,
      `rollingAverage`, `sumMacros`, and the two constants
- [x] `npm run demo -w @kcal/core` — prints the five-item worked example

**Verify:** `npm test` green; demo output shows a day band wider than any single
item's band.
**Done when:** the module has no imports outside the standard library.
**Also:** fill in CLAUDE.md's `Test:` command.

---

## Stage 2 — database, migrations, repositories

- [x] Migration runner on `PRAGMA user_version`; `migrations/001_init.sql` with the
      full schema including the Stage 0 deltas and CHECK constraints
- [x] Connection helper applying `journal_mode = WAL` + `foreign_keys = ON` **on
      every connection** (better-sqlite3 does not do this for you)
- [x] Repository functions: users, entries-by-day, meals, analyses
- [x] `resolveDay(userId, date)` — loads rows, maps to core's input shape, calls
      `combineDay`. This is the only place DB rows become kcal.
- [x] `npm run seed` — a fixture user with three days spanning all three entry types
- [x] Integration tests against a temp DB file:
  - **meal propagation:** edit a meal's base → every non-pinned entry changes,
    across multiple dates; pinned entries do not
  - portion stays per-entry through a meal edit
  - CHECK constraints reject each malformed entry shape
  - WAL + foreign keys actually on

**Verify:** `npm run seed && npm run show-day 2026-08-20` prints a resolved day
whose total matches a hand calculation.

---

## Stage 3 — server, sessions, auth

- [x] Fastify app, JSON error envelope, request logging to stdout
- [x] Argon2id hashing (`@node-rs/argon2`); first-boot admin from `ADMIN_USER` /
      `ADMIN_PASSWORD` when the users table is empty
- [x] Signed cookie sessions (`@fastify/cookie`), auth decorator, `401` shape
- [x] `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me`, `PATCH /api/me`
- [x] Tests: first-boot creation, wrong password, missing cookie → 401, tampered
      cookie → 401, PATCH rejects unknown fields

**Verify:** curl login → cookie → `/api/me` returns the user; `/api/me` without a
cookie returns 401.
**Also:** fill in CLAUDE.md's `Lint/typecheck:` command.

---

## Stage 4 — days & entries API (manual entries only)

Deliberately no analyses and no meals yet — this stage proves the spine in
isolation.

- [x] `GET /api/days/:date` → resolved entries, totals, macros + coverage, target
- [x] `POST /api/entries` (single and array), `PATCH /api/entries/:id`,
      `DELETE /api/entries/:id`
- [x] `PATCH` writes a `corrections` row per the rules in Decisions
- [x] Reordering via `position`; `log_date` is patchable
- [x] `POST /api/days/:date/copy-from` (append semantics)
- [x] HTTP-level tests: build a day from manual entries, edit, reorder, move an
      entry to the previous day, copy a day, assert totals at each step
- [x] Cross-user isolation test: user A cannot read or patch user B's entries

**Verify:** a scripted curl session builds and mutates a day; totals match `@kcal/core`.

---

## Stage 5 — meals API

- [x] CRUD + archive-on-delete, `manual_kcal` meals creatable without an API call
- [x] `GET /api/meals/:id/impact` → `{affected_count, pinned_count, date_range}`
- [x] Meal entries with `portion`; pinning an entry (copy resolved values into the
      override columns)
- [x] Tests: edit a meal → totals change retroactively across dates; pinned entries
      unchanged; archived meals stay resolvable from history; impact counts correct

**Verify:** create a meal, log it on three dates with different portions, edit the
base, watch two days move and the pinned one hold.

---

## Stage 6 — analysis pipeline, stub client

- [x] `AnalysisClient` interface; `StubClient` resolving hand-written fixtures by
      normalised input (fixtures derived from the §4 anchors; replaced with real
      recordings in Stage 7)
- [x] Normalisation + sha256 hashing; cache lookup on
      `(user_id, input_hash, prompt_version, model)`
- [x] Validator: sort min/likely/max when out of order, `>5000` → flagged manual
      proposal, empty `items` → single manual proposal from the raw text
- [x] Persist `analysis_runs` + `analyses`; `cache_hit` runs
- [x] `POST /api/analyze`; confirm path from proposals → entries, writing
      corrections where the user edited a number
- [x] Tests: **second identical analyze makes zero client calls and returns
      byte-identical numbers**; changing `prompt_version` or `model` misses the
      cache; each validator branch; batch dump → N proposals → confirm → N entries

**Verify:** analyze a fixture twice, assert the stub's call counter is 1.

---

## Stage 7 — real Claude client + prompt tuning harness

The only stage that spends money. Can be pulled forward to just after Stage 1 if
you want to run the §8 tuning loop while the backend is being built — nothing in
the app depends on it until the client is swapped in here.

- [x] `prompts/v1.0.md` — the §4 system prompt, verbatim, in the repo
- [x] `ClaudeClient`: `output_config.format` with the §4 schema,
      `cache_control: {type: 'ephemeral'}` on the system block, `max_tokens: 4000`,
      `stop_reason` check, capture of input/output/cache-read tokens and latency
- [x] Confirm the exact model ID (`claude-haiku-4-5`, undated) and that
      `temperature: 0` is accepted on it — confirmed against current API
      documentation and encoded in the capability table; **not yet confirmed by a
      live call**, since no `ANTHROPIC_API_KEY` was available
- [x] **Capability lookup keyed on model ID**, not an unconditional parameter list:
      `temperature` only for models that accept it (Haiku 4.5, 4.6 generation),
      omitted on 4.7+; no `output_config.effort` on Haiku 4.5 — it errors there.
      Test that a `CLAUDE_MODEL` swap to `claude-sonnet-5` builds a valid request
      rather than a 400
- [x] `npm run tune` — runs `fixtures/logs.txt` through the current prompt, prints a
      per-input table (segmentation, likely, range width, confidence), and records
      raw responses into the stub's fixture corpus
- [x] ~~Verify `cache_read_input_tokens > 0` on the second run in a batch~~ —
      **dropped deliberately; not a deferred task.** It cannot pass on
      `claude-haiku-4-5`: the minimum cacheable prefix is 4,096 tokens, the v1.0
      prompt is ~840, and below the minimum nothing caches and nothing errors.
      Chasing it would also be a pessimisation — at this traffic (a few calls a
      day, 5-minute TTL) almost every call is a cache *write*, so a 4,096-token
      prompt bills ~6× today's effective input. Spec §4 amended with the
      measurements and the reasoning; the marker is still sent because it is free
      and correct. `npm run tune` prints the running total and explains the zero.
- [x] Wire `CLAUDE_MODEL` / `ANTHROPIC_API_KEY`; env flag selects stub vs. real
- [ ] **Then: the §8 loop is yours to run** — collect 15–20 real logs, score
      segmentation → centre → width, fix in that order, bump `prompt_version` on
      every change, re-run the whole set

**Verify:** `npm run tune` produces a table; `npm test` still passes with the stub.

---

## Stage 8 — stats & export API

- [x] `GET /api/stats?from=&to=` → daily rows (three kcal numbers, macros +
      coverage, entry count), null for unlogged days
- [x] Rolling average, weekday buckets and period deltas computed via `@kcal/core`
      (`averageDays` and `periodDelta`, added here; `rollingAverage` re-expressed
      over the first). `granularity` from spec §3 is **not** accepted — 400, not
      silently daily — since nothing in spec §5's v1 screens buckets by week or
      month
- [x] `GET /api/export?format=json&from=&to=` — entries with resolved values,
      meals, analyses, corrections
- [x] Tests: 30 seeded days with deliberate gaps; assert rolling average skips
      gaps, weekday buckets match hand calculations, export round-trips

**Verify:** seed a month, hit both endpoints, eyeball the JSON.

---

## Stage 9 — frontend shell + login + Today (read-only)

- [x] Vite + React + TS workspace importing `@kcal/core`; typed API client
- [x] Login screen, auth gate, logout
- [x] Today screen, read-only: date header with back/forward, entries grouped by
      slot, `≈2,050 kcal (1,870–2,230)`, muted `P 32 · C 48 · F 24 g` line below,
      target ring only when `daily_target_kcal` is set — **and no state change at
      100%**, no colour flip, no fill celebration
- [x] The client computes today's date and sends it explicitly

**Verify:** `npm run dev`, log in, page through seeded days; numbers match the API.
**Also:** fill in CLAUDE.md's `Dev server:` command.

---

## Stage 10 — Today, editing

- [x] Manual kcal entry; edit an entry (slot, portion, kcal, note); pin; delete
- [x] Drag or arrow reorder within a slot; move an entry to another day
      (**arrows**, not drag — one thumb on a phone, and they send the same
      dense index the server renumbers to)
- [x] "Repeat a day" picker → `copy-from`
- [x] Optimistic updates with rollback on error

**Verify:** build a full day by hand in the browser, correct one entry, confirm the
correction lands in the `corrections` table.

---

## Stage 11 — analyze flow + review modal

The app becomes usable for real logging here.

- [ ] Text input pinned at the bottom of Today; single vs. batch mode
- [ ] Review modal: one card per proposal, editable label / portion / slot / kcal;
      low-confidence flag; `clarifying_factors` as a dismissible line; one confirm
      commits all
- [ ] Add-meal-entry picker with portion
- [ ] Error and empty states: analyze fails, zero items, a `>5000` flagged item

**Verify:** type a real multi-item German dump, fix a segmentation error in the
modal, confirm, see the day total update.

---

## Stage 12 — meals screen

- [ ] List, search, create, edit, archive
- [ ] Impact dialog before an edit that changes estimates: *"This changes N entries
      across <range>. M pinned entries are unaffected."*
- [ ] Re-analyze action on a meal

**Verify:** edit a meal used on several days, confirm through the dialog, check the
affected days moved and the pinned entry did not.

---

## Stage 13 — stats screen

- [ ] Daily total chart + 7-day rolling average line; uncertainty ribbon as a
      toggle, **default off**
- [ ] Period summary with change vs. previous period
- [ ] Weekday average bar chart
- [ ] Macro sparklines, panel hidden entirely below 14 days of data
- [ ] Gaps render as gaps, never as zero bars
- [ ] Inline SVG, no chart library — four simple charts and the ribbon needs
      hand control anyway

**Verify:** a month of seeded data with gaps renders correctly; all aggregation
traces back to `@kcal/core`.

---

## Stage 14 — settings + admin

- [ ] Locale, display name, daily target
- [ ] Export download
- [ ] Admin-only user management (create, reset password, toggle admin, delete with
      the 409 path surfaced as a readable message)

**Verify:** create a second user as admin, log in as them, confirm data isolation.

---

## Stage 15 — deploy

- [ ] Multi-stage Dockerfile: build web → build server → single runtime image
      serving the built frontend as static files from the same process
- [ ] `Cache-Control: no-store` on `index.html`; hashed bundle filenames elsewhere
- [ ] `docker-compose.yml` per spec §6; `/data/app.db` volume
- [ ] iOS head block from §6.1 + a 180×180 `apple-touch-icon.png` at the document root
- [ ] Backup note in the README: `sqlite3 .backup`, not a live file copy
- [ ] **Verify from an actual phone on the LAN**: add to home screen, confirm the
      icon is not the grey generic one, confirm standalone mode, confirm a redeploy
      is picked up rather than served from iOS's HTML cache

**Verify:** `docker compose up`, open `http://<lan-ip>:8080` from your phone, log a
meal.

---

## Notes on ordering

- Stages 1–8 are the whole system minus pixels, and every one of them is testable
  without a browser. If something is going to produce a wrong number, it fails here.
- Stage 7 is the only stage that spends money and the only one that can be moved.
- Stage 15 can be pulled forward to just after Stage 9 if you want to dogfood on
  your phone while building — which is also the cheapest way to collect the real
  logs Stage 7's tuning loop needs.
- Per CLAUDE.md: stop at the end of each stage and report files changed, tests run
  with their output, and known gaps. Do not start the next stage unasked.
