import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  withCodexUsageCache,
  withUsageCache
} from "../.claude/statusline/usage-cache.ts";

const cases: Promise<void>[] = [];
for (const [client, cache] of Object.entries({
  Claude: withUsageCache,
  Codex: withCodexUsageCache
})) {
  cases.push(
    test(`${client} returns to the normal TTL after a successful retry`, async (t) => {
      using directory = mkdtempDisposableSync(path.join(tmpdir(), "usage-"));
      const fetch = t.mock.fn(
        (status: number, headers: Record<string, string>) =>
          new Response(null, { status, headers })
      );
      const read = async (
        seconds: number,
        status: number,
        headers: Record<string, string> = {}
      ) =>
        await cache(
          "fixture",
          "sample",
          {
            cacheDir: directory.path,
            now: seconds * 1000,
            fetch: () => fetch(status, headers)
          },
          async (options) => {
            await options.fetch?.("https://fixture.invalid", {
              headers: {},
              method: "GET",
              signal: new AbortController().signal
            });
            return { groups: [] };
          }
        );
      await read(0, 503);
      await read(36, 503);
      await read(72, 503);
      await read(102, 200);
      assert.equal(fetch.mock.callCount(), 3);
      await read(144, 200);
      await read(173, 200);
      assert.equal(fetch.mock.callCount(), 4);
      await read(174, 200, { "Retry-After": "45" });
      assert.equal(fetch.mock.callCount(), 5);
      await read(204, 200);
      assert.equal(fetch.mock.callCount(), 5);
      await read(219, 200);
      assert.equal(fetch.mock.callCount(), 6);
    })
  );
}

await Promise.all(cases);

await test("Claude and Codex share the new cache without changing the legacy file", async (t) => {
  using home = mkdtempDisposableSync(path.join(tmpdir(), "statusline-home-"));
  const cacheDir = path.join(home.path, ".cache", "statusline");
  mkdirSync(cacheDir, { recursive: true });
  const legacy = path.join(cacheDir, "usage.sqlite");
  {
    using db = new DatabaseSync(legacy);
    db.exec(`
      CREATE TABLE usage (
        cache_key TEXT PRIMARY KEY,
        fetched_at REAL,
        next_attempt_at REAL NOT NULL,
        snapshot TEXT,
        lease_token TEXT,
        lease_until INTEGER NOT NULL
      ) STRICT
    `);
  }
  const legacyBytes = readFileSync(legacy);
  const fetch = t.mock.fn(() => new Response(null));
  const read = async (cache: typeof withUsageCache) =>
    await cache(
      "fixture",
      "shared",
      { home: home.path, now: 1000, fetch },
      async (options) => {
        await options.fetch?.("https://fixture.invalid", {
          headers: {},
          method: "GET",
          signal: new AbortController().signal
        });
        return { groups: [] };
      }
    );

  const first = await read(withUsageCache);
  assert.deepEqual(first, { fetchedAt: 1000, groups: [] });
  assert.deepEqual(await read(withCodexUsageCache), first);
  assert.equal(fetch.mock.callCount(), 1);
  assert.ok(existsSync(path.join(cacheDir, "usage-v2.sqlite")));
  assert.deepEqual(readFileSync(legacy), legacyBytes);
});
