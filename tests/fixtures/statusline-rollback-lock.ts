import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [file, mode] = process.argv.slice(2);
assert.ok(file);
using db = new DatabaseSync(file);
const emptyWal = mode === "wal-empty";
const wal =
  emptyWal ||
  mode === "wal" ||
  mode === "wal-partial" ||
  mode === "wal-corrupt";
const dirty = mode !== "empty";
const journalMode = wal ? "wal" : "delete";
const synchronous = mode === "journal-to-eof" ? "OFF" : "FULL";
const companion = `${file}${wal ? "-wal" : "-journal"}`;
if (wal) {
  db.exec("PRAGMA locking_mode = EXCLUSIVE");
  assert.equal(
    db.prepare("PRAGMA locking_mode").get()?.locking_mode,
    "exclusive"
  );
}
db.exec(
  `PRAGMA journal_mode = ${journalMode}; PRAGMA synchronous = ${synchronous}`
);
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
  db.exec("PRAGMA wal_autocheckpoint = 0");
  if (emptyWal) {
    assert.ok(readFileSync(companion).length > 0);
    const checkpoint = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    assert.equal(checkpoint?.busy, 0);
    assert.equal(checkpoint?.log, 0);
    assert.equal(checkpoint?.checkpointed, 0);
    db.exec("PRAGMA cache_spill = OFF");
  } else {
    db.exec(`
      PRAGMA wal_checkpoint(TRUNCATE);
      UPDATE usage SET snapshot = replace(snapshot, '"used":20', '"used":40');
    `);
  }
}
db.exec("BEGIN EXCLUSIVE");
if (emptyWal) {
  db.exec(
    `UPDATE usage SET snapshot = replace(snapshot, '"used":20', '"used":90')`
  );
  const row = db.prepare("SELECT snapshot FROM usage").get();
  assert.match(String(row?.snapshot), /"used":90/u);
  assert.equal(readFileSync(companion).length, 0);
} else if (dirty) {
  db.exec(`
    UPDATE usage SET snapshot = replace(snapshot, '${wal ? '"used":40' : '"used":20'}', '"used":90');
    UPDATE churn SET value = printf('%03900d', rowid + 1);
  `);
  db.prepare("SELECT sum(length(value)) FROM evict").get();
}
let original: Buffer | null = null;
if (mode === "corrupt" || mode === "truncated") {
  original = readFileSync(companion);
  const invalid = Buffer.from(original);
  if (mode === "truncated") {
    const sectorSize = invalid.readUInt32BE(20);
    const recordSize = invalid.readUInt32BE(24) + 8;
    const records = invalid.readUInt32BE(8);
    assert.ok(records > 0 && records !== 0xff_ff_ff_ff);
    writeFileSync(
      companion,
      invalid.subarray(0, sectorSize + records * recordSize - 1)
    );
  } else {
    invalid[12] = (invalid[12] + 1) % 256;
    writeFileSync(companion, invalid);
  }
} else if (mode === "wal-partial" || mode === "wal-corrupt") {
  original = readFileSync(companion);
  const frameSize = original.readUInt32BE(8) + 24;
  const frame = original.length - frameSize;
  assert.ok(frame > 32 && (frame - 32) % frameSize === 0);
  assert.equal(original.readUInt32BE(frame + 4), 0);
  assert.ok(
    original.subarray(frame + 8, frame + 16).equals(original.subarray(16, 24))
  );
  if (mode === "wal-partial") {
    writeFileSync(companion, original.subarray(0, frame + 24));
  } else {
    const invalid = Buffer.from(original);
    invalid[frame + 16] = (invalid[frame + 16] + 1) % 256;
    writeFileSync(companion, invalid);
  }
}
try {
  const done = once(process.stdin, "end");
  process.stdin.resume();
  process.stdout.write("locked\n");
  await done;
} finally {
  if (original !== null) {
    writeFileSync(companion, original);
  }
  db.exec("ROLLBACK");
}
