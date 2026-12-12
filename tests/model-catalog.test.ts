import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { isMap, isSeq, parseDocument } from "yaml";

const root = path.resolve(import.meta.dirname, "..");
const base = {
  models: [
    { slug: "gpt-5.5", priority: 0 },
    { slug: "gpt-6.2-sol", priority: 1 },
    { slug: "gpt-6-luna", priority: 2 }
  ]
};
const baseCatalog = `${JSON.stringify(base, null, 2)}\n`;
const codexExclusions = [
  "gpt-5.5",
  "gpt-5.6-luna",
  "gpt-5.6-terra",
  "gpt-5.6-sol",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6.2-astra",
  "gpt-daybreak-red-latest"
];
const retainedModels = [
  "gpt-5-astra",
  "gpt-6.3-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
  "gpt-daybreak-blue-latest"
];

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

const generate = (
  staging: string,
  overrides: string,
  catalog = baseCatalog
) => {
  fs.writeFileSync(
    path.join(staging, "model_catalog.override.yaml"),
    overrides
  );
  return spawnSync(process.execPath, ["generate-model-catalog.ts", "-"], {
    cwd: staging,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: staging },
    input: catalog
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

await test("keeps all base models with an empty exclusion list", () => {
  withCatalog((staging) => {
    const result = generate(staging, "excluded-models: []\nmodels: []\n");
    assert.equal(result.status, 0, result.stderr);
    const actual: unknown = JSON.parse(readCatalog(staging));
    assert.deepEqual(actual, base);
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

await test("applies model exclusions, visibility, context limits and input modalities", () => {
  withCatalog((staging) => {
    const sourceSlugs = [...codexExclusions, ...retainedModels];
    const result = generate(
      staging,
      fs.readFileSync(
        path.join(root, ".codex", "model_catalog.override.yaml"),
        "utf-8"
      ),
      JSON.stringify({
        models: sourceSlugs.map((slug, priority) => ({
          slug,
          priority,
          input_modalities: ["text", "image", "audio"],
          visibility: slug === "gpt-daybreak-blue-latest" ? "hide" : "list",
          context_window: 272_000
        }))
      })
    );
    assert.equal(result.status, 0, result.stderr);
    const models = parseDocument(readCatalog(staging)).get("models");
    assert.ok(isSeq(models));
    const bySlug = new Map(
      models.items.map((model) => {
        assert.ok(isMap(model));
        return [model.get("slug"), model];
      })
    );
    assert.deepEqual(
      sourceSlugs.filter((slug) => bySlug.has(slug)),
      retainedModels
    );
    for (const slug of [
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-daybreak-blue-latest"
    ]) {
      assert.equal(bySlug.get(slug)?.get("visibility"), "list");
    }
    for (const slug of ["glm-5.4", "glm-5.3-flash", "gpt-6.3-astra"]) {
      const inputs = bySlug.get(slug)?.get("input_modalities");
      assert.ok(isSeq(inputs));
      assert.deepEqual(
        inputs.toJSON(),
        slug === "gpt-6.3-astra"
          ? ["text", "image", "audio"]
          : ["text", "image"]
      );
    }
    assert.equal(bySlug.get("gpt-6.3-astra")?.get("context_window"), 272_000);
  });
});

await test("generates Codex OAuth exclusions and model context limits", () => {
  using staging = fs.mkdtempDisposableSync(
    path.join(root, ".model-catalog-test-")
  );
  fs.cpSync(
    path.join(root, "cliproxyapi"),
    path.join(staging.path, "cliproxyapi"),
    {
      recursive: true
    }
  );
  const template = fs.readFileSync(
    new URL("fixtures/cliproxyapi-upstream.yaml", import.meta.url),
    "utf-8"
  );
  const serveTemplate = `
    globalThis.fetch = async () => new Response(${JSON.stringify(template)});
  `;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(serveTemplate)}`,
      "cliproxyapi/generate-config.ts",
      "-"
    ],
    {
      cwd: staging.path,
      encoding: "utf-8",
      env: { ...process.env, TMPDIR: staging.path },
      input: JSON.stringify({
        models: [...codexExclusions, ...retainedModels].map((slug) => ({
          slug,
          visibility: slug === "gpt-daybreak-blue-latest" ? "hide" : "list",
          context_window: 272_000,
          max_context_window: 872_000
        }))
      })
    }
  );
  assert.equal(result.status, 0, result.stderr);
  const sample = parseDocument(
    fs.readFileSync(path.join(staging.path, "config.example.yaml"), "utf-8")
  );
  const exclusions = sample.getIn(["oauth", "excluded-models", "codex"]);
  assert.ok(isSeq(exclusions));
  assert.deepEqual(exclusions.toJSON(), codexExclusions);
  const settings = sample.getIn(["oauth", "settings", "codex"]);
  assert.ok(isSeq(settings));
  const windows = new Map(
    settings.items.map((row) => {
      assert.ok(isMap(row));
      return [row.get("name"), row.get("max-context-length")];
    })
  );
  assert.equal(windows.get("gpt-6.3-astra"), 272_000);
  assert.equal(windows.get("gpt-6-sol"), 272_000);
  assert.equal(windows.get("gpt-6-luna"), 272_000);
  assert.equal(windows.get("gpt-daybreak-blue-latest"), 272_000);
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
