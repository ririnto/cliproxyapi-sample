import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

import matter from "@11ty/gray-matter";
import { stringify } from "smol-toml";

import settings from "./generation.json" with { type: "json" };

const adaptCodexText = (text: string) => {
  let adapted = text.replaceAll(
    /(?<![\w/])\/poteto-mode(?![\w/])/gu,
    "$pstack:poteto-mode"
  );
  for (const [from, to] of Object.entries<string>(
    settings.agents.replacements
  )) {
    adapted = adapted.replaceAll(from, () => to);
  }
  return adapted;
};

await Promise.all(
  Array.from(
    await Promise.all(
      ["poteto-agent", "comment-sicko"].map(async (name) => {
        const url = `https://raw.githubusercontent.com/cursor/plugins/refs/heads/main/pstack/agents/${name}.md`;
        const response = await fetch(url, {
          headers: { accept: "text/plain" },
          signal: AbortSignal.timeout(20_000)
        });
        assert.ok(
          response.ok,
          `Could not fetch ${url}: HTTP ${response.status}`
        );
        const { data, content } = matter(await response.text());
        return {
          path: `.codex/agents/${name}.toml`,
          contents: stringify({
            name: settings.agents.nameFromFrontMatter
              ? String(data.name)
              : name,
            description: adaptCodexText(String(data.description)),
            developer_instructions: adaptCodexText(
              settings.agents.normalizeBody
                ? content
                    .replaceAll("\r\n", "\n")
                    .replace(/^(?:[ \t]*\n)+/u, "")
                : content
            )
          })
        };
      })
    ),
    async (output) => {
      await writeFile(output.path, output.contents);
    }
  )
);
