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
  "gpt-6-sol",
  "gpt-6.1-sol",
  "gpt-6-astra"
];
const unlistedModels = [
  "gpt-5-astra",
  "gpt-6.2-astra",
  "gpt-6.3-astra",
  "gpt-6-luna",
  "gpt-6.1-terra",
  "gpt-6.2-sol"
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

await test("excludes the configured exact IDs and keeps unlisted IDs", () => {
  withCatalog((staging) => {
    const sourceSlugs = [
      ...codexExclusions,
      "gpt-daybreak-blue-latest",
      "gpt-daybreak-red-latest",
      ...unlistedModels
    ];
    const result = generate(
      staging,
      fs.readFileSync(
        path.join(root, ".codex", "model_catalog.override.yaml"),
        "utf-8"
      ),
      JSON.stringify({
        models: sourceSlugs.map((slug, priority) => ({ slug, priority }))
      })
    );
    assert.equal(result.status, 0, result.stderr);
    const models = parseDocument(readCatalog(staging)).get("models");
    assert.ok(isSeq(models));
    assert.deepEqual(
      models.items
        .map((model) => {
          assert.ok(isMap(model));
          const slug = model.get("slug");
          assert.ok(typeof slug === "string");
          return slug;
        })
        .filter((slug) => sourceSlugs.includes(slug)),
      unlistedModels
    );
  });
});

await test("generates exactly the configured proxy exclusions with a newer astra", () => {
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
    import assert from "node:assert/strict";
    globalThis.fetch = async (url) => {
      assert.equal(url, "https://raw.githubusercontent.com/router-for-me/CLIProxyAPI/refs/heads/main/config.example.yaml");
      return new Response(${JSON.stringify(template)});
    };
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
        models: [...codexExclusions, ...unlistedModels].map((slug) => ({
          slug,
          visibility: "list",
          context_window: 100_000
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
