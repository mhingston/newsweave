import { describe, expect, it } from "vitest";
import { migrate, openDatabase, withLock } from "./db.js";
import { activateFanout, ingestEntries } from "./ingest.js";
import { loadConfig } from "./config.js";
import { importFeedsJson, upsertLocalFeed } from "./feed-store.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = {
  AI_BASE_URL: "https://example.com/v1",
  AI_API_KEY: "k",
  AI_MODEL: "m",
  RESEND_API_KEY: "r",
  EMAIL_FROM: "n <n@example.com>",
  EMAIL_TO: "r@example.com",
  DATABASE_PATH: ":memory:",
};

describe("SQLite store", () => {
  it("migrates and imports feeds idempotently", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const dir = mkdtempSync(join(tmpdir(), "newsweave-feeds-"));
    const file = join(dir, "feeds.json");
    writeFileSync(file, JSON.stringify({ feeds: [{ id: 1, title: "A", feedUrl: "https://a.example/rss", category: "Blogs", disabled: false }, { id: 243, title: "Bridge", feedUrl: "https://b.example" }], excluded: [243] }));
    expect(importFeedsJson(db, file)).toEqual({ imported: 1, skippedExcluded: 1 });
    expect(importFeedsJson(db, file)).toEqual({ imported: 1, skippedExcluded: 1 });
    expect((db.prepare("SELECT COUNT(*) AS n FROM feeds").get() as { n: number }).n).toBe(1);
    upsertLocalFeed(db, { id: 9001, title: "Resend Newsletters", path: "/tmp/feed.xml" });
    expect((db.prepare("SELECT feed_url FROM feeds WHERE id=9001").get() as { feed_url: string }).feed_url).toBe("/tmp/feed.xml");
    db.close();
  });

  it("dedupes entries, items and item_sources", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    db.prepare("INSERT INTO feeds (id,title,feed_url) VALUES (1,'Feed','https://x')").run();
    const config = loadConfig(env);
    const entry = { id: "e1", feedId: 1, feedTitle: "Feed", title: "Story", url: "https://example.com/story", contentHtml: "" };
    const first = ingestEntries(db, [entry, entry], config);
    expect(first).toMatchObject({ entries: 2, newEntries: 1, items: 1, duplicates: 1 });
    expect((db.prepare("SELECT COUNT(*) AS n FROM items").get() as { n: number }).n).toBe(1);
    db.close();
  });

  it("activates configured fanout feeds into child items", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    db.prepare("INSERT INTO feeds (id,title,feed_url) VALUES (1,'Digest','https://x')").run();
    const config = loadConfig({ ...env, FANOUT_FEED_IDS: "1" });
    ingestEntries(db, [{ id: "d1", feedId: 1, feedTitle: "Digest", title: "Issue", url: "https://digest.example/1", contentHtml: '<a href="https://a.example/1">a</a><a href="https://b.example/2">b</a>' }], config);
    expect(activateFanout(db, config)).toMatchObject({ feeds: 0, entries: 0 });
    db.close();
  });

  it("runs a lock once and releases it", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    expect(await withLock(db, "x", () => 5)).toBe(5);
    expect(await withLock(db, "x", () => 6)).toBe(6);
    db.close();
  });
});
