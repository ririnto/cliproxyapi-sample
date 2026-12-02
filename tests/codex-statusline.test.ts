import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import {
  setTimeout as delay,
  setImmediate as yieldToEventLoop
} from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  renderFooter,
  renderProvider
} from "../.claude/statusline/codex-footer.ts";
import { fetchUsage } from "../.claude/statusline/codex-usage.ts";
import { fetchUsage as fetchMiniMaxUsage } from "../.claude/statusline/minimax-usage.ts";
import type { Snapshot } from "../.claude/statusline/types.ts";
import {
  createUsageCache,
  withCodexUsageCache
} from "../.claude/statusline/usage-cache.ts";

const entry = new URL("../.codex/statusline.ts", import.meta.url);
const modules = new URL("../.codex/statusline/", import.meta.url);
const provider = new URL("fixtures/statusline-provider.ts", import.meta.url);
const locker = new URL("fixtures/statusline-rollback-lock.ts", import.meta.url);
const uri = "ui://my-statusline/footer";
const stateKey = "com.openai/codex-statusline-state";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const footerText = (result: Record<string, unknown>) => {
  assert.ok(Array.isArray(result.contents));
  const contents: unknown[] = result.contents;
  const [content] = contents;
  assert.ok(isRecord(content));
  assert.equal(content.uri, uri);
  assert.ok(typeof content.text === "string");
  const footer: unknown = JSON.parse(content.text);
  assert.ok(isRecord(footer) && Array.isArray(footer.children));
  const text = renderText(footer.children);
  assert.match(text, /Fixture Model/u);
  return text;
};

const renderText = (children: readonly unknown[]) =>
  children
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

interface Scenario {
  age?: number;
  delay?: number;
  identity?: string;
  scratchFailure?: boolean;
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
  const read = async (scenario: Scenario, repeat = false) => {
    const server = spawn(
      process.execPath,
      ["--import", provider.href, path.join(config, "statusline.ts")],
      {
        env: {
          HOME: home,
          USERPROFILE: home,
          TMPDIR: home,
          PATH: home,
          MINIMAX_API_KEY: scenario.identity ?? "fixture-account",
          FIXTURE_LOG: log,
          FIXTURE_AGE: String(scenario.age ?? 0),
          FIXTURE_DELAY: String(scenario.delay ?? 0),
          FIXTURE_QUOTA: JSON.stringify({
            current_interval_total_count: 100,
            current_interval_usage_count: 100 - scenario.used
          }),
          FIXTURE_SCRATCH_FAILURE: scenario.scratchFailure === true ? "1" : "0"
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
      const params = {
        uri,
        _meta: {
          [stateKey]: {
            thread: { model: { display_name: "Fixture Model" } }
          }
        }
      };
      const text = footerText(await request(2, "resources/read", params));
      const elapsed = performance.now() - start;
      if (repeat) {
        await until(() => events().some((event) => event.startsWith("exit ")));
        assert.equal(
          footerText(await request(3, "resources/read", params)),
          text
        );
      }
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
  const scratch = () =>
    readdirSync(home).filter((name) =>
      name.startsWith("codex-usage-recovery-")
    );
  return { read, fetches, database, cleanup, scratch, home, events };
};

const until = async (check: () => boolean, remaining = 100) => {
  if (!check()) {
    assert.ok(remaining > 0, "refresh did not finish");
    await delay(50);
    await until(check, remaining - 1);
  }
};

const withRollbackLock = async (
  database: string,
  mode:
    | "spill"
    | "empty"
    | "journal-to-eof"
    | "corrupt"
    | "truncated"
    | "wal"
    | "wal-empty"
    | "wal-partial"
    | "wal-corrupt",
  verification: () => Promise<void>
) => {
  const holder = spawn(
    process.execPath,
    [fileURLToPath(locker), database, mode],
    {
      stdio: ["pipe", "pipe", "inherit"]
    }
  );
  const closed: Promise<unknown[]> = once(holder, "close");
  const output = createInterface({ input: holder.stdout });
  const timeout = setTimeout(() => {
    holder.kill();
  }, 15_000);
  try {
    const locked: unknown[] = await once(output, "line", {
      signal: AbortSignal.timeout(3000)
    });
    assert.deepEqual(locked, ["locked"]);
    await verification();
  } finally {
    holder.stdin.end();
    output.close();
    const [code] = await closed;
    clearTimeout(timeout);
    assert.equal(code, 0);
  }
};

const sqliteBusy = (database: string) => {
  using reader = new DatabaseSync(database, { readOnly: true, timeout: 0 });
  assert.throws(() => reader.prepare("SELECT 1 FROM usage").get(), {
    errcode: 5
  });
};

const assertAllJournalPagesDiffer = (database: Buffer, journal: Buffer) => {
  const sector = journal.readUInt32BE(20);
  const size = journal.readUInt32BE(24);
  const stride = size + 8;
  let start = 0;
  let total = 0;
  while (start + sector <= journal.length) {
    const count = journal.readUInt32BE(start + 8);
    for (let index = 0; index < count; index += 1) {
      const record = start + sector + index * stride;
      const number = journal.readUInt32BE(record);
      assert.notEqual(number, 1);
      const before = journal.subarray(record + 4, record + 4 + size);
      const current = database.subarray((number - 1) * size, number * size);
      assert.ok(!before.equals(current));
      total += 1;
    }
    if (count === 0) {
      assert.equal(start + sector, journal.length);
      break;
    }
    start = Math.ceil((start + sector + count * stride) / sector) * sector;
  }
  assert.ok(total > 1);
};

const copyLegacyDatabase = (database: string, destination: string) => {
  mkdirSync(path.dirname(destination), { recursive: true });
  using source = new DatabaseSync(database);
  const checkpoint = source.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  assert.equal(checkpoint?.busy, 0);
  cpSync(database, destination);
};

const hasUsage = (database: string, used: number) => {
  let saved = false;
  try {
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
  } catch (error) {
    if (
      !isRecord(error) ||
      typeof error.errcode !== "number" ||
      ![5, 6].includes(error.errcode % 256)
    ) {
      throw error;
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

for (const account of ["custom", "default"]) {
  void test(`Codex usage reads the ${account} home account`, async (t) => {
    const home = mkdtempSync(path.join(tmpdir(), "codex-usage-auth-"));
    t.after(() => {
      rmSync(home, { force: true, recursive: true });
    });
    const codexHome = path.join(home, "custom-codex");
    for (const [name, directory] of Object.entries({
      custom: codexHome,
      default: path.join(home, ".codex")
    })) {
      mkdirSync(directory);
      writeFileSync(
        path.join(directory, "auth.json"),
        JSON.stringify({
          tokens: { access_token: `fixture-token-${name}`, account_id: name }
        })
      );
    }
    t.mock.property(
      process,
      "env",
      account === "custom" ? { CODEX_HOME: codexHome } : {}
    );

    const snapshot = await fetchUsage(
      { cache: false, home },
      {
        requestJson: async (url, headers) => {
          assert.equal(url, "https://chatgpt.com/backend-api/wham/usage");
          assert.ok(
            headers.Authorization === `Bearer fixture-token-${account}`,
            "usage request uses the selected account's token"
          );
          assert.ok(
            headers["ChatGPT-Account-ID"] === account,
            "usage request uses the selected account ID"
          );
          const response = new Response(`{
            "plan_type": "plus",
            "rate_limit": {
              "primary_window": { "used_percent": 25 },
              "secondary_window": { "used_percent": 130, "reset_after_seconds": 121 }
            },
            "additional_rate_limits": [{
              "limit_name": "Invalid",
              "rate_limit": {
                "primary_window": { "used_percent": -1 },
                "secondary_window": { "used_percent": 1e309 }
              }
            }]
          }`);
          const payload: unknown = await response.json();
          assert.ok(isRecord(payload));
          return { payload, status: response.status };
        },
        withUsageCache: withCodexUsageCache
      }
    );
    assert.equal(snapshot?.groups[0]?.label, "ChatGPT (Plus)");
    assert.equal(snapshot?.groups.length, 1);
    assert.partialDeepStrictEqual(
      snapshot?.groups[0]?.metrics.find(({ label }) => label === "7d"),
      { percentage: 25, type: "percentage" }
    );
    assert.partialDeepStrictEqual(
      snapshot?.groups[0]?.metrics.find(({ label }) => label === "5h"),
      { percentage: 130, resetsInMs: 121_000, type: "percentage" }
    );
  });
}

for (const { name, quota, shown, omitted } of [
  {
    name: "shows the weekly window when the 5-hour remaining count is missing",
    quota: {
      current_interval_total_count: 100,
      current_weekly_total_count: 200,
      current_weekly_usage_count: 150
    },
    shown: /7d 50\/200/u,
    omitted: /5h|100\/100/u
  },
  {
    name: "shows reported 5-hour usage when weekly counts are missing",
    quota: {
      current_interval_total_count: 100,
      current_interval_usage_count: 80
    },
    shown: /5h 20\/100/u,
    omitted: /7d|0\/0/u
  },
  {
    name: "omits a weekly window with a negative remaining count",
    quota: {
      current_interval_total_count: 100,
      current_interval_usage_count: 80,
      current_weekly_total_count: 200,
      current_weekly_usage_count: -1
    },
    shown: /5h 20\/100/u,
    omitted: /7d/u
  }
]) {
  void test(`MiniMax quota ${name}`, async () => {
    const snapshot = await fetchMiniMaxUsage(
      { cache: false, credential: "fixture-account" },
      {
        requestJson: async () => {
          const response = Response.json({
            base_resp: { status_code: 0 },
            model_remains: [{ model_name: "MiniMax-M*", ...quota }]
          });
          const payload: unknown = await response.json();
          assert.ok(isRecord(payload));
          return { payload, status: response.status };
        },
        withUsageCache: withCodexUsageCache
      }
    );
    const rows = [renderProvider(0, null, snapshot, "MiniMax", null)];
    const text = renderText(renderFooter({}, "", rows, Date.now()).children);
    assert.match(text, shown);
    assert.doesNotMatch(text, omitted);
  });
}

void test("provider reset countdown decreases on successive footer reads", async (t) => {
  const now = Date.UTC(2026, 0, 1);
  t.mock.timers.enable({ apis: ["Date"], now });
  const fiveHour = {
    type: "percentage",
    label: "5h",
    percentage: 130,
    resetsInMs: 121_000
  };
  const sevenDay = { type: "percentage", label: "7d", percentage: 25 };
  const miniMax = { type: "usage", label: "5h", used: 20, total: 100 };
  const providers = [
    renderProvider(
      0,
      null,
      { groups: [{ metrics: [miniMax] }] },
      "MiniMax",
      null
    ),
    renderProvider(
      1,
      null,
      {
        groups: [
          {
            deduplicateWithNativeQuota: true,
            metrics: [fiveHour, sevenDay]
          }
        ]
      },
      "ChatGPT",
      null
    )
  ];
  const state = {
    account: {
      rate_limits: [
        {
          limit_id: "codex",
          limit_name: "Native",
          primary_limit: {
            used_percent: 130,
            window_minutes: 300,
            resets_at: now / 1000 + 121
          },
          secondary_limit: { used_percent: 50, window_minutes: 10_080 }
        }
      ]
    }
  };
  const text = renderText(renderFooter(state, "", providers, now).children);
  t.mock.timers.setTime(now + 2000);
  const nextText = renderText(
    renderFooter(state, "", providers, Date.now()).children
  );
  await t.test("usage and native quota deduplication stay the same", () => {
    for (const footer of [text, nextText]) {
      assert.match(footer, /MiniMax\s+5h 20\/100/u);
      assert.match(footer, /ChatGPT\s+5h 0% left ↻[12]m · 7d 75% left/u);
      assert.match(footer, /Native\s+7d 50% left/u);
      assert.doesNotMatch(footer, /Native\s+5h/u);
    }
  });
  assert.match(text, /ChatGPT\s+5h 0% left ↻2m/u);
  assert.match(nextText, /ChatGPT\s+5h 0% left ↻1m/u);
});

void test("slow fetch with an empty cache returns the basic footer and saves later", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  const result = await run.read({ delay: 1550, used: 20 });
  t.diagnostic(`Cold response: ${result.elapsed.toFixed(1)} ms`);
  assert.ok(result.elapsed < 1000, `${result.elapsed} ms`);
  assert.doesNotMatch(result.text, /MiniMax|cached/u);
  await until(() => hasUsage(run.database, 20));
  const workers = run
    .events()
    .filter((event) => event.startsWith("worker ")).length;
  const fresh = await run.read({ used: 21 }, true);
  assert.equal(
    run.events().filter((event) => event.startsWith("worker ")).length,
    workers + 1
  );
  assert.match(fresh.text, /20\/100/u);
  assert.doesNotMatch(fresh.text, /cached| UTC/u);
  assert.equal(run.fetches(), 1);
});

void describe("cached usage under SQLite locks", { concurrency: 2 }, () => {
  void test("a fresh MCP server displays an aged snapshot under an exclusive SQLite lock and keeps refreshing", async (t) => {
    const run = fixture();
    t.after(run.cleanup);
    await run.read({ age: 31 * 60_000, used: 20 });
    await until(() => hasUsage(run.database, 20));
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

  void test("a restarted MCP server renders saved usage during a rollback-journal exclusive lock and refreshes after release", async (t) => {
    const run = fixture();
    t.after(run.cleanup);
    await run.read({ age: 31 * 60_000, used: 20 });
    await until(() => hasUsage(run.database, 20));
    const stamp = dateLabel(run.database);
    await withRollbackLock(run.database, "empty", async () => {
      sqliteBusy(run.database);
      assert.ok(!existsSync(`${run.database}-journal`));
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
    });
    await until(() => hasUsage(run.database, 60));
    const refreshed = await run.read({ used: 61 });
    assert.match(refreshed.text, /60\/100/u);
    assert.doesNotMatch(refreshed.text, /cached| UTC/u);
  });
});

const usageSnapshot = (percentage: number): Snapshot => ({
  groups: [{ metrics: [{ label: "5h", percentage, type: "percentage" }] }]
});

void test("an abandoned live lease recovers when it expires", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: Date.UTC(2026, 0, 1)
  });
  using db = new DatabaseSync(":memory:");
  const cache = createUsageCache(true, () => ({
    use: (_mode, operation) => operation(db),
    remember: t.mock.fn(),
    recover: () => null
  }));
  const cached: (Snapshot | null)[] = [];
  let fetches = 0;
  const read = async (percentage: number) =>
    await cache(
      "minimax",
      "fixture-account",
      {
        fetch: () => {
          fetches += 1;
          return new Response();
        },
        onCachedUsage: (_key, saved) => {
          cached.push(saved);
        }
      },
      async ({ fetch }) => {
        await fetch?.("https://fixture.invalid", {
          headers: {},
          method: "GET",
          signal: new AbortController().signal
        });
        return usageSnapshot(percentage);
      }
    );
  await read(20);
  t.mock.timers.tick(30_000);
  db.prepare("UPDATE usage SET lease_until = ?, lease_token = ?").run(
    Date.now() + 1800,
    "abandoned-fixture-lease"
  );
  const waiting = read(65);
  assert.deepEqual(cached.at(-1)?.groups, usageSnapshot(20).groups);
  t.mock.timers.tick(1799);
  await yieldToEventLoop();
  assert.equal(fetches, 1);
  t.mock.timers.tick(250);
  const refreshed = await waiting;
  assert.deepEqual(refreshed?.groups, usageSnapshot(65).groups);
  assert.equal(fetches, 2);
});

void test("a detached waiter does not duplicate a successful refresh by another worker", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  await run.read({ age: 31 * 60_000, used: 20 });
  await until(() => hasUsage(run.database, 20));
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

void test("a private journal copy recovers committed usage after rollback pages spill", async (t) => {
  const source = fixture();
  const run = fixture();
  t.after(source.cleanup);
  t.after(run.cleanup);
  await source.read({ age: 31 * 60_000, used: 20 });
  await until(() => hasUsage(source.database, 20));
  const stamp = dateLabel(source.database);
  copyLegacyDatabase(source.database, run.database);
  await withRollbackLock(run.database, "spill", async () => {
    const journal = `${run.database}-journal`;
    const mainBytes = readFileSync(run.database);
    const journalBytes = readFileSync(journal);
    assert.ok(mainBytes.includes(Buffer.from('"used":90')));
    assertAllJournalPagesDiffer(mainBytes, journalBytes);
    sqliteBusy(run.database);
    const mainOnly = path.join(run.home, "control.sqlite");
    cpSync(run.database, mainOnly);
    {
      using directCopy = new DatabaseSync(mainOnly, { readOnly: true });
      const row = directCopy.prepare("SELECT snapshot FROM usage").get();
      assert.match(String(row?.snapshot), /"used":90/u);
    }
    const recovered = await run.read({ used: 60 });
    t.diagnostic(
      `Spilled rollback journal recovery: ${recovered.elapsed.toFixed(1)} ms`
    );
    assert.ok(recovered.elapsed < 1000, `${recovered.elapsed} ms`);
    assert.match(recovered.text, /20\/100/u);
    assert.doesNotMatch(recovered.text, /90\/100/u);
    assert.ok(recovered.text.includes(`cached ${stamp}`), recovered.text);
    assert.deepEqual(run.scratch(), []);
    const failed = await run.read({ used: 60, scratchFailure: true });
    assert.doesNotMatch(failed.text, /MiniMax|cached/u);
    assert.ok(run.events().includes("scratch-write-failure"));
    assert.deepEqual(run.scratch(), []);
    assert.ok(mainBytes.equals(readFileSync(run.database)));
    assert.ok(journalBytes.equals(readFileSync(journal)));
    sqliteBusy(run.database);
    assert.equal(run.fetches(), 0);
  });
  await until(() => hasUsage(run.database, 60));
  const refreshed = await run.read({ used: 61 });
  assert.match(refreshed.text, /60\/100/u);
  assert.doesNotMatch(refreshed.text, /90\/100|cached| UTC/u);
  using db = new DatabaseSync(run.database);
  assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
});

void test("a clean locked legacy database with no journal or WAL shows committed usage", async (t) => {
  const source = fixture();
  const run = fixture();
  t.after(source.cleanup);
  t.after(run.cleanup);
  await source.read({ age: 31 * 60_000, used: 20 });
  await until(() => hasUsage(source.database, 20));
  const stamp = dateLabel(source.database);
  copyLegacyDatabase(source.database, run.database);
  await withRollbackLock(run.database, "empty", async () => {
    const mainBytes = readFileSync(run.database);
    assert.ok(!existsSync(`${run.database}-journal`));
    assert.ok(!existsSync(`${run.database}-wal`));
    sqliteBusy(run.database);
    assert.equal(hasUsage(run.database, 20), false);
    const response = await run.read({ used: 60 });
    t.diagnostic(`Clean rollback lock: ${response.elapsed.toFixed(1)} ms`);
    assert.ok(response.elapsed < 1000, `${response.elapsed} ms`);
    assert.match(response.text, /20\/100/u);
    assert.ok(response.text.includes(`cached ${stamp}`), response.text);
    assert.deepEqual(run.scratch(), []);
    assert.ok(mainBytes.equals(readFileSync(run.database)));
    assert.ok(!existsSync(`${run.database}-journal`));
    assert.ok(!existsSync(`${run.database}-wal`));
    sqliteBusy(run.database);
    assert.equal(run.fetches(), 0);
  });
  await until(() => hasUsage(run.database, 60));
});

void test("a rollback journal with its record count through EOF recovers committed usage", async (t) => {
  const source = fixture();
  const run = fixture();
  t.after(source.cleanup);
  t.after(run.cleanup);
  await source.read({ age: 31 * 60_000, used: 20 });
  await until(() => hasUsage(source.database, 20));
  copyLegacyDatabase(source.database, run.database);
  await withRollbackLock(run.database, "journal-to-eof", async () => {
    const journal = `${run.database}-journal`;
    const before = readFileSync(run.database);
    const companion = readFileSync(journal);
    assert.ok(before.includes(Buffer.from('"used":90')));
    assert.equal(companion.readUInt32BE(8), 0xff_ff_ff_ff);
    const records = companion.length - companion.readUInt32BE(20);
    const recordSize = companion.readUInt32BE(24) + 8;
    assert.ok(records > recordSize && records % recordSize === 0);
    sqliteBusy(run.database);
    const control = path.join(run.home, "sqlite-journal-control.sqlite");
    cpSync(run.database, control);
    cpSync(journal, `${control}-journal`);
    {
      using db = new DatabaseSync(control);
      const row = db.prepare("SELECT snapshot FROM usage").get();
      assert.match(String(row?.snapshot), /"used":20/u);
      assert.equal(
        db.prepare("PRAGMA quick_check(1)").get()?.quick_check,
        "ok"
      );
    }
    const response = await run.read({ used: 60 });
    t.diagnostic(`Rollback through EOF: ${response.elapsed.toFixed(1)} ms`);
    assert.ok(response.elapsed < 1000, `${response.elapsed} ms`);
    assert.match(response.text, /20\/100/u);
    assert.doesNotMatch(response.text, /90\/100/u);
    assert.deepEqual(run.scratch(), []);
    assert.ok(before.equals(readFileSync(run.database)));
    assert.ok(companion.equals(readFileSync(journal)));
    sqliteBusy(run.database);
  });
  await until(() => hasUsage(run.database, 60));
});

for (const mode of ["corrupt", "truncated"] as const) {
  void test(`a ${mode} rollback journal cannot expose spilled usage`, async (t) => {
    const source = fixture();
    const run = fixture();
    t.after(source.cleanup);
    t.after(run.cleanup);
    await source.read({ age: 31 * 60_000, used: 20 });
    await until(() => hasUsage(source.database, 20));
    copyLegacyDatabase(source.database, run.database);
    await withRollbackLock(run.database, mode, async () => {
      const journal = `${run.database}-journal`;
      const before = readFileSync(run.database);
      const companion = readFileSync(journal);
      assert.ok(before.includes(Buffer.from('"used":90')));
      if (mode === "truncated") {
        const expected =
          companion.readUInt32BE(20) +
          companion.readUInt32BE(8) * (companion.readUInt32BE(24) + 8);
        assert.equal(companion.length, expected - 1);
      }
      sqliteBusy(run.database);
      const response = await run.read({ used: 60 });
      assert.ok(response.elapsed < 1000, `${response.elapsed} ms`);
      assert.doesNotMatch(response.text, /MiniMax|cached/u);
      assert.deepEqual(run.scratch(), []);
      assert.ok(before.equals(readFileSync(run.database)));
      assert.ok(companion.equals(readFileSync(journal)));
      sqliteBusy(run.database);
    });
    await until(() => hasUsage(run.database, 60));
  });
}

for (const [missing, description] of [
  [
    false,
    "a checkpointed empty WAL under an exclusive lock shows committed usage"
  ],
  [true, "a missing WAL under an exclusive lock uses the basic footer"]
] as const) {
  void test(description, async (t) => {
    const source = fixture();
    const run = fixture();
    t.after(source.cleanup);
    t.after(run.cleanup);
    await source.read({ age: 31 * 60_000, used: 20 });
    await until(() => hasUsage(source.database, 20));
    copyLegacyDatabase(source.database, run.database);
    await withRollbackLock(run.database, "wal-empty", async () => {
      const wal = `${run.database}-wal`;
      const hiddenWal = `${wal}.fixture-hidden`;
      const before = readFileSync(run.database);
      const companion = statSync(wal, { bigint: true });
      assert.equal(companion.size, 0n);
      assert.equal(before[18], 2);
      assert.equal(before[19], 2);
      assert.ok(before.includes(Buffer.from('"used":20')));
      assert.ok(!before.includes(Buffer.from('"used":90')));
      assert.ok(!existsSync(`${run.database}-journal`));
      assert.ok(
        !existsSync(
          path.join(path.dirname(run.database), "usage-fallback.sqlite")
        )
      );
      if (missing) {
        renameSync(wal, hiddenWal);
      }
      try {
        sqliteBusy(run.database);
        assert.equal(existsSync(wal), !missing);
        const response = await run.read({ used: 60 });
        t.diagnostic(
          `Checkpointed WAL (${missing ? "missing" : "empty"}): ${response.elapsed.toFixed(1)} ms`
        );
        assert.ok(response.elapsed < 1000, `${response.elapsed} ms`);
        assert.doesNotMatch(response.text, /60\/100|90\/100/u);
        if (missing) {
          assert.doesNotMatch(response.text, /MiniMax|cached/u);
          assert.ok(!existsSync(wal));
        } else {
          assert.match(response.text, /20\/100/u);
          const after = statSync(wal, { bigint: true });
          assert.equal(after.dev, companion.dev);
          assert.equal(after.ino, companion.ino);
          assert.equal(after.size, 0n);
          assert.equal(after.mtimeNs, companion.mtimeNs);
          assert.equal(after.ctimeNs, companion.ctimeNs);
        }
        assert.deepEqual(run.scratch(), []);
        assert.ok(before.equals(readFileSync(run.database)));
        assert.equal(run.fetches(), 0);
        sqliteBusy(run.database);
      } finally {
        if (missing) {
          renameSync(hiddenWal, wal);
        }
      }
    });
    await until(() => hasUsage(run.database, 60));
  });
}

for (const [mode, description] of [
  [
    "wal",
    "a first read under a busy WAL lock serves the last commit and skips uncommitted frames"
  ],
  [
    "wal-partial",
    "a trailing partial WAL frame does not hide the last validated commit"
  ],
  [
    "wal-corrupt",
    "a complete corrupt WAL frame cannot expose uncommitted usage"
  ]
] as const) {
  void test(description, async (t) => {
    const source = fixture();
    const run = fixture();
    t.after(source.cleanup);
    t.after(run.cleanup);
    await source.read({ age: 31 * 60_000, used: 20 });
    await until(() => hasUsage(source.database, 20));
    copyLegacyDatabase(source.database, run.database);
    await withRollbackLock(run.database, mode, async () => {
      const wal = `${run.database}-wal`;
      const before = readFileSync(run.database);
      const companion = readFileSync(wal);
      const frameSize = companion.readUInt32BE(8) + 24;
      assert.equal(
        (companion.length - 32) % frameSize,
        mode === "wal-partial" ? 24 : 0
      );
      assert.ok(before.includes(Buffer.from('"used":20')));
      assert.ok(companion.includes(Buffer.from('"used":40')));
      assert.ok(companion.includes(Buffer.from('"used":90')));
      assert.ok(
        !existsSync(
          path.join(path.dirname(run.database), "usage-fallback.sqlite")
        )
      );
      sqliteBusy(run.database);
      const response = await run.read({ used: 60 });
      t.diagnostic(
        `Busy WAL recovery (${mode}): ${response.elapsed.toFixed(1)} ms`
      );
      assert.ok(response.elapsed < 1000, `${response.elapsed} ms`);
      if (mode === "wal-corrupt") {
        assert.doesNotMatch(response.text, /MiniMax|cached/u);
      } else {
        assert.match(response.text, /40\/100/u);
        assert.doesNotMatch(response.text, /20\/100|90\/100/u);
      }
      if (mode === "wal") {
        const other = await run.read({
          identity: "fixture-other-account",
          used: 61
        });
        assert.doesNotMatch(other.text, /MiniMax|cached/u);
      }
      assert.deepEqual(run.scratch(), []);
      assert.ok(before.equals(readFileSync(run.database)));
      assert.ok(companion.equals(readFileSync(wal)));
      sqliteBusy(run.database);
    });
    await until(() => hasUsage(run.database, 60));
  });
}

void test("a non-busy SQLite read error uses a saved row for the same credential", async (t) => {
  const run = fixture();
  t.after(run.cleanup);
  await run.read({ age: 31 * 60_000, used: 20 });
  await until(() => hasUsage(run.database, 20));
  // Corrupt only this disposable primary file after its saved row is available.
  writeFileSync(run.database, "invalid SQLite file");
  {
    using reader = new DatabaseSync(run.database, {
      readOnly: true,
      timeout: 0
    });
    assert.throws(() => reader.prepare("SELECT 1 FROM usage").get(), {
      errcode: 26
    });
  }
  const saved = await run.read({ used: 60 });
  assert.match(saved.text, /20\/100/u);
  const other = await run.read({ identity: "fixture-other-account", used: 60 });
  assert.doesNotMatch(other.text, /MiniMax|cached/u);
  assert.equal(run.fetches(), 1);
});
