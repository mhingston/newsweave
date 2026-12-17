import { Resend } from "resend";
import { writeFileSync } from "node:fs";
import type { Config } from "./config.js";
import { parseEmailRecipients } from "./config.js";
import type { Db } from "./db.js";
import { curate, splitOversizedGroups, type CuratableItem } from "./curate.js";
import { renderDigest, type RenderableStory } from "./email.js";
import { selectStories } from "./selection.js";
import { isUnusableYouTubeContent } from "./extractor.js";
import { applyDecisionModel } from "./decision.js";
import { excludeSimonWillisonReleases } from "./exclusions.js";
import { isEnglishSource } from "./language.js";

function localDate(timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

interface PublishRow {
  id: string;
  title: string;
  url: string;
  kind: string;
  feedId: string;
  feedTitle: string;
  content_text: string | null;
  summary: unknown;
}

export interface PublishOptions {
  dryRunPath?: string;
  sendEmail?: (payload: { from: string; to: string[]; subject: string; html: string }) => Promise<{ id?: string | null; error?: { message: string } | null }>;
}
// Dry-run writes the rendered HTML to disk instead of calling Resend.

function dryRunSend(path: string) {
  return async (payload: { html: string }) => {
    writeFileSync(path, payload.html, "utf8");
    return { id: "dry-run", error: null };
  };
}

export async function publish(db: Db, config: Config, date = localDate(config.TIMEZONE), options: PublishOptions = {}): Promise<{ status: string; itemCount: number; digestDate: string; dryRunPath?: string }> {
  excludeSimonWillisonReleases(db);
  const existing = db.prepare("SELECT status, item_count FROM digests WHERE digest_date=?").get(date) as { status: string; item_count: number } | undefined;
  if (existing) return { status: String(existing.status), itemCount: Number(existing.item_count), digestDate: date };
  const rows = db.prepare(`SELECT i.id, i.title, i.url, i.kind, CAST(i.feed_id AS TEXT) AS feedId, i.feed_title AS feedTitle, i.content_text, i.summary FROM items i WHERE i.status='summarized' AND NOT EXISTS (SELECT 1 FROM digest_items di WHERE di.item_id=i.id) AND NOT EXISTS (SELECT 1 FROM item_feedback f WHERE f.item_id=i.id AND f.feedback_kind='downvote') ORDER BY i.created_at ASC`).all() as unknown as PublishRow[];
  const parsedRows = rows.map((row) => ({ ...row, summary: typeof row.summary === "string" ? JSON.parse(row.summary) : row.summary }));
  const invalid = parsedRows.filter((row) => isUnusableYouTubeContent(String(row.url), String(row.title), `${row.content_text ?? ""}\n${JSON.stringify(row.summary ?? {})}`));
  const nonEnglish = parsedRows.filter((row) => !isEnglishSource(String(row.title), String(row.content_text ?? "")));
  const setFailed = db.prepare("UPDATE items SET status='failed', last_error=?, updated_at=datetime('now') WHERE id=?");
  for (const row of invalid) setFailed.run("Excluded: unusable YouTube content", row.id);
  for (const row of nonEnglish) setFailed.run("Excluded: non-English source material", row.id);
  const seenTitles = new Set<string>();
  const duplicateTitled = parsedRows.filter((row) => {
    const key = String(row.title).trim().toLowerCase().replace(/\s+/g, " ");
    if (seenTitles.has(key)) return true;
    seenTitles.add(key);
    return false;
  });
  for (const row of duplicateTitled) setFailed.run("Excluded: duplicate title in run", row.id);
  const excluded = new Set([...invalid, ...nonEnglish, ...duplicateTitled]);
  const items = parsedRows.filter((row) => !excluded.has(row)).map((row) => ({ ...row, summary: row.summary as CuratableItem["summary"] })) as CuratableItem[];
  if (items.length === 0) {
    db.prepare("INSERT INTO digests (id,digest_date,status,item_count) VALUES (?,?,'no_digest',0)").run(crypto.randomUUID(), date);
    return { status: "no_digest", itemCount: 0, digestDate: date };
  }
  let groups = await curate(config, items);
  groups = splitOversizedGroups(await applyDecisionModel(config, groups, items), items);
  const selectedGroups = selectStories(groups, items);
  const itemById = new Map(items.map((item) => [item.id, item]));
  const stories: RenderableStory[] = selectedGroups.map((group) => ({ ...group, items: group.itemIds.map((id) => itemById.get(id)!).filter(Boolean), kind: group.itemIds.some((id) => itemById.get(id)?.kind === "fanout") ? "fanout" : "rss" }));
  const html = renderDigest(date, stories);
  const subject = `Newsweave Daily — ${date}`;
  const to = parseEmailRecipients(config.EMAIL_TO);
  const send = options.sendEmail ?? (options.dryRunPath
    ? dryRunSend(options.dryRunPath)
    : async (payload: { from: string; to: string[]; subject: string; html: string }) => {
      const response = await new Resend(config.RESEND_API_KEY).emails.send(payload);
      return { id: response.data?.id ?? null, error: response.error ?? null };
    });
  const email = await send({ from: config.EMAIL_FROM, to, subject, html });
  if (email.error) throw new Error(email.error.message);
  const selectedItemIds = new Set(selectedGroups.flatMap((group) => group.itemIds));
  const resendEmailId = typeof email.id === "string" ? email.id : null;
  const digestId = crypto.randomUUID();
  db.prepare("INSERT INTO digests (id,digest_date,status,subject,html,item_count,sent_at,resend_email_id) VALUES (?,?,'sent',?,?,?,datetime('now'),?)")
    .run(digestId, date, subject, html, selectedGroups.length, resendEmailId);
  const insertDigestItem = db.prepare("INSERT INTO digest_items (digest_id,item_id,included) VALUES (?,?,?)");
  for (const item of items) insertDigestItem.run(digestId, item.id, selectedItemIds.has(item.id) ? 1 : 0);
  const result: { status: string; itemCount: number; digestDate: string; dryRunPath?: string } = { status: "sent", itemCount: selectedGroups.length, digestDate: date };
  if (options.dryRunPath) result.dryRunPath = options.dryRunPath;
  return result;
}
