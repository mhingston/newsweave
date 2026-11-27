import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { migrate, openDatabase, withLock } from "./db.js";
import { activateFanout, ingestEntries } from "./ingest.js";
import { deleteExpired } from "./retention.js";
import { processPending } from "./process.js";
import { publish } from "./publish.js";
import { findFanoutCandidates } from "./candidates.js";
import { syncEngagement } from "./engagement.js";
import { fetchFeed } from "./feeds.js";
import { importFeedsJson, listEnabledFeeds, recordFeedError, recordFeedSuccess, upsertLocalFeed } from "./feed-store.js";

const command = process.argv[2] ?? "help";
const projectDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const fromProject = (path: string) => resolve(projectDir, path);

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (command === "help") {
  console.log("newsweave feeds import|add-local-rss|list | ingest [--feed-limit N] | fanout|process|publish|engagement|retention|doctor|metrics|candidates|downvote <item-url-or-id>");
  process.exit(0);
}

try {
  const config = loadConfig();
  const db = openDatabase(fromProject(config.DATABASE_PATH));
  migrate(db);

  if (command === "feeds") {
    const sub = process.argv[3];
    if (sub === "import") {
      const file = flag("--file") ?? config.FEEDS_FILE;
      const result = importFeedsJson(db, fromProject(file));
      console.log(JSON.stringify({ command: "feeds import", file, ...result }));
    } else if (sub === "add-local-rss") {
      const id = Number(flag("--id"));
      const title = flag("--title");
      const path = flag("--path");
      if (!Number.isInteger(id) || id <= 0 || !title || !path) throw new Error("usage: newsweave feeds add-local-rss --id <int> --title <text> --path <absolute-file>");
      upsertLocalFeed(db, { id, title, path: resolve(path) });
      console.log(JSON.stringify({ command: "feeds add-local-rss", id, title, path: resolve(path) }));
    } else if (sub === "list") {
      console.log(JSON.stringify(listEnabledFeeds(db), null, 2));
    } else {
      throw new Error("usage: newsweave feeds import|add-local-rss|list");
    }
  } else if (command === "ingest") {
    const limitArg = flag("--feed-limit");
    const feedLimit = limitArg ? Number(limitArg) : undefined;
    const result = await withLock(db, "newsweave:ingest", async () => {
      const feeds = listEnabledFeeds(db, feedLimit && feedLimit > 0 ? feedLimit : undefined);
      const errors: Array<{ feedId: number; feedTitle: string; error: string }> = [];
      let fetched = 0;
      let notModified = 0;
      const total = { entries: 0, newEntries: 0, items: 0, childLinks: 0, duplicates: 0, stale: 0 };
      for (const feed of feeds) {
        try {
          const response = await fetchFeed(feed, config.FEED_FETCH_TIMEOUT_MS);
          if (response.status === "not_modified") { notModified++; recordFeedSuccess(db, feed.id); continue; }
          fetched++;
          const stats = ingestEntries(db, response.entries, config);
          total.entries += stats.entries;
          total.newEntries += stats.newEntries;
          total.items += stats.items;
          total.childLinks += stats.childLinks;
          total.duplicates += stats.duplicates;
          total.stale += stats.stale;
          recordFeedSuccess(db, feed.id, response.etag, response.lastModified);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          recordFeedError(db, feed.id, message);
          errors.push({ feedId: feed.id, feedTitle: feed.title, error: message.slice(0, 300) });
        }
      }
      return { feeds: feeds.length, fetched, notModified, errorCount: errors.length, errors: errors.slice(0, 20), ...total };
    });
    console.log(JSON.stringify({ command, ...result }));
  } else if (command === "fanout") {
    const result = await withLock(db, "newsweave:fanout", async () => activateFanout(db, config));
    console.log(JSON.stringify({ command, ...result }));
  } else if (command === "retention") {
    const deleted = await withLock(db, "newsweave:retention", async () => {
      const count = deleteExpired(db, config.RETENTION_DAYS);
      db.exec("VACUUM");
      return count;
    });
    console.log(JSON.stringify({ command, deleted, retentionDays: config.RETENTION_DAYS }));
  } else if (command === "process") {
    const requestedLimit = process.argv[3] ? Number(process.argv[3]) : Number.POSITIVE_INFINITY;
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.floor(requestedLimit) : Number.POSITIVE_INFINITY;
    const result = await withLock(db, "newsweave:process", async () => processPending(db, config, limit));
    console.log(JSON.stringify({ command, ...result }));
  } else if (command === "publish") {
    const dryRunPath = process.env.NEWSWEAVE_DRY_RUN ? process.env.NEWSWEAVE_DRY_RUN : undefined;
    const result = await withLock(db, "newsweave:publish", async () => publish(db, config, undefined, dryRunPath ? { dryRunPath } : {}));
    console.log(JSON.stringify({ command, ...result }));
  } else if (command === "engagement") {
    const result = await withLock(db, "newsweave:engagement", async () => syncEngagement(db, config));
    console.log(JSON.stringify({ command, ...result }));
  } else if (command === "doctor") {
    db.prepare("SELECT 1").get();
    const feeds = db.prepare("SELECT COUNT(*) AS count, SUM(enabled) AS enabled FROM feeds").get() as { count: number; enabled: number | null };
    console.log(JSON.stringify({ command, database: "ok", databasePath: fromProject(config.DATABASE_PATH), feeds: { total: feeds.count, enabled: feeds.enabled ?? 0 }, decisionModel: config.DECISION_MODEL_ENABLED ? (process.env.JEV_PROVIDER ?? "typesafe") : "disabled" }));
  } else if (command === "candidates") {
    console.log(JSON.stringify(findFanoutCandidates(db), null, 2));
  } else if (command === "metrics") {
    const statuses = db.prepare("SELECT status, COUNT(*) AS count FROM items GROUP BY status ORDER BY status").all() as Array<{ status: string; count: number }>;
    const digest = db.prepare("SELECT digest_date, status, item_count, sent_at FROM digests ORDER BY digest_date DESC LIMIT 1").get() ?? null;
    console.log(JSON.stringify({ command, items: Object.fromEntries(statuses.map((row) => [row.status, Number(row.count)])), latestDigest: digest }, null, 2));
  } else if (command === "downvote") {
    const target = process.argv[3];
    if (!target) throw new Error("usage: newsweave downvote <item-url-or-id>");
    const item = db.prepare("SELECT id,title,url FROM items WHERE id=? OR url=? LIMIT 1").get(target, target) as { id: string; title: string; url: string } | undefined;
    if (!item) throw new Error(`item not found: ${target}`);
    db.prepare("INSERT OR IGNORE INTO item_feedback (item_id,feedback_kind) VALUES (?,'downvote')").run(item.id);
    console.log(JSON.stringify({ command, feedback: "downvote", item }));
  } else {
    console.log(`Newsweave command '${command}' is not implemented yet.`);
  }
  db.close();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
