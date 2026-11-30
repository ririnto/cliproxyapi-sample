import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { applyFixes } from "markdownlint";
import type { Rule } from "markdownlint";
import { lint } from "markdownlint/sync";

import noBoxDrawing from "../rules/no-box-drawing.ts";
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
