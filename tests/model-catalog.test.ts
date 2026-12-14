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

const runNode = async (cwd: string, args: string[], input?: string) => {
  const child = spawn(process.execPath, args, {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, TMPDIR: cwd }
  });
  child.stdin.end(input);
  const [, stdout, stderr] = await Promise.all([
    once(child, "close"),
    text(child.stdout),
    text(child.stderr)
  ]);
  return { code: child.exitCode, stdout, stderr };
};

const proxyFixture = (t: TestContext) => {
  const cwd = stage(t);
  const directory = path.join(cwd, "cliproxyapi");
  fs.mkdirSync(directory);
  for (const file of [
    "config.overrides.yaml",
    "explain-route.ts",
    "generate-config.ts",
    "models.yaml"
  ]) {
    fs.copyFileSync(
      path.join(root, "cliproxyapi", file),
      path.join(directory, file)
    );
  }
  return cwd;
};

const generateProxy = async (cwd: string, check = false) =>
  await runNode(
    cwd,
    [
      "--import",
      new URL("fixtures/cliproxyapi-upstream.ts", import.meta.url).href,
      "cliproxyapi/generate-config.ts",
      "-",
      ...(check ? ["--check"] : [])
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

const checkRoute = async (
  cwd: string,
  alias: string,
  status: "resolved" | "ambiguous" | "disabled" | "unknown",
  routes: { provider: string; model: string; priority: number | null }[]
) => {
  const { code, stdout, stderr } = await runNode(cwd, [
    "cliproxyapi/explain-route.ts",
    alias
  ]);
  assert.equal(stderr, "");
  assert.equal(code, status === "resolved" ? 0 : 1, alias);
  assert.deepEqual(JSON.parse(stdout), { status, routes }, alias);
};

const catalogFixture = (t: TestContext) => {
  const cwd = stage(t);
  const script = "generate-model-catalog.ts";
  const policy = path.join(cwd, "model_catalog.override.json");
  const output = path.join(cwd, "model_catalog.json");
  fs.copyFileSync(path.join(root, ".codex", script), path.join(cwd, script));
  return {
    cwd,
    policy,
    output,
    run: async (args: string[], input?: string) =>
      await runNode(cwd, [script, ...args], input),
    generate: async (overrides: unknown, catalog = baseCatalog) => {
      fs.writeFileSync(policy, JSON.stringify(overrides));
      const { code, stderr } = await runNode(cwd, [script, "-"], catalog);
      assert.equal(code, 0, stderr);
      return fs.readFileSync(output, "utf-8");
    }
  };
};

const luna = {
  slug: "gpt-6-luna",
  priority: 7,
  default_reasoning_level: "medium",
  supported_reasoning_levels: [
    { effort: "medium", description: "Balanced", extra: true },
    "high",
    "max"
  ]
};

await suite("model generators", { concurrency: 2 }, async () => {
  await it("keeps all base models with an empty exclusion list", async (t) => {
    const output = await catalogFixture(t).generate({
      "excluded-models": [],
      models: []
    });
    assert.deepEqual(JSON.parse(output), base);
  });

  await it("applies exclusions before selecting the latest version and appends after the highest priority", async (t) => {
    const newer = { slug: "gpt-6.10-sol", priority: 9 };
    const older = {
      slug: "gpt-6.9-sol",
      priority: 2,
      visibility: "list",
      upgrade: { model: newer.slug }
    };
    const source = { revision: "fixture", models: [newer, older] };
    const { generate } = catalogFixture(t);
    const before = await generate({ models: [] }, JSON.stringify(source));
    assert.deepEqual(JSON.parse(before), {
      ...source,
      models: [newer, { ...older, visibility: "hide" }]
    });
    const after = await generate(
      {
        "excluded-models": [newer.slug],
        models: [
          { slug: newer.slug, visibility: "list" },
          { slug: "custom", display_name: "Custom" }
        ]
      },
      JSON.stringify(source)
    );
    assert.deepEqual(JSON.parse(after), {
      ...source,
      models: [
        older,
        {
          slug: "custom",
          display_name: "Custom",
          priority: 10,
          visibility: "list",
          upgrade: null
        }
      ]
    });
  });

  await it("preserves upstream descriptions and normalizes shorthand levels", async (t) => {
    const output = await catalogFixture(t).generate(
      { models: [] },
      JSON.stringify({ models: [luna] })
    );
    assert.deepEqual(JSON.parse(output), {
      models: [
        {
          ...luna,
          supported_reasoning_levels: [
            luna.supported_reasoning_levels[0],
            { effort: "high", description: "high" },
            { effort: "max", description: "max" }
          ]
        }
      ]
    });
  });

  await it("keeps text-only models free of inherited image and tool capabilities", async (t) => {
    const source = {
      slug: "base",
      priority: 3,
      input_modalities: ["text", "image", "audio"],
      supports_image_detail_original: true,
      experimental_supported_tools: ["sample"]
    };
    const local = {
      slug: "text-only",
      input_modalities: ["text"],
      supports_image_detail_original: false,
      experimental_supported_tools: []
    };
    const output = await catalogFixture(t).generate(
      { models: [local] },
      JSON.stringify({ models: [source] })
    );
    assert.deepEqual(JSON.parse(output), {
      models: [
        source,
        { ...local, priority: 4, visibility: "list", upgrade: null }
      ]
    });
  });

  await it("applies local transport defaults before per-model overrides", async (t) => {
    const output = await catalogFixture(t).generate({
      defaults: { prefer_websockets: false },
      models: [{ slug: "gpt-6-luna", prefer_websockets: true }]
    });
    assert.deepEqual(JSON.parse(output), {
      models: base.models.map((model) => ({
        ...model,
        prefer_websockets: model.slug === "gpt-6-luna"
      }))
    });
  });

  await it("checks file and stdin generation without overwriting a stale picker", async (t) => {
    const { cwd, generate, run, policy, output } = catalogFixture(t);
    const original = await generate({ models: [] });
    fs.writeFileSync(path.join(cwd, "upstream.json"), baseCatalog);
    fs.writeFileSync(
      policy,
      JSON.stringify({ models: [{ slug: "gpt-5.5", display_name: "Edited" }] })
    );
    const stale = await run(["--check", "upstream.json"]);
    assert.equal(stale.code, 1, stale.stderr);
    assert.equal(fs.readFileSync(output, "utf-8"), original);
    const generated = await run(["upstream.json"]);
    assert.equal(generated.code, 0, generated.stderr);
    const updated = fs.readFileSync(output, "utf-8");
    assert.deepEqual(JSON.parse(updated), {
      models: [
        { ...base.models[0], display_name: "Edited" },
        ...base.models.slice(1)
      ]
    });
    const checked = await run(["-", "--check"], baseCatalog);
    assert.equal(checked.code, 0, checked.stderr);
    const rerun = await run(["upstream.json"]);
    assert.equal(rerun.code, 0, rerun.stderr);
    assert.equal(fs.readFileSync(output, "utf-8"), updated);
  });

  for (const [name, invalid] of Object.entries({
    missing: [{}],
    blank: [{ slug: " " }],
    invalid: [{ slug: "bad slug" }],
    duplicate: [{ slug: luna.slug }, { slug: luna.slug }],
    visibility: [{ slug: luna.slug, visibility: "show" }],
    context: [{ slug: luna.slug, context_window: -1 }],
    modalities: [{ slug: luna.slug, input_modalities: ["text", false] }],
    description: [{ slug: luna.slug, description: {} }],
    levels: [
      { slug: luna.slug, supported_reasoning_levels: [{ effort: "low" }] }
    ],
    repeated: [{ slug: luna.slug, supported_reasoning_levels: ["low", "low"] }],
    unsupported: [{ slug: luna.slug, default_reasoning_level: "low" }],
    capability: [{ slug: luna.slug, supports_image_detail_original: "false" }],
    field: [{ slug: luna.slug, visiblity: "hide" }],
    proxyDirective: [{ slug: luna.slug, "exclude-effort": ["max"] }]
  })) {
    void it(`preserves the picker on invalid policy: ${name}`, async (t) => {
      const { policy, output, run } = catalogFixture(t);
      fs.writeFileSync(output, baseCatalog);
      fs.writeFileSync(policy, JSON.stringify({ models: invalid }));
      const result = await run(["-"], JSON.stringify({ models: [luna] }));
      assert.equal(result.code, 1);
      if (name === "unsupported") {
        assert.match(result.stderr, /default_reasoning_level.*gpt-6-luna/u);
      }
      assert.equal(fs.readFileSync(output, "utf-8"), baseCatalog);
    });
  }

  await it("rejects duplicate upstream slugs before writing a picker", async (t) => {
    const { policy, output, run } = catalogFixture(t);
    fs.writeFileSync(policy, '{"models":[]}');
    const result = await run(["-"], JSON.stringify({ models: [luna, luna] }));
    assert.equal(result.code, 1);
    assert.equal(fs.existsSync(output), false);
  });

  await it("applies model exclusions, visibility, context limits and input modalities", async (t) => {
    const sourceSlugs = [...codexExclusions, ...retainedModels];
    const output = await catalogFixture(t).generate(
      JSON.parse(
        fs.readFileSync(
          path.join(root, ".codex", "model_catalog.override.json"),
          "utf-8"
        )
      ),
      JSON.stringify({
        models: sourceSlugs.map((slug, priority) => ({
          slug,
          priority,
          input_modalities: ["text", "image", "audio"],
          supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
          default_reasoning_level: "medium",
          visibility: slug === "gpt-daybreak-blue-latest" ? "hide" : "list",
          context_window: 272_000
        }))
      })
    );
    const picker: unknown = JSON.parse(output);
    assert.ok(
      picker !== null && typeof picker === "object" && "models" in picker
    );
    assert.ok(Array.isArray(picker.models));
    const bySlug = new Map(
      picker.models.map((model: unknown) => {
        assert.ok(
          model !== null && typeof model === "object" && "slug" in model
        );
        return [model.slug, model];
      })
    );
    assert.deepEqual(
      sourceSlugs.filter((slug) => bySlug.has(slug)),
      retainedModels
    );
    for (const slug of [
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-daybreak-blue-latest",
      "gpt-6.3-astra",
      "gpt-6.1-terra"
    ]) {
      assert.partialDeepStrictEqual(bySlug.get(slug), {
        visibility: "list",
        context_window: 272_000
      });
    }
    for (const slug of ["glm-5.4", "glm-5.3-flash"]) {
      const model = bySlug.get(slug);
      assert.ok(model && "input_modalities" in model);
      assert.deepEqual(model.input_modalities, ["text", "image"]);
      assert.partialDeepStrictEqual(model, { apply_patch_tool_type: null });
    }
    for (const slug of ["gpt-6.3-astra", "gpt-6.1-terra", "gpt-6-luna"]) {
      const model = bySlug.get(slug);
      assert.ok(model && "supported_reasoning_levels" in model);
      const expected = ["low", "medium", "high", "xhigh", "max"];
      assert.deepEqual(
        model.supported_reasoning_levels,
        expected.map((effort) => ({ effort, description: effort }))
      );
      assert.partialDeepStrictEqual(model, {
        input_modalities: ["text", "image", "audio"],
        default_reasoning_level: "medium"
      });
      assert.ok(!("exclude-effort" in model));
    }
    for (const slug of ["mai-code-2", "mai-code-2-flash"]) {
      assert.partialDeepStrictEqual(bySlug.get(slug), {
        context_window: 372_000,
        default_reasoning_level: "medium"
      });
    }
  });

  await it("generates OAuth exclusions, context limits and explainable routes", async (t) => {
    const cwd = proxyFixture(t);
    const { code, stderr } = await generateProxy(cwd);
    assert.equal(code, 0, stderr);
    const file = path.join(cwd, "config.example.yaml");
    const generated = fs.readFileSync(file, "utf-8");
    const sample = parseDocument(generated);
    assert.doesNotMatch(generated, /exclude-effort/u);
    const filters = sample.getIn(["requests", "payload", "filter"]);
    assert.ok(isSeq(filters));
    const rules = filters.toJSON();
    for (const [protocol, names, field] of [
      ["codex", ["gpt-6-luna"], "reasoning.effort"],
      [
        "openai-response",
        ["gpt-6-luna", "copilot/gpt-6-luna"],
        "reasoning.effort"
      ],
      ["openai", ["gpt-6-luna", "copilot/gpt-6-luna"], "reasoning_effort"]
    ] as const) {
      assert.partialDeepStrictEqual(rules, [
        {
          models: names.map((name) => ({
            name,
            protocol,
            match: [{ [field]: "max" }]
          })),
          params: [field]
        }
      ]);
    }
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

    await checkRoute(cwd, "glm-5.4", "resolved", [
      { provider: "zai", model: "glm-5.4", priority: 1 },
      { provider: "mistral", model: "zai-glm-5-4", priority: 0 }
    ]);
    await checkRoute(cwd, "gpt-6-sol", "resolved", [
      { provider: "codex", model: "gpt-6-sol", priority: null }
    ]);
    await checkRoute(cwd, "gpt-6-luna", "ambiguous", [
      { provider: "codex", model: "gpt-6-luna", priority: null },
      { provider: "copilot", model: "copilot/gpt-6-luna", priority: null }
    ]);
    await checkRoute(cwd, "gpt-6.3-astra", "ambiguous", [
      { provider: "codex", model: "gpt-6.3-astra", priority: null },
      { provider: "copilot", model: "copilot/gpt-6.3-astra", priority: null }
    ]);
    await checkRoute(cwd, "gpt-5.5", "disabled", []);
    await checkRoute(cwd, "unknown-model", "unknown", []);
    assert.equal(fs.readFileSync(file, "utf-8"), generated);
  });

  const lunaSetting = "        exclude-effort: [max]";
  for (const [name, peer, protocol, field] of [
    ["glm-5.4", "zai-glm-5-4", "claude", "output_config.effort"],
    ["zai-glm-5-4", "glm-5.4", "openai", "reasoning_effort"]
  ] as const) {
    void it(`limits exclusions to the ${protocol} route sharing glm-5.4`, async (t) => {
      const cwd = proxyFixture(t);
      const source = path.join(cwd, "cliproxyapi/models.yaml");
      const file = path.join(cwd, "config.example.yaml");
      const original = fs
        .readFileSync(source, "utf-8")
        .replace(lunaSetting, "");
      fs.writeFileSync(
        source,
        original.replace(
          `name: ${name}\n`,
          `name: ${name}\n          exclude-effort: [medium, xhigh]\n`
        )
      );
      const result = await generateProxy(cwd);
      assert.equal(result.code, 0, result.stderr);
      const generated = fs.readFileSync(file, "utf-8");
      assert.doesNotMatch(generated, /exclude-effort/u);
      const doc = parseDocument(generated);
      const filters = doc.getIn(["requests", "payload", "filter"]);
      assert.ok(isSeq(filters));
      const overrides = doc.getIn(["requests", "payload", "override"]);
      assert.ok(isSeq(overrides));
      const names = new Set(
        overrides.items.flatMap((rule) => {
          assert.ok(isMap(rule));
          const models = rule.get("models");
          assert.ok(isSeq(models));
          return models.items.map((item) => {
            assert.ok(isMap(item));
            return item.get("name");
          });
        })
      );
      assert.ok(names.has(peer));
      assert.ok(!names.has(name));
      fs.writeFileSync(source, original);
      const stale = await generateProxy(cwd, true);
      assert.equal(stale.code, 1);
      assert.match(stale.stderr, /Regenerate stale/u);
      assert.equal(fs.readFileSync(file, "utf-8"), generated);
      const cleared = await generateProxy(cwd);
      assert.equal(cleared.code, 0, cleared.stderr);
      const unchanged = parseDocument(fs.readFileSync(file, "utf-8")).getIn([
        "requests",
        "payload",
        "filter"
      ]);
      assert.ok(isSeq(unchanged));
      assert.ok(unchanged.items.length > 0);
      assert.deepEqual(filters.toJSON(), [
        {
          models: ["medium", "xhigh"].map((effort) => ({
            name,
            protocol,
            match: [{ [field]: effort, model: name }]
          })),
          params: [field]
        },
        ...unchanged.toJSON()
      ]);
    });
  }

  await it("keeps filter-only models out of context overrides and resolves YAML anchors", async (t) => {
    const cwd = proxyFixture(t);
    const source = path.join(cwd, "cliproxyapi/models.yaml");
    fs.writeFileSync(
      source,
      fs.readFileSync(source, "utf-8").replace(
        lunaSetting,
        `        exclude-effort: &blocked [max, high]
      - name: gpt-5-astra
        exclude-effort:
          <<: *blocked
      - name: mai-code-2
        exclude-effort: *blocked`
      )
    );
    const result = await generateProxy(cwd);
    assert.equal(result.code, 0, result.stderr);
    const doc = parseDocument(
      fs.readFileSync(path.join(cwd, "config.example.yaml"), "utf-8")
    );
    const settings = doc.getIn(["oauth", "settings", "codex"]);
    assert.ok(isSeq(settings));
    for (const entry of settings.items) {
      assert.ok(isMap(entry));
      assert.ok(
        !["gpt-5-astra", "mai-code-2"].includes(String(entry.get("name")))
      );
    }
    const filters = doc.getIn(["requests", "payload", "filter"]);
    assert.ok(isSeq(filters));
    for (const [name, protocol] of [
      ["gpt-5-astra", "codex"],
      ["copilot/mai-code-2", "openai-response"]
    ]) {
      assert.partialDeepStrictEqual(filters.toJSON(), [
        {
          models: ["max", "high"].map((effort) => ({
            name,
            protocol,
            match: [{ "reasoning.effort": effort }]
          })),
          params: ["reasoning.effort"]
        }
      ]);
    }
  });

  for (const [label, marker, replacement] of [
    [
      "obsolete root",
      "defaults:",
      "exclude-effort: {gpt-6-luna: [max]}\ndefaults:"
    ],
    ["provider", "    mistral:", "    mistral:\n      exclude-effort: [max]"],
    ["wrong depth", "  codex:", "  codex:\n    exclude-effort: [max]"],
    ["misspelling", lunaSetting, "        exclude_effort: [max]"],
    ["unknown model", "name: gpt-6-luna", "name: unknown"],
    ["duplicate model", "name: gpt-6-luna", "name: gpt-6-sol"],
    ["duplicate key", lunaSetting, `${lunaSetting}\n${lunaSetting}`],
    [
      "conflicting upstream",
      "name: zai-glm-5-3-flash",
      "name: zai-glm-5-4\n          exclude-effort: [max]"
    ],
    [
      "route value",
      "name: zai-glm-5-4",
      "name: zai-glm-5-4\n          exclude-effort: [mx]"
    ],
    ...[
      "null",
      "[]",
      "max",
      "{max: true}",
      "[false]",
      "[mx]",
      "[max, max]"
    ].map((value) => [value, lunaSetting, `        exclude-effort: ${value}`])
  ]) {
    void it(`rejects exclude-effort ${label} without changing proxy output`, async (t) => {
      const cwd = proxyFixture(t);
      const source = path.join(cwd, "cliproxyapi/models.yaml");
      const file = path.join(cwd, "config.example.yaml");
      const previous = fs.readFileSync(path.join(root, "config.example.yaml"));
      fs.writeFileSync(file, previous);
      fs.writeFileSync(
        source,
        fs.readFileSync(source, "utf-8").replace(marker, replacement)
      );
      const result = await generateProxy(cwd);
      assert.equal(result.code, 1);
      assert.match(
        result.stderr,
        /exclude-effort|Map keys must be unique|Duplicate model name/u
      );
      assert.deepEqual(fs.readFileSync(file), previous);
    });
  }

  await it("orders enabled providers by priority and reports ties", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "config.example.yaml");
    const fixture = `api-keys:
  openai-compatibility:
    - name: first
      base-url: https://example.invalid
      headers: { X-Fixture: ignored }
      keys: [{ api-key: placeholder }]
      models: [{ name: a, alias: shared }, { name: c, alias: tied }]
    - name: second
      priority: 2
      excluded-models: [excluded]
      models: [{ name: b, alias: shared }, { name: excluded, alias: tied }]
    - name: third
      models: [{ name: d, alias: tied }]
    - name: off
      disabled: true
      priority: 5
      models: [{ name: e, alias: shared }, { name: f, alias: unavailable }]
`;
    fs.writeFileSync(file, fixture);
    await checkRoute(cwd, "shared", "resolved", [
      { provider: "second", model: "b", priority: 2 },
      { provider: "first", model: "a", priority: 0 }
    ]);
    await checkRoute(cwd, "tied", "ambiguous", [
      { provider: "first", model: "c", priority: 0 },
      { provider: "third", model: "d", priority: 0 }
    ]);
    await checkRoute(cwd, "unavailable", "disabled", []);
    assert.equal(fs.readFileSync(file, "utf-8"), fixture);
  });

  await it("rejects invalid input without printing the sample or following links", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "config.example.yaml");
    const cli = "cliproxyapi/explain-route.ts";
    fs.writeFileSync(file, "api-keys: [fixture-only");
    assert.deepEqual(await runNode(cwd, [cli]), {
      code: 2,
      stdout: '{"status":"invalid-arguments","routes":[]}\n',
      stderr: ""
    });
    const failure = {
      code: 2,
      stdout: '{"status":"invalid-config","routes":[]}\n',
      stderr: ""
    };
    assert.deepEqual(await runNode(cwd, [cli, "shared"]), failure);
    fs.unlinkSync(file);
    fs.symlinkSync("cliproxyapi/models.yaml", file);
    assert.deepEqual(await runNode(cwd, [cli, "shared"]), failure);
  });

  await it("rejects an unknown exclusion without writing a catalog", async (t) => {
    const { cwd } = catalogFixture(t);
    fs.writeFileSync(
      path.join(cwd, "model_catalog.override.json"),
      JSON.stringify({ "excluded-models": ["unknown-model"], models: [] })
    );
    const { code, stderr } = await runNode(
      cwd,
      ["generate-model-catalog.ts", "-"],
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
