import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import type { TestContext } from "node:test";
import { it, suite } from "node:test";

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

const stage = (t: TestContext) => {
  const directory = fs.mkdtempDisposableSync(
    path.join(root, ".model-catalog-test-")
  );
  t.after(() => {
    directory.remove();
  });
  return directory.path;
};

const runGenerator = async (cwd: string, args: string[], input: string) => {
  const child = spawn(process.execPath, [...args, "-"], {
    cwd,
    stdio: ["pipe", "ignore", "pipe"],
    env: { ...process.env, TMPDIR: cwd }
  });
  child.stdin.end(input);
  const [, stderr] = await Promise.all([
    once(child, "close"),
    text(child.stderr)
  ]);
  return { code: child.exitCode, stderr };
};

const catalogFixture = (t: TestContext) => {
  const cwd = stage(t);
  fs.copyFileSync(
    path.join(root, ".codex", "generate-model-catalog.ts"),
    path.join(cwd, "generate-model-catalog.ts")
  );
  return {
    cwd,
    generate: async (overrides: string, catalog = baseCatalog) => {
      fs.writeFileSync(
        path.join(cwd, "model_catalog.override.yaml"),
        overrides
      );
      const { code, stderr } = await runGenerator(
        cwd,
        ["generate-model-catalog.ts"],
        catalog
      );
      assert.equal(code, 0, stderr);
      return fs.readFileSync(path.join(cwd, "model_catalog.json"), "utf-8");
    }
  };
};

await suite("model generators", { concurrency: 2 }, async () => {
  await it("keeps all base models with an empty exclusion list", async (t) => {
    const output = await catalogFixture(t).generate(
      "excluded-models: []\nmodels: []\n"
    );
    assert.deepEqual(JSON.parse(output), base);
  });

  await it("preserves the remaining entries when the exclusion changes", async (t) => {
    const { generate } = catalogFixture(t);
    const before = await generate("excluded-models: [gpt-5.5]\nmodels: []\n");
    assert.deepEqual(JSON.parse(before), { models: base.models.slice(1) });

    const after = await generate("excluded-models: [gpt-6-luna]\nmodels: []\n");
    assert.deepEqual(JSON.parse(after), { models: base.models.slice(0, 2) });
  });

  await it("applies model exclusions, visibility, context limits and input modalities", async (t) => {
    const sourceSlugs = [...codexExclusions, ...retainedModels];
    const output = await catalogFixture(t).generate(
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
    const models = parseDocument(output).get("models");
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

  await it("generates Codex OAuth exclusions and model context limits", async (t) => {
    const cwd = stage(t);
    fs.cpSync(path.join(root, "cliproxyapi"), path.join(cwd, "cliproxyapi"), {
      recursive: true
    });
    const { code, stderr } = await runGenerator(
      cwd,
      [
        "--import",
        new URL("fixtures/cliproxyapi-upstream.ts", import.meta.url).href,
        "cliproxyapi/generate-config.ts"
      ],
      JSON.stringify({
        models: [...codexExclusions, ...retainedModels].map((slug) => ({
          slug,
          visibility: slug === "gpt-daybreak-blue-latest" ? "hide" : "list",
          context_window: 272_000,
          max_context_window: 872_000
        }))
      })
    );
    assert.equal(code, 0, stderr);
    const sample = parseDocument(
      fs.readFileSync(path.join(cwd, "config.example.yaml"), "utf-8")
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

  await it("excludes a model even when an override makes it visible", async (t) => {
    const output = await catalogFixture(t).generate(
      "excluded-models: [gpt-5.5]\nmodels:\n  - slug: gpt-5.5\n    visibility: list\n"
    );
    assert.deepEqual(JSON.parse(output), { models: base.models.slice(1) });
  });

  await it("rejects an unknown exclusion without writing a catalog", async (t) => {
    const { cwd } = catalogFixture(t);
    fs.writeFileSync(
      path.join(cwd, "model_catalog.override.yaml"),
      "excluded-models: [unknown-model]\nmodels: []\n"
    );
    const { code, stderr } = await runGenerator(
      cwd,
      ["generate-model-catalog.ts"],
      baseCatalog
    );
    assert.equal(code, 1, stderr);
    assert.match(
      stderr,
      /^Error: Unknown base model in excluded-models: unknown-model$/mu
    );
    assert.equal(fs.existsSync(path.join(cwd, "model_catalog.json")), false);
  });
});
