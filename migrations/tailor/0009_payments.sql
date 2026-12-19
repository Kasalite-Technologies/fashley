-- Paystack payments (Pro passes and credit packs) and per-generation credit use.

-- One row per checkout. Created as 'pending' before Paystack is opened;
-- becomes 'paid' exactly once, after the payment is verified with Paystack.
CREATE TABLE IF NOT EXISTS payments (
  reference TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  item TEXT NOT NULL CHECK (item IN ('pro_monthly','pro_yearly','credits')),
  item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  credits INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
  pro_days INTEGER NOT NULL DEFAULT 0 CHECK (pro_days >= 0),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','paid','failed')),
  channel TEXT,
  provider_id TEXT,
  paid_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_user ON payments (user_id, created_at);
CREATE INDEX IF NOT EXISTS payments_paid ON payments (status, paid_at);

-- Credits a studio generation spent (0 when it was free or within Pro).
ALTER TABLE generation_log ADD COLUMN credits_charged INTEGER NOT NULL DEFAULT 0;
-- Designs a studio generation took from the free/Pro allowance (not credits).
ALTER TABLE generation_log ADD COLUMN included_designs INTEGER NOT NULL DEFAULT 0;
