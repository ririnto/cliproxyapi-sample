import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [file, mode] = process.argv.slice(2);
assert.ok(file);
using db = new DatabaseSync(file);
const wal = mode === "wal";
const dirty = mode !== "empty";
const journalMode = wal ? "wal" : "delete";
if (wal) {
  db.exec("PRAGMA locking_mode = EXCLUSIVE");
}
db.exec(`PRAGMA journal_mode = ${journalMode}; PRAGMA synchronous = FULL`);
assert.equal(
  db.prepare("PRAGMA journal_mode").get()?.journal_mode,
  journalMode
);
if (dirty) {
  db.exec(`
    CREATE TABLE churn (value TEXT);
    CREATE TABLE evict (value TEXT);
    WITH RECURSIVE numbers(i) AS (
      VALUES (1) UNION ALL SELECT i + 1 FROM numbers WHERE i < 32
    )
    INSERT INTO churn SELECT printf('%03900d', i) FROM numbers;
    INSERT INTO evict SELECT value FROM churn;
    PRAGMA cache_size = 4;
    PRAGMA cache_spill = ON;
  `);
}
if (wal) {
  db.exec(`
    PRAGMA wal_autocheckpoint = 0;
    PRAGMA wal_checkpoint(TRUNCATE);
    UPDATE usage SET snapshot = replace(snapshot, '"used":20', '"used":40');
  `);
}
db.exec("BEGIN EXCLUSIVE");
if (dirty) {
  db.exec(`
    UPDATE usage SET snapshot = replace(snapshot, '${wal ? '"used":40' : '"used":20'}', '"used":90');
    UPDATE churn SET value = printf('%03900d', rowid + 1);
  `);
  db.prepare("SELECT sum(length(value)) FROM evict").get();
}
const journal = `${file}-journal`;
let original: Buffer | null = null;
if (mode === "corrupt") {
  original = readFileSync(journal);
  const invalid = Buffer.from(original);
  invalid[12] = (invalid[12] + 1) % 256;
  writeFileSync(journal, invalid);
}
try {
  const done = once(process.stdin, "end");
  process.stdin.resume();
  process.stdout.write("locked\n");
  await done;
} finally {
  if (original !== null) {
    writeFileSync(journal, original);
  }
  db.exec("ROLLBACK");
}
