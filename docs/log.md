# Build log

One entry per stage, appended when that stage ends and read at the start of every
later session. Terse on purpose — reasoning lives in @docs/spec.md, sequencing in
@docs/plan.md. This file records what actually happened, including what was got
wrong.

---

## Stage 0 — decisions recorded, spec amended

**2026-08-22**

### Built

- `docs/plan.md` — 15-stage plan. Stages 1–8 are the whole system minus pixels and
  none of them need a browser; 9–14 are screens; 15 is deploy. Stage 7 (real Claude
  client + the §8 tuning harness) is the only stage that spends money and the only
  one marked movable.
- `docs/spec.md` — amended in §1, §2, §3, §4 and §6 to match the decisions below.
  The spec was edited rather than worked around; it remains the source of truth.
- `CLAUDE.md` — `## Decisions` section, plus the constants named in the kcal
  non-negotiable so they survive compaction.

### Decided, and why

- **TypeScript throughout**, npm workspaces (`@kcal/core` / `@kcal/server` /
  `@kcal/web`). The spec never named a backend language — §2 was Python
  pseudocode, §5 React. Deciding factor: `core` must be importable by the stats
  screen, or "no inline kcal math anywhere else" is unenforceable in the frontend.
- **`RANGE_TO_SD_DIVISOR = 2.56`**, replacing the spec's `/6`. `/6` assumes min/max
  are ±3σ bounds; §4's prompt asks for p10/p90, which spans 2.56σ. Under `/6` a
  five-item day came back with a band narrower than any single one of its items.
  `CORRELATION_FACTOR = 1.3` unchanged, and is now the only fudge constant.
- **Partial overrides scale the existing range** around the new likely; a manual
  entry typed as one number is a point estimate. Setting only `kcal_likely` left
  min/max NULL, which would have reached `pert()` as holes.
- **`portion` multiplies the `analyzed` branch too.** §1's resolution order and
  §5's review card contradicted each other; the card wins, because "I had two"
  should not be expressed by hand-editing kcal — that would write a spurious
  correction row and pollute the calibration data.
- Schema deltas: `prompt_version`/`model` denormalised onto `analyses` so the cache
  key is single-table; `analysis_runs.cache_hit`; `corrections.entry_id` nullable
  `ON DELETE SET NULL` (CASCADE destroyed the calibration data the table exists to
  collect); CHECK constraints making the resolution fall-through unwritable.

### Corrected mid-stage

First pass claimed that `temperature: 0` being rejected on newer models meant
"principle 3 rests on the cache, not on temperature." Wrong for the model v1 runs
on. On Haiku 4.5 temperature carries determinism and the cache is a second
mechanism on top of it; cache-only is what a swap to 4.7+ *would* produce, not
today's situation.

Verified: `temperature` accepted on Haiku 4.5 and the 4.6 generation, 400 on 4.7+
(Opus 4.7/4.8, Sonnet 5, Opus 5, Fable 5). Thinking is on by default when omitted
on the Claude 5 models — but *off* by default on Opus 4.7/4.8, which is the
exception in the other direction. `output_config.effort` errors on Haiku 4.5 even
though `output_config.format` on the same object is required. Spec §1/§4 and plan
Stages 0/7 corrected; Stage 7 gained a capability-lookup item.

### Deferred

- The ~20 smaller defaults (copy-from append semantics, `/impact` returning both
  counts, `position` scope, 409 on user delete, session cookie params, …) live in
  `docs/plan.md` → Decisions and were **not** folded into spec §3. They are gaps in
  the spec rather than contradictions, so §3 was left alone. Revisit if §3 gets
  edited for other reasons.

### Gaps

- No executable code. Stage 1 is the first stage that produces any.
- `CLAUDE.md` → Commands still `TBD`; filled in at Stages 1, 3 and 9.
- `prompt_version` is `v1.0` by assumption — nothing tuned against real logs yet.
  That is Stage 7, and it needs 15–20 real logs from the user first (§8).

---

## Stage 1 — kcal core module

**2026-08-22**

### Built

- npm workspaces skeleton: root `package.json` (workspaces, Vitest, `tsc -b`),
  `tsconfig.base.json`, `packages/core`. TypeScript 5.9, Vitest 3, Node 24.
- `@kcal/core` — `types.ts` (plain-object shapes), `kcal.ts` (all the math),
  `index.ts` (public surface), `demo.ts`. `kcal.ts` imports nothing but a
  type-only import of its own `types.ts`; the module has no runtime dependency
  on anything, standard library included.
- `kcal.test.ts` — 62 tests, written and run red before the implementation
  existed. Table-driven for `pert`, the resolution branches and the
  fall-through cases; four seeded property tests over 200 generated days.
- `npm run demo -w @kcal/core` prints the five-item example, the widest item
  band (300) against the day band (682), and what `/6` would have printed
  (2,605–2,895, band 291) for contrast.

### Decided, and why

- **`resolveEntry` takes a `ResolutionContext`** (`ReadonlyMap` of analyses and
  meals) rather than pre-joined rows. Stage 2's `resolveDay` builds it once per
  request, so core stays I/O-free without the caller having to flatten anything.
- **Resolved values are rounded to whole kcal, day math is not.** Entries are
  displayed and stored as integers; `combineDay` keeps the unrounded mean/σ and
  rounds only the display triple, as spec §2 does.
- **`combineDay` returns `{mean, sd, total, min, max}`.** `rollingAverage`
  consumes the unrounded `mean`/`sd` — rounding per day first and averaging the
  rounded values would drift.
- **Macros ride along on `resolveEntry`,** scaled by portion. After a kcal
  override they scale by `override.likely / base.likely` against the
  **one-portion** base, not the portioned one: the override is a final total, so
  applying portion on top would double-count. Analysis rows are never mutated.
- **An override resolves even if its source row has gone missing.** The lookup
  in that branch exists only to scale macros; failing it drops macros to null
  rather than throwing, since the override already carries the answer.
- **`applyOverride` sorts rather than trusts** (spec §4's clamp rule), and an
  explicit `min`/`max` in the patch overlays the scaled bound.

### Guessed / flagged

- **The docs' five-item bounds were one kcal off; docs fixed, constant kept.**
  Plan Stage 1 and spec §2 both printed `2750 (2410–3090)`, which is what the
  unrounded `2 × 1.2815515655 = 2.5631` divisor gives (σ = 340.239). The
  mandated `RANGE_TO_SD_DIVISOR = 2.56` gives σ = 340.651 and therefore
  **2409–3091**, band 682. The gap is 0.4 kcal of σ; it only shows because
  2409.35 and 2409.76 fall on opposite sides of a rounding boundary.
  Resolved in the user's favour of the round constant: spec §2 and plan Stage 1
  restated to 2409–3091, and spec §2 gained a paragraph saying 2.56 is exact
  and must not be "corrected" to 2.5631 to make a printed number match.
  Spec §2's `/6` contrast numbers (2605–2895, band 291) were already right and
  reproduce exactly — the argument for the change was never in doubt, only one
  printed digit.
- `sumMacros` counts an entry as macro-covered when its macros object is
  non-null, treating individual null fields as 0. An analysis always has all
  three per the §4 schema, so this only bites on hand-written rows.
- A legacy override with `kcal_likely` set but null bounds resolves as a point
  estimate instead of throwing. The CHECK constraints make it unwritable; this
  is defensive only.
- `portion` is not validated. A negative portion produces negative kcal. No
  requirement covers it; Stage 4's PATCH validation is the natural home.

### Gaps

- `CLAUDE.md` → Commands: `Test:` and `typecheck` filled in. Linter still TBD
  (Stage 3), dev server TBD (Stage 9).
- `@types/node` is a root devDependency, needed only so `tsc` knows `console` in
  `demo.ts`. It does not reach `kcal.ts`.
- `@kcal/core` exports from `dist/`, so Stages 2–3 must run `npm run build`
  before importing it under plain Node. Verified working.

---

## Stage 2 — database, migrations, repositories

**2026-08-22**

### Built

- `@kcal/server` workspace (better-sqlite3 12, `@types/better-sqlite3`). Depends
  on `@kcal/core`; nothing in it does kcal arithmetic.
- `migrations/001_init.sql` — the full v1 schema, spec §1 plus the Stage 0
  deltas. Applied by `src/db/migrate.ts`, a `PRAGMA user_version` runner over
  numbered files. Each file runs inside its own transaction *together with* the
  version bump, so a half-applied migration cannot leave a version claiming work
  that was rolled back.
- `src/db/connect.ts` — the only way a connection is opened. `journal_mode = WAL`
  and `foreign_keys = ON` on every one. `resolveDatabasePath` honours
  `KCAL_DB_PATH`, then spec §6's `DATABASE_URL=sqlite:////data/app.db`, then
  `data/app.db`.
- Repositories: `users`, `analyses` (+ `analysis_runs`), `meals`, `entries`,
  `corrections`. Rows are snake_case, matching the columns exactly.
- `src/resolve-day.ts` — the only place a DB row becomes a calorie. Two queries
  build the `ResolutionContext`, then core does the rest.
- `npm run seed` / `npm run show-day <date>`. Seed writes one user, four
  analyses, two meals and three days spanning all three entry types, including a
  pinned meal entry and a fractional portion.
- 41 new tests (103 total) across `db.test.ts`, `constraints.test.ts`,
  `resolve-day.test.ts`, `seed.test.ts`, all against temp-file databases.

### Decided, and why

- **Rows stay snake_case; only `resolve-day.ts` speaks camelCase.** Core's input
  shapes are camelCase and spec §3's JSON is snake_case. Keeping the DB
  convention all the way to the API boundary means there is exactly one mapping
  layer, and it is the one place the "no kcal math anywhere else" rule has to
  hold.
- **Temp *files*, not `:memory:`, in tests.** WAL is a no-op on an in-memory
  database, and "WAL is actually on" is one of the things this stage owes.
- **Root `vitest.config.ts` aliases `@kcal/core` to its source.** The package
  resolves to `dist/` for real consumers, so without the alias a stale build
  would let server tests pass against yesterday's arithmetic. `npm run seed` and
  `npm run show-day` build core first, since plain Node does use `dist/`.
- **`seedDatabase(db)` is exported and the CLI is guarded.** The plan's verify
  step is "a total that matches a hand calculation"; `seed.test.ts` asserts that
  total rather than leaving it to be eyeballed. The hand calculation is written
  out in `seed.ts` beside the data it describes.
- **`esModuleInterop: true`** added to `tsconfig.base.json` for better-sqlite3's
  `export =`. Affects core's build too; core imports nothing, so it is inert there.

### Guessed / flagged

- **`macros.totalKcal` is the sum of likely values, not the day total.** The
  seed day is 2,950 by the first measure and 2,960 by the second — PERT's mean
  is not the sum of the likelies once a range is asymmetric. Both numbers are
  right; they answer different questions, and macro *coverage* is a share of the
  former. Caught by a failing test whose expectation had conflated them. Stage 9
  must not render `coveredKcal / totals.total`.
- **CHECK constraints beyond the four the plan named.** Added: `portion > 0`;
  override columns all-NULL or all-set; `kcal_min <= kcal_likely <= kcal_max` on
  both `entries` and `analyses`; `slot`/`slot_guess`/`confidence`/`mode`/`locale`
  enumerations; `log_date LIKE '____-__-__'`. The first two close gaps Stage 1's
  log flagged as deferred — a negative portion producing negative kcal, and a
  legacy likely with null bounds. `log_date` is a shape check only; it does not
  reject 2026-13-45.
- **Seed password hash is the literal `!no-password-until-stage-3`.** No verifier
  will accept it. Argon2id arrives in Stage 3; seeded data is for reading.
- **`mealImpact()` written early**, in `meals.ts`, because the counts are one
  query over columns this stage already owns. Stage 5 wires it to `/impact`.
  Untested beyond compiling — it is not a Stage 2 deliverable.

### Gaps

- No HTTP anywhere yet. `resolveDay` returns a shape close to what
  `GET /api/days/:date` needs but does not include the user's target — Stage 4
  joins that on.
- `corrections` has a repository and a constraint test, but nothing writes to it
  yet; the rules in plan.md → Decisions are enforced at Stage 4's PATCH.
- `nextPosition()` and `listEntriesByRange()` exist unused, for Stages 4 and 8.
- `CLAUDE.md` → Commands: linter still TBD (Stage 3), dev server TBD (Stage 9).

---

## Stage 3 — server, sessions, auth

**2026-08-22**

### Built

- Fastify 5 app (`src/http/app.ts`), built from an already-open `Database`
  rather than opening one itself — tests hand it a temp file, `main.ts` keeps
  ownership of the connection. Pino request logging to stdout by default,
  `logger: false` in tests.
- One error envelope for the whole API (`src/http/errors.ts`):
  `{ error: { code, message, details? } }`. `details` appears only on validation
  failures. Codes: `bad_request`, `unauthorized`, `invalid_credentials`,
  `forbidden`, `not_found`, `conflict`, `internal_error`. 404 and unexpected
  throws go through the same shape; the 500 branch logs the real error and
  returns a generic message.
- Argon2id via `@node-rs/argon2` (`src/auth/password.ts`), OWASP defaults
  written out explicitly (19 MiB / t=2 / p=1). `verifyPassword` never throws.
- First-boot admin (`src/auth/bootstrap.ts`): keyed on `countUsers() === 0`, so
  it is idempotent and never resets an existing admin's password from the env.
- Stateless signed cookie sessions (`src/http/session.ts`): `kcal_session` =
  `<user_id>.<issued_at>`, HMAC-signed by `@fastify/cookie`, `HttpOnly`,
  `SameSite=Lax`, `Max-Age` one year, **no `Secure`** (spec §0.1). `authenticate`
  decorator + `requireUser()` narrowing helper.
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me`,
  `PATCH /api/me`. `toPublicUser` (`src/http/serialize.ts`) has no
  `password_hash` field, so no route can leak it by forgetting to strip it.
- `src/main.ts` — open → migrate → first-boot → listen on `0.0.0.0:8080`
  (`PORT` overrides), SIGINT/SIGTERM close the app then the DB.
- ESLint 10 flat config at the repo root; `npm run lint` / `lint:fix`.
  `npm run dev` (watch) and `npm run start` for the API.
- 33 new tests (136 total) in `src/http/auth.test.ts`, written and run red
  first, driven through `app.inject()` against a temp-file DB.

### Decided, and why

- **The session cookie is re-resolved to a `UserRow` on every request.** One
  indexed PK read, and it is what makes deleting a user actually revoke their
  sessions — a stateless cookie otherwise stays valid for a year against an
  account that no longer exists. Tested.
- **`issued_at` is checked server-side, not just via `Max-Age`.** `Max-Age` is a
  request the browser is free to ignore; the age check is the one that binds.
- **`invalid_credentials` is a separate code from `unauthorized`** so the
  frontend can tell "wrong password" from "you were logged out" — but the *body*
  for an unknown username and a wrong password is byte-identical, and an unknown
  username burns an Argon2 verify against a dummy hash so the latencies match.
  No user enumeration. (Rate limiting stays deferred to spec §9.)
- **`PATCH /api/me` is `additionalProperties: false`.** `updateUser` will happily
  set `is_admin` or `password_hash`; the schema whitelist is the only thing
  stopping self-promotion, so there is a test firing `{is_admin: true}` at it.
- **`GET /api/me` returns `{ user: {...} }` with settings on the user object.**
  Spec §3 says "user, settings, target"; `locale` and `daily_target_kcal` are
  columns on `users`, so a separate settings envelope would only be a second
  shape to keep in sync.
- **Booting with an empty users table and no `ADMIN_USER`/`ADMIN_PASSWORD`
  throws.** There is no registration and no reset flow, so that combination is
  an app nobody can ever log into. Fail at boot, not with 401s.
- **`SESSION_SECRET` must be ≥ 32 chars**, enforced in `main.ts` only — tests and
  future embedders pass whatever they like to `buildApp`.
- **Linter: ESLint flat config, deliberately not type-aware.** `tsc -b` already
  type-checks the same files; a type-aware lint pass would double the cost to
  re-report the same errors. Rules beyond recommended: `eqeqeq` (null-tolerant),
  `no-console` (off in `demo`/`seed`/`show-day`/`main`), `_`-prefixed unused.

### Guessed / flagged

- **The error envelope shape is invented.** Spec §3 says "JSON in/out" and the
  plan says "JSON error envelope" and "`401` shape" without defining either.
  `{ error: { code, message, details? } }` is the contract from here on; Stage 9's
  API client will branch on `code`.
- **`daily_target_kcal` is bounded 500–20000** in the patch schema. A typo guard,
  not a judgement — but it is a number nobody specified.
- **`display_name` is capped at 80 chars**, also unspecified.
- **`POST /api/auth/logout` does not require a session** and always 200s.
  Clearing a cookie you may not have is harmless and 401-ing a logout is a
  nuisance with no security value.
- **`Algorithm.Argon2id` is written as the literal `2`.** `@node-rs/argon2`
  declares it as a `const enum`, which `isolatedModules` erases — importing it as
  a value yields `{}`. The test asserts the hash starts with `$argon2id$`.
- **One Stage 1 line changed to satisfy the new linter**: `kcal.ts`'s
  `let source: SourceBase | null = null` lost its redundant initializer
  (`no-useless-assignment`). No behaviour change.
- `buildApp` registers routes; a test that needs a throwing route builds its own
  instance, because Fastify closes route registration at `ready()`.

### Verified

`npm test` 136 passed, `npm run typecheck` clean, `npm run lint` clean. Curl
session against a real listener on `:8099`: `/api/me` without a cookie → 401
envelope; login → 200 + `set-cookie: kcal_session=…; Max-Age=31536000; Path=/;
HttpOnly; SameSite=Lax` (no `Secure`); `/api/me` with the cookie → the user;
`PATCH` with `{is_admin:true}` → 400; wrong password → `invalid_credentials`.

### Gaps

- No `/api/days`, `/api/entries`, `/api/meals`, `/api/analyze` yet — Stages 4–6.
  `resolveDay` still has no HTTP surface and `/api/me` does not yet feed a day
  view its target.
- Admin routes (`/api/admin/users`) are Stage 14; `userHasData()` and its 409
  rule exist in the repository but nothing calls them.
- Sessions cannot be revoked en masse except by rotating `SESSION_SECRET`, which
  logs everyone out. Acceptable for 2–5 users on a LAN.
- `CLAUDE.md` → Commands: web dev server still TBD (Stage 9).

---

## Stage 4 — days & entries API (manual entries only)

**2026-08-22**

### Built

- `GET /api/days/:date`, `POST /api/entries` (single or array),
  `PATCH /api/entries/:id`, `DELETE /api/entries/:id`,
  `POST /api/days/:date/copy-from`. Routes in `src/http/routes/days.ts` and
  `src/http/routes/entries.ts`; they own schemas and status codes and nothing
  else.
- `src/entries-service.ts` — the three rules that are not HTTP-shaped: the
  partial override, the correction, and the ordering. All three are
  `db.transaction`s. No arithmetic; it calls `applyOverride` / `resolveEntry`
  and decides *which* numbers to hand them.
- `src/http/dates.ts` — `isValidLogDate`, written arithmetically (leap-year
  rule, days-in-month table) rather than via `Date`. Parsing `'2026-08-20'`
  into a `Date` is midnight **UTC**, which is the previous day in half the
  world; that is the timezone question the whole design exists to avoid. There
  is no `today()` here and never will be.
- `resolve-day.ts` gained `resolveEntryRows` / `resolveEntryRow` so POST and
  PATCH can answer with resolved entries that need not be one day's worth.
  `resolveDay` is now a thin caller of the same path.
- `serialize.ts` gained `toApiDay`.
- 75 new tests (211 total) in `src/http/entries.test.ts`, written and run red
  first — 72 red, 3 passing (the 401s, which the auth decorator already
  handled).

### Decided, and why

- **`coerceTypes: false` on AJV**, overriding a Fastify default and changing a
  Stage 3 file. Found by a test that expected `{"kcal_likely": null}` to 400 and
  got a 201: AJV's coercion table turns `null` into `0` for an integer field, so
  the request created a **zero-calorie entry**. A missing number arriving as 0
  is precisely the failure `UnresolvableEntryError` exists to prevent, and it
  had a silent path in through the front door. The cost is that path parameters
  stay strings, so `/entries/:id` validates `^[1-9][0-9]{0,15}$` and the route
  calls `Number()`.
- **Two different baselines on a kcal PATCH, and they are not the same number.**
  The width scaling uses the entry's **current** resolution — spec §1 says
  "scales the existing min/max", and if you have already narrowed a range once,
  the next correction should keep your narrower band. The `corrections` row
  records the **un-overridden** resolution, because plan → Decisions says it must
  always measure Claude and never your own last correction. Tested both ways
  round: correct the same entry twice and the second row still carries the
  analysis's numbers.
- **A correction records the *portioned* estimate.** An analysis of 200/250/300
  at portion 2 shows the user 400/500/600; correcting to 700 records 400/500/600,
  not 200/250/300. Recording the one-portion figure would make the delta a
  function of the portion, which is noise in a calibration signal. If the same
  patch also changes `portion`, the baseline is computed at the **new** portion:
  "it was two portions and 900 kcal" replaces the two-portion estimate.
- **Only a corrected centre writes a correction.** Widening a range you already
  accepted says nothing about whether the estimate ran high or low, so a patch
  carrying only `kcal_min`/`kcal_max` is not a calibration signal. Neither is a
  meal with `manual_kcal` — Claude never saw it.
- **Positions are dense and rewritten on every move**, rather than left sparse.
  `PATCH {position: 2}` means "put it at index 2 in its group" and the group
  comes back numbered 0..n-1. It costs a handful of writes on a day with a dozen
  entries, and Stage 10's drag handler can send an index instead of inventing
  gap arithmetic. A move to another slot or day renumbers the group it left, so
  no hole is kept; a move with no explicit position appends.
- **Cross-user is 404, not 403.** Same answer as a missing entry, so probing ids
  cannot reveal that another user has an entry there.
- **`POST` accepts `source_type: 'manual'` only** — a one-value enum, widened in
  Stages 5 and 6. Until a meal or an analysis can be resolved, an entry
  referencing one is an entry the server cannot resolve.
- **`totals` on the wire is `{total, min, max}`**, not core's full
  `{mean, sd, total, min, max}`. The unrounded pair is an aggregation input; a
  client combining days gets it from `/api/stats` in Stage 8 rather than
  reassembling a period out of day responses.

### Guessed / flagged

- **`copy-from` onto the same date is allowed** and doubles the day. Nothing in
  the spec forbids it, it follows from append semantics, and rejecting it would
  have been an invented rule. Rows are snapshotted before the inserts, so it
  terminates.
- **Clearing an override is `PATCH {kcal_likely: null}`**, which unpins a meal or
  analyzed entry back to its source. On a `manual` entry it is a 400 with a
  readable message rather than a CHECK-constraint 500 — a manual entry has
  nothing to fall back to. Unpinning proper is a Stage 5 deliverable; this is the
  mechanism it will use.
- **Invented bounds nobody specified:** kcal 0..1,000,000; `portion` 0 <
  p ≤ 100; `note` ≤ 500 chars; at most 50 entries in one bulk POST.
- **A macro-coverage regression avoided rather than found.** Extracting
  `resolveEntryRows` initially rebuilt the macro object from the three nullable
  columns, which would have flipped an analysis with all-NULL macros from
  "covered" to "not covered" (Stage 2's log flagged that `sumMacros` treats a
  non-null macros *object* as coverage). `resolveDay` now reads the macro object
  core produced instead of the serialised entry.
- `DELETE` returns `{ok: true}` with a 200 rather than a 204, matching
  `/api/auth/logout` — everything the API answers with is JSON.

### Verified

`npm test` 211 passed (75 new), `npm run typecheck` clean, `npm run lint` clean.
Scripted curl session against a real listener on `:8098`, hand-checked against
spec §2: three manual entries (420 point, 700/900/1200, 180 point) → 1,517
(1,263–1,771) — mean 1516.67, σ = 195.3125 × 1.3 = 253.91; correcting the middle
entry to 1,100 scaled it to 856/1100/1467 and the day to 1,721 (1,410–2,031);
moving the snack to the 19th moved exactly 180 kcal; `copy-from` reproduced the
20th on the 21st with the override intact; reorder, delete, both date rejections
and the 401 all returned the Stage 3 envelope.

### Gaps

- No `/api/meals` (Stage 5) or `/api/analyze` (Stage 6), so in practice **nothing
  can create an analyzed or meal entry over HTTP yet**. The correction rules and
  the override-clearing path are implemented and tested against rows inserted
  through the repositories directly — they are correct but not yet reachable by a
  client.
- `label` on a resolved entry is always `null` for a manual entry. Stage 9 has to
  fall back to `note`, or the entry renders nameless.
- `mealImpact()` still unwired (Stage 5); `listEntriesByRange()` still unused
  (Stage 8).
- `CLAUDE.md` → Commands: web dev server still TBD (Stage 9).

## Stage 5 — meals API

**2026-08-24**

### Built

- `GET/POST /api/meals`, `GET/PATCH/DELETE /api/meals/:id`,
  `GET /api/meals/:id/impact`. Routes in `src/http/routes/meals.ts`; rules in
  `src/meals-service.ts` (`MealRuleError`, mirroring Stage 4's
  `EntryRuleError`). DELETE archives.
- `POST /api/entries` widened to `source_type: 'meal'` — `meal_id` + `portion`,
  no kcal columns. `createManualEntries` became `createEntries` over a
  discriminated `NewEntryInput` union.
- `PATCH /api/entries/:id {pinned}` — freezes the current resolution into the
  override columns, or clears them.
- `resolveMealBases()` in `resolve-day.ts` — a meal's one-portion estimate,
  resolved through `resolveEntry` rather than read off `manual_kcal`, so the
  meals list and a day total cannot disagree.
- `toApiMeal` / `toApiMealImpact` in `serialize.ts`.
- 58 new tests (268 total) in `src/http/meals.test.ts`, written and run red
  first — 52 red, 6 passing (the 401s and two schema rejections the existing
  validation already covered).

### Decided, and why

- **`base_analysis_id` is accepted on POST and PATCH**, which spec §3 does not
  list. §3 has POST analysing the description on create and PATCH taking
  `reanalyze`; both need the Claude client, so neither exists yet. Without some
  seam there is no way to create a meal carrying a *range* before Stage 6, and
  the propagation contract this stage exists to prove is only interesting on a
  range. It is also the seam Stage 6's confirm path will write through, so it is
  not throwaway. `reanalyze` is deliberately absent from both schemas and
  therefore 400s.
- **`/impact`'s `date_range` spans the affected entries only**, not every entry
  referencing the meal, and is `null` when nothing would move. The dialog quotes
  the count and the range in one sentence — "changes 12 entries across
  <range>" — so a range that included dates where nothing changes would describe
  the wrong set. This changed `mealImpact()`, which Stage 2 wrote early; it also
  gained a `user_id` filter it should have had.
- **Pinning is `PATCH {pinned: true}`, not `PATCH {kcal_likely: <current>}`.**
  The second would work and would write a `corrections` row with a delta of
  zero on every pin. A correction says "your estimate was wrong"; a pin says
  "leave this one alone". Sending both in one patch is a 400 rather than a
  guess at which wins. Pinning an already-pinned entry is a no-op, because the
  current resolution of a pinned entry *is* its override.
- **A meal entry cannot carry kcal at creation.** The schema has no kcal fields
  on the meal branch, so a POST cannot silently produce an entry that is pinned
  from birth and will never track the meal. Pin it afterwards, on purpose.
- **`POST /api/entries` is `oneOf` two `const`-discriminated branches** rather
  than one object with an enum. It keeps `portion` off manual entries and kcal
  off meal entries at the schema layer, and `source_type: 'analyzed'` matches
  neither branch — so Stage 6 widens by adding a third rather than by loosening.
- **Meals are resolved through `@kcal/core` even for the list view.** `kcal` on
  `ApiMeal` is derived and never stored; "manual_kcal wins and resolves as a
  point estimate" stays in one place. `resolveMealBases` takes the whole list so
  it is one query, not N.

### Guessed / flagged

- **Logging an archived meal is a 400**, with the message pointing at
  un-archiving. Nothing in the spec says so. Archiving is what DELETE does, so
  letting a new entry reference an archived meal would make the delete look like
  it had not happened; existing entries keep resolving through it, and an edit
  to an archived meal still propagates (both tested).
- **Un-archiving is `PATCH {archived: false}`.** No dedicated route, no spec
  guidance.
- **A meal that would become unresolvable is a 400 with a readable message**,
  caught before the write. The CHECK constraint would otherwise surface as a
  500.
- **`base_analysis_id` pointing at another user's analysis is a 400 reading
  "No analysis N."** Same message as a missing one — a meal create is not a way
  to enumerate another user's analysis ids. Nothing in SQL enforces this:
  `analyses.user_id` and `meals.user_id` are independent foreign keys.
- **Invented bounds nobody specified:** meal `name` 1–120 chars, `description`
  1–2000, `portion_label` ≤ 80, `manual_kcal` 0–1,000,000 (matching entries).
- **`GET /api/meals?include_archived=` is the string `'true'`/`'false'`**, not a
  boolean. Type coercion is off app-wide (Stage 4), so a query parameter arrives
  as what it is; the enum is there so `=false` cannot read as "yes".
- **`DELETE /api/meals/:id` returns `{meal}`, not `{ok: true}`** like
  `/api/entries/:id`. The meal still exists after the call and the client needs
  its new `archived` state, so returning it is more useful than a receipt.
- One Stage 4 test changed: `it.each(['meal', 'analyzed'])('rejects source_type
  %s')` lost its `'meal'` case, which is now valid and covered in
  `meals.test.ts`.

### Verified

`npm test` 268 passed (58 new), `npm run typecheck` clean, `npm run lint` clean.
Real listener on `:8097` (not `app.inject`), running the plan's verify step —
one meal on three dates at portions 1 / 2 / 1 with the third pinned:

```
POST /meals          201 {"min":400,"likely":500,"max":700}
GET /impact          200 {"affected_count":2,"pinned_count":1,
                          "date_range":{"from":"2026-08-18","to":"2026-08-19"}}

before the edit
  2026-08-18  400/500/700       day 517 (364–669)
  2026-08-19  800/1000/1400     day 1033 (729–1338)
  2026-08-20  400/500/700       day 517 (364–669)  [pinned]

PATCH /meals         200 {"min":500,"likely":600,"max":800}

after the edit
  2026-08-18  500/600/800       day 617 (464–769)
  2026-08-19  1000/1200/1600    day 1233 (929–1538)
  2026-08-20  400/500/700       day 517 (364–669)  [pinned]

DELETE /meals        200 archived=true | history resolves: 600 | listed: 0
                                                            | include_archived: 1
re-log archived      400 bad_request — Meal 1 is archived. Restore it before…
```

Two days moved, the pinned one held, and portion 2 stayed portion 2 through the
edit.

### Gaps

- **Analyses still have no HTTP surface**, so a meal carrying a range can only
  be created by a client that already has an `analysis_id` — which today means
  none. Stage 6 fixes this; the verify above inserted its two analyses through
  the repositories before starting the server.
- `POST /api/meals` does not analyse `description`, and `PATCH` has no
  `reanalyze`. Both are Stage 6/7 and both currently 400 if sent.
- No search on `GET /api/meals` — the list is unpaginated and name-ordered.
  Stage 12's meals screen filters client-side, which is fine at 2–5 users.
- Nothing warns on `PATCH /api/meals/:id`; `/impact` is a separate read the
  client is expected to make first. Stage 12 owns the dialog.
- `listEntriesByRange()` still unused (Stage 8).
- `CLAUDE.md` → Commands: web dev server still TBD (Stage 9).

## Stage 6 — analysis pipeline, stub client

**2026-08-24**

### Built

- `src/analysis/` — `client.ts` (the `AnalysisClient` interface, spec §4's item
  shape, `AnalysisUnavailableError`), `normalise.ts` (normalise + sha256),
  `validate.ts` (the server-side semantics the grammar does not cover),
  `stub-client.ts` (fixtures from the §4 anchors, plus a call counter).
- `src/analysis-service.ts` — cache → call → validate → persist, in that order.
  Writes `analysis_runs` + `analyses` and deliberately no entries.
- `POST /api/analyze` (`src/http/routes/analyze.ts`), returning
  `{run_id, cache_hit, items}`.
- `POST /api/entries` widened to `source_type: 'analyzed'` — a third
  `const`-discriminated branch carrying `analysis_id`, `portion` and optionally
  the kcal the review modal edited. `applyConfirmEdit` in `entries-service.ts`
  owns the override and the correction that edit owes.
- `findCachedAnalyses()` in the analyses repository.
- `errors.ts` gained `upstream_error` / `ApiError.upstream()` (502).
- `buildApp` takes an `analysisClient`, defaulting to `StubClient`.
- 67 new tests (335 total): `src/analysis/analysis.test.ts` (32, unit) and
  `src/http/analyze.test.ts` (35, over `app.inject`), written and run red first.

### Decided, and why

- **The cache lookup happens before the client is touched, and the test that
  binds is the call counter.** A stub is deterministic anyway, so "the numbers
  matched twice" would pass against a completely broken cache. `client.calls`
  is the assertion that can actually fail.
- **A cacheable analysis is stored under the hash of the *request* text; a batch
  item under the hash of its own `item_text`.** Spec §1 says caching cannot help
  a batch before segmentation, so batch always calls — but its items are still
  worth keying individually, which is what makes tomorrow's single "Schnitzel
  mit Pommes" free. Verified both ways round.
- **`findCachedAnalyses` returns a run's worth of rows, not the newest row.**
  One input can segment into several items ("Leberkässemmel und ein Kaffee" is
  two) and they share a hash. Returning the newest alone serves back half a
  breakfast; returning every row ever serves duplicates after a re-analysis. So:
  newest matching *run*, then that run's items.
- **A flagged proposal carries null kcal and no `analyses` row.** The numbers
  that got it flagged are junk, and pre-filling a review card with junk invites
  confirming it. Nothing is stored, so a 12,000 kcal row cannot sit in the cache
  waiting to be served back.
- **An unedited number at confirm is not an edit.** A client that echoes the
  proposal back unchanged must not pin the entry against a future re-analysis
  and must not write a zero-delta correction, so the override columns are
  written only when the resulting triple actually differs from the resolved
  base. Same spirit as Stage 5's decision that pinning is not a correction.
- **The confirm-time correction records the portioned estimate**, and a later
  PATCH still records the analysis's numbers — Stage 4's two-baselines rule,
  now reachable over HTTP for the first time and tested end to end.
- **`upstream_error` (502) is a new error code.** A failed Claude call is
  neither a client mistake nor a bug here; the text is still good and the right
  move is retry, which the frontend can only offer if it can tell 502 from 500.
  Nothing throws it yet — Stage 7's `stop_reason === 'max_tokens'` check does.
- **An unrecognised `confidence` falls back to `low`, not `medium`.**
  Confidence is a claim about calibration; one we cannot read is one we do not
  have.
- **Normalisation strips punctuation with `\p{L}`/`\p{N}`, not `a-z`.** An
  ASCII-only regex turns "Weißwurst" into "w wurst" and collides distinct foods
  — not an edge case in a German food log.

### Guessed / flagged

- **`mode` is required on `POST /api/analyze`** and accepts only
  `single`/`batch`. Spec §3 lists it without a `?`, so no default was invented.
  `meal` is a valid *column* value but not offered on this route — a meal's
  description gets analysed through `/api/meals`, which is still Stage 7.
- **`date` is accepted and used for nothing.** Spec §3's body has it; analyze
  creates no entries, so there is nothing for it to mean. It is validated as a
  real calendar date so a broken one fails here rather than at confirm.
- **`cache_hit` was added to the response**, which spec §3 does not list. A call
  that cost money and one that did not are worth telling apart from outside.
- **`POST /api/analyze` answers 200, not 201.** It does create rows, but the
  resource the client is trying to create is an entry, and this route
  deliberately does not create one.
- **Invented bounds nobody specified:** `text` 1–4,000 chars (spec §9 lists
  request size limits as a question exposure would force), label truncation at
  120 chars.
- **The stub answers an unfixtured input with a wide, low-confidence fallback**
  rather than throwing, because the prompt's first rule is "always produce an
  estimate, never refuse". Deterministic, so it cannot mask a cache bug.
- **One Stage 4 test renamed.** `rejects source_type analyzed, which arrives in
  a later stage` was passing for the wrong reason once `analyzed` became valid —
  it only proved that a missing `analysis_id` 400s. Renamed to say that.

### Verified

`npm test` 335 passed (67 new), `npm run typecheck` clean, `npm run lint` clean.
Real listener on `:8096` (not `app.inject`), running the plan's verify step:

```
--- single analyze, twice ---
POST /analyze          200 calls=1 cache_hit=false
  Leberkässemmel       500/590/700 [lunch, high] analysis_id=1
  Kaffee               2/12/60 [unknown, medium] analysis_id=2
POST /analyze again    200 calls=1 cache_hit=true
byte-identical items   true
run row                run_id=2 cache_hit=1

--- batch dump, then a single item from it ---
POST /analyze batch    200 calls=2 items=3
  Brötchen mit Butter  340/400/470 [breakfast]
  Schnitzel mit Pommes 1000/1200/1400 [lunch]
  Glas Bier            190/215/250 [dinner]
single from batch      calls=2 cache_hit=true analysis_id=4

--- confirm the batch ---
POST /entries          201 entries=3
day total              1818 (1603–2034)

--- edit a number in the review modal ---
proposal said          500/590/700
entry became           593/700/831 overridden=true
correction row         original 500/590/700 -> 700 (v1.0)

--- a segmentation failure ---
flagged proposal       analysis_id=null kcal null/null/null flag=implausible_kcal

--- cross-user ---
unknown analysis       400 No analysis 9999.
```

The second analyze reused analyses 1 and 2 and wrote run 2 with `cache_hit=1`;
`calls` never moved past the batch's. Day total hand-checked against spec §2.

### Gaps

- **No real Claude client.** Everything runs on `StubClient`; `ANTHROPIC_API_KEY`
  and `CLAUDE_MODEL` are still unread, and `prompts/v1.0.md` does not exist.
  Stage 7.
- **`POST /api/meals` still does not analyse `description`, and `PATCH` has no
  `reanalyze`.** Both 400 if sent. The pipeline they need now exists — this was
  left out because it is not on Stage 6's checklist, not because it is hard.
  `mode: 'meal'` is consequently never written to `analysis_runs`.
- `AnalysisUnavailableError` and `upstream_error` have no thrower yet, so the
  502 path is untested. Stage 7 owns it.
- `findCachedAnalysis` (singular) is now unused; `findCachedAnalyses` replaced
  it at the one call site. Left in place — Stage 8's export may want it.
- No re-analysis of an existing `analysis_run` against a newer prompt, which is
  the reason `prompt_version` is stored at all (spec §1). Not scoped to a stage.
- `listEntriesByRange()` still unused (Stage 8).
- `CLAUDE.md` → Commands: web dev server still TBD (Stage 9).

## Stage 7 — real Claude client + prompt tuning harness

**2026-08-24**

### Built

- `prompts/v1.0.md` — spec §4's system prompt, byte-identical to spec lines
  491–546 (checked with `diff`). The file **is** the prompt: no front matter, no
  markdown wrapper, nothing to strip, because any parsing rule between the file
  and the request is a way for the two to drift.
- `src/analysis/models.ts` — the capability table, keyed on model ID:
  `temperature`, `effort`, `thinkingOnByDefault`. Plus `hasSamplerDeterminism()`,
  which is the predicate spec §4's "record it in docs/log.md if the model is
  swapped" rule actually needs.
- `src/analysis/schema.ts` — §4's output schema for `output_config.format`.
- `src/analysis/prompt.ts` — loads `prompts/<version>.md`, `KCAL_PROMPTS_DIR`
  override for Stage 15's image layout.
- `src/analysis/claude-client.ts` — `buildRequest()` (pure) + `ClaudeClient`
  (`AnalysisClient`). `@anthropic-ai/sdk` 0.120.
- `src/analysis/factory.ts` — `KCAL_ANALYSIS` selects stub vs. real.
- `src/tune.ts` + `fixtures/logs.txt` — `npm run tune`.
- 69 new tests (404 total) in `src/analysis/claude-client.test.ts`, written and
  run red first. None of them touch the network.

### Decided, and why

- **Request building is a pure function**, separate from the client. The failure
  this stage is ordered around is not a bad estimate, it is a **400** — a
  parameter Haiku 4.5 requires and Sonnet 5 rejects, discovered after
  `CLAUDE_MODEL` was swapped. `buildRequest` is therefore fully testable without
  a key, and the swap-to-`claude-sonnet-5` case is a test rather than a hope.
- **An unknown model gets the empty capability set.** A permissive default takes
  the app down on a model swap; a conservative one costs determinism on a model
  nobody has configured yet and shows up as a missing `temperature` rather than
  a 400.
- **`mode` is not sent to the model.** It decides caching, not wording. Batch
  items are stored under their own `item_text` hash and served back to later
  *single* requests (spec §1), so a prompt that differed by mode would hand out
  answers produced under an instruction the asking request never used. Tested:
  `single` and `batch` build byte-identical requests.
- **A missing `ANTHROPIC_API_KEY` is a boot failure, not a fall back to the
  stub.** A stub standing in silently does not fail — it writes hand-written
  fixture numbers into a real food log, where nothing distinguishes them from
  estimates and no query can find them afterwards. `KCAL_ANALYSIS=stub` is the
  explicit opt-in.
- **`effort: 'low'` only where thinking would otherwise run unasked** (the
  Claude 5 family). Not sent on Haiku 4.5, where it errors; not sent on Opus
  4.7/4.8, which run thinking-off by default anyway. Lowering effort is the
  documented way to avoid reasoning cost — disabling thinking has its own
  failure modes.
- **`stop_reason: 'max_tokens'` and `'refusal'` both throw before parsing.** A
  truncated grammar-constrained response is invalid JSON at best and a
  plausible-looking half-day at worst; there is a test asserting the truncated
  case is refused *even when the partial happens to parse*.
- **CRLF is normalised out of the prompt on load.** Caching is a byte-exact
  prefix match, and a Windows checkout must not produce a different system block
  from a Linux container for the same `prompt_version`.
- **`AnalysisUnavailableError` gained an `ErrorOptions` parameter** so the
  underlying network error survives as `cause`. The 502 path is the one place
  where the real failure is upstream and worth keeping in the log.
- **`npm run tune` has a free dry-run mode** (`KCAL_ANALYSIS=stub`), with a
  three-line banner and no recordings written. It is how the harness itself gets
  verified without spending anything; recording stub output back into the stub
  corpus would be circular and would poison it.

### Got wrong / flagged

- **Spec §4's prompt-caching claim does not hold on the spec's own model, and
  the plan's verify step for it cannot pass.** §4 says the system prompt is
  "~1.5k tokens" and that marking it `ephemeral` means "cache hits bill at 10%
  of base input". Measured, `prompts/v1.0.md` is 3,026 characters ≈ **840
  tokens**, and **Haiku 4.5's minimum cacheable prefix is 4,096 tokens** (the
  minimum is not monotonic across generations: 1,024 on Sonnet 5 / Opus 4.8,
  2,048 on Opus 4.7, 4,096 on Opus 4.6/4.5 and Haiku 4.5). Below the minimum
  nothing caches and **nothing errors** — `cache_creation_input_tokens` and
  `cache_read_input_tokens` simply stay 0. So plan Stage 7's "verify
  `cache_read_input_tokens > 0` on the second run in a batch" is unreachable
  today, not because of a bug but because the prompt is too short.
  The marker is sent anyway, exactly as §4 says: it is free and it cannot error.
  **Resolved at the end of the stage — see below.**
- **The user message wording is invented.** Spec §3 fixes the API body and §4
  fixes the system prompt, but nothing specifies the user turn. It is currently
  `User locale: <de|en>\n\n<raw text>` — locale because spec §1 calls it a
  "prompt hint", raw text because the prompt is written for prose. Worth
  revisiting during §8 tuning; it is inside the cache key's blast radius in the
  sense that changing it changes every answer, so it needs a `prompt_version`
  bump like any other prompt edit.
- **`REQUEST_TIMEOUT_MS = 60_000` is invented.** The SDK default is ten minutes,
  which is not a latency anyone waits through holding a phone. Retries are left
  at the SDK default of 2.
- **`temperature: 0` on Haiku 4.5 is confirmed from current API documentation,
  not from a live call.** No `ANTHROPIC_API_KEY` and no `ant` credentials were
  available in this environment, so **nothing in this stage has been run against
  the real API** — the client is exercised entirely through an injected
  transport. The first real call will be the user's, via `npm run tune`.
- `fixtures/logs.txt` ships 15 **invented** German logs and a comment block
  saying so at length. §8 is explicit that the tuning set has to be real; the
  placeholders exist so the harness runs, and they are useless for deciding
  whether the prompt is any good.

### Gaps

- **The §8 tuning loop has not been run**, so `prompt_version` is still `v1.0`
  by assumption and no anchor has been checked against reality. That is the
  user's to run and needs 15–20 real logs first.
- `fixtures/recordings/` does not exist yet — the first real `npm run tune`
  creates it. Until then `StubClient` still answers from Stage 6's hand-written
  anchors, and `recordingsToFixtures()` is tested but has no real corpus to load.
- `POST /api/meals` still does not analyse `description` and `PATCH` has no
  `reanalyze`, so `mode: 'meal'` is still never written to `analysis_runs`. The
  client it needed now exists; this was left out because it is on no stage's
  checklist.
- The 502 path now has a thrower but still no HTTP-level test — `analyze.test.ts`
  runs on the stub, which cannot fail. A test injecting a failing client into
  `buildApp` would close it.
- `findCachedAnalysis` (singular) still unused; `listEntriesByRange()` still
  unused (Stage 8).
- `CLAUDE.md` → Commands: web dev server still TBD (Stage 9).

### Resolved after the stage report — prompt caching is not pursued

The caching finding above was put to the user as a product call. Decision:
**amend §4, keep the marker, and never grow the prompt to reach a threshold.**

What settled it was costing the alternative rather than just noting it was
possible. Ephemeral cache entries live 5 minutes; 2–5 people logging meals hours
apart means nearly every call is a cache *write* at ~1.25× base input, not a
read. So a 4,096-token prompt would bill ~5,120 effective input tokens against
today's 840 — **~6× worse**. "Cross the threshold and caching turns on" reads
like a saving and is a pessimisation at this traffic. Prompt caching pays for
bursty, high-frequency workloads; a home food log is the opposite.

The scale also argues against spending any more thought on it: a single-item
analyze is ~$0.002 on Haiku 4.5, so the whole analysis bill is around a dollar a
month, and the caching question was worth maybe $0.45 of that. `npm run tune`
over 15 logs costs roughly three cents — the "only stage that spends money"
framing is accurate but easy to over-read.

The mechanism that actually controls cost here is the `analyses` cache from §1,
which is *better* than prompt caching for this pattern: a repeat costs nothing at
all, permanently, rather than 10% of input inside a 5-minute window. It already
works and is tested (Stage 6).

Changed: spec §4's caching paragraph now carries the measurements, the per-model
minimums, and the "never grow the anchors to reach a threshold" rule; plan Stage
7's verify item is closed as dropped rather than deferred. Anchor growth during
§8 tuning remains driven by estimate quality alone — if it incidentally crosses
4,096 tokens, that is a wash, not a win.

## Stage 8 — stats & export API

**2026-08-25**

### Built

- `GET /api/stats?from=&to=` and `GET /api/export?format=json&from=&to=`, both
  in `src/http/routes/stats.ts`. Rules in `src/stats-service.ts` and
  `src/export-service.ts`; serialisation in `serialize.ts` (`toApiStats`,
  `toApiExport`).
- `@kcal/core` gained **`averageDays`** (average the means, average the σs, skip
  nulls, null if nothing was logged) and **`periodDelta`** (`{kcal, pct}`, null
  when either side is unlogged). `rollingAverage` is now `averageDays` over each
  trailing window — same behaviour, one definition of "average a range of days".
- `src/http/dates.ts` gained calendar arithmetic: `addDays`, `daysBetween`,
  `weekdayIndex` (0 = Monday), `eachLogDate`. Integer arithmetic via Hinnant's
  `days_from_civil`; still no `Date`, still no clock.
- `resolveDays(db, userId, from, to)` in `resolve-day.ts` — every **logged** day
  in a range, two queries for the whole range. A day with no entries is absent
  from the map, which is what keeps "unlogged" and "logged, summed to 0"
  distinguishable all the way to the response.
- `listEntries(db, userId, {from?, to?})` in the entries repository;
  `listEntriesByRange` is now a thin call to it (finally used, per Stage 2's
  note). `listAnalyses(db, userId)` for the export.
- 86 new tests (490 total): 10 in `core/src/kcal.test.ts`, 36 in
  `src/http/dates.test.ts`, 40 in `src/http/stats.test.ts`. Written and run red
  first.

### Decided, and why

- **The stats range is read wider than it is reported.** Two windows extend
  before `from`: the trailing 7-day average needs the 6 preceding days, and the
  period comparison needs the preceding period of the same length. Both are
  loaded in the same pass and neither appears as a row. Without the first, the
  rolling line at the left edge of every chart is an average of one day
  pretending to be an average of seven — worst exactly where a user starts
  reading it.
- **`granularity` is rejected, not ignored.** Spec §3 lists
  `granularity=day|week|month`; nothing spec §5 draws in v1 needs anything but
  daily rows, so it is unimplemented. Answering `granularity=month` with daily
  rows would be a silently wrong answer, so the query schema is
  `additionalProperties: false` and it 400s. **This is a deviation from spec §3
  and the spec has not been amended** — it is a narrowing the plan already made
  (Stage 8's checklist says `?from=&to=`), not a disagreement about design.
- **A gap is null in four separate places** and it is the same decision each
  time: day rows, rolling windows, weekday buckets, period averages. A logged
  day whose entries sum to 0 kcal is *not* null and is tested, because that is
  the distinction a "days with no entries are null, not 0" rule actually turns
  on.
- **The weekday index is Monday-first.** The users are German; a Sunday-first
  week would put the weekend at both ends of spec §5's bar chart.
- **Weekday buckets count logged days, not entries.** Two entries on one Monday
  is one Monday.
- **The export's range filters entries only.** Meals, analyses and corrections
  come whole. A meal is not a thing that happened on a date, and a correction's
  `created_at` is a *timestamp* — filtering on it would mean deciding which
  `log_date` a UTC instant belongs to, which is the one piece of reasoning this
  system does nowhere. Dumping the library whole also makes a ranged export
  self-contained: every `meal_id` and `analysis_id` an exported entry names
  resolves from inside the same file, including the analysis a meal is based on,
  which no entry points at directly. Tested.
- **Archived meals are exported.** An export is a backup; the archived half of
  the library is what history resolves through.
- **The export carries whole `analyses` rows**, `detail_score` / `input_hash` /
  `prompt_version` included, none of which v1 displays. Spec §0.1 principle 5 is
  "store more than you display", which only pays off if the dump carries it too.
- **`period.delta.pct` is rounded to one decimal**, and is null rather than
  infinite when the previous period averaged zero. One decimal is as fine a
  distinction as an estimate good to ±30% can carry.

### Guessed / flagged

- **`MAX_RANGE_DAYS = 366`, invented.** The response carries a row per day
  logged or not, so an unbounded range is an unbounded response. A year covers
  every v1 view with room to spare; a two-year comparison would need it raised.
- **The response shape is invented** — spec §3 names the route and its
  parameters and nothing else. `{from, to, daily_target_kcal, days[],
  weekdays[], period{previous, delta}}`; `days[].rolling_7` is named for its
  window so a 14-day line could be added beside it rather than replacing it.
- **`rolling_7` is non-null on an unlogged day** when the trailing window
  contains logged ones — the line continues across a gap while the bar does not.
  That is a chart decision made here rather than in Stage 13; if it reads wrong
  on screen, it is one line to null out.
- **`exported_at` is a wall-clock timestamp.** Not a `log_date` and never used
  as one, but it is the one clock read in either endpoint.
- **`analysis_runs` are not exported**, so an exported analysis's `run_id`
  dangles. Spec §3's list is "entries, meals, analyses, corrections" and
  `raw_response` would multiply the file size by the size of every raw model
  response. Flagged rather than decided: if the export is ever used to *restore*
  rather than to read, runs have to come with it.
- **`period.previous` is the immediately preceding window of the same length**,
  by calendar days rather than by "the previous calendar month". A 30-day
  request compares against the 30 days before it, which is not the same as
  August against July.
- `GET /api/export` returns a JSON body, not a file download — no
  `Content-Disposition`. Stage 14 owns the download button and can add it there.

### Verified

`npm test` 490 passed (86 new), `npm run typecheck` clean, `npm run lint` clean.
Real listener on `:8095` (not `app.inject`), a month of meal + analyzed entries
with every third day unlogged, plus one logged day inside the previous period:

```
GET /api/stats?from=2026-08-03&to=2026-09-01   200
  2026-08-03  Mo  2   1737 (1483–1991)   rolling 1818 (1691–1945)
  2026-08-05  Mi  0        —             rolling 1597 (1451–1742)
  …
weekday pattern   Mo n=4 1432 · Di n=3 1270 · Mi n=2 1268 · Do n=3 1464
                  Fr n=3 1498 · Sa n=2 1595 · So n=3 1494
period            days 30, logged 20, avg 1432 (1231–1632)
                  previous 2026-07-04..2026-08-02, logged 1, avg 1900
                  delta {"kcal":-468,"pct":-24.6}

GET /api/days/2026-08-03   day view {"total":1737,"min":1483,"max":1991}
                           stats row {"total":1737,"min":1483,"max":1991}
                           by hand   {"total":1737,"min":1483,"max":1991}
                           macros equal: true

a week nobody logged       200  all-null days: true  average: null  delta: null
400s                       missing from/to · backwards range · 2026-02-30 ·
                           367 days · granularity=month · format=csv

GET /api/export            200  entries 41  meals 1  analyses 21  corrections 0
                           contains 'password': false
?from=&to= one day         entries 2 (all on that date), meals still 1,
                           analyses still 21
```

The first day's rolling average (1818) is higher than the day itself (1737)
because the window reaches back to the logged day before `from` — the preload
doing its job, visible in the output.

### Gaps

- Nothing consumes either endpoint; Stage 13's stats screen and Stage 14's
  export button are the first callers. Both response shapes are therefore
  unexercised by a real client.
- No pagination or streaming on `/api/export`: a year of logging is a few
  hundred KB of JSON, built in memory. Fine at this scale, wrong at any other.
- `findCachedAnalysis` (singular) still unused.
- `POST /api/meals` still does not analyse `description`; `PATCH` still has no
  `reanalyze`; `mode: 'meal'` is still never written (Stage 6/7 carry-over).
- The 502 path still has no HTTP-level test (Stage 7 carry-over).
- `CLAUDE.md` → Commands: web dev server still TBD (Stage 9).

## Stage 9 — frontend shell + login + Today (read-only)

**2026-08-25**

### Built

- `@kcal/web` workspace: Vite 7 + React 19 + TS, `packages/web/index.html`,
  `vite.config.ts` (dev server on `:5173`, `host: true`, `/api` proxied to the
  Fastify process, `KCAL_API_URL` to point it elsewhere). Root scripts
  `npm run dev:web` and `npm run build:web`.
- `src/api/client.ts` — the typed client. `createApiClient({baseUrl, fetch})`
  plus a default instance; `login`, `logout`, `getMe`, `getDay`. Error envelopes
  come back as `ApiClientError` carrying `status`, `code` and `details`.
- `src/api/types.ts` — the wire types, **type-only re-exports from
  `@kcal/server`** rather than hand-written copies.
- `src/dates.ts` — `todayLogDate`, `addLogDays`, `toUtcDate`. The only clock read
  in the system.
- `src/format.ts`, `src/strings.ts`, `src/entries.ts`, `src/errors.ts` — display
  formatting, de/en copy, slot grouping, error wording. No arithmetic.
- `src/App.tsx` (auth gate), `src/screens/Login.tsx`, `src/screens/Today.tsx`,
  `src/components/{DayHeader,EntryList,TargetRing}.tsx`, `src/styles.css`.
- 109 new tests (599 total) across eight files, written and run red first —
  eight files failing to resolve, then green. Screen tests use
  `@testing-library/react` under jsdom, asked for per file with an
  `@vitest-environment` docblock so the server suites keep the node default.

### Decided, and why

- **The wire types are imported from `@kcal/server`, not re-declared.**
  `verbatimModuleSyntax` erases them, so nothing from the server — least of all
  better-sqlite3 — reaches the bundle, and a changed response shape now breaks
  `npm run typecheck` instead of drifting into a runtime surprise. The
  re-exports all pass through `api/types.ts`, so decoupling later is one file.
- **`todayLogDate` reads the *local* calendar fields**, never
  `toISOString().slice(0, 10)`. That one line is the whole "client owns today"
  rule: at 23:30 in Berlin the UTC date is still yesterday, and a late dinner
  would land on the wrong day. Tested by moving `process.env.TZ` to UTC+14 and
  UTC−11 and asserting the answer differs from the ISO string in both
  directions. `addLogDays` uses a `Date.UTC` round-trip — constructed and read
  in UTC, so the local zone never enters — rather than duplicating the server's
  epoch-day arithmetic in a second package.
- **The target ring is clamped and colourless.** `ringFraction` returns
  `min(1, max(0, total / target))`, and there is a test asserting the arc's
  class, stroke and dash offset are *identical* at 100% and 150%. Spec §5's "no
  state change at 100%" is a product requirement, so it is a test rather than a
  comment.
- **A dead server is not a logged-out user.** `GET /api/me` failing with
  `unauthorized` shows the login form; failing with anything else — including
  the client's `status: 0`, which means no response at all — shows a retry.
  Otherwise a phone off the LAN invites typing a password at nothing.
  `invalid_credentials` is deliberately *not* treated as a lost session: it
  belongs on the login form, `unauthorized` belongs to the gate.
- **The macro line is hidden on `covered_kcal / total_kcal`, both from the macro
  sum.** Stage 2's log warned that `macros.total_kcal` is the sum of the likely
  values and is a different number from `totals.total`; there is a test naming
  that distinction so a later refactor cannot quietly swap the denominator.
- **Slot grouping and ordering happen on the client** (`groupBySlot`), sorted by
  `position` then `id` and with the unslotted group last. The server already
  returns them ordered; sorting again costs nothing and keeps the screen right
  when Stage 10 starts mutating the array optimistically.
- **The day header's forward arrow is not capped at today.** `log_date` is
  explicit and the server takes any date; disabling it would be a rule nobody
  asked for. A "Heute" button appears only when the screen is not on today.
- **`module: ESNext` + `moduleResolution: bundler` in the web tsconfig**,
  overriding the base config's `nodenext`. Vite resolves, not Node, and nodenext
  brings CJS-interop rules that have nothing to do with a browser bundle. `tsc`
  is `emitDeclarationOnly` into `dist-types/` so it never fights Vite over
  `dist/`.

### Guessed / flagged

- **`@kcal/core` is a dependency and a project reference but has no runtime call
  yet.** Nothing on a read-only Today screen needs kcal arithmetic — the API
  arrives resolved. Rather than invent a use (a slot subtotal was considered and
  rejected as scope), there is a test that imports the module at runtime and
  checks both constants, so the wiring is proven now instead of at Stage 13.
- **All UI copy is invented**, in both locales — the spec fixes screen content,
  not wording. Locale defaults to German on the login screen, where there is no
  user to ask yet.
- **`P · C · F` stays literal in German too.** Spec §5 prescribes
  `P 32 · C 48 · F 24 g`; `E / KH / F` would be the German convention. Left as
  the spec has it; one line in `format.ts` if that reads wrong.
- **Numbers follow the user's locale**, so a German day reads
  `≈2.960 kcal (2.668–3.252)` where spec §5's example is
  `≈2,050 kcal (1,870–2,230)`. The structure is the spec's; the separator is
  `Intl`'s.
- **`MACRO_COVERAGE_MIN = 0.5` is invented.** Spec §2 says "a minority of the
  day" and names no number.
- **The date heading goes through `Intl.DateTimeFormat`** on a UTC-constructed
  date with `timeZone: 'UTC'`. That is the one `Date` in the display path; its
  tests assert content and weekday rather than an exact string, because ICU
  wording varies by platform.
- **A pinned or overridden entry has no visual marker.** Nothing requires one
  and there is no way to pin from the UI until Stage 10, which is where the
  affordance belongs.
- **`esbuild: { jsx: 'automatic' }` added to the root `vitest.config.ts`.** Web
  test files are `.tsx` and sit outside that package's tsconfig `include`, so
  esbuild is told how to transform them explicitly rather than left to infer it.
  It only applies to files loaded as JSX; the server and core suites are
  untouched.
- **`jsdom` is a *root* devDependency**, not the web package's — npm nested it
  under `packages/web/node_modules`, where Vitest, resolving from the repo root,
  could not find it.
- **iOS: only the viewport tag is in `index.html`.** Spec §6.1's Apple head
  block and the 180×180 `apple-touch-icon.png` are Stage 15's checklist items
  and were left there. Vite's hashed bundle filenames already satisfy that
  stage's cache-busting half.

### Verified

`npm test` 599 passed (109 new), `npm run typecheck` clean, `npm run lint`
clean, `npm run build:web` produces `index.html` plus hashed CSS/JS.

Live run in a real browser: the API on `:8090` over a seeded database (the
fixture user's placeholder hash replaced with a real Argon2id one, in a
throwaway script — `seed.ts` still writes a hash nothing accepts), Vite on
`:5199` proxying to it. Logged in, landed on today (2026-08-25, empty, ring
showing `Ziel 2.400`), paged back to the seeded days and compared every number
against `GET /api/days`:

```
            screen                              API
2026-08-20  ≈2.960 kcal (2.668–3.252)           {"total":2960,"min":2668,"max":3252}
            P 91 · C 215 · F 101 g              91 / 215 / 101, coverage 2170/2950
            FRÜHSTÜCK Porridge 400 (320–500)
            MITTAG    Leberkässemmel 570 (480–700)
            ABEND     Schnitzel mit Pommes 1.200 (950–1.450)
            SNACK     Handvoll Nüsse 350        manual point estimate, no band
                      Feierabendbier × 2 430    meal manual_kcal 215 × 2
2026-08-21  ≈1.256 kcal (1.118–1.394)           {"total":1256,"min":1118,"max":1394}
            P 20 · C 92 · F 15 g                19.5 / 92 / 15, coverage 630/1250
            Porridge × 1,5 600 (480–750)
            SONSTIGES Pizza vom Lieferdienst    unslotted group renders last
2026-08-22  ≈1.557 kcal (1.315–1.798)           {"total":1557,"min":1315,"max":1798}
2026-08-19  Nichts geloggt.                     entries 0, totals 0
```

Console clean apart from the two expected pre-login 401s from `/api/me` (two
because React StrictMode double-invokes the effect in dev).

### Gaps

- **Read-only.** No add, edit, delete, pin, reorder, copy-day, analyze box or
  meals picker — Stages 10–12. The only mutating call the frontend makes is
  logout.
- **The seed user still cannot log in.** `seed.ts` writes
  `!no-password-until-stage-3` and Stage 3 never came back for it. Anyone
  repeating the verification above needs the same throwaway hash step, or an
  empty DB and `ADMIN_USER`/`ADMIN_PASSWORD`.
- No stats, meals or settings screens, so nothing yet consumes Stage 8's two
  endpoints.
- Web test files are excluded from `tsc -b`, like every other suite in the repo,
  so the fixtures are typechecked but the tests themselves are not.
- `findCachedAnalysis` (singular) still unused; `POST /api/meals` still does not
  analyse `description`, `PATCH` still has no `reanalyze`, `mode: 'meal'` still
  never written; the 502 path still has no HTTP-level test (Stage 6/7
  carry-overs).

## Stage 10 — Today, editing

**2026-08-25**

### Built

- `src/day.ts` — the optimistic day. `recomputeDay`, `removeEntry`,
  `appendEntry`, `replaceEntry`, `draftManualEntry`, `optimisticEntry`,
  `optimisticPatch`, `reorderInSlot`. **The frontend's first kcal arithmetic**,
  and all of it through `@kcal/core`: `combineDay`, `sumMacros`,
  `applyOverride`, `scale`, `roundRange`.
- `src/useDay.ts` — the day controller: date, load, and the five mutations
  (`addManual`, `patch`, `remove`, `move`, `repeatDay`), each one
  snapshot → preview → write → **refetch**, rolling back to the snapshot on
  failure.
- `components/EntryEditor.tsx` (slot, portion, kcal, note, date, pin, delete),
  `components/ManualEntryForm.tsx`, `components/RepeatDayPicker.tsx`.
  `EntryList` rows became buttons with ↑/↓ beside them; `Today` is now layout
  over `useDay`.
- API client: `createEntry`, `patchEntry`, `deleteEntry`, `copyDay`. The stub
  client records every mutation's arguments.
- `@kcal/core` gained one export: **`roundRange`**. `scale` deliberately does
  not round, so a caller wanting a displayable triple needs it immediately
  after — without the export the web package would have written the
  `Math.round` itself, which is exactly the inline kcal math CLAUDE.md forbids.
- 79 new tests (678 total): `day.test.ts` (35), `useDay.test.ts` (23),
  `screens/Today.edit.test.tsx` (21). Written before the modules existed;
  `useDay.test.ts` and `Today.edit.test.tsx` were run red first (23 unresolved,
  then 21 failing).

### Decided, and why

- **Every mutation ends in a `GET /api/days/:date`.** The optimistic layer only
  has to be right for one round trip on a LAN, and the server is the only thing
  that knows the renumbered positions, the rescaled macros, and whether a
  `corrections` row was written. That is what lets the preview stay simple
  enough to be obviously correct.
- **A preview that cannot be right is not attempted.** `optimisticEntry`
  returns **null** for an unpin and for a cleared override, because both restore
  a number living in an `analyses` or `meals` row the client has never seen.
  Those run with the row dimmed (`pendingIds`) instead of showing a guess that
  would flicker. Same instinct as Stage 6's "a flagged proposal carries null
  kcal": do not pre-fill with something invented.
- **Macros are left to the refetch**, deliberately, and there is a test naming
  it. After a kcal override the server scales them against the *one-portion*
  base (Stage 1's log) — again a row the client does not hold. The macro line is
  the quietest thing on the screen; being right one round trip later is
  invisible, being wrong for the same beat would not be.
- **`buildUpdate` sends only what changed, and it is exported and tested for its
  own sake.** A `kcal_likely` the user did not touch writes a `corrections` row
  with a delta of zero, and a stream of those from people opening a form and
  closing it is exactly the noise that would ruin the calibration signal the
  table exists to collect. Saving an unchanged editor sends **nothing at all**.
- **A kcal edit and a pin toggle in one visit send only the kcal.** Sending both
  is a 400 (`applyPinPatch`), and of the two the kcal carries the intent — it
  pins the entry on its own.
- **Arrows, not drag.** They work with one thumb, need no pointer choreography,
  and send an *index* the server hands straight back (Stage 4 made positions
  dense for exactly this). They are scoped to the slot and disabled at each end
  of a group, so a move across slots is impossible by construction rather than
  by validation.
- **One mutation at a time**, gated on a `busyRef` rather than the `busy` state:
  two taps in the same tick would both read the same stale state, and the second
  would take its rollback snapshot mid-flight. At LAN latency the serialisation
  is invisible.
- **A failed write is a dismissible line, not a screen state.** The day below it
  is still the day and still readable; only the load failure takes the screen.
- **The editor is a fixed panel with `role="dialog"`, not a `<dialog>`.** Focus
  trapping and the top layer are more than a five-field form needs.
- **`log_date` is an `<input type="date">`**, which reads and writes exactly
  `YYYY-MM-DD`. No `Date`, no zone, nothing to get wrong.

### Got wrong / flagged

- **An HTML `step` silently broke the whole form.** The portion input started as
  `min="0.05" step="0.25"`, which makes `1` fail constraint validation — so
  clicking Save fired no `submit` event at all, with no error anywhere. Four
  tests timed out before the cause was found. Now `step="any"`; the server takes
  any real portion above zero, so a step was never right.
- **A `<label>` is named by everything inside it.** The pin checkbox's hint was
  nested in its label, which made the accessible name the whole sentence and
  broke `getByLabelText`. The hint is now a sibling.
- **The client's portion scaling can differ from the server's by a kcal.** The
  server scales the *analysis* by the new portion; the client scales the
  already-rounded resolved value by the ratio of the portions. Only reachable on
  a fractional portion, and only until the refetch lands. Documented in `day.ts`.
- **Macro coverage is inferred from the flat fields.** On the wire "had a macros
  object whose fields were all NULL" and "had no macros" are identical, so
  `entryMacros` treats both as uncovered. That matches every row the system
  actually produces (§4's schema gives an analysis all three; manual entries and
  `manual_kcal` meals have none), and it is the wire limitation Stage 2's log
  predicted would surface somewhere.
- **Invented, nobody specified:** all the new copy in both locales; the `FIX` /
  `pinned` badge on a pinned row (Stage 9's log flagged the missing affordance);
  the ↑/↓ glyphs; deleting from inside the editor with **no confirmation step** —
  the entry is one line of a food log and re-typing it is cheaper than a modal
  on every delete.
- The rollback message reads "Etwas ist schiefgelaufen." rather than "Keine
  Verbindung zum Server." when the API dies **behind the Vite dev proxy**: the
  proxy answers 500, so the browser sees an HTTP error rather than a failed
  fetch. In the single-container deployment (spec §6) the same failure is a real
  network error and reads correctly. Dev-only artefact; confirmed in the network
  log during the verification below.

### Verified

`npm test` 678 passed (79 new), `npm run typecheck` clean, `npm run lint` clean,
`npm run build:web` clean.

Live browser run: the API on `:8094` over an **empty** database with
`ADMIN_USER`/`ADMIN_PASSWORD` (the seed user still cannot log in — Stage 9's
gap), Vite on `:5194` proxying to it. Plan Stage 10's verify step, in order:

```
add manual   350 "Handvoll Nüsse" snack    ≈350 kcal       point estimate, no band
add manual   215 "Feierabendbier"  snack   ≈565 kcal
(analyzed entry seeded over the API — the analyze UI is Stage 11)
  Leberkässemmel 500/590/700               day 1158 (1057–1260)   hand-checked
correct 590 -> 700 in the editor
  entry became 593/700/831 + FIX badge     day 1269 (1148–1390)
  macros rescaled 24/45/32 -> 28/53/38
  corrections row:  entry 3, original 500/590/700 -> 700, v1.0
reorder      Feierabendbier up             order swapped, day total unchanged
move         Nüsse to 2026-08-24           day 919 — exactly 350 kcal left,
                                           and 350 arrived on the 24th
repeat a day copy 08-25 onto 08-24         appended: 3 entries, day 1269,
                                           the pinned override copied verbatim
delete       Feierabendbier                day 1054
--- API stopped mid-session ---
edit         350 -> 900                    preview shown, then rolled back to
                                           350, day still 1054, dismissible
                                           message; DB unchanged (entry 1 = 350)
```

Arrow scoping checked in the live DOM: the lone MITTAG entry has both arrows
disabled, the first SNACK has only ↓, the last only ↑.

### Gaps

- **No analyze box and no meal picker**, so `/api/analyze` and meal entries are
  still unreachable from the UI — Stages 11 and 12. Creating an analyzed entry
  for the verification above needed two curl calls.
- **The unpin path has no browser verification**, only unit and jsdom coverage:
  reaching it needs a meal entry, which the UI cannot create yet.
- No confirmation on delete, and no undo. Deliberate (above), but worth
  revisiting once real data exists.
- `pendingIds` only ever holds one id, since mutations are serialised. It is a
  list so Stage 11's bulk confirm does not have to change the shape.
- The editor does not offer `kcal_min`/`kcal_max` directly — only the centre,
  which scales the band. Widening a range by hand is possible over the API and
  not in the UI; nothing in spec §5 asks for it.
- The seed user still cannot log in (`seed.ts` writes a hash nothing accepts).
  Stage 9 carry-over, and it made this stage's verification start from an empty
  database.
- `findCachedAnalysis` (singular) still unused; `POST /api/meals` still does not
  analyse `description`, `PATCH` still has no `reanalyze`, `mode: 'meal'` still
  never written; the 502 path still has no HTTP-level test (Stage 6/7
  carry-overs).
