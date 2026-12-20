-- Style library: reference looks an admin uploads, tagged by product kind,
-- category and (optionally) style. At generation time matching references
-- are sent to the image model as shape references next to the customer's
-- fabric. The image lives in R2; a small JPEG thumbnail is kept inline so
-- the admin list needs no signed image route.
CREATE TABLE style_references (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('outfits', 'shoes', 'bags')),
  category TEXT NOT NULL,
  style TEXT,
  label TEXT NOT NULL DEFAULT '',
  object_key TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  thumb TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX style_references_match ON style_references (kind, category, active);
