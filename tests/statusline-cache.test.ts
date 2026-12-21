import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
