import { readFileSync } from "node:fs";
import type { Db } from "./db.js";
import type { FeedRecord } from "./feeds.js";

interface FeedsFile {
  feeds: Array<{ id: number; title: string; siteUrl?: string | null; feedUrl: string; category?: string | null; disabled?: boolean }>;
  excluded?: number[];
}

export function importFeedsJson(db: Db, path: string): { imported: number; skippedExcluded: number } {
  const payload = JSON.parse(readFileSync(path, "utf8")) as FeedsFile;
  const excluded = new Set(payload.excluded ?? []);
  const upsert = db.prepare(`INSERT INTO feeds (id, title, feed_url, site_url, category, enabled, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, feed_url=excluded.feed_url, site_url=excluded.site_url,
      category=excluded.category, enabled=excluded.enabled, updated_at=datetime('now')`);
  let imported = 0;
  let skippedExcluded = 0;
  for (const feed of payload.feeds) {
    if (excluded.has(feed.id)) { skippedExcluded++; continue; }
    upsert.run(feed.id, feed.title, feed.feedUrl, feed.siteUrl ?? null, feed.category ?? null, feed.disabled ? 0 : 1);
    imported++;
  }
  return { imported, skippedExcluded };
}

export function upsertLocalFeed(db: Db, feed: { id: number; title: string; path: string }): void {
  db.prepare(`INSERT INTO feeds (id, title, feed_url, site_url, category, enabled, updated_at)
    VALUES (?, ?, ?, NULL, NULL, 1, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, feed_url=excluded.feed_url, enabled=1, updated_at=datetime('now')`)
    .run(feed.id, feed.title, feed.path);
}

export function listEnabledFeeds(db: Db, limit?: number): FeedRecord[] {
  const sql = `SELECT id, title, feed_url, site_url, category, enabled, etag, last_modified FROM feeds WHERE enabled=1 ORDER BY id${limit ? " LIMIT ?" : ""}`;
  const statement = db.prepare(sql);
  return (limit ? statement.all(limit) : statement.all()) as unknown as FeedRecord[];
}

export function recordFeedSuccess(db: Db, feedId: number, etag?: string, lastModified?: string): void {
  db.prepare(`UPDATE feeds SET last_fetched_at=datetime('now'), last_error=NULL, error_count=0,
    etag=coalesce(?, etag), last_modified=coalesce(?, last_modified), updated_at=datetime('now') WHERE id=?`)
    .run(etag ?? null, lastModified ?? null, feedId);
}

export function recordFeedError(db: Db, feedId: number, message: string): void {
  db.prepare(`UPDATE feeds SET last_fetched_at=datetime('now'), last_error=?, error_count=error_count+1, updated_at=datetime('now') WHERE id=?`)
    .run(message.slice(0, 2000), feedId);
}
