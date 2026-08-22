-- 001_init — the whole v1 schema (spec §1 plus the Stage 0 deltas in plan.md).
--
-- Two things this file is doing beyond "creating tables":
--
--   1. The CHECK constraints make the resolution order's fall-through
--      *unwritable*. `@kcal/core` throws UnresolvableEntryError rather than
--      returning zeros; these constraints mean that throw should be
--      unreachable for anything this database produced.
--   2. `analyses` carries denormalised `prompt_version` and `model` so the
--      cache lookup is a single-table index hit, and so a CLAUDE_MODEL swap
--      cannot silently serve the previous model's answers back.

CREATE TABLE users (
  id                INTEGER PRIMARY KEY,
  username          TEXT NOT NULL UNIQUE,
  password_hash     TEXT NOT NULL,           -- Argon2id
  display_name      TEXT,
  is_admin          INTEGER NOT NULL DEFAULT 0,
  locale            TEXT NOT NULL DEFAULT 'de',  -- 'de' | 'en', UI + prompt hint
  daily_target_kcal INTEGER,                 -- NULL = no target, no progress UI
  created_at        TEXT NOT NULL,

  CHECK (is_admin IN (0, 1)),
  CHECK (locale IN ('de', 'en')),
  CHECK (daily_target_kcal IS NULL OR daily_target_kcal > 0)
);

-- One row per Claude API call. Kept for debugging, cost tracking, and future
-- re-analysis with an improved prompt.
CREATE TABLE analysis_runs (
  id                INTEGER PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  input_text        TEXT NOT NULL,           -- the raw thing the user typed
  mode              TEXT NOT NULL,           -- 'single' | 'batch' | 'meal'
  model             TEXT NOT NULL,           -- e.g. claude-haiku-4-5
  prompt_version    TEXT NOT NULL,           -- bump on every prompt edit
  input_tokens      INTEGER,
  output_tokens     INTEGER,
  cache_read_tokens INTEGER,
  latency_ms        INTEGER,
  raw_response      TEXT,                    -- full JSON, for debugging
  cache_hit         INTEGER NOT NULL DEFAULT 0,  -- 1 = served entirely from the analyses cache
  created_at        TEXT NOT NULL,

  CHECK (mode IN ('single', 'batch', 'meal')),
  CHECK (cache_hit IN (0, 1))
);

-- One row per *food item*. A batch dump of a whole day produces one
-- analysis_run and N analyses.
CREATE TABLE analyses (
  id                 INTEGER PRIMARY KEY,
  run_id             INTEGER NOT NULL REFERENCES analysis_runs(id),
  user_id            INTEGER NOT NULL REFERENCES users(id),
  item_text          TEXT NOT NULL,   -- Claude's segmentation of this item
  label              TEXT NOT NULL,   -- short display name
  slot_guess         TEXT,            -- breakfast|lunch|dinner|snack|unknown
  kcal_min           INTEGER NOT NULL,
  kcal_likely        INTEGER NOT NULL,
  kcal_max           INTEGER NOT NULL,
  protein_g          REAL,
  carbs_g            REAL,
  fat_g              REAL,
  detail_score       INTEGER,         -- 0-100, stored, not displayed in v1
  confidence         TEXT NOT NULL,   -- 'high' | 'medium' | 'low'
  clarifying_factors TEXT,            -- JSON array of strings
  assumptions        TEXT,            -- JSON array of strings
  input_hash         TEXT,            -- sha256 of normalised item_text, for cache
  prompt_version     TEXT NOT NULL,   -- denormalised from analysis_runs, part of the cache key
  model              TEXT NOT NULL,   -- denormalised from analysis_runs, part of the cache key
  created_at         TEXT NOT NULL,

  CHECK (slot_guess IS NULL
         OR slot_guess IN ('breakfast', 'lunch', 'dinner', 'snack', 'unknown')),
  CHECK (confidence IN ('high', 'medium', 'low')),
  CHECK (kcal_min <= kcal_likely AND kcal_likely <= kcal_max)
);

CREATE INDEX idx_analyses_hash
  ON analyses(user_id, input_hash, prompt_version, model);

-- Reusable, per-user. base_analysis_id holds the estimate for ONE portion.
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
  CHECK (base_analysis_id IS NOT NULL OR manual_kcal IS NOT NULL),
  CHECK (manual_kcal IS NULL OR manual_kcal >= 0),
  CHECK (archived IN (0, 1))
);

CREATE INDEX idx_meals_user ON meals(user_id, archived);

-- The only thing a day sums over. Every entry type resolves to the same three
-- numbers.
CREATE TABLE entries (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  log_date    TEXT NOT NULL,        -- 'YYYY-MM-DD', explicit, never derived
  slot        TEXT,                 -- breakfast|lunch|dinner|snack|NULL
  position    INTEGER NOT NULL DEFAULT 0,
  source_type TEXT NOT NULL,        -- 'analyzed' | 'meal' | 'manual'

  analysis_id INTEGER REFERENCES analyses(id),  -- source_type='analyzed'
  meal_id     INTEGER REFERENCES meals(id),     -- source_type='meal'
  portion     REAL NOT NULL DEFAULT 1.0,        -- multiplier, never propagates

  -- Override. Set for 'manual' entries, or to pin a meal entry against future
  -- meal edits. NULL means "resolve normally".
  kcal_min    INTEGER,
  kcal_likely INTEGER,
  kcal_max    INTEGER,

  note        TEXT,
  created_at  TEXT NOT NULL,        -- ordering + audit only, NOT day assignment
  updated_at  TEXT NOT NULL,

  -- Make the resolution order's fall-through unwritable.
  CHECK (source_type IN ('analyzed', 'meal', 'manual')),
  CHECK (source_type != 'manual'   OR kcal_likely IS NOT NULL),
  CHECK (source_type != 'analyzed' OR analysis_id IS NOT NULL),
  CHECK (source_type != 'meal'     OR meal_id     IS NOT NULL),

  CHECK (slot IS NULL OR slot IN ('breakfast', 'lunch', 'dinner', 'snack')),
  CHECK (log_date LIKE '____-__-__'),
  CHECK (portion > 0),

  -- Never a NULL bound beside a non-NULL likely (spec §1, "Partial overrides").
  CHECK ((kcal_min IS NULL AND kcal_likely IS NULL AND kcal_max IS NULL)
      OR (kcal_min IS NOT NULL AND kcal_likely IS NOT NULL AND kcal_max IS NOT NULL)),
  CHECK (kcal_likely IS NULL OR (kcal_min <= kcal_likely AND kcal_likely <= kcal_max))
);

CREATE INDEX idx_entries_day ON entries(user_id, log_date);

-- Every time you override a Claude estimate, record what it said and what you
-- said. entry_id deletes to NULL rather than cascading: deleting an entry must
-- not destroy the calibration data this table exists to collect.
CREATE TABLE corrections (
  id               INTEGER PRIMARY KEY,
  entry_id         INTEGER REFERENCES entries(id) ON DELETE SET NULL,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  original_min     INTEGER,
  original_likely  INTEGER,
  original_max     INTEGER,
  corrected_likely INTEGER NOT NULL,
  prompt_version   TEXT,
  created_at       TEXT NOT NULL
);

CREATE INDEX idx_corrections_user ON corrections(user_id, created_at);
