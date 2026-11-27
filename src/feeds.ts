import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { XMLParser } from "fast-xml-parser";

export interface FeedRecord {
  id: number;
  title: string;
  feed_url: string;
  site_url: string | null;
  category: string | null;
  enabled: number;
  etag: string | null;
  last_modified: string | null;
}

export interface FetchedEntry {
  id: string;
  feedId: number;
  feedTitle: string;
  title: string;
  url: string;
  contentHtml: string;
  categoryTitle?: string;
  publishedAt?: string;
}

export interface FeedFetchResult {
  status: "fetched" | "not_modified";
  entries: FetchedEntry[];
  etag?: string;
  lastModified?: string;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  htmlEntities: true,
  processEntities: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

export function entryKey(feedId: number, guidOrLink: string): string {
  return createHash("sha256").update(`${feedId}\n${guidOrLink}`).digest("hex");
}

function text(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record["#text"] !== undefined) return text(record["#text"]);
  }
  return "";
}

function link(value: unknown): string {
  if (Array.isArray(value)) {
    const alternate = value.find((item) => {
      const rel = typeof item === "object" && item !== null ? (item as Record<string, unknown>)["@_rel"] : undefined;
      return rel === undefined || rel === "alternate";
    }) ?? value[0];
    return link(alternate);
  }
  if (typeof value === "object" && value !== null) return text((value as Record<string, unknown>)["@_href"]) || text(value);
  return text(value);
}

function arr<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export function parseFeedXml(xml: string, feed: Pick<FeedRecord, "id" | "title" | "category">): { title: string; entries: FetchedEntry[] } {
  const doc = parser.parse(xml) as Record<string, any>;
  if (doc.rss?.channel) {
    const channel = arr(doc.rss.channel)[0] ?? {};
    const entries = arr<Record<string, any>>(channel.item).map((item) => rssEntry(item, feed));
    return { title: text(channel.title) || feed.title, entries: entries.filter(Boolean) as FetchedEntry[] };
  }
  if (doc.feed) {
    const atom = doc.feed as Record<string, any>;
    const entries = arr<Record<string, any>>(atom.entry).map((entry) => atomEntry(entry, feed));
    return { title: text(atom.title) || feed.title, entries: entries.filter(Boolean) as FetchedEntry[] };
  }
  throw new Error("unrecognised feed format (expected RSS 2.0 or Atom)");
}

function rssEntry(item: Record<string, any>, feed: Pick<FeedRecord, "id" | "title" | "category">): FetchedEntry | undefined {
  const url = text(item.link) || (text(item.guid) && /^https?:\/\//.test(text(item.guid)) ? text(item.guid) : "");
  const guid = text(item.guid);
  const title = text(item.title) || url;
  const key = guid || url;
  if (!key || !url) return undefined;
  const content = text(item["content:encoded"]) || text(item.description);
  const entry: FetchedEntry = {
    id: entryKey(feed.id, key),
    feedId: feed.id,
    feedTitle: feed.title,
    title,
    url,
    contentHtml: content,
  };
  if (feed.category) entry.categoryTitle = feed.category;
  const published = text(item.pubDate);
  if (published) {
    const date = new Date(published);
    if (!Number.isNaN(date.getTime())) entry.publishedAt = date.toISOString();
  }
  return entry;
}

function atomEntry(entryNode: Record<string, any>, feed: Pick<FeedRecord, "id" | "title" | "category">): FetchedEntry | undefined {
  const url = link(entryNode.link);
  const guid = text(entryNode.id) || url;
  const title = text(entryNode.title) || url;
  if (!guid || !url) return undefined;
  const entry: FetchedEntry = {
    id: entryKey(feed.id, guid),
    feedId: feed.id,
    feedTitle: feed.title,
    title,
    url,
    contentHtml: text(entryNode.content) || text(entryNode.summary),
  };
  if (feed.category) entry.categoryTitle = feed.category;
  const published = text(entryNode.published) || text(entryNode.updated);
  if (published) {
    const date = new Date(published);
    if (!Number.isNaN(date.getTime())) entry.publishedAt = date.toISOString();
  }
  return entry;
}

export async function fetchFeed(feed: FeedRecord, timeoutMs: number, fetchImpl: typeof fetch = globalThis.fetch): Promise<FeedFetchResult> {
  if (feed.feed_url.startsWith("file://") || isAbsolute(feed.feed_url)) {
    const path = feed.feed_url.startsWith("file://") ? new URL(feed.feed_url) : feed.feed_url;
    const xml = await readFile(path, "utf8");
    const parsed = parseFeedXml(xml, feed);
    return { status: "fetched", entries: parsed.entries };
  }
  const headers: Record<string, string> = { Accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8" };
  if (feed.etag) headers["If-None-Match"] = feed.etag;
  if (feed.last_modified) headers["If-Modified-Since"] = feed.last_modified;
  const response = await fetchImpl(feed.feed_url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  if (response.status === 304) return { status: "not_modified", entries: [] };
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  const etag = response.headers.get("etag") ?? undefined;
  const lastModified = response.headers.get("last-modified") ?? undefined;
  const parsed = parseFeedXml(await response.text(), feed);
  const result: FeedFetchResult = { status: "fetched", entries: parsed.entries };
  if (etag) result.etag = etag;
  if (lastModified) result.lastModified = lastModified;
  return result;
}
