import type { Db } from "./db.js";
import type { Config } from "./config.js";

interface MetricsRow {
  email_id?: unknown;
  opened?: unknown;
  unique_opened?: unknown;
  clicked?: unknown;
  unique_clicked?: unknown;
}

interface MetricsResponse { data?: MetricsRow[]; }

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export async function syncEngagement(db: Db, config: Config, fetchImpl: typeof fetch = globalThis.fetch): Promise<{ checked: number; updated: number }> {
  const digests = db.prepare(
    `SELECT id, resend_email_id, sent_at FROM digests
     WHERE status='sent' AND resend_email_id IS NOT NULL AND sent_at > datetime('now', '-30 days')`,
  ).all() as unknown as Array<{ id: string; resend_email_id: string; sent_at: string }>;
  if (digests.length === 0) return { checked: 0, updated: 0 };
  const start = new Date(Math.min(...digests.map((row) => new Date(`${row.sent_at.replace(" ", "T")}Z`).getTime()))).toISOString();
  const params = new URLSearchParams({
    start_date: start,
    end_date: new Date().toISOString(),
    metrics: "opened,unique_opened,clicked,unique_clicked",
    dimensions: "email",
    granularity: "daily",
  });
  const response = await fetchImpl(`https://api.resend.com/emails/metrics?${params}`, {
    headers: { Authorization: `Bearer ${config.RESEND_API_KEY}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Resend metrics ${response.status}: ${await response.text()}`);
  const payload = await response.json() as MetricsResponse;
  const byEmail = new Map<string, { opened: number; uniqueOpened: number; clicked: number; uniqueClicked: number }>();
  for (const row of payload.data ?? []) {
    if (typeof row.email_id !== "string") continue;
    const current = byEmail.get(row.email_id) ?? { opened: 0, uniqueOpened: 0, clicked: 0, uniqueClicked: 0 };
    current.opened += count(row.opened);
    current.uniqueOpened += count(row.unique_opened);
    current.clicked += count(row.clicked);
    current.uniqueClicked += count(row.unique_clicked);
    byEmail.set(row.email_id, current);
  }
  const update = db.prepare(
    `UPDATE digests SET opened_count=?, unique_opened_count=?, clicked_count=?,
     unique_clicked_count=?, engagement_checked_at=datetime('now') WHERE id=?`,
  );
  for (const digest of digests) {
    const metrics = byEmail.get(digest.resend_email_id) ?? { opened: 0, uniqueOpened: 0, clicked: 0, uniqueClicked: 0 };
    update.run(metrics.opened, metrics.uniqueOpened, metrics.clicked, metrics.uniqueClicked, digest.id);
  }
  return { checked: digests.length, updated: digests.length };
}
