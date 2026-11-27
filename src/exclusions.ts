import type { Db } from "./db.js";

const SIMON_WILLISON_HOSTS = new Set(["simonwillison.net", "www.simonwillison.net"]);
const RELEASE_TITLE = /^release\s*:/i;

// Keep the original RSS title available when extraction changes an item's title.
export function excludeSimonWillisonReleases(db: Db): number {
  const candidates = db.prepare(
    "SELECT id, title, url, publisher_host FROM items WHERE publisher_host IN ('simonwillison.net', 'www.simonwillison.net')",
  ).all() as unknown as Array<{ id: string; title: string; url: string; publisher_host: string }>;
  const sourceTitles = db.prepare(
    `SELECT s.title, s.url FROM item_sources refs JOIN source_entries s ON s.id=refs.source_entry_id WHERE refs.item_id=?`,
  );
  const insert = db.prepare("INSERT OR IGNORE INTO item_feedback (item_id, feedback_kind) VALUES (?, 'downvote')");
  let changed = 0;
  for (const item of candidates) {
    if (!SIMON_WILLISON_HOSTS.has(item.publisher_host)) continue;
    const matches = RELEASE_TITLE.test(item.title) || (sourceTitles.all(item.id) as Array<{ title: string; url: string }>)
      .some((source) => source.url === item.url && RELEASE_TITLE.test(source.title));
    if (matches) changed += Number(insert.run(item.id).changes);
  }
  return changed;
}
