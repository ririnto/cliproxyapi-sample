import { readFile } from "node:fs/promises";
import { mock } from "node:test";

mock.method(
  globalThis,
  "fetch",
  async () =>
    new Response(
      await readFile(
        new URL("cliproxyapi-upstream.yaml", import.meta.url),
        "utf-8"
      )
    )
);
