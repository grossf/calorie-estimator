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
