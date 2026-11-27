import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchFeed, parseFeedXml, type FeedRecord } from "./feeds.js";

const feed = { id: 9001, title: "Resend Newsletters", category: null };

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Chan</title>
<item><title>One</title><link>https://example.com/one</link><guid isPermaLink="false">g1</guid><pubDate>Wed, 18 Nov 2026 11:05:40 GMT</pubDate><description>&lt;a href="https://a.example/x"&gt;x&lt;/a&gt;</description></item>
</channel></rss>`;

const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
<entry><title>Two</title><link href="https://example.com/two"/><id>tag:example,2026:2</id><published>2026-11-18T10:00:00Z</published><content type="html">&lt;p&gt;hi&lt;/p&gt;</content></entry>
</feed>`;

const record = (overrides: Partial<FeedRecord> = {}): FeedRecord => ({
  id: 1, title: "Feed", feed_url: "https://example.com/feed.xml", site_url: null, category: null, enabled: 1, etag: null, last_modified: null, ...overrides,
});

describe("parseFeedXml", () => {
  it("parses RSS 2.0 items with stable feed-scoped ids", () => {
    const parsed = parseFeedXml(rss, feed);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({ feedId: 9001, feedTitle: "Resend Newsletters", title: "One", url: "https://example.com/one", publishedAt: "2026-11-18T11:05:40.000Z" });
    expect(parsed.entries[0]!.id).toHaveLength(64);
    expect(parseFeedXml(rss, feed).entries[0]!.id).toBe(parsed.entries[0]!.id);
    expect(parseFeedXml(rss, { ...feed, id: 1 }).entries[0]!.id).not.toBe(parsed.entries[0]!.id);
  });

  it("parses Atom entries with alternate links", () => {
    const parsed = parseFeedXml(atom, feed);
    expect(parsed.entries[0]).toMatchObject({ title: "Two", url: "https://example.com/two", contentHtml: "<p>hi</p>" });
  });

  it("rejects unknown formats", () => {
    expect(() => parseFeedXml("<html></html>", feed)).toThrow(/unrecognised feed format/);
  });
});

describe("fetchFeed", () => {
  it("reads absolute local paths from disk without HTTP", async () => {
    const dir = mkdtempSync(join(tmpdir(), "newsweave-feed-"));
    const path = join(dir, "feed.xml");
    writeFileSync(path, rss);
    const result = await fetchFeed(record({ id: 9001, feed_url: path }), 1000, vi.fn<typeof fetch>());
    expect(result.status).toBe("fetched");
    expect(result.entries).toHaveLength(1);
  });

  it("sends conditional headers and treats 304 as not modified", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 304 }));
    const result = await fetchFeed(record({ etag: '"abc"', last_modified: "Wed, 18 Nov 2026 11:05:40 GMT" }), 1000, fetchImpl);
    expect(result).toEqual({ status: "not_modified", entries: [] });
    const headers = (fetchImpl.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers["If-None-Match"]).toBe('"abc"');
    expect(headers["If-Modified-Since"]).toBe("Wed, 18 Nov 2026 11:05:40 GMT");
  });

  it("surfaces HTTP errors", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("no", { status: 503, statusText: "Unavailable" }));
    await expect(fetchFeed(record(), 1000, fetchImpl)).rejects.toThrow("HTTP 503");
  });
});
