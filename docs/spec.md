# Estimate-First Calorie Tracker — v1 Build Spec

## 0. Design principles

These are the constraints every decision below serves. When in doubt, re-read them.

1. **A vague log is a valid log.** The app never blocks, nags, or scolds you into precision. Missing detail widens the range; it never produces an error.
2. **Uncertainty is displayed, not hidden.** You see a range because the truth *is* a range. This is the honest alternative to a false-precision "487 kcal".
3. **The same input always gives the same number.** Temperature 0 + caching. Non-determinism invites re-checking, which is the failure mode we're designing away from.
4. **No gamification.** No streaks, no badges, no "you broke your run." Rolling averages only — they degrade gracefully and can't be "broken."
5. **Store more than you display.** Macros, raw responses, prompt versions, correction deltas. Display decisions are reversible; storage decisions are not.

---

## 0.1 Explicit non-goals — do not implement, do not suggest

**This section is a directive, not a placeholder.** These have been considered and
deliberately rejected for v1. An implementing agent should not raise them again,
should not add them "while it's easy," and should not leave TODO comments
proposing them.

### HTTPS / TLS — out of scope

This app runs on a private LAN over plain HTTP and is never exposed to the
internet. Do not add TLS termination, do not add a reverse proxy for certs, do
not generate self-signed certificates, do not add HSTS headers, do not redirect
HTTP to HTTPS, and do not mark session cookies `Secure`.

The owner is aware of the trade-off: on plain HTTP the session cookie can be
sniffed by anyone already on the LAN. That is an accepted risk for a home
network. The correct time to revisit this is *if and only if* the app becomes
reachable from outside the LAN, at which point TLS must be added before exposure,
not after. The full deferred checklist for that scenario is in §9 — it is
recorded there precisely so it does not need to be raised during v1.

**This does not break iOS home screen installation.** See §6.1. The commonly
cited "PWA requires HTTPS" rule refers to Chrome's automatic install prompt
criteria (`beforeinstallprompt`), which iOS does not implement at all. iOS Add
to Home Screen is a manual Share-sheet action with no gating criteria.

### Service workers — out of scope

Service workers require a secure context, which a LAN IP over HTTP is not. Do
not register one, do not add `vite-plugin-pwa` or equivalent, and do not build
an offline caching layer. This costs nothing: the server is on the LAN, so if
the network is unreachable the app has no data to show anyway. Offline support
for a self-hosted LAN app is a non-feature.

### Also out of scope for v1

- Web push notifications (requires a service worker and HTTPS)
- Public user registration or password reset flows (admin creates users)
- Rate limiting, CSRF tokens beyond SameSite cookies, or audit logging
- Postgres, Redis, or any second container
- Barcode scanning, food databases, recipe scaling, social features
- Streaks, badges, goal-met counters, or any gamification (see principle 4)

---

## 1. Data model

Enable WAL and foreign keys on every connection:

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
```

### users

```sql
CREATE TABLE users (
  id                INTEGER PRIMARY KEY,
  username          TEXT NOT NULL UNIQUE,
  password_hash     TEXT NOT NULL,           -- Argon2id
  display_name      TEXT,
  is_admin          INTEGER NOT NULL DEFAULT 0,
  locale            TEXT NOT NULL DEFAULT 'de',  -- 'de' | 'en', UI + prompt hint
  daily_target_kcal INTEGER,                 -- NULL = no target, no progress UI
  created_at        TEXT NOT NULL
);
```

First boot: if no users exist, create one from `ADMIN_USER` / `ADMIN_PASSWORD` env vars.
No public registration. No password reset flow — admin resets.

### analysis_runs

One row per Claude API call. Exists for debugging, cost tracking, and future
re-analysis with an improved prompt.

```sql
CREATE TABLE analysis_runs (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  input_text     TEXT NOT NULL,          -- the raw thing the user typed
  mode           TEXT NOT NULL,          -- 'single' | 'batch' | 'meal'
  model          TEXT NOT NULL,          -- e.g. claude-haiku-4-5
  prompt_version TEXT NOT NULL,          -- e.g. 'v1.0' — bump on every prompt edit
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  cache_read_tokens INTEGER,
  latency_ms     INTEGER,
  raw_response   TEXT,                   -- full JSON, for debugging
  cache_hit      INTEGER NOT NULL DEFAULT 0,  -- 1 = served entirely from the analyses cache
  created_at     TEXT NOT NULL
);
```

`prompt_version` is important. When you improve the prompt in three months, you
want to know which historical estimates came from the old one.

### analyses

One row per *food item*. A batch dump of a whole day produces one `analysis_run`
and N `analyses`.

```sql
CREATE TABLE analyses (
  id               INTEGER PRIMARY KEY,
  run_id           INTEGER NOT NULL REFERENCES analysis_runs(id),
  user_id          INTEGER NOT NULL REFERENCES users(id),
  item_text        TEXT NOT NULL,   -- Claude's segmentation of this item
  label            TEXT NOT NULL,   -- short display name
  slot_guess       TEXT,            -- breakfast|lunch|dinner|snack|unknown
  kcal_min         INTEGER NOT NULL,
  kcal_likely      INTEGER NOT NULL,
  kcal_max         INTEGER NOT NULL,
  protein_g        REAL,
  carbs_g          REAL,
  fat_g            REAL,
  detail_score     INTEGER,         -- 0-100, stored, not displayed in v1
  confidence       TEXT NOT NULL,   -- 'high' | 'medium' | 'low'
  clarifying_factors TEXT,          -- JSON array of strings
  assumptions      TEXT,            -- JSON array of strings
  input_hash       TEXT,            -- sha256 of normalised item_text, for cache
  prompt_version   TEXT NOT NULL,   -- denormalised from analysis_runs, part of the cache key
  model            TEXT NOT NULL,   -- denormalised from analysis_runs, part of the cache key
  created_at       TEXT NOT NULL
);

CREATE INDEX idx_analyses_hash
  ON analyses(user_id, input_hash, prompt_version, model);
```

**Cache lookup:** normalise `item_text` (lowercase, collapse whitespace, strip
punctuation), hash it, and look for an existing analysis with the same
`prompt_version` **and the same `model`**. Hit → reuse the row, skip the API call.
This is what makes "Leberkäsesemmel" cost nothing and return an identical number
every single time.

`model` belongs in the key because `CLAUDE_MODEL` is meant to be swapped (§4). Key
on `prompt_version` alone and a model swap silently returns the previous model's
answers, so the comparison you swapped in order to make is against stale data.

The cache reinforces principle 3 rather than replacing `temperature: 0`: on Haiku
4.5 both hold, and the cache additionally makes a repeat of the *same* input free.
On a 4.7+ model, where temperature is unavailable, the cache becomes the only
mechanism left holding that principle — see §4.

Caching only helps single-item and meal analyses. Batch dumps can't be cached
before segmentation — you've already paid for the call by the time you know the
items. That's fine; temperature 0 carries the determinism requirement.

### meals

Reusable, per-user. `base_analysis_id` holds the estimate for **one portion**.

```sql
CREATE TABLE meals (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  name             TEXT NOT NULL,
  description      TEXT NOT NULL,   -- what gets sent to Claude
  portion_label    TEXT,            -- free text: "1 Semmel", "1 Teller"
  base_analysis_id INTEGER REFERENCES analyses(id),
  manual_kcal      INTEGER,         -- set instead of base_analysis_id for known meals
  archived         INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,

  -- A meal must be resolvable. manual_kcal wins if both are set.
  CHECK (base_analysis_id IS NOT NULL OR manual_kcal IS NOT NULL)
);
```

Archive rather than delete — entries in your history reference these.

### entries

The only thing a day sums over. Every entry type resolves to the same three numbers.

```sql
CREATE TABLE entries (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  log_date    TEXT NOT NULL,        -- 'YYYY-MM-DD', explicit, never derived
  slot        TEXT,                 -- breakfast|lunch|dinner|snack|NULL
  position    INTEGER NOT NULL DEFAULT 0,
  source_type TEXT NOT NULL,        -- 'analyzed' | 'meal' | 'manual'

  analysis_id INTEGER REFERENCES analyses(id),  -- source_type='analyzed'
  meal_id     INTEGER REFERENCES meals(id),     -- source_type='meal'
  portion     REAL NOT NULL DEFAULT 1.0,        -- multiplier, meal entries

  -- Override. Set for 'manual' entries, or to pin a meal entry against
  -- future meal edits. NULL means "resolve normally".
  kcal_min    INTEGER,
  kcal_likely INTEGER,
  kcal_max    INTEGER,

  note        TEXT,
  created_at  TEXT NOT NULL,        -- ordering + audit only, NOT day assignment
  updated_at  TEXT NOT NULL,

  -- Make the resolution order's fall-through unwritable.
  CHECK (source_type IN ('analyzed','meal','manual')),
  CHECK (source_type != 'manual'   OR kcal_likely IS NOT NULL),
  CHECK (source_type != 'analyzed' OR analysis_id IS NOT NULL),
  CHECK (source_type != 'meal'     OR meal_id     IS NOT NULL)
);

CREATE INDEX idx_entries_day ON entries(user_id, log_date);
```

**Resolution order** (implement once, use everywhere):

```
if entry.kcal_likely is not NULL:
    -> (kcal_min, kcal_likely, kcal_max)          # override / manual / pinned.
                                                  # portion is NOT applied — a typed
                                                  # number is already final
elif source_type == 'meal':
    -> meal's base values × entry.portion          # propagates on meal edit
elif source_type == 'analyzed':
    -> analysis's values × entry.portion           # "actually I had two"
else:
    -> raise UnresolvableEntry                     # never return zeros
```

A meal's base values are its `base_analysis_id` row, or `(manual_kcal, manual_kcal,
manual_kcal)` when `manual_kcal` is set. `manual_kcal` wins if both are present.

**Partial overrides.** Setting only `kcal_likely` on an entry that previously
resolved from an analysis or a meal scales the existing min/max around the new
likely, preserving relative width — correcting the centre is not a claim to have
removed the uncertainty. A `manual` entry created from a single typed number is a
point estimate (`min = likely = max`), because reading 350 off a wrapper genuinely
is certain. Never leave min/max NULL beside a non-NULL likely.

This is the whole mechanism. Editing a meal's base estimate updates every
non-pinned entry retroactively, while `portion` stays per-entry and can never be
mass-edited. Both requirements, one design, no conflict.

### corrections

Every time you override a Claude estimate, record what it said and what you said.

```sql
CREATE TABLE corrections (
  id             INTEGER PRIMARY KEY,
  entry_id       INTEGER REFERENCES entries(id) ON DELETE SET NULL,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  original_min   INTEGER, original_likely INTEGER, original_max INTEGER,
  corrected_likely INTEGER NOT NULL,
  prompt_version TEXT,
  created_at     TEXT NOT NULL
);
```

Costs nothing now. In six months it tells you whether Claude systematically
over- or under-shoots *your* descriptions — a real calibration signal you can
fold back into the prompt, or surface as "your estimates run ~8% low."

Two rules keep that signal clean:

- `original_*` always records **the analysis's** numbers, never the
  previously-corrected ones. Correct the same entry twice and the second row must
  still measure Claude, not your own first correction.
- `entry_id` is nullable and deletes to NULL rather than cascading. Deleting an
  entry must not destroy the calibration data this table exists to collect.

A correction row is also written when the analysis review modal's kcal is edited
before confirm — it is the same signal as a later PATCH, and it is the moment
segmentation and portion errors are most often caught.

---

## 2. Computed values

Implement these in one module. Never sum mins to mins.

```python
RANGE_TO_SD_DIVISOR = 2.56   # p10..p90 spans 2 × 1.2816 σ
CORRELATION_FACTOR  = 1.3    # entries err in the same direction

def pert(kmin, klikely, kmax):
    mean = (kmin + 4 * klikely + kmax) / 6
    sd   = (kmax - kmin) / RANGE_TO_SD_DIVISOR
    return mean, sd

def day_total(entries):
    means = []; variances = []
    for e in entries:
        kmin, klikely, kmax = resolve(e)
        m, s = pert(kmin, klikely, kmax)
        means.append(m); variances.append(s ** 2)

    total = sum(means)
    sd    = (sum(variances) ** 0.5) * CORRELATION_FACTOR
    return round(total), round(total - sd), round(total + sd)
```

**Why 2.56 and not 6.** The classic PERT divisor of 6 is correct only when min and
max are near-absolute bounds spanning ~6 σ. §4 instructs the model to do the
opposite — bracket roughly the 10th and 90th percentile — and a p10–p90 span is
2 × 1.2816 = 2.56 σ. Dividing by 6 understates every item's σ by a factor of 2.34,
and no value of `CORRELATION_FACTOR` repairs that.

The constant is **2.56 exactly**, not the unrounded 2.5631. `2 × 1.2815515655 =
2.5631031…`; the third significant digit is noise next to a `CORRELATION_FACTOR`
that is an admitted fudge and an underlying estimate good to about ±30%, so the
round number wins. It shifts a day's σ by ~0.4 kcal, which is occasionally enough
to move a *displayed* bound by one — see the worked example below. Do not
"correct" the constant to 2.5631 to make a printed number match.

The failure is visible in one example. Five items of 400/550/700 each, an item band
300 wide: with `/6` the whole day comes back 2605–2895, a band **291 wide — narrower
than any single one of its five items**. With `/2.56` it comes back 2409–3091, 682
wide, which sits sensibly between the independent-error and fully-correlated bounds.
The two divisors encode different claims about what `kcal_min`/`kcal_max` mean; only
one of them matches the prompt. Displayed day ranges are correspondingly ~2.3× wider
than the `≈2,050 kcal (1,870–2,230)` example in §5, which was drawn from the old math.

`CORRELATION_FACTOR = 1.3` remains a deliberate fudge, and is now the only one.
Independent-error summation understates real uncertainty, because if you
systematically underestimate portions then every entry is wrong in the same
direction. Keep both as named constants so they can be tuned separately once you
have correction data — they mean different things and will not move together.

**Averaging days.** A rolling average over N days averages the means and **averages
the σs** — it does not root-sum-square them. Independent-error averaging would shrink
the band by √N, which is dishonest for exactly the reason `CORRELATION_FACTOR` exists:
a systematic estimation bias persists across days rather than cancelling. Days with no
entries are `None`, never 0, and are skipped rather than averaged in — a day you did
not log is not a day you did not eat, and rendering it as a zero is both wrong and the
judgemental affect §5 forbids.

Macros sum plainly — no ranges stored, no ranges displayed. Manual entries and
`manual_kcal` meals carry no macros, so also return the kcal actually covered by the
macro sum; a `P/C/F` line describing a minority of the day should be hidden, not shown.

---

## 3. API surface

All routes under `/api`, session cookie auth, JSON in/out.

### Auth
```
POST   /api/auth/login          {username, password}
POST   /api/auth/logout
GET    /api/me                  -> user, settings, target
PATCH  /api/me                  {display_name?, locale?, daily_target_kcal?}
```

### Analysis (persists analyses, not entries)
```
POST   /api/analyze
       {text, mode: 'single'|'batch', date?}
       -> {run_id, items: [{label, slot_guess, kcal_min, kcal_likely, kcal_max,
                            protein_g, carbs_g, fat_g, confidence,
                            clarifying_factors, assumptions, analysis_id}]}
```

Analyses and their `analysis_runs` row **are** written here — that is what feeds the
cache and what `analysis_id` in the response refers to. What is deferred is entries.
A call served entirely from cache still writes a run row, with `cache_hit = 1`, so
usage stays auditable. Abandoning the review modal leaves analyses with no entry
attached; that is fine and they remain cache-warm.

**This is deliberately a two-step flow.** Analyze returns proposals; the UI shows
them as editable cards; the user confirms and *then* they become entries. This
gives you the natural moment to fix a segmentation error ("that was one sandwich,
not two") before it enters your history, and prevents junk entries when a call
goes sideways.

### Entries
```
GET    /api/days/:date          -> entries (resolved), totals, macros, target
POST   /api/entries             single or bulk-confirm from an analyze run
PATCH  /api/entries/:id         {slot?, portion?, kcal_*?, note?, log_date?}
DELETE /api/entries/:id
POST   /api/days/:date/copy-from   {source_date}   -> "repeat yesterday"
```

`PATCH` with `kcal_likely` writes a `corrections` row automatically when the
entry previously resolved from an analysis.

`log_date` is patchable — that's how you move a 1am snack to the previous day.
No timezone logic anywhere in the system.

**The client owns "today".** Something has to decide which date the Today screen
opens on, and it is the browser, sending the date explicitly as a parameter. The
server never derives a date from a clock — not a default, not a fallback. Read the
rule above as "the server has no concept of now", because a UTC container and a CEST
phone disagree after 22:00 local, which is precisely the bug the rule exists to
prevent.

### Meals
```
GET    /api/meals               ?include_archived=false
POST   /api/meals               {name, description, portion_label} -> analyses on create
GET    /api/meals/:id/impact    -> {entry_count, date_range} — call before editing
PATCH  /api/meals/:id           {name?, description?, manual_kcal?, reanalyze?}
DELETE /api/meals/:id           -> archives
```

`/impact` powers the confirmation dialog: *"This changes 12 entries across
2024-11-03 to 2025-01-18. Pinned entries are unaffected."*

### Stats & export
```
GET    /api/stats?from=&to=&granularity=day|week|month
GET    /api/export?format=json&from=&to=
```

Export dumps everything for the user: entries with resolved values, meals,
analyses, corrections. Human-readable, restorable, and useful for poking at in a
notebook.

### Admin
```
GET    /api/admin/users
POST   /api/admin/users         {username, password, is_admin}
PATCH  /api/admin/users/:id     {password?, is_admin?}
DELETE /api/admin/users/:id
```

---

## 4. The Claude call

**Model:** `claude-haiku-4-5` — undated; the current API rejects appended date
suffixes. Put it in an env var (`CLAUDE_MODEL`) so you can swap models and compare
against your correction data.

**Settings:** `temperature: 0`, `max_tokens: 4000`.

**`temperature` is model-dependent, and on Haiku 4.5 it is what carries principle
3.** `temperature: 0` is accepted on Haiku 4.5 and on the 4.6 generation. It is
rejected — 400 — on 4.7 and later, which includes Opus 4.7/4.8, Sonnet 5, Opus 5
and Fable 5, where sampling parameters were removed outright. Send `temperature`
from a capability lookup keyed on model ID, never unconditionally, so that swapping
`CLAUDE_MODEL` cannot 400. Do not send `output_config.effort` on Haiku 4.5 either —
it errors on this model, even though `output_config.format` is required (below).

Two further traps if the model is ever switched:

- **Thinking is on by default on the Claude 5 models** when `thinking` is omitted
  (Opus 4.7/4.8 are the opposite — they run thinking-off unless asked). For this
  task that is unwanted latency and cost. Set `output_config.effort` to `low`
  explicitly rather than disabling thinking, which has its own failure modes.
- **Determinism degrades.** On a 4.7+ model the analyses cache becomes the *only*
  mechanism holding principle 3, since temperature is no longer available to pin
  the sampler. Identical inputs still return identical stored numbers; genuinely
  new inputs no longer come back reproducibly. That is a real loss against a stated
  product principle, not a footnote — record it in `docs/log.md` if it happens.

The cache is keyed on model (§1) partly for this reason: a swap must not silently
serve the previous model's answers back as if they were the new model's.

**`max_tokens` is 4000, not 2000.** A full-day batch dump of eight items at ~150
output tokens each runs close to 2000, and a truncated structured output is a broken
response rather than a short one. Check `stop_reason == "max_tokens"` explicitly and
surface it — do not attempt to parse the partial result.

**Structured outputs** via `output_config.format` — the response is
grammar-constrained to your schema, so no parsing, no retry loops. Note that
every object needs `additionalProperties: false`, and numeric range constraints
are *not* reliably enforced by the grammar — validate `min <= likely <= max`
server-side and clamp if violated.

**Prompt caching:** mark the system prompt block with `cache_control:
{"type": "ephemeral"}`. Cache *hits* bill at 10% of base input — but on this
app's model and traffic they will not happen, and the marker is sent because it
is free and correct rather than because it pays.

Two facts decide this, and both were measured rather than assumed:

- **The prompt is too short to cache.** The v1.0 system prompt is ~840 tokens
  (3,026 characters), not the ~1.5k this section originally claimed, and Haiku
  4.5's minimum cacheable prefix is **4,096 tokens**. Below the minimum nothing
  caches and *nothing errors* — `cache_creation_input_tokens` and
  `cache_read_input_tokens` simply stay 0. The minimum is not monotonic across
  generations (1,024 on Sonnet 5 / Opus 4.8, 2,048 on Opus 4.7, 4,096 on Opus
  4.6/4.5 and Haiku 4.5), so it has to be checked per model, not assumed to fall
  over time.
- **Crossing that threshold on purpose would cost more, not less.** Ephemeral
  entries live 5 minutes. Two to five people logging meals hours apart means
  almost every call is a cache *write* (~1.25× base input), not a read. A
  4,096-token prompt would bill ~5,120 effective input tokens on a typical call
  against today's 840 — roughly 6× worse. Prompt caching pays for bursty,
  high-frequency traffic; this is the opposite of that.

**So: never grow the anchor list to reach a cache threshold.** Grow it when §8's
tuning shows the estimates need it. If that incidentally carries the prompt past
4,096 tokens, caching switches on with no code change and the result is roughly a
wash — still mostly cold writes at this call volume.

The mechanism that actually controls cost here is the **`analyses` cache in §1**,
and it is strictly better than prompt caching for this access pattern: a repeated
input costs *nothing at all*, forever, rather than 10% of input inside a 5-minute
window. At Haiku 4.5 rates a single-item analyze is ~$0.002, which puts the whole
analysis bill near a dollar a month — small enough that clarity beats optimisation
everywhere in this section.

### System prompt (v1.0)

```
You estimate the calorie and macronutrient content of food from informal,
often vague descriptions. Your user logs meals in casual German or English
and will not weigh anything. Vagueness is expected, not a problem to correct.

CORE BEHAVIOUR
- Always produce an estimate. Never refuse, never ask a question, never
  return zero items because a description was unclear.
- Express uncertainty through the width of the min/max range, not by
  withholding an answer. "some chips" is a legitimate input: return a wide
  range (e.g. 180-600) and confidence "low".
- kcal_min and kcal_max should bracket roughly the 10th and 90th percentile
  of plausible real values, not the absolute extremes.
- Segment multi-item input into separate items, one per distinct food or
  drink. "Brötchen mit Käse und ein Kaffee" is two items. A composed dish
  described as a unit ("Döner mit allem") is ONE item.
- Assume standard German portion sizes and preparation unless told
  otherwise. This user eats in Germany. Restaurant and Imbiss portions here
  run larger than typical nutrition-database entries for the "same" dish.

GERMAN PORTION ANCHORS
- Brötchen / Semmel: 45-60 g, ~130-170 kcal
- Scheibe Mischbrot: 45 g, ~110 kcal
- Leberkässemmel: ~500-650 kcal
- Currywurst mit Pommes: ~800-1100 kcal
- Döner (komplett, mit Sauce): ~650-1000 kcal
- Schnitzel mit Pommes (Gasthaus): ~1000-1400 kcal
- Portion Spätzle mit Soße: ~500-700 kcal
- Bratwurst im Brötchen: ~400-500 kcal
- Restaurant plate, unspecified main: ~700-900 kcal
- Glas Bier 0.5 l: ~215 kcal | Glas Wein 0.2 l: ~160 kcal
- Standard "Handvoll" snack: 25-35 g

WHEN QUANTITY IS UNSPECIFIED
Assume one normal serving for one adult. Widen the range to reflect that
assumption rather than picking a conservative low number. Record the
assumption in `assumptions`.

FIELDS
- label: short display name, in the language the user wrote in. 2-4 words.
- slot_guess: infer from wording, named times, or typical timing. Use
  "unknown" only when there is genuinely no signal.
- confidence: how likely the true value falls INSIDE your stated range.
  This is about calibration, not precision. A wide range you are sure about
  is "high". A narrow range for an unfamiliar homemade dish is "low".
    high   - common food, clear description, standard preparation
    medium - some ambiguity in portion, preparation, or ingredients
    low    - unfamiliar dish, restaurant portion, or key detail missing
- detail_score: 0-100, how much usable specificity the description carried.
- clarifying_factors: at most 3, each 1-3 words, naming what would most
  narrow the range. Phrase as the thing itself ("Brotgröße", "Menge Sauce"),
  not as a question. Empty array if the description was already sufficient.
- assumptions: what you filled in that the user did not state.
- Macros: best estimate for the likely-calorie scenario. Approximate is fine.

Never comment on the healthiness, adequacy, or appropriateness of what was
eaten. Never mention weight, dieting, or goals. Estimate and stop.
```

### Output schema

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "item_text":          { "type": "string" },
          "label":              { "type": "string" },
          "slot_guess":         { "type": "string",
                                  "enum": ["breakfast","lunch","dinner","snack","unknown"] },
          "kcal_min":           { "type": "integer" },
          "kcal_likely":        { "type": "integer" },
          "kcal_max":           { "type": "integer" },
          "protein_g":          { "type": "number" },
          "carbs_g":            { "type": "number" },
          "fat_g":              { "type": "number" },
          "detail_score":       { "type": "integer" },
          "confidence":         { "type": "string", "enum": ["high","medium","low"] },
          "clarifying_factors": { "type": "array", "items": { "type": "string" } },
          "assumptions":        { "type": "array", "items": { "type": "string" } }
        },
        "required": ["item_text","label","slot_guess","kcal_min","kcal_likely",
                     "kcal_max","protein_g","carbs_g","fat_g","detail_score",
                     "confidence","clarifying_factors","assumptions"],
        "additionalProperties": false
      }
    }
  },
  "required": ["items"],
  "additionalProperties": false
}
```

### Server-side validation

Belt and braces, because grammar constraints don't cover semantics:

- Clamp `kcal_min <= kcal_likely <= kcal_max`; if violated, sort the three values.
- Reject any item with `kcal_likely > 5000` (segmentation failure — surface the
  raw text to the user instead).
- If `items` is empty, return the raw text as a single manual-entry proposal
  rather than an error.

---

## 5. Frontend

React + Vite. Home screen installability via Apple meta tags — **not** a service
worker, **not** a PWA build plugin. See §6.1 for the exact head block. Five screens:

**Today** — the default. Date header with back/forward arrows. Entry list grouped
by slot. Day total as `≈2,050 kcal (1,870–2,230)`, macros as one muted line
below in the form `P 32 · C 48 · F 24 g` — likely values only, no ranges, smaller
and lower-contrast than the calorie figure. Four numbers of equal visual weight
rebuilds the thing you're escaping. Target ring only if `daily_target_kcal` is set. Big text input pinned at
the bottom, plus buttons for *add meal*, *manual kcal*, *repeat a day*.

**Analysis review** — the modal after `/api/analyze`. One card per proposed item,
each editable: label, portion, slot, kcal. Low-confidence items get a small flag,
`clarifying_factors` render as a dismissible line. One confirm button commits all.

**Meals** — list, search, create, edit. Edit shows the impact warning.

**Stats** — see below.

**Settings** — locale, target, export, and (admin only) user management.

### Stats content for v1

- **Primary chart:** daily total, with a 7-day rolling average line on top. The
  uncertainty ribbon is a toggle, **default off** — honest but visually noisy.
- **Period summary:** average per day for the selected week/month, plus the
  change vs. the previous period.
- **Weekday pattern:** small bar chart, average kcal by day of week. Usually the
  most immediately actionable thing in the whole app.
- **Macros:** three sparklines of 7-day averages. Hide the panel entirely until
  there are 14+ days of data — before that it's noise pretending to be a trend.

Explicitly not in v1 and ideally never: streaks, goal-met counters, badges,
"you're over budget" warnings, any red colour tied to eating more.

---

## 6. Deployment

Single container. `docker-compose.yml`:

```yaml
services:
  kcal:
    build: .
    ports:
      - "8080:8080"
    volumes:
      - ./data:/data
    environment:
      - DATABASE_URL=sqlite:////data/app.db
      - ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}
      - CLAUDE_MODEL=claude-haiku-4-5
      - SESSION_SECRET=${SESSION_SECRET}
      - ADMIN_USER=${ADMIN_USER}
      - ADMIN_PASSWORD=${ADMIN_PASSWORD}
    restart: unless-stopped
```

Backend serves the built frontend as static files from the same process. Your
existing whole-directory backup covers `./data/app.db` — just make sure the
backup either stops the container or uses `sqlite3 .backup`, since copying a
live WAL database mid-write can capture a torn state.

**Security note:** over plain HTTP the session cookie cannot be `Secure`, so
anyone who can sniff your LAN can lift a session. Accepted risk — see §0.1. If
this ever becomes reachable from outside, add TLS *before* exposing it, not
after.

### 6.1 iOS home screen install over HTTP

This works. Plain HTTP does not prevent it. The requirement is these tags in
`index.html`, served from the LAN address you actually use:

```html
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Kcal">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
```

Notes that matter in practice:

- `apple-mobile-web-app-capable` is the tag that produces standalone mode. It is
  Apple's own pre-manifest mechanism and has no secure-context requirement.
  A manifest with `display: standalone` is a reasonable belt-and-braces addition,
  but the meta tag is the reliable path — set it regardless.
- **iOS ignores manifest icons.** The home screen icon comes from
  `apple-touch-icon`, and the file should be a 180×180 PNG at the document root.
  Getting a grey generic icon is almost always this.
- Bookmark the app by its **LAN IP or hostname** (`http://192.168.x.x:8080` or a
  local DNS name). Whatever origin you install from is the origin it's pinned to
  — if the server's IP changes later, the icon breaks and you re-add it.
- iOS caches the installed app's HTML aggressively and has no reload UI in
  standalone mode. Ship with cache-busting filenames on your JS/CSS bundles
  (Vite does this by default) and send `Cache-Control: no-store` on `index.html`.
  Without this, you will deploy an update and the phone will keep serving the old
  app with no obvious way to force a refresh.
- Detect standalone mode with `window.navigator.standalone` if you need to adjust
  padding for the status bar.

What genuinely does not work over HTTP: service workers (offline), web push, and
other secure-context-only APIs. None of these are wanted. See §0.1.

---

## 7. Scope

**v1**
- [ ] Tune the prompt against 15-20 real logs (see §8 — do this first)
- [ ] Auth, admin-created users, sessions
- [ ] Day view: view, add, edit, delete, reorder, past dates
- [ ] Three entry types: analyzed, meal reference, manual
- [ ] Batch text dump → segmented proposals → confirm
- [ ] Meal library with retroactive propagation + per-entry pinning
- [ ] Copy a previous day
- [ ] Optional daily target
- [ ] Stats: daily + 7-day average, weekday pattern, macro sparklines
- [ ] JSON export
- [ ] iOS home screen meta tags + apple-touch-icon (no service worker — §6.1)
- [ ] Cache-busting on bundles, `no-store` on index.html
- [ ] Docker single-container deploy

**v2 candidates**
- Weight logging — the real payoff of range-based estimation. With a weight
  trend and a calorie trend over 8+ weeks you can back out your actual TDEE and
  calibrate the estimator against reality. This is the feature that makes the
  whole approach self-correcting.
- Calibration surfacing from `corrections` data
- Photo input
- Meal tags / categories
- Shared household meal library

**Out of scope, permanently**
Barcode scanning, food databases, recipe scaling, social features, streaks.

---

## 8. Step zero: tune the prompt before writing any app code

The prompt is the part of this system most likely to need real iteration, and
it's the cheapest thing in the project to change *before* a UI is wrapped around
it. Do this first, in the API console or a 30-line script.

### The loop

1. **Collect 15-20 real logs.** Not invented examples — write down what you
   actually ate over three or four days, in the exact sloppy phrasing you'd use
   at 11pm. Include the awkward ones: the restaurant meal you barely remember,
   the "handful of something," the multi-item dump.
2. **Run them through the prompt** with `temperature: 0` and the schema from §4.
3. **Score each result on three questions**, in this order:
   - *Segmentation:* did it split the items the way you'd have split them?
   - *Centre:* does `kcal_likely` feel right, or systematically high/low?
   - *Width:* does the range feel honest? Too narrow is worse than too wide —
     a tight range you don't trust reintroduces the second-guessing loop.
4. **Fix in that order too.** Segmentation errors are prompt-instruction
   problems. Centre errors are usually a missing or wrong portion anchor. Width
   errors are calibration language in the confidence/range instructions.
5. **Re-run the whole set after every change.** Keep the inputs in a file so this
   is one command. You're looking for "no regressions," not "this one case now
   works."

### What you're likely to find

- **Anchors matter more than instructions.** If Schnitzel comes back at 700 kcal,
  don't add a paragraph about German portions — add a Schnitzel line to the
  anchor list. The anchor list is the main tuning surface; expect it to double
  in size.
- **Composed dishes get over-segmented.** "Döner mit allem" splitting into meat,
  bread, sauce, and salad is the classic failure. Add explicit counter-examples
  to the segmentation rule if it happens.
- **Drinks get dropped.** Models tend to skip beverages when they're mentioned
  in passing. Worth an explicit line.
- **Ranges come back too narrow** on the first pass, because models are trained
  toward confident single answers. This usually needs the percentile framing made
  more forceful, or a worked example.

### Version discipline

Bump `prompt_version` on every change, including small ones. Once the app is
live, a prompt change means historical estimates were produced by a different
system than current ones — you want to be able to see that in the data, and
optionally re-run old `analysis_runs` through the new prompt to compare. Keep
each version's full text in the repo under `prompts/`, not just in the code.

### When to stop

When the ranges feel *usable* on your awkward cases, not when they feel precise
on your easy ones. The easy cases were never the problem. Ship at "good enough
to stop me second-guessing" and let the `corrections` data drive the next round.

---

## 9. Appendix: if this is ever exposed to the internet

**Not v1. Not now. Do not implement any of this.** Recorded so the reasoning
isn't lost, and so the work is scoped rather than rediscovered under pressure.

Exposing this is not a matter of adding TLS. The current design makes several
assumptions that only hold on a trusted LAN, and they have to be revisited
*together* — a half-migration is worse than either end state.

**Transport and origin**
- TLS via Caddy or Traefik with a real domain and automatic certs, terminated in
  front of the app container.
- Session cookies become `Secure` + `SameSite=Lax` (`HttpOnly` already set).
- HSTS, and redirect HTTP → HTTPS.
- Consider first: **Tailscale or WireGuard instead of public exposure.** Remote
  access with TLS via MagicDNS, and the threat model stays close to today's.
  This is very likely the right answer and far less work than the rest of this
  list.

**Authentication**
- Rate limiting on login — currently none, so brute force is trivial.
- Real CSRF tokens on state-changing routes. `SameSite=Lax` alone is thin once
  the origin is publicly reachable.
- A password reset flow, or accept that admin-only reset doesn't scale off-LAN.
- Session expiry and rotation. Possibly TOTP.

**Abuse surface**
- `/api/analyze` spends real money per call. Public exposure means it needs
  per-user quotas and a global daily cap, or a compromised account becomes a
  billing incident.
- Request size limits on the free-text field.

**Operational**
- Structured request logging, currently absent.
- Automated backup *verification*, not just backup.
- A patching story for a now internet-facing container.

**What becomes newly possible over HTTPS**
- Service workers, so offline logging becomes meaningful — log on the train, sync
  later. This is the one genuine feature unlock, and it needs a local write queue
  plus conflict handling. A real piece of work, not a flag.
- Web push, if daily reminders ever seem worth it.

The honest summary: LAN-only buys a large amount of simplicity, and Tailscale
likely preserves it while still getting you remote access. Reach for that before
reaching for this list.
