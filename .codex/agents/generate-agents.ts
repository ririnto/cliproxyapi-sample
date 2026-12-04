import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

import matter from "@11ty/gray-matter";
import { stringify } from "smol-toml";

const adaptCodexText = (text: string) =>
  text.replaceAll(/(?<![\w/])\/poteto-mode(?![\w/])/gu, "$pstack:poteto-mode");
const outputs = await Promise.all(
  ["poteto-agent", "comment-sicko"].map(async (name) => {
    const url = `https://raw.githubusercontent.com/cursor/plugins/refs/heads/main/pstack/agents/${name}.md`;
    const response = await fetch(url, {
      headers: { accept: "text/plain" },
      signal: AbortSignal.timeout(20_000)
    });
    assert.ok(response.ok, `Could not fetch ${url}: HTTP ${response.status}`);
    const { data, content } = matter(await response.text());
    return {
      file: new URL(`${name}.toml`, import.meta.url),
      contents: stringify({
        name: String(data.name),
        description: adaptCodexText(String(data.description)),
        developer_instructions: adaptCodexText(content)
      })
    };
  })
);
await Promise.all(
  outputs.map(async ({ file, contents }) => {
    await writeFile(file, contents);
  })
);
