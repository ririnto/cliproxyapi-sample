import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const base = {
  models: [
    { slug: "gpt-5.5", priority: 0 },
    { slug: "gpt-6.2-sol", priority: 1 },
    { slug: "gpt-6-luna", priority: 2 }
  ]
};
const baseCatalog = `${JSON.stringify(base, null, 2)}\n`;

const withCatalog = (run: (staging: string) => void) => {
  using staging = fs.mkdtempDisposableSync(
    path.join(root, ".model-catalog-test-")
  );
  fs.copyFileSync(
    path.join(root, ".codex", "generate-model-catalog.ts"),
    path.join(staging.path, "generate-model-catalog.ts")
  );
  run(staging.path);
};

const generate = (staging: string, overrides: string) => {
  fs.writeFileSync(
    path.join(staging, "model_catalog.override.yaml"),
    overrides
  );
  return spawnSync(process.execPath, ["generate-model-catalog.ts", "-"], {
    cwd: staging,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: staging },
    input: baseCatalog
  });
};

const readCatalog = (staging: string) =>
  fs.readFileSync(path.join(staging, "model_catalog.json"), "utf-8");

await test("omits the named base model and preserves all other entries", () => {
  withCatalog((staging) => {
    const result = generate(
      staging,
      "excluded-models: [gpt-5.5]\nmodels: []\n"
    );
    assert.equal(result.status, 0, result.stderr);
    const actual: unknown = JSON.parse(readCatalog(staging));
    assert.deepEqual(actual, { models: base.models.slice(1) });
  });
});

await test("preserves the base catalog bytes with an empty exclusion list", () => {
  withCatalog((staging) => {
    const result = generate(staging, "excluded-models: []\nmodels: []\n");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readCatalog(staging), baseCatalog);
  });
});

await test("changes the omitted model when only the exclusion list changes", () => {
  withCatalog((staging) => {
    const original = generate(
      staging,
      "excluded-models: [gpt-5.5]\nmodels: []\n"
    );
    assert.equal(original.status, 0, original.stderr);
    const before: unknown = JSON.parse(readCatalog(staging));
    assert.deepEqual(before, { models: base.models.slice(1) });

    const changed = generate(
      staging,
      "excluded-models: [gpt-6-luna]\nmodels: []\n"
    );
    assert.equal(changed.status, 0, changed.stderr);
    const after: unknown = JSON.parse(readCatalog(staging));
    assert.deepEqual(after, { models: base.models.slice(0, 2) });
  });
});

await test("omits a base model even when the overrides name it", () => {
  withCatalog((staging) => {
    const result = generate(
      staging,
      "excluded-models: [gpt-5.5]\nmodels:\n  - slug: gpt-5.5\n    visibility: list\n"
    );
    assert.equal(result.status, 0, result.stderr);
    const actual: unknown = JSON.parse(readCatalog(staging));
    assert.deepEqual(actual, { models: base.models.slice(1) });
  });
});

await test("rejects an exclusion absent from the base catalog", () => {
  withCatalog((staging) => {
    const result = generate(
      staging,
      "excluded-models: [unknown-model]\nmodels: []\n"
    );
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr
        .split("\n")
        .includes("Error: Unknown base model in excluded-models: unknown-model")
    );
    assert.equal(
      fs.existsSync(path.join(staging, "model_catalog.json")),
      false
    );
  });
});
