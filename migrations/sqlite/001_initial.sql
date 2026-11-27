CREATE TABLE IF NOT EXISTS feeds (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  feed_url TEXT NOT NULL,
  site_url TEXT,
  category TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  etag TEXT,
  last_modified TEXT,
  last_fetched_at TEXT,
  last_error TEXT,
  error_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS source_entries (
  id TEXT PRIMARY KEY,
  entry_key TEXT NOT NULL UNIQUE,
  feed_id INTEGER NOT NULL REFERENCES feeds(id),
  feed_title TEXT NOT NULL,
  category_title TEXT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  content_html TEXT,
  published_at TEXT,
  is_fanout INTEGER NOT NULL DEFAULT 0 CHECK (is_fanout IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  canonical_url TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('rss', 'fanout')),
  parent_source_entry_id TEXT REFERENCES source_entries(id) ON DELETE SET NULL,
  feed_id INTEGER NOT NULL REFERENCES feeds(id),
  feed_title TEXT NOT NULL,
  category_title TEXT,
  publisher_host TEXT,
  content_html TEXT,
  content_text TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'summarized', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS item_sources (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  source_entry_id TEXT NOT NULL REFERENCES source_entries(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  source_title TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  PRIMARY KEY (item_id, source_entry_id)
);

CREATE TABLE IF NOT EXISTS digests (
  id TEXT PRIMARY KEY,
  digest_date TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('no_digest', 'sent', 'failed')),
  subject TEXT,
  html TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  error TEXT,
  resend_email_id TEXT,
  opened_count INTEGER,
  unique_opened_count INTEGER,
  clicked_count INTEGER,
  unique_clicked_count INTEGER,
  engagement_checked_at TEXT
);

CREATE TABLE IF NOT EXISTS digest_items (
  digest_id TEXT NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  included INTEGER NOT NULL DEFAULT 1 CHECK (included IN (0, 1)),
  PRIMARY KEY (digest_id, item_id)
);

CREATE TABLE IF NOT EXISTS item_feedback (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  feedback_kind TEXT NOT NULL CHECK (feedback_kind IN ('downvote')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (item_id, feedback_kind)
);

CREATE TABLE IF NOT EXISTS locks (
  name TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  acquired_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS items_status_idx ON items(status, created_at);
CREATE INDEX IF NOT EXISTS source_entries_feed_idx ON source_entries(feed_id, created_at);
CREATE INDEX IF NOT EXISTS digests_resend_email_id_idx ON digests(resend_email_id);
