import { writeFile } from "node:fs/promises";
import path from "node:path";

import matter from "@11ty/gray-matter";
import { stringify } from "smol-toml";

const adaptCodexText = (text: string) =>
  text
    .replaceAll(/(?<![\w/])\/poteto-mode(?![\w/])/gu, "$pstack:poteto-mode")
    .replaceAll("~/.cursor/plugins/", "~/.codex/plugins/")
    .replaceAll(".cursor-plugin/plugin.json", "plugin.json");

type SourceTexts = Readonly<Record<string, string | Promise<string>>>;

export const renderAgents = async (sourceTexts: SourceTexts) =>
  await Promise.all(
    Object.entries(sourceTexts).map(async ([name, text]) => {
      const { data, content } = matter(await text);
      const description: unknown = data.description;
      if (typeof description !== "string" || description.trim() === "") {
        throw new Error(`Invalid description in ${name}.md.`);
      }
      return {
        filename: `${name}.toml`,
        contents: stringify({
          name,
          description: adaptCodexText(description),
          developer_instructions: adaptCodexText(
            content.replaceAll("\r\n", "\n").replace(/^(?:[ \t]*\n)+/u, "")
          )
        })
      };
    })
  );

export const writeAgents = async (
  sourceTexts: SourceTexts,
  directory: string
) => {
  const outputs = await renderAgents(sourceTexts);
  await Promise.all(
    outputs.map(async ({ filename, contents }) => {
      await writeFile(path.join(directory, filename), contents);
    })
  );
};

const fetchAgent = async (name: string) => {
  const url = `https://raw.githubusercontent.com/cursor/plugins/refs/heads/main/pstack/agents/${name}.md`;
  const response = await fetch(url, {
    headers: { accept: "text/plain" },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) {
    throw new Error(`Could not fetch ${url}: HTTP ${response.status}`);
  }
  return await response.text();
};

if (import.meta.main) {
  await writeAgents(
    {
      "poteto-agent": fetchAgent("poteto-agent"),
      "comment-sicko": fetchAgent("comment-sicko")
    },
    import.meta.dirname
  );
}
