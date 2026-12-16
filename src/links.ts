const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "mc_cid", "mc_eid", "ref", "ref_src", "utm_campaign",
  "utm_content", "utm_medium", "utm_source", "utm_term", "publication_id",
  "post_id", "isfreemail", "triedredirect",
]);

const REJECTED_HOSTS = new Set([
  "facebook.com", "instagram.com", "linkedin.com", "pinterest.com", "t.co",
  "threads.net", "twitter.com", "x.com", "youtube.com", "adsrvr.org",
  "docs.google.com", "api-dashboard.search.brave.com",
]);

const REJECTED_PATH_PATTERN = /\/(?:comments|commits|commit|blame|sign-?in|log-?in|sign-?up|subscribe|documentation|share|unsubscribe)(?:\/|$)/i;

const MALFORMED_URL_PATTERN = /https?:\/\/[^\s]*https?:\/\//i;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function isYouTubeShort(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    return (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") && /^\/shorts(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function normalizeUrl(value: string): string {
  const url = new URL(value.trim());
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAMS.has(lower) || lower.startsWith("utm_") || lower.startsWith("amp;") || lower.startsWith("amp%3b")) {
      url.searchParams.delete(key);
    }
  }
  url.hostname = url.hostname.toLowerCase();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

export function isCandidateArticleLink(value: string, parentUrl?: string): boolean {
  if (!isHttpUrl(value)) return false;
  if (isYouTubeShort(value)) return false;
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (REJECTED_HOSTS.has(host) || host.endsWith(".facebook.com") || host.endsWith(".adsrvr.org")) return false;
  if (MALFORMED_URL_PATTERN.test(value)) return false;
  if (/unsubscribe|preferences|privacy|terms|login|signin|signup|account/i.test(url.pathname)) return false;
  if (REJECTED_PATH_PATTERN.test(url.pathname)) return false;
  if (/\.(mp3|mp4|m4a|mov|avi|zip|pdf|png|jpg|jpeg|gif|webp)(?:$|\?)/i.test(url.pathname)) return false;
  if (parentUrl && normalizeUrl(value) === normalizeUrl(parentUrl)) return false;
  return true;
}

export function extractLinks(html: string, parentUrl?: string): string[] {
  const output = new Set<string>();
  const anchorPattern = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi;
  for (const match of html.matchAll(anchorPattern)) {
    const raw = match[1];
    if (!raw) continue;
    try {
      const absolute = new URL(raw, parentUrl).toString();
      if (isCandidateArticleLink(absolute, parentUrl)) output.add(normalizeUrl(absolute));
    } catch {
      // Ignore malformed links; the parent entry remains processable.
    }
  }
  return [...output];
}
