import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

const LOCK_STALE_MS = 60 * 60 * 1000;

export function openDatabase(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  return db;
}

export function migrate(db: Db): void {
  for (const migration of ["001_initial.sql"]) {
    const filename = fileURLToPath(new URL(`../migrations/sqlite/${migration}`, import.meta.url));
    db.exec(readFileSync(filename, "utf8"));
  }
}

export function withLock<T>(db: Db, name: string, fn: () => T | Promise<T>): Promise<T> {
  const owner = randomUUID();
  db.prepare("DELETE FROM locks WHERE name=? AND acquired_at < datetime('now', ?)").run(name, `-${LOCK_STALE_MS / 1000} seconds`);
  const inserted = db.prepare("INSERT OR IGNORE INTO locks (name, owner) VALUES (?, ?)").run(name, owner);
  if (inserted.changes !== 1) throw new Error(`another run holds lock ${name}`);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      db.prepare("DELETE FROM locks WHERE name=? AND owner=?").run(name, owner);
    });
}
