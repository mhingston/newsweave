import { randomUUID } from "node:crypto";
import { parseStringSet, type Config } from "./config.js";
import type { Db } from "./db.js";
import type { FetchedEntry } from "./feeds.js";
import { retentionCutoff } from "./retention.js";
import { extractLinks, isYouTubeShort, normalizeUrl } from "./links.js";

export interface IngestStats { entries: number; newEntries: number; items: number; childLinks: number; duplicates: number; stale: number; }

export interface FanoutSource { feedId: number | string; feedTitle: string; }

export function isConfiguredFanout(source: FanoutSource, config: Config): boolean {
  return parseStringSet(config.FANOUT_FEED_IDS).has(String(source.feedId)) ||
    parseStringSet(config.FANOUT_FEED_TITLES).has(source.feedTitle.trim().toLowerCase());
}

export function isCandidateFeed(source: FanoutSource, config: Config): boolean {
  return parseStringSet(config.FANOUT_CANDIDATE_FEED_IDS).has(String(source.feedId)) ||
    parseStringSet(config.FANOUT_CANDIDATE_FEED_TITLES).has(source.feedTitle.trim().toLowerCase());
}

export function qualifiesAsDigest(links: string[], config: Config): boolean {
  if (links.length < config.FANOUT_MIN_LINKS) return false;
  const domains = new Set(links.map((url) => new URL(url).hostname));
  return domains.size >= config.FANOUT_MIN_DOMAINS;
}

export function resolveFanout(source: FanoutSource, links: string[], config: Config): boolean {
  if (isConfiguredFanout(source, config)) return true;
  return isCandidateFeed(source, config) && qualifiesAsDigest(links, config);
}

export function ingestEntries(db: Db, entries: FetchedEntry[], config: Config): IngestStats {
  const stats: IngestStats = { entries: entries.length, newEntries: 0, items: 0, childLinks: 0, duplicates: 0, stale: 0 };
  const cutoff = retentionCutoff(config.RETENTION_DAYS);
  const insertSource = db.prepare(
    `INSERT INTO source_entries (id, entry_key, feed_id, feed_title, category_title, title, url, content_html, published_at, is_fanout)
     VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT (entry_key) DO NOTHING`,
  );
  const upsertItem = db.prepare(
    `INSERT INTO items (id, canonical_url, url, title, kind, parent_source_entry_id, feed_id, feed_title, category_title, publisher_host)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT (canonical_url) DO UPDATE SET updated_at=datetime('now')`,
  );
  const findItem = db.prepare("SELECT id FROM items WHERE canonical_url=?");
  const insertRef = db.prepare(
    `INSERT INTO item_sources (item_id, source_entry_id, source_url, source_title, is_primary)
     VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`,
  );
  for (const entry of entries) {
    if (entry.publishedAt && entry.publishedAt < cutoff) {
      stats.stale++;
      continue;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const extracted = extractLinks(entry.contentHtml, entry.url);
      const fanout = resolveFanout(entry, extracted, config);
      const sourceId = randomUUID();
      const inserted = insertSource.run(sourceId, entry.id, entry.feedId, entry.feedTitle, entry.categoryTitle ?? null, entry.title, entry.url, entry.contentHtml, entry.publishedAt ?? null, fanout ? 1 : 0);
      if (inserted.changes !== 1) {
        stats.duplicates++;
        db.exec("COMMIT");
        continue;
      }
      stats.newEntries++;
      const links = fanout ? extracted : (isYouTubeShort(entry.url) ? [] : [normalizeUrl(entry.url)]);
      if (fanout) stats.childLinks += links.length;
      for (const url of links) {
        const kind = fanout ? "fanout" : "rss";
        const host = new URL(url).hostname;
        upsertItem.run(randomUUID(), url, url, fanout ? url : entry.title, kind, fanout ? sourceId : null, entry.feedId, entry.feedTitle, entry.categoryTitle ?? null, host);
        const itemId = (findItem.get(url) as { id: string } | undefined)?.id;
        if (!itemId) continue;
        const ref = insertRef.run(itemId, sourceId, entry.url, entry.title, fanout ? 0 : 1);
        if (ref.changes === 1) stats.items++;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return stats;
}

export function activateFanout(db: Db, config: Config): { feeds: number; entries: number; configuredEntries: number; heuristicEntries: number; childLinks: number; items: number } {
  const rows = db.prepare("SELECT id, feed_id, feed_title, title, url, content_html FROM source_entries WHERE is_fanout=0").all() as unknown as Array<{ id: string; feed_id: number; feed_title: string; title: string; url: string; content_html: string | null }>;
  const updateFanout = db.prepare("UPDATE source_entries SET is_fanout=1 WHERE id=?");
  const upsertItem = db.prepare(
    `INSERT INTO items (id,canonical_url,url,title,kind,parent_source_entry_id,feed_id,feed_title,category_title,publisher_host)
     SELECT ?,?,?,?,'fanout',?,feed_id,feed_title,category_title,?
     FROM source_entries WHERE id=?
     ON CONFLICT (canonical_url) DO UPDATE SET updated_at=datetime('now')`,
  );
  const findItem = db.prepare("SELECT id FROM items WHERE canonical_url=?");
  const insertRef = db.prepare(
    `INSERT INTO item_sources (item_id,source_entry_id,source_url,source_title,is_primary) VALUES (?,?,?,?,0) ON CONFLICT DO NOTHING`,
  );
  const stats = { feeds: new Set<string>(), entries: 0, configuredEntries: 0, heuristicEntries: 0, childLinks: 0, items: 0 };
  for (const entry of rows) {
    const source = { feedId: entry.feed_id, feedTitle: entry.feed_title };
    const extracted = extractLinks(entry.content_html ?? "", entry.url);
    const configured = isConfiguredFanout(source, config);
    const heuristic = !configured && isCandidateFeed(source, config) && qualifiesAsDigest(extracted, config);
    if (!configured && !heuristic) continue;
    stats.feeds.add(String(entry.feed_id));
    const links = extracted;
    updateFanout.run(entry.id);
    stats.entries++;
    if (configured) stats.configuredEntries++; else stats.heuristicEntries++;
    stats.childLinks += links.length;
    for (const url of links) {
      const host = new URL(url).hostname;
      upsertItem.run(randomUUID(), url, url, url, entry.id, host, entry.id);
      const itemId = (findItem.get(url) as { id: string } | undefined)?.id;
      if (!itemId) continue;
      const ref = insertRef.run(itemId, entry.id, entry.url, entry.title);
      if (ref.changes === 1) stats.items++;
    }
  }
  return { ...stats, feeds: stats.feeds.size };
}
