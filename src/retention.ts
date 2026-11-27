import type { Db } from "./db.js";

export function deleteExpired(db: Db, retentionDays: number): number {
  const cutoff = `-${retentionDays} days`;
  const items = db.prepare("DELETE FROM items WHERE created_at < datetime('now', ?)").run(cutoff);
  db.prepare("DELETE FROM source_entries WHERE created_at < datetime('now', ?)").run(cutoff);
  return Number(items.changes);
}
