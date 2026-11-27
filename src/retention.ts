import type { Db } from "./db.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export function retentionCutoff(retentionDays: number, now = Date.now()): string {
  return new Date(now - retentionDays * DAY_MS).toISOString();
}

export function deleteExpired(db: Db, retentionDays: number): number {
  const cutoff = `-${retentionDays} days`;
  const items = db.prepare("DELETE FROM items WHERE created_at < datetime('now', ?)").run(cutoff);
  db.prepare("DELETE FROM source_entries WHERE created_at < datetime('now', ?)").run(cutoff);
  db.prepare("DELETE FROM digests WHERE created_at < datetime('now', ?)").run(cutoff);
  return Number(items.changes);
}
