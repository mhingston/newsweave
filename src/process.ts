import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { extractContent } from "./extractor.js";
import { summarize } from "./summarizer.js";
import { excludeSimonWillisonReleases } from "./exclusions.js";
import { isEnglishSource } from "./language.js";

interface PendingItem { id: string; url: string; title: string; attempts: number; }

const SHORT_PATTERNS = ["%youtube.com/shorts/%", "%m.youtube.com/shorts/%", "%youtube-nocookie.com/shorts/%"];
const NOT_SHORT_SQL = "NOT (url LIKE ? OR url LIKE ? OR url LIKE ?)";
const SHORT_SQL = "(url LIKE ? OR url LIKE ? OR url LIKE ?)";

function recoverStale(db: Db, maxAttempts: number): void {
  db.prepare(
    `UPDATE items SET status=CASE WHEN attempts >= ? THEN 'failed' ELSE 'pending' END, last_error=coalesce(last_error,'stale processing lease recovered'), updated_at=datetime('now')
     WHERE status='processing' AND updated_at < datetime('now', '-30 minutes')`,
  ).run(maxAttempts);
}

function excludeQueuedShorts(db: Db): void {
  db.prepare(
    `UPDATE items SET status='failed', last_error='Excluded: YouTube Short', updated_at=datetime('now')
     WHERE status='pending' AND ${SHORT_SQL}`,
  ).run(...SHORT_PATTERNS);
}

function startOfLocalDay(timezone: string, now: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]));
  const localAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offsetMs = localAsUtc - now.getTime();
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - offsetMs).toISOString();
}

function claim(db: Db, todayStart: string): PendingItem | undefined {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare(
      `SELECT id, url, title, attempts FROM items WHERE status='pending' AND ${NOT_SHORT_SQL}
       AND NOT EXISTS (SELECT 1 FROM item_feedback f WHERE f.item_id=items.id AND f.feedback_kind='downvote')
       AND EXISTS (SELECT 1 FROM item_sources s JOIN source_entries se ON se.id=s.source_entry_id
                   WHERE s.item_id=items.id AND se.published_at >= ?)
       ORDER BY created_at ASC LIMIT 1`,
    ).get(...SHORT_PATTERNS, todayStart) as PendingItem | undefined;
    if (row) {
      db.prepare("UPDATE items SET status='processing', attempts=attempts+1, updated_at=datetime('now') WHERE id=?").run(row.id);
      db.exec("COMMIT");
      return { ...row, attempts: row.attempts + 1 };
    }
    db.exec("COMMIT");
    return undefined;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function processPending(db: Db, config: Config, limit = Number.POSITIVE_INFINITY, now = new Date()): Promise<{ processed: number; summarized: number; failed: number }> {
  const stats = { processed: 0, summarized: 0, failed: 0 };
  const cap = Math.min(limit, config.PROCESS_MAX_ITEMS_PER_RUN);
  const todayStart = startOfLocalDay(config.TIMEZONE, now);
  recoverStale(db, config.RETRY_MAX_ATTEMPTS);
  excludeQueuedShorts(db);
  excludeSimonWillisonReleases(db);
  for (; stats.processed < cap;) {
    const item = claim(db, todayStart);
    if (!item) break;
    stats.processed++;
    try {
      const extracted = await extractContent(config, item);
      if (!isEnglishSource(extracted.title, extracted.text)) {
        db.prepare("UPDATE items SET content_text=?, status='failed', last_error='Excluded: non-English source material', updated_at=datetime('now') WHERE id=?")
          .run(extracted.text, item.id);
        stats.failed++;
        continue;
      }
      const result = await summarize(config, { title: extracted.title, url: item.url, text: extracted.text });
      db.prepare("UPDATE items SET title=?, content_text=?, summary=?, status='summarized', last_error=NULL, updated_at=datetime('now') WHERE id=?")
        .run(extracted.title, extracted.text, JSON.stringify(result), item.id);
      stats.summarized++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      db.prepare("UPDATE items SET status=CASE WHEN attempts >= ? THEN 'failed' ELSE 'pending' END, last_error=?, updated_at=datetime('now') WHERE id=?")
        .run(config.RETRY_MAX_ATTEMPTS, message.slice(0, 2000), item.id);
      stats.failed++;
    }
  }
  return stats;
}
