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
