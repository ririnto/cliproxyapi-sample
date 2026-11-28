import assert from "node:assert/strict";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

const [file, mode] = process.argv.slice(2);
assert.ok(file);
using db = new DatabaseSync(file);
db.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL");
assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
if (mode === "spill") {
  db.exec(`
    CREATE TABLE churn (value TEXT);
    WITH RECURSIVE numbers(i) AS (
      VALUES (1) UNION ALL SELECT i + 1 FROM numbers WHERE i < 32
    )
    INSERT INTO churn SELECT printf('%03900d', i) FROM numbers;
    PRAGMA cache_size = 4;
    PRAGMA cache_spill = ON;
  `);
}
db.exec("BEGIN EXCLUSIVE");
if (mode === "spill") {
  db.exec(`
    UPDATE usage SET snapshot = replace(snapshot, '"used":20', '"used":90');
    UPDATE churn SET value = printf('%03900d', rowid + 1);
  `);
}
const done = once(process.stdin, "end");
process.stdin.resume();
process.stdout.write("locked\n");
await done;
db.exec("ROLLBACK");
