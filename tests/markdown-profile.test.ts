import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { applyFixes } from "markdownlint";
import type { Rule } from "markdownlint";
import { lint } from "markdownlint/sync";

import noBoxDrawing from "../rules/no-box-drawing.ts";
import noEmDash from "../rules/no-em-dash.ts";
import noRelativeSkillLinks from "../rules/no-relative-skill-links.ts";
import proseFormat from "../rules/prose-format.ts";
import tableSeparators from "../rules/table-separators.ts";

const check = (rule: Rule, markdown: string) =>
  lint({
    config: { default: false, [rule.names[0]]: true },
    customRules: [rule],
    strings: { markdown }
  }).markdown ?? [];

await test("reports the first box character and preserves an ASCII tree", () => {
  const markdown =
    "```text\n+-- root\n|   child\n\u{1F600} \u2500\u257F\n```\n";
  const errors = check(noBoxDrawing, markdown);
  assert.deepEqual(
    errors.map(({ errorRange, fixInfo, lineNumber }) => [
      lineNumber,
      errorRange,
      fixInfo
    ]),
    [[4, [4, 1], null]]
  );
  assert.equal(applyFixes(markdown, errors), markdown);
});

await test("reports prose joins and preserves protected Markdown", () => {
  const valid = readFileSync(
    new URL("fixtures/prose-format/valid.md.txt", import.meta.url),
    "utf-8"
  );
  const invalid = readFileSync(
    new URL("fixtures/prose-format/invalid.md.txt", import.meta.url),
    "utf-8"
  );
  assert.deepEqual(check(proseFormat, valid), []);
  const errors = check(proseFormat, invalid);
  assert.deepEqual(
    errors.map(({ errorDetail, lineNumber }) => [lineNumber, errorDetail]),
    [1, 3, 5, 7, 9, 12, 14, 16].map((line) => [
      line,
      line === 7 || line === 16
        ? "Do not join prose with semicolons."
        : "Put each sentence on its own source line."
    ])
  );
  assert.equal(applyFixes(invalid, errors), invalid);
});

await test("reports relative skill destinations and accepts ordinary guide links", () => {
  assert.equal(
    check(noRelativeSkillLinks, "Use [skill](../other/%53KILL.md).\n").length,
    1
  );
  assert.deepEqual(
    check(noRelativeSkillLinks, "Use [guide](../other/guide.md).\n"),
    []
  );
});

await test("fixes table delimiter widths while preserving alignment", () => {
  const markdown =
    "| A | B | C | D |\n| -- | ----- | :-: | ---: |\n| 1 | 2 | 3 | 4 |\n";
  const errors = check(tableSeparators, markdown);
  assert.equal(errors.length, 3);
  const fixed = applyFixes(markdown, errors);
  assert.equal(
    fixed,
    "| A | B | C | D |\n| --- | --- | :---: | ---: |\n| 1 | 2 | 3 | 4 |\n"
  );
  assert.deepEqual(check(tableSeparators, fixed), []);
});

// Adapted from the Harness pnpm profile to use the Node.js test runner.
for (const [markdown, locations] of [
  ["Read the guide \u2014 then run the check.\n", [[1, 16]]],
  ["Read the guide, then run the check.\n", []],
  ["# A heading \u2014 an example\n", []],
  ['> A quoted \u2014 phrase.\n\n"An exact \u2014 quotation."\n', []],
  ["Use `input \u2014 output` here.\n", []],
  ["Use <code>input \u2014 output</code> here.\n", [[1, 17]]],
  ["```text\nInput \u2014 output\n```\n", []],
  ["Use [the guide](https://example.org/a\u2014b).\n", []],
  [
    "\u2014 outside quotes.\n\n> [!NOTE]\n> Alert \u2014 text.\n",
    [
      [1, 1],
      [4, 9]
    ]
  ]
] as const) {
  void test(`checks em-dash locations in ${JSON.stringify(markdown)}`, () => {
    const errors = check(noEmDash, markdown);
    assert.deepEqual(
      errors.map(({ errorRange, lineNumber }) => [lineNumber, errorRange?.[0]]),
      locations
    );
    assert.equal(applyFixes(markdown, errors), markdown);
  });
}
