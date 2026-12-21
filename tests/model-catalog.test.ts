import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import type { TestContext } from "node:test";
import { it, suite } from "node:test";

import { isMap, isSeq, parseDocument, stringify } from "yaml";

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
  "gpt-daybreak-blue-latest",
  "gpt-daybreak-red-latest"
];
const retainedModels = [
  "gpt-5-astra",
  "gpt-6.3-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-6.1-terra",
  "gpt-6.2-sol"
];

const stage = (t: TestContext) => {
  const directory = fs.mkdtempDisposableSync(
    path.join(root, ".model-catalog-test-")
  );
  t.after(() => {
    directory.remove();
  });
  fs.cpSync(
    path.join(root, ".codex/model-versions.ts"),
    path.join(directory.path, ".codex/model-versions.ts")
  );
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

const generateProxy = async (
  cwd: string,
  extra: { slug: string; visibility: string }[] = []
) =>
  await runNode(
    cwd,
    [
      "--import",
      new URL("fixtures/cliproxyapi-upstream.ts", import.meta.url).href,
      "cliproxyapi/generate-config.ts",
      "-"
    ],
    JSON.stringify({
      models: [
        ...[...codexExclusions, ...retainedModels].map((slug) => ({
          slug,
          visibility: "list"
        })),
        ...extra
      ].map((model) => ({
        ...model,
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
  const cwd = path.join(stage(t), ".codex");
  const script = "generate-model-catalog.ts";
  const policy = path.join(cwd, "models.yaml");
  const output = path.join(cwd, "model_catalog.json");
  fs.copyFileSync(path.join(root, ".codex", script), path.join(cwd, script));
  return {
    cwd,
    policy,
    output,
    run: async (args: string[], input?: string) =>
      await runNode(cwd, [script, ...args], input),
    generate: async (overrides: unknown, catalog = baseCatalog) => {
      fs.writeFileSync(policy, stringify(overrides));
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

  await it("excludes multiple levels from another model without changing Luna or metadata", async (t) => {
    const alternate = {
      ...luna,
      slug: "alternate",
      priority: 8,
      extra: { source: "fixture" },
      supported_reasoning_levels: [
        { effort: "low", description: "Fast" },
        ...luna.supported_reasoning_levels,
        { effort: "xhigh", description: "Thorough" }
      ]
    };
    const { generate } = catalogFixture(t);
    const catalog = JSON.stringify({ models: [luna, alternate] });
    const result = await generate(
      { models: [{ slug: alternate.slug, "exclude-effort": ["max", "high"] }] },
      catalog
    );
    assert.deepEqual(JSON.parse(result), {
      models: [
        {
          ...luna,
          supported_reasoning_levels: [
            luna.supported_reasoning_levels[0],
            { effort: "high", description: "high" },
            { effort: "max", description: "max" }
          ]
        },
        {
          ...alternate,
          supported_reasoning_levels: [
            alternate.supported_reasoning_levels[0],
            luna.supported_reasoning_levels[0],
            alternate.supported_reasoning_levels[4]
          ]
        }
      ]
    });
  });

  await it("filters mixed upstream levels and respects an explicit replacement default after overrides", async (t) => {
    const { generate } = catalogFixture(t);
    const catalog = JSON.stringify({ models: [luna] });
    const filtered = await generate(
      { models: [{ slug: luna.slug, "exclude-effort": ["max"] }] },
      catalog
    );
    assert.deepEqual(JSON.parse(filtered), {
      models: [
        {
          ...luna,
          supported_reasoning_levels: [
            luna.supported_reasoning_levels[0],
            { effort: "high", description: "high" }
          ]
        }
      ]
    });
    const override = await generate(
      {
        models: [
          {
            slug: luna.slug,
            supported_reasoning_levels: ["medium", "low"],
            default_reasoning_level: "low",
            "exclude-effort": ["medium"]
          }
        ]
      },
      catalog
    );
    assert.deepEqual(JSON.parse(override), {
      models: [
        {
          ...luna,
          default_reasoning_level: "low",
          supported_reasoning_levels: [{ effort: "low", description: "low" }]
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
      "models:\n  - slug: gpt-5.5\n    display_name: Edited\n"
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

  const invalidCases: Promise<void>[] = [];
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
    misspelled: [{ slug: luna.slug, exclude_effort: ["max"] }],
    typo: [{ slug: luna.slug, "exclude-effort": ["mx"] }],
    scalar: [{ slug: luna.slug, "exclude-effort": "max" }],
    empty: [{ slug: luna.slug, "exclude-effort": [] }],
    duplicateEffort: [{ slug: luna.slug, "exclude-effort": ["max", "max"] }],
    default: [{ slug: luna.slug, "exclude-effort": ["medium"] }],
    all: [{ slug: luna.slug, "exclude-effort": ["medium", "high", "max"] }]
  })) {
    invalidCases.push(
      it(`preserves the picker on invalid policy: ${name}`, async (t) => {
        const { policy, output, run } = catalogFixture(t);
        fs.writeFileSync(output, baseCatalog);
        fs.writeFileSync(policy, stringify({ models: invalid }));
        const result = await run(["-"], JSON.stringify({ models: [luna] }));
        assert.equal(result.code, 1);
        if (name === "default" || name === "unsupported") {
          assert.match(result.stderr, /default_reasoning_level.*gpt-6-luna/u);
        }
        assert.equal(fs.readFileSync(output, "utf-8"), baseCatalog);
      })
    );
  }

  for (const [name, yaml] of Object.entries({
    duplicate: "models: []\nmodels: []",
    complexKey: "models: []\n? [defaults]\n: {}",
    alias: "excluded-models: &empty []\nmodels: *empty",
    tag: "models: !custom []"
  })) {
    invalidCases.push(
      it(`preserves the picker on invalid YAML: ${name}`, async (t) => {
        const { policy, output, run } = catalogFixture(t);
        fs.writeFileSync(output, "previous");
        fs.writeFileSync(policy, yaml);
        const result = await run(["-"], baseCatalog);
        assert.equal(result.code, 1, result.stderr);
        assert.equal(fs.readFileSync(output, "utf-8"), "previous");
      })
    );
  }

  invalidCases.push(
    it("rejects duplicate upstream slugs before writing a picker", async (t) => {
      const { policy, output, run } = catalogFixture(t);
      fs.writeFileSync(policy, "models: []");
      const result = await run(["-"], JSON.stringify({ models: [luna, luna] }));
      assert.equal(result.code, 1);
      assert.equal(fs.existsSync(output), false);
    })
  );
  await Promise.all(invalidCases);

  await it("preserves the picker when an added model exceeds the Codex i32 priority limit", async (t) => {
    const { generate, output, run } = catalogFixture(t);
    const source = { slug: "base", priority: 2_147_483_646 };
    const original = await generate(
      { models: [{ slug: "custom" }] },
      JSON.stringify({ models: [source] })
    );
    assert.deepEqual(JSON.parse(original), {
      models: [
        source,
        {
          slug: "custom",
          priority: 2_147_483_647,
          upgrade: null,
          visibility: "list"
        }
      ]
    });
    const result = await run(
      ["-"],
      JSON.stringify({ models: [{ ...source, priority: 2_147_483_647 }] })
    );
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /Invalid model priority/u);
    assert.equal(fs.readFileSync(output, "utf-8"), original);
  });

  await it("applies model exclusions, visibility, context limits and input modalities", async (t) => {
    const sourceSlugs = [...codexExclusions, ...retainedModels];
    const { policy, run, output } = catalogFixture(t);
    fs.copyFileSync(path.join(root, ".codex", "models.yaml"), policy);
    const result = await run(
      ["-"],
      JSON.stringify({
        models: sourceSlugs.map((slug, priority) => ({
          slug,
          priority,
          input_modalities: ["text", "image", "audio"],
          supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
          default_reasoning_level: "medium",
          visibility: "list",
          context_window: 272_000
        }))
      })
    );
    assert.equal(result.code, 0, result.stderr);
    const picker: unknown = JSON.parse(fs.readFileSync(output, "utf-8"));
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
      const expected =
        slug === "gpt-6-luna"
          ? ["low", "medium", "high", "xhigh"]
          : ["low", "medium", "high", "xhigh", "max"];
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

  await it("uses the proxy compatibility default and model overrides", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "cliproxyapi/models.yaml");
    const models = parseDocument(fs.readFileSync(file, "utf-8"));
    models.setIn(["defaults", "is-compat"], false);
    models.setIn(["routes", "claude", "zai", "models", 0, "is-compat"], true);
    fs.writeFileSync(file, models.toString());
    const { code, stderr } = await generateProxy(cwd);
    assert.equal(code, 0, stderr);
    const sample = parseDocument(
      fs.readFileSync(path.join(cwd, "config.example.yaml"), "utf-8")
    );
    const zai = sample.getIn(["api-keys", "claude", 0, "models"], true);
    assert.ok(isSeq(zai));
    assert.equal(zai.getIn([0, "is-compat"]), true);
    assert.equal(zai.getIn([1, "is-compat"]), false);
  });

  await it("selects the latest listed version per family for Codex OAuth", async (t) => {
    const versions = [
      { slug: "gpt-6.9-test", visibility: "list" },
      { slug: "gpt-6.10-test", visibility: "list" },
      { slug: "gpt-6.10.0-test", visibility: "list" },
      { slug: "gpt-7-test", visibility: "hide" }
    ];
    const cwd = proxyFixture(t);
    const { code, stderr } = await generateProxy(cwd, versions);
    assert.equal(code, 0, stderr);
    const file = path.join(cwd, "config.example.yaml");
    const settings = parseDocument(fs.readFileSync(file, "utf-8")).getIn([
      "oauth",
      "settings",
      "codex"
    ]);
    assert.ok(isSeq(settings));
    const names = settings.items.map((row) => {
      assert.ok(isMap(row));
      return row.get("name");
    });
    assert.deepEqual(
      names.filter(
        (name) => typeof name === "string" && name.endsWith("-test")
      ),
      ["gpt-6.10-test"]
    );
  });

  await it("generates OAuth exclusions, context limits and explainable routes", async (t) => {
    const cwd = proxyFixture(t);
    const { code, stderr } = await generateProxy(cwd);
    assert.equal(code, 0, stderr);
    const file = path.join(cwd, "config.example.yaml");
    const generated = fs.readFileSync(file, "utf-8");
    const sample = parseDocument(generated);
    assert.partialDeepStrictEqual(sample.toJS(), {
      routing: {
        retry: { "request-retry": 1, "max-retry-credentials": 0 }
      },
      upstream: {
        codex: {
          "stream-bootstrap-buffering": true,
          "stream-bootstrap-timeout": "0"
        }
      },
      requests: {
        payload: {
          "override-raw": [
            {
              models: [
                {
                  name: "github_copilot/*",
                  protocol: "openai",
                  match: [{ "messages.@reverse.0.role": "developer" }]
                }
              ],
              params: { "messages.-1": '{"role":"user","content":""}' }
            }
          ]
        }
      }
    });
    assert.ok(generated.includes("\n    # request-retry: 3\n"));
    assert.ok(
      generated.includes("\n    # stream-bootstrap-buffering: false\n")
    );
    const claude = sample.getIn(["api-keys", "claude"], true);
    assert.ok(isSeq(claude));
    const zai = claude.items.find(
      (route) => isMap(route) && route.get("name") === "zai"
    );
    assert.ok(isMap(zai));
    assert.equal(zai.getIn(["keys", 0, "native-tool-search"]), true);
    assert.equal(zai.getIn(["models", 0, "is-compat"]), true);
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

  await it("rejects duplicate Codex context settings before writing the proxy sample", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "cliproxyapi/models.yaml");
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, "utf-8")
        .replace("name: gpt-6-sol", "name: gpt-6.3-astra")
    );
    const result = await generateProxy(cwd);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Duplicate model name/u);
    assert.ok(!fs.existsSync(path.join(cwd, "config.example.yaml")));
  });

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
    const { policy, output, run } = catalogFixture(t);
    fs.writeFileSync(policy, "excluded-models: [unknown-model]\nmodels: []\n");
    const { code, stderr } = await run(["-"], baseCatalog);
    assert.equal(code, 1, stderr);
    assert.match(
      stderr,
      /^Error: Unknown base model in excluded-models: unknown-model$/mu
    );
    assert.equal(fs.existsSync(output), false);
  });
});
