import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const entry = new URL("../.codex/statusline.ts", import.meta.url);
const modules = new URL("../.codex/statusline/", import.meta.url);
const provider = new URL("fixtures/statusline-provider.ts", import.meta.url);
const uri = "ui://my-statusline/footer";
const stateKey = "com.openai/codex-statusline-state";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

interface Scenario {
  age?: number;
  delay?: number;
  identity?: string;
  used: number;
}

const fixture = () => {
  const home = mkdtempSync(path.join(tmpdir(), "codex-statusline-"));
  const config = path.join(home, ".codex");
  const log = path.join(home, "requests");
  const database = path.join(home, ".cache", "statusline", "usage.sqlite");
  mkdirSync(config);
  cpSync(fileURLToPath(entry), path.join(config, "statusline.ts"));
  cpSync(fileURLToPath(modules), path.join(config, "statusline"), {
    recursive: true,
    dereference: true
  });
  const read = async (scenario: Scenario) => {
    const server = spawn(
      process.execPath,
      ["--import", provider.href, path.join(config, "statusline.ts")],
      {
        env: {
          HOME: home,
          USERPROFILE: home,
          PATH: home,
          MINIMAX_API_KEY: scenario.identity ?? "fixture-account",
          FIXTURE_LOG: log,
          FIXTURE_AGE: String(scenario.age ?? 0),
          FIXTURE_DELAY: String(scenario.delay ?? 0),
          FIXTURE_USED: String(scenario.used)
        },
        stdio: ["pipe", "pipe", "inherit"]
      }
    );
    const closed: Promise<unknown[]> = once(server, "close");
    const stdout = createInterface({ input: server.stdout });
    const timeout = setTimeout(() => {
      server.kill();
    }, 5000);
    const request = async (id: number, method: string, params?: object) => {
      const received: Promise<unknown[]> = once(stdout, "line", {
        signal: AbortSignal.timeout(3000)
      });
      server.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`
      );
      const [line] = await received;
      assert.ok(typeof line === "string");
      const response: unknown = JSON.parse(line);
      assert.ok(isRecord(response));
      assert.equal(response.id, id);
      assert.ok(isRecord(response.result));
      return response.result;
    };
    try {
      const init = await request(1, "initialize");
      assert.ok(isRecord(init.serverInfo));
      assert.equal(init.serverInfo.name, "statusline");
      const start = performance.now();
      const result = await request(2, "resources/read", {
        uri,
        _meta: {
          [stateKey]: { thread: { model: { display_name: "Fixture Model" } } }
        }
      });
      const elapsed = performance.now() - start;
      assert.ok(Array.isArray(result.contents));
      const contents: unknown[] = result.contents;
      const [content] = contents;
      assert.ok(isRecord(content));
      assert.equal(content.uri, uri);
      assert.ok(typeof content.text === "string");
      const footer: unknown = JSON.parse(content.text);
      assert.ok(isRecord(footer) && Array.isArray(footer.children));
      const children: unknown[] = footer.children;
      const text = children
        .flatMap((part) => {
          if (typeof part === "string") {
            return [part];
          }
          assert.ok(isRecord(part) && Array.isArray(part.children));
          const spans: unknown[] = part.children;
          return spans.filter((span) => typeof span === "string");
        })
        .join("")
        .replaceAll("\u2060", "");
      assert.match(text, /Fixture Model/u);
      return { text, elapsed };
    } finally {
      stdout.close();
      server.stdin.end();
      const [code] = await closed;
      clearTimeout(timeout);
      assert.equal(code, 0);
    }
  };
  const events = () =>
    existsSync(log) ? readFileSync(log, "utf-8").trim().split("\n") : [];
  const fetches = () => events().filter((event) => event === "fetch").length;
  const cleanup = async () => {
    const logEvents = events();
    const stopping: string[] = [];
    for (const event of logEvents) {
      if (event.startsWith("worker ")) {
        const pid = event.slice("worker ".length);
        if (!logEvents.includes(`exit ${pid}`)) {
          try {
            process.kill(Number(pid), "SIGTERM");
            stopping.push(pid);
          } catch {
            // The detached worker already exited.
          }
        }
      }
    }
    await until(() => {
      const latest = events();
      return stopping.every((pid) => latest.includes(`exit ${pid}`));
    });
    assert.ok(!events().includes("unexpected request"));
    rmSync(home, { force: true, recursive: true });
  };
  return { read, fetches, database, cleanup };
};

const until = async (check: () => boolean, remaining = 100) => {
  if (!check()) {
    assert.ok(remaining > 0, "refresh did not finish");
    await delay(50);
    await until(check, remaining - 1);
  }
};

const hasUsage = (database: string, used: number) => {
  let saved = false;
  if (existsSync(database)) {
    using db = new DatabaseSync(database, { readOnly: true, timeout: 100 });
    if (
      db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name = 'usage' AND type = 'table'"
        )
        .get()
    ) {
      saved = Boolean(
        db
          .prepare(
            "SELECT 1 FROM usage WHERE snapshot LIKE ? AND lease_until = 0"
          )
          .get(`%"used":${used}%`)
      );
    }
  }
  return saved;
};

const dateLabel = (database: string) => {
  using db = new DatabaseSync(database, { readOnly: true });
  const row = db.prepare("SELECT fetched_at FROM usage").get();
  const at = new Date(Number(row?.fetched_at));
  return `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
};

void test("slow fetch with an empty cache returns the basic footer and saves later", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  const result = await run.read({ delay: 1550, used: 20 });
  t.diagnostic(`Cold response: ${result.elapsed.toFixed(1)} ms`);
  assert.ok(result.elapsed < 1000, `${result.elapsed} ms`);
  assert.doesNotMatch(result.text, /MiniMax|cached/u);
  await until(() => hasUsage(run.database, 20));
  const fresh = await run.read({ used: 21 });
  assert.match(fresh.text, /20\/100/u);
  assert.doesNotMatch(fresh.text, /cached| UTC/u);
  assert.equal(run.fetches(), 1);
});

void test("a fresh MCP server displays an aged snapshot under an exclusive SQLite lock and keeps refreshing", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  await run.read({ age: 31 * 60_000, used: 20 });
  const stamp = dateLabel(run.database);
  {
    using lock = new DatabaseSync(run.database);
    assert.equal(
      lock.prepare("PRAGMA locking_mode").get()?.locking_mode,
      "normal"
    );
    lock.exec("BEGIN EXCLUSIVE");
    const locked = await run.read({ used: 60 });
    t.diagnostic(`Locked response: ${locked.elapsed.toFixed(1)} ms`);
    assert.ok(locked.elapsed < 1000, `${locked.elapsed} ms`);
    assert.match(locked.text, /20\/100/u);
    assert.ok(locked.text.includes(`cached ${stamp}`), locked.text);
    const otherAccount = await run.read({
      identity: "fixture-other-account",
      used: 88
    });
    assert.doesNotMatch(otherAccount.text, /MiniMax|cached/u);
    await delay(4200);
    assert.equal(run.fetches(), 1);
    lock.exec("ROLLBACK");
  }
  await until(() => hasUsage(run.database, 60));
  const fresh = await run.read({ used: 61 });
  assert.match(fresh.text, /60\/100/u);
  assert.doesNotMatch(fresh.text, /cached| UTC/u);
});

void test("an abandoned live lease recovers when it expires", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  await run.read({ age: 31 * 60_000, used: 20 });
  {
    using db = new DatabaseSync(run.database);
    db.prepare("UPDATE usage SET lease_until = ?, lease_token = ?").run(
      Date.now() + 1800,
      "abandoned-fixture-lease"
    );
  }
  const waiting = await run.read({ used: 65 });
  t.diagnostic(`Leased response: ${waiting.elapsed.toFixed(1)} ms`);
  assert.match(waiting.text, /20\/100/u);
  await until(() => hasUsage(run.database, 65));
  assert.equal(run.fetches(), 2);
});

void test("a detached waiter does not duplicate a successful refresh by another worker", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  await run.read({ age: 31 * 60_000, used: 20 });
  const first = run.read({ delay: 1550, used: 70 });
  await until(() => run.fetches() === 2);
  const second = run.read({ delay: 1550, used: 80 });
  const results = await Promise.all([first, second]);
  for (const result of results) {
    assert.match(result.text, /20\/100/u);
  }
  await until(() => hasUsage(run.database, 70));
  await delay(350);
  assert.equal(run.fetches(), 2);
  const updated = await run.read({ used: 81 });
  assert.match(updated.text, /70\/100/u);
});

void test("a restarted MCP server renders saved usage during a rollback-journal exclusive lock and refreshes after release", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  await run.read({ age: 31 * 60_000, used: 20 });
  await until(() => hasUsage(run.database, 20));
  const stamp = dateLabel(run.database);
  {
    using lock = new DatabaseSync(run.database);
    lock.exec("PRAGMA journal_mode = DELETE");
    assert.equal(
      lock.prepare("PRAGMA journal_mode").get()?.journal_mode,
      "delete"
    );
    lock.exec("BEGIN EXCLUSIVE");
    const cached = await run.read({ used: 60 });
    t.diagnostic(
      `Rollback lock with saved usage: ${cached.elapsed.toFixed(1)} ms`
    );
    assert.ok(cached.elapsed < 1000, `${cached.elapsed} ms`);
    assert.match(cached.text, /20\/100/u);
    assert.ok(cached.text.includes(`cached ${stamp}`), cached.text);
    const otherAccount = await run.read({
      identity: "fixture-other-account",
      used: 88
    });
    assert.doesNotMatch(otherAccount.text, /MiniMax|cached/u);
    await delay(4200);
    assert.equal(run.fetches(), 1);
    lock.exec("ROLLBACK");
  }
  await until(() => hasUsage(run.database, 60));
  const refreshed = await run.read({ used: 61 });
  assert.match(refreshed.text, /60\/100/u);
  assert.doesNotMatch(refreshed.text, /cached| UTC/u);
});

void test("a rollback-journal cache becomes usable under an exclusive lock after WAL migration", async (t) => {
  const source = fixture();
  const run = fixture();
  t.after(source.cleanup);
  t.after(run.cleanup);
  await source.read({ age: 31 * 60_000, used: 20 });
  await until(() => hasUsage(source.database, 20));
  mkdirSync(path.dirname(run.database), { recursive: true });
  {
    using original = new DatabaseSync(source.database);
    const checkpoint = original
      .prepare("PRAGMA wal_checkpoint(TRUNCATE)")
      .get();
    assert.equal(checkpoint?.busy, 0);
  }
  cpSync(source.database, run.database);
  {
    using lock = new DatabaseSync(run.database);
    lock.exec("PRAGMA journal_mode = DELETE");
    assert.equal(
      lock.prepare("PRAGMA journal_mode").get()?.journal_mode,
      "delete"
    );
    lock
      .prepare("UPDATE usage SET next_attempt_at = ?")
      .run(Date.now() + 30_000);
    lock.exec("BEGIN EXCLUSIVE");
    using unreadable = new DatabaseSync(run.database, {
      readOnly: true,
      timeout: 0
    });
    assert.throws(() => unreadable.prepare("SELECT 1 FROM usage").get(), {
      errcode: 5
    });
    const beforeMigration = await run.read({ used: 60 });
    t.diagnostic(
      `Rollback lock with only SQLite storage: ${beforeMigration.elapsed.toFixed(1)} ms`
    );
    assert.ok(beforeMigration.elapsed < 1000, `${beforeMigration.elapsed} ms`);
    assert.doesNotMatch(beforeMigration.text, /MiniMax|cached/u);
    lock.exec("ROLLBACK");
  }
  const migrated = await run.read({ used: 60 });
  assert.match(migrated.text, /20\/100/u);
  const stamp = dateLabel(run.database);
  {
    using lock = new DatabaseSync(run.database);
    assert.equal(
      lock.prepare("PRAGMA journal_mode").get()?.journal_mode,
      "wal"
    );
    lock.exec("BEGIN EXCLUSIVE");
    const afterMigration = await run.read({ used: 60 });
    assert.ok(afterMigration.elapsed < 1000, `${afterMigration.elapsed} ms`);
    assert.match(afterMigration.text, /20\/100/u);
    assert.ok(
      afterMigration.text.includes(`cached ${stamp}`),
      afterMigration.text
    );
    lock.exec("ROLLBACK");
  }
  {
    using lock = new DatabaseSync(run.database);
    lock.exec("PRAGMA journal_mode = DELETE");
    assert.equal(
      lock.prepare("PRAGMA journal_mode").get()?.journal_mode,
      "delete"
    );
    lock.exec("BEGIN EXCLUSIVE");
    const warmed = await run.read({ used: 60 });
    assert.ok(warmed.elapsed < 1000, `${warmed.elapsed} ms`);
    assert.match(warmed.text, /20\/100/u);
    assert.ok(warmed.text.includes(`cached ${stamp}`), warmed.text);
    lock.exec("ROLLBACK");
  }
  await delay(350);
  assert.equal(run.fetches(), 0);
});
