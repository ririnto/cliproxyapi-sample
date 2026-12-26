import { readFile } from "node:fs/promises";
import { mock } from "node:test";

mock.method(
  globalThis,
  "fetch",
  async (url: string) =>
    new Response(
      url.includes("router-for-me/models/")
        ? JSON.stringify({
            "codex-pro": [
              {
                id: "gpt-6.1-terra",
                thinking: { levels: ["low", "medium", "high"] }
              }
            ]
          })
        : await readFile(
            new URL("cliproxyapi-upstream.yaml", import.meta.url),
            "utf-8"
          )
    )
);
