import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { isMap, isSeq, parseDocument } from "yaml";

for (const { alias, routeCount, warnings } of [
  { alias: "mistral-large-4-0", routeCount: 2, warnings: [] },
  {
    alias: "glm-5.4",
    routeCount: 3,
    warnings: [
      "Conflicting context windows for glm-5.4: 291999, 292000 (using 291999)",
      "Conflicting context windows for glm-5.4: 291999, 292000 (using 291999)"
    ]
  }
]) {
  void test(`the documented route command updates context windows for ${alias}`, (t) => {
    const root = path.resolve(import.meta.dirname, "..");
    const readme = readFileSync(path.join(root, "README.md"), "utf-8");
    const command =
      /^\| 프록시 라우트와 모델 \| [^|]+ \| `pnpm (?<script>[\w:-]+)` \|$/mu.exec(
        readme
      )?.groups?.script;
    assert.ok(
      command !== undefined,
      "Expected a pnpm command for the route manifest in README"
    );

    using directory = mkdtempDisposableSync(path.join(tmpdir(), "model-test-"));
    const cwd = directory.path;
    mkdirSync(path.join(cwd, ".codex/agents"), { recursive: true });
    for (const file of [
      ".codex/model_catalog.json",
      ".codex/model_catalog.override.yaml",
      "cliproxyapi",
      "oxfmt.config.ts",
      "oxlint.config.ts",
      "package.json",
      "scripts"
    ]) {
      cpSync(path.join(root, file), path.join(cwd, file), { recursive: true });
    }
    symlinkSync(
      path.join(root, "node_modules"),
      path.join(cwd, "node_modules")
    );

    const context = 291_999;
    const manifest = path.join(cwd, "cliproxyapi/models.yaml");
    const original = readFileSync(manifest, "utf-8");
    const updated = original.replace(
      `- alias: ${alias}\n`,
      `- alias: ${alias}\n          context_window: ${context}\n`
    );
    assert.notEqual(updated, original);
    writeFileSync(manifest, updated);

    const generated = spawnSync("pnpm", [command], {
      cwd,
      encoding: "utf-8",
      timeout: 60_000
    });
    assert.ifError(generated.error);
    assert.equal(generated.status, 0, generated.stdout + generated.stderr);
    const conflictWarnings = (generated.stdout + generated.stderr)
      .split("\n")
      .filter((line) => line.includes("Conflicting context windows"));
    assert.deepEqual(conflictWarnings, warnings);
    for (const warning of conflictWarnings) {
      t.diagnostic(warning);
    }

    const proxy = parseDocument(
      readFileSync(path.join(cwd, "config.example.yaml"), "utf-8")
    );
    assert.deepEqual(proxy.errors, []);
    const proxyWindows: unknown[] = [];
    for (const protocol of ["claude", "codex"]) {
      const routes = proxy.getIn(["api-keys", protocol], true);
      assert.ok(isSeq(routes));
      for (const route of routes.items) {
        assert.ok(isMap(route));
        const models = route.get("models", true);
        assert.ok(isSeq(models));
        for (const model of models.items) {
          if (isMap(model) && model.get("alias") === alias) {
            proxyWindows.push(model.get("max-context-length"));
          }
        }
      }
    }
    assert.deepEqual(
      proxyWindows,
      Array.from({ length: routeCount }, () => context)
    );

    const catalog = parseDocument(
      readFileSync(path.join(cwd, ".codex/model_catalog.json"), "utf-8")
    );
    assert.deepEqual(catalog.errors, []);
    const models = catalog.get("models", true);
    assert.ok(isSeq(models));
    const model = models.items.find(
      (entry) => isMap(entry) && entry.get("slug") === alias
    );
    assert.ok(isMap(model));
    const catalogWindow: unknown = model.get("context_window");
    t.diagnostic(
      `Proxy: ${JSON.stringify(proxyWindows)}, Codex: ${JSON.stringify(catalogWindow)}`
    );
    assert.equal(catalogWindow, context);
  });
}
