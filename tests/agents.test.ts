import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse } from "smol-toml";

import { renderAgents, writeAgents } from "../.codex/agents/generate-agents.ts";

const valid =
  "---\r\ndescription: Run /poteto-mode\r\n---\r\n\r\nFind ~/.cursor/plugins/ and .cursor-plugin/plugin.json.\r\n";

const cases: Promise<void>[] = [
  test("renders Codex commands and plugin paths using the requested agent name", async () => {
    const [agent] = await renderAgents({ example: valid });
    assert.equal(agent.filename, "example.toml");
    assert.deepEqual(
      { ...parse(agent.contents) },
      {
        name: "example",
        description: "Run $pstack:poteto-mode",
        developer_instructions: "Find ~/.codex/plugins/ and plugin.json.\n"
      }
    );
  })
];

for (const field of [
  "",
  'description: "   "',
  "description: null",
  "description: 42",
  "description: false",
  "description: [item]",
  "description: {name: value}"
]) {
  cases.push(
    test(`preserves both agents for ${field || "a missing description"}`, async () => {
      using directory = mkdtempDisposableSync(path.join(tmpdir(), "agents-"));
      const files = ["first.toml", "second.toml"];
      for (const file of files) {
        writeFileSync(path.join(directory.path, file), file);
      }
      await assert.rejects(
        writeAgents(
          {
            first: valid,
            second: Promise.resolve(`---\nname: second\n${field}\n---\nBody`)
          },
          directory.path
        ),
        /Invalid description/u
      );
      for (const file of files) {
        assert.equal(
          readFileSync(path.join(directory.path, file), "utf-8"),
          file
        );
      }
    })
  );
}

await Promise.all(cases);
