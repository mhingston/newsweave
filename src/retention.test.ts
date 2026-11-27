import { describe, expect, it } from "vitest";
import { migrate, openDatabase } from "./db.js";
import { ingestEntries } from "./ingest.js";
import { loadConfig } from "./config.js";
import { deleteExpired } from "./retention.js";

const env = {
  AI_BASE_URL: "https://example.com/v1",
  AI_API_KEY: "k",
  AI_MODEL: "m",
  RESEND_API_KEY: "r",
  EMAIL_FROM: "n <n@example.com>",
  EMAIL_TO: "r@example.com",
  DATABASE_PATH: ":memory:",
  RETENTION_DAYS: "7",
};

function count(db: ReturnType<typeof openDatabase>, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe("retention", () => {
  it("deletes expired items, entries and digests but keeps recent ones", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    db.prepare("INSERT INTO feeds (id,title,feed_url) VALUES (1,'Feed','https://x')").run();
    db.prepare("INSERT INTO source_entries (id,entry_key,feed_id,feed_title,title,url,created_at) VALUES ('old','old',1,'Feed','Old','https://old.example',datetime('now','-30 days')), ('new','new',1,'Feed','New','https://new.example',datetime('now'))").run();
    db.prepare("INSERT INTO items (id,canonical_url,url,title,kind,feed_id,feed_title,created_at) VALUES ('old','https://old.example','https://old.example','Old','rss',1,'Feed',datetime('now','-30 days')), ('new','https://new.example','https://new.example','New','rss',1,'Feed',datetime('now'))").run();
    db.prepare("INSERT INTO digests (id,digest_date,status,created_at) VALUES ('old','2026-10-01','sent',datetime('now','-30 days')), ('new','2026-11-27','sent',datetime('now'))").run();

    expect(deleteExpired(db, 7)).toBe(1);
    expect(db.prepare("SELECT id FROM items").all()).toEqual([{ id: "new" }]);
    expect(db.prepare("SELECT id FROM source_entries").all()).toEqual([{ id: "new" }]);
    expect(db.prepare("SELECT id FROM digests").all()).toEqual([{ id: "new" }]);
    db.close();
  });

  it("does not re-ingest entries older than the retention window", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    db.prepare("INSERT INTO feeds (id,title,feed_url) VALUES (1,'Feed','https://x')").run();
    const config = loadConfig(env);
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const recent = new Date().toISOString();
    const stats = ingestEntries(db, [
      { id: "old", feedId: 1, feedTitle: "Feed", title: "Old", url: "https://example.com/old", contentHtml: "", publishedAt: old },
      { id: "recent", feedId: 1, feedTitle: "Feed", title: "Recent", url: "https://example.com/recent", contentHtml: "", publishedAt: recent },
    ], config);
    expect(stats).toMatchObject({ entries: 2, newEntries: 1, items: 1, stale: 1 });
    expect(count(db, "source_entries")).toBe(1);
    expect(count(db, "items")).toBe(1);
    db.close();
  });
});
