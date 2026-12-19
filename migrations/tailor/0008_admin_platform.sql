-- Admin platform (phase 1): plans, generation tracking and editable settings.

-- One plan row per user. No row means Free. Set manually by a platform admin
-- for now; Paystack subscriptions will write source = 'paystack' in phase 2.
CREATE TABLE IF NOT EXISTS user_plans (
  user_id TEXT PRIMARY KEY REFERENCES app_users(id) ON DELETE RESTRICT,
  plan TEXT NOT NULL CHECK (plan IN ('free','pro')),
  status TEXT NOT NULL CHECK (status IN ('active','cancelled','expired')),
  source TEXT NOT NULL CHECK (source IN ('manual','paystack')),
  current_period_end INTEGER,
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT REFERENCES app_users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per image generation request (a batch of designs). Holds no images
-- or prompts: only what analytics and cost tracking need.
CREATE TABLE IF NOT EXISTS generation_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  surface TEXT NOT NULL CHECK (surface IN ('studio','tailor')),
  tier TEXT NOT NULL CHECK (tier IN ('free','pro')),
  model TEXT NOT NULL,
  designs_requested INTEGER NOT NULL CHECK (designs_requested >= 0),
  designs_succeeded INTEGER NOT NULL CHECK (designs_succeeded >= 0),
  est_cost_micros INTEGER NOT NULL CHECK (est_cost_micros >= 0),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS generation_log_created ON generation_log (created_at);
CREATE INDEX IF NOT EXISTS generation_log_user ON generation_log (user_id, created_at);

-- Admin-editable settings (generation limits and models, pricing) as JSON.
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by TEXT REFERENCES app_users(id) ON DELETE RESTRICT,
  updated_at INTEGER NOT NULL
);
