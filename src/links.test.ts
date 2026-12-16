import { describe, expect, it } from "vitest";
import { extractLinks, isYouTubeShort, normalizeUrl } from "./links.js";

describe("link extraction", () => {
  it("extracts, absolutizes, normalizes, and deduplicates article links", () => {
    const html = `
      <a href="https://Example.com/story/?utm_source=newsletter#top">Story</a>
      <a href="https://example.com/story/">Duplicate</a>
      <a href="/local">Local</a>
      <a href="https://example.com/file.pdf">PDF</a>
      <a href="https://x.com/user/status/1">Social</a>
    `;
    expect(extractLinks(html, "https://digest.example/news")).toEqual([
      "https://example.com/story",
      "https://digest.example/local",
    ]);
  });

  it("removes tracking parameters but preserves ordinary query parameters", () => {
    expect(normalizeUrl("https://example.com/story?a=1&utm_medium=email#x")).toBe(
      "https://example.com/story?a=1",
    );
  });

  it("drops AMP-escaped and publication tracking parameters", () => {
    expect(normalizeUrl("https://example.com/a?amp%3Butm_medium=x&id=3&publication_id=9")).toBe(
      "https://example.com/a?id=3",
    );
  });

  it("rejects malformed doubled URLs, sign-in, commits, comments, and ad-tracker links", () => {
    const html = `
      <a href="https://go.bytebytego.com/parallel_121526https://go.bytebytego.com/parallel_121526">bad</a>
      <a href="https://portal.example.com/login">login</a>
      <a href="https://github.com/expo/exact3/commits/main">commits</a>
      <a href="https://theaiengineer.substack.com/p/what-is-a-search-index/comments">comments</a>
      <a href="https://match.adsrvr.org/track/cmf/google">ad</a>
      <a href="https://docs.google.com/document/d/abc/edit">doc</a>
      <a href="https://theaiengineer.substack.com/p/what-is-agentic-search">keep</a>
    `;
    expect(extractLinks(html, "https://digest.example/news")).toEqual([
      "https://theaiengineer.substack.com/p/what-is-agentic-search",
    ]);
  });

  it("recognises and filters YouTube Shorts", () => {
    expect(isYouTubeShort("https://www.youtube.com/shorts/abc123")).toBe(true);
    expect(isYouTubeShort("https://www.youtube.com/watch?v=abc123")).toBe(false);
    expect(extractLinks('<a href="https://www.youtube.com/shorts/abc123">short</a>')).toEqual([]);
  });
});
