import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import type { TestContext } from "node:test";
import { it, suite } from "node:test";
import { fileURLToPath } from "node:url";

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
  "gpt-6-sol",
  "gpt-6-astra",
  "gpt-6.2-astra",
  "gpt-daybreak-blue-latest",
  "gpt-daybreak-red-latest"
];
const retainedModels = [
  "gpt-5-astra",
  "gpt-6.3-astra",
  "gpt-6.1-sol",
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
        max_context_window: 872_000,
        supported_reasoning_levels: [
          { effort: "medium", description: "Balanced" }
        ]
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
  fs.mkdirSync(cwd);
  const script = "generate-model-catalog.ts";
  fs.copyFileSync(path.join(root, ".codex", script), path.join(cwd, script));
  const policy = path.join(cwd, "models.yaml");
  const output = path.join(cwd, "model_catalog.json");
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

  await it("adds persistent capability to a newly configured picker model", async (t) => {
    const budget = {
      instructions: "Continue the task",
      deadline_template: "Deadline {{ deadline }}",
      budget_seconds: 86_400
    };
    const baseModel = {
      slug: "base",
      priority: 1,
      default_reasoning_level: "low",
      supported_reasoning_levels: [
        { effort: "low", description: "Fast" },
        { effort: "high", description: "Thorough" }
      ],
      model_messages: { instructions_template: "Task instructions" }
    };
    const native = {
      slug: "native",
      priority: 2,
      default_reasoning_level: "persistent",
      supported_reasoning_levels: [
        { effort: "persistent", description: "Native persistent" }
      ],
      model_messages: { persistent_turn_budget: budget }
    };
    const result = await catalogFixture(t).generate(
      {
        models: [
          { slug: "local-persistent", modes: ["persistent"] },
          { slug: "local-ordinary", supported_reasoning_levels: ["low"] }
        ]
      },
      JSON.stringify({ models: [baseModel, native] })
    );
    assert.deepEqual(JSON.parse(result), {
      models: [
        baseModel,
        native,
        {
          ...baseModel,
          slug: "local-persistent",
          priority: 3,
          upgrade: null,
          visibility: "list",
          supported_reasoning_levels: [
            ...baseModel.supported_reasoning_levels,
            {
              effort: "persistent",
              description: "Keep working on long-running tasks"
            }
          ],
          model_messages: {
            ...baseModel.model_messages,
            persistent_turn_budget: budget
          }
        },
        {
          ...baseModel,
          slug: "local-ordinary",
          priority: 4,
          upgrade: null,
          visibility: "list",
          supported_reasoning_levels: [{ effort: "low", description: "Fast" }]
        }
      ]
    });
  });

  await it("keeps persistent mode model-specific while resolving named effort overrides", async (t) => {
    const budget = {
      instructions: "Continue the task",
      deadline_template: "Deadline {{ deadline }}",
      budget_seconds: 86_400
    };
    const baseModel = {
      slug: "base",
      priority: 1,
      default_reasoning_level: "low",
      supported_reasoning_levels: [{ effort: "low", description: "Fast" }],
      model_messages: { instructions_template: "Task instructions" }
    };
    const native = {
      ...baseModel,
      slug: "native",
      priority: 2,
      model_messages: { persistent_turn_budget: budget }
    };
    const result = await catalogFixture(t).generate(
      {
        models: [
          {
            slug: "base",
            modes: ["persistent"],
            default_reasoning_level: "persistent",
            supported_reasoning_levels: ["persistent"]
          },
          { slug: "local-ordinary" }
        ]
      },
      JSON.stringify({ models: [baseModel, native] })
    );
    assert.deepEqual(JSON.parse(result), {
      models: [
        {
          ...baseModel,
          default_reasoning_level: "persistent",
          supported_reasoning_levels: [
            {
              effort: "persistent",
              description: "Keep working on long-running tasks"
            }
          ],
          model_messages: {
            ...baseModel.model_messages,
            persistent_turn_budget: budget
          }
        },
        native,
        {
          ...baseModel,
          slug: "local-ordinary",
          priority: 3,
          upgrade: null,
          visibility: "list"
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
            multi_agent_reasoning_effort: "low",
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
          multi_agent_reasoning_effort: "low",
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

  await it("applies defaults before overrides without leaking picker directives", async (t) => {
    const first = {
      slug: "gpt-6-sol",
      priority: 1,
      context_window: 100,
      supported_reasoning_levels: ["low", "high"],
      input_modalities: ["text", "image", "audio"]
    };
    const newer = { slug: "gpt-6.1-sol", priority: 2, context_window: 900 };
    const defaults = { context_window: 400, prefer_websockets: false };
    const overrides = {
      slug: first.slug,
      visibility: "list",
      "exclude-effort": ["high"]
    };
    const local = {
      slug: "local",
      context_window: 800,
      input_modalities: ["text"],
      prefer_websockets: true
    };
    const source = JSON.stringify({ models: [first, newer] });
    const policy = { defaults, models: [overrides, local] };
    const output = await catalogFixture(t).generate(policy, source);
    assert.deepEqual(JSON.parse(output), {
      models: [
        {
          ...first,
          visibility: "list",
          prefer_websockets: false,
          default_reasoning_level: "low",
          supported_reasoning_levels: [{ effort: "low", description: "low" }]
        },
        { ...newer, ...defaults },
        {
          ...local,
          priority: 3,
          visibility: "list",
          upgrade: null,
          default_reasoning_level: "low",
          supported_reasoning_levels: [
            { effort: "low", description: "low" },
            { effort: "high", description: "high" }
          ]
        }
      ]
    });
  });

  await it("checks file and stdin generation without overwriting a stale picker", async (t) => {
    const { cwd, generate, run, policy, output } = catalogFixture(t);
    const original = await generate({ "excluded-models": [], models: [] });
    assert.deepEqual(JSON.parse(original), base);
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

  const invalidPolicies = {
    missing: [{}],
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
    multiAgent: [
      {
        slug: luna.slug,
        multi_agent_reasoning_effort: "max",
        "exclude-effort": ["max"]
      }
    ],
    all: [{ slug: luna.slug, "exclude-effort": ["medium", "high", "max"] }]
  };
  const invalidYaml = {
    duplicateKey: "models: []\nmodels: []",
    complexKey: "models: []\n? [defaults]\n: {}",
    alias: "excluded-models: &empty []\nmodels: *empty",
    tag: "models: !custom []"
  };
  const invalidCases: Promise<void>[] = [];
  for (const [name, invalid] of Object.entries({
    ...invalidPolicies,
    ...invalidYaml
  })) {
    invalidCases.push(
      it(`preserves the picker on invalid policy: ${name}`, async (t) => {
        const { policy, output, run } = catalogFixture(t);
        fs.writeFileSync(output, baseCatalog);
        fs.writeFileSync(
          policy,
          typeof invalid === "string" ? invalid : stringify({ models: invalid })
        );
        const result = await run(["-"], JSON.stringify({ models: [luna] }));
        assert.equal(result.code, 1, result.stderr);
        if (name === "default" || name === "unsupported") {
          assert.match(result.stderr, /default_reasoning_level.*gpt-6-luna/u);
        }
        assert.equal(fs.readFileSync(output, "utf-8"), baseCatalog);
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
    assert.equal(fs.readFileSync(output, "utf-8"), original);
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
    assert.equal(windows.get("gpt-6.1-sol"), 272_000);
    assert.equal(windows.get("gpt-6-luna"), 272_000);
    await checkRoute(cwd, "glm-5.4", "resolved", [
      { provider: "zai", model: "glm-5.4", priority: 1 }
    ]);
    await checkRoute(cwd, "glm-5.3-flash", "resolved", [
      { provider: "zai", model: "glm-5.3-flash", priority: 1 }
    ]);
    await checkRoute(cwd, "mistral-5-flash", "resolved", [
      { provider: "mistral", model: "mistral-5-flash", priority: 0 }
    ]);
    await checkRoute(cwd, "mistral-5-nano", "resolved", [
      { provider: "mistral", model: "mistral-5-nano", priority: 0 }
    ]);
    await checkRoute(cwd, "deepseek-v4.1-flash", "unknown", []);
    await checkRoute(cwd, "mistral-large-4-0", "unknown", []);
    await checkRoute(cwd, "gpt-6-sol", "disabled", []);
    await checkRoute(cwd, "gpt-6.1-sol", "resolved", [
      { provider: "codex", model: "gpt-6.1-sol", priority: null }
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
        .replace("name: gpt-6.1-sol", "name: gpt-6.3-astra")
    );
    const result = await generateProxy(cwd);
    assert.equal(result.code, 1);
    assert.ok(!fs.existsSync(path.join(cwd, "config.example.yaml")));
  });

  await it("keeps the original OAuth route for forked aliases without settings", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "config.example.yaml");
    const model = "copilot/source";
    const alias = "public";
    const routes = [{ provider: "copilot", model, priority: null }];
    const entry = { name: model, alias, fork: false };
    const oauth = { "model-alias": { copilot: [entry] } };
    fs.writeFileSync(file, stringify({ oauth }));
    await checkRoute(cwd, model, "unknown", []);
    await checkRoute(cwd, alias, "resolved", routes);

    entry.fork = true;
    fs.writeFileSync(file, stringify({ oauth }));
    await checkRoute(cwd, model, "resolved", routes);
    await checkRoute(cwd, alias, "resolved", routes);
  });

  await it("honors whole-provider OAuth exclusions without hiding other routes", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "config.example.yaml");
    const fixture = {
      oauth: {
        settings: {
          claude: [{ name: "direct-model" }]
        },
        "model-alias": {
          claude: [
            { name: "claude-test", alias: "disabled-alias" },
            { name: "claude-shared", alias: "shared" }
          ],
          copilot: [{ name: "copilot/test", alias: "shared" }]
        },
        "excluded-models": { claude: ["*"] }
      }
    };
    fs.writeFileSync(file, stringify(fixture));

    await checkRoute(cwd, "direct-model", "disabled", []);
    await checkRoute(cwd, "disabled-alias", "disabled", []);
    await checkRoute(cwd, "shared", "resolved", [
      { provider: "copilot", model: "copilot/test", priority: null }
    ]);
    await checkRoute(cwd, "unknown-model", "unknown", []);
  });

  await it("applies OAuth wildcard exclusions to source models before aliases", async (t) => {
    const cwd = proxyFixture(t);
    const oauth = {
      "model-alias": {
        claude: [
          { name: "claude-sonnet-5-6", alias: "public-sonnet", fork: true },
          { name: "claude-opus-5-6", alias: "claude-sonnet-like-opus" },
          { name: "claude-haiku-5-5", alias: "public-haiku" }
        ]
      },
      "excluded-models": { claude: [" CLAUDE-SONNET-* ", "public-haiku"] }
    };
    fs.writeFileSync(
      path.join(cwd, "config.example.yaml"),
      stringify({ oauth })
    );

    await checkRoute(cwd, "public-sonnet", "disabled", []);
    await checkRoute(cwd, "claude-sonnet-5-6", "disabled", []);
    await checkRoute(cwd, "claude-sonnet-like-opus", "resolved", [
      { provider: "claude", model: "claude-opus-5-6", priority: null }
    ]);
    await checkRoute(cwd, "public-haiku", "resolved", [
      { provider: "claude", model: "claude-haiku-5-5", priority: null }
    ]);
  });

  await it("uses the source model ID when an API key alias is blank", async (t) => {
    const cwd = proxyFixture(t);
    fs.writeFileSync(
      path.join(cwd, "config.example.yaml"),
      `api-keys:
  gemini:
    - name: studio
      base-url: http://127.0.0.1:9
      keys: [{ api-key: fixture-key }]
      excluded-models: ["fixture/block*"]
      models:
        - { name: fixture/omitted }
        - { name: fixture/null, alias: null }
        - { name: fixture/empty, alias: "" }
        - { name: fixture/spaces, alias: " \\t " }
        - { name: fixture/nel, alias: "\\u0085" }
        - { name: fixture/blocked, alias: "" }
        - { name: fixture/source, alias: public }
        - { name: fixture/explicit, alias: " padded-alias " }
        - { name: " fixture/padded-source ", alias: "" }
  openai-compatibility:
    - name: relay
      base-url: http://127.0.0.1:9/v1
      keys: [{ api-key: fixture-relay }]
      models: [{ name: relay/empty, alias: "" }]
`
    );
    const allowed = [
      ["fixture/omitted", "fixture/omitted"],
      ["fixture/null", "fixture/null"],
      ["fixture/empty", "fixture/empty"],
      ["fixture/spaces", "fixture/spaces"],
      ["fixture/nel", "fixture/nel"],
      ["fixture/padded-source", "fixture/padded-source"],
      ["public", "fixture/source"],
      ["padded-alias", "fixture/explicit"]
    ];
    await Promise.all(
      allowed.map(async ([alias, model]) => {
        await checkRoute(cwd, alias, "resolved", [
          { provider: "studio", model, priority: 0 }
        ]);
      })
    );
    await checkRoute(cwd, "fixture/blocked", "disabled", []);
    await checkRoute(cwd, "fixture/source", "unknown", []);
    await checkRoute(cwd, "relay/empty", "resolved", [
      { provider: "relay", model: "relay/empty", priority: 0 }
    ]);
  });

  await it("matches API key exclusions against the client alias except for OpenAI compatibility", async (t) => {
    const cwd = proxyFixture(t);
    fs.writeFileSync(
      path.join(cwd, "config.example.yaml"),
      `api-keys:
  gemini:
    - name: studio
      keys:
        - { api-key: first }
        - { api-key: second, models: [], excluded-models: [] }
      excluded-models: [gemini-2.5-flash, pro]
      models:
        - { name: gemini-2.5-flash, alias: flash }
        - { name: gemini-2.5-pro, alias: pro }
  openai-compatibility:
    - name: relay
      base-url: https://example.invalid
      keys:
        - api-key: placeholder
          models: [{ name: ignored }]
          excluded-models: ["*"]
      excluded-models: [chat]
      models: [{ name: chat }]
`
    );
    await checkRoute(cwd, "flash", "resolved", [
      { provider: "studio", model: "gemini-2.5-flash", priority: 0 }
    ]);
    await checkRoute(cwd, "pro", "disabled", []);
    await checkRoute(cwd, "chat", "resolved", [
      { provider: "relay", model: "chat", priority: 0 }
    ]);
    await checkRoute(cwd, "ignored", "unknown", []);
  });

  await it("applies each API key's exclusions only to its own models", async (t) => {
    const cwd = proxyFixture(t);
    fs.writeFileSync(
      path.join(cwd, "config.example.yaml"),
      `api-keys:
  gemini:
    - name: studio
      models: [{ name: gemini-2.5-pro }]
      excluded-models: [gemini-2.5-pro]
      keys:
        - api-key: first
        - api-key: second
          excluded-models: []
          models: [{ name: gemini-2.5-flash }]
`
    );
    await checkRoute(cwd, "gemini-2.5-pro", "disabled", []);
    await checkRoute(cwd, "gemini-2.5-flash", "resolved", [
      { provider: "studio", model: "gemini-2.5-flash", priority: 0 }
    ]);
  });

  await it("matches API key exclusion patterns against client-facing model IDs", async (t) => {
    const cwd = proxyFixture(t);
    fs.writeFileSync(
      path.join(cwd, "config.example.yaml"),
      `api-keys:
  gemini:
    - name: studio
      base-url: http://127.0.0.1:9
      keys: [{ api-key: fixture-key }]
      excluded-models:
        - " TEAM.* "
        - "*-preview"
        - "*flash*"
        - "pool*tool*v2"
        - "aba*aba"
        - " EXACT "
        - "İOTA"
        - "\\u0085nel\\u0085"
        - "\\uFEFFbom\\uFEFF"
      models:
        - { name: upstream/team, alias: Team.pro }
        - { name: upstream/preview, alias: pro-preview }
        - { name: upstream/quick, alias: pro-flash-lite }
        - { name: upstream/pool, alias: pool-tool-v2 }
        - { name: upstream/exact, alias: exact }
        - { name: upstream/iota, alias: iota }
        - { name: upstream/nel, alias: nel }
        - { name: upstream/bom, alias: bom }
        - { name: team.pro, alias: team-pro }
        - { name: upstream/stable, alias: pro-preview-stable }
        - { name: upstream/order, alias: pool-v2-tool }
        - { name: upstream/overlap, alias: ababa }
`
    );
    const excluded = [
      "Team.pro",
      "pro-preview",
      "pro-flash-lite",
      "pool-tool-v2",
      "exact",
      "iota",
      "nel"
    ];
    const allowed = [
      ["team-pro", "team.pro"],
      ["pro-preview-stable", "upstream/stable"],
      ["pool-v2-tool", "upstream/order"],
      ["ababa", "upstream/overlap"],
      ["bom", "upstream/bom"]
    ];
    await Promise.all([
      ...excluded.map(async (alias) => {
        await checkRoute(cwd, alias, "disabled", []);
      }),
      ...allowed.map(async ([alias, model]) => {
        await checkRoute(cwd, alias, "resolved", [
          { provider: "studio", model, priority: 0 }
        ]);
      })
    ]);
  });

  await it("keeps a route once if any API key overrides inherited exclusions to allow it", async (t) => {
    const cwd = proxyFixture(t);
    fs.writeFileSync(
      path.join(cwd, "config.example.yaml"),
      `api-keys:
  codex:
    - name: primary
      excluded-models: ["*"]
      keys:
        - { api-key: first }
        - { api-key: second, excluded-models: null }
        - { api-key: third, models: null, excluded-models: [sol] }
      models:
        - { name: gpt-6.2-sol, alias: sol }
        - { name: gpt-6.3-astra, alias: astra }
    - name: backup
      excluded-models: ["*"]
      keys:
        - { api-key: fourth, excluded-models: [] }
        - { api-key: fifth, excluded-models: [] }
      models: [{ name: gpt-6-luna }]
    - name: relay
      keys:
        - api-key: sixth
          models: [{ name: gpt-6.1-sol, alias: shared }]
        - api-key: seventh
          models: [{ name: gpt-6.2-sol, alias: shared }]
`
    );
    await checkRoute(cwd, "sol", "disabled", []);
    await checkRoute(cwd, "astra", "resolved", [
      { provider: "primary", model: "gpt-6.3-astra", priority: 0 }
    ]);
    await checkRoute(cwd, "gpt-6-luna", "resolved", [
      { provider: "backup", model: "gpt-6-luna", priority: 0 }
    ]);
    await checkRoute(cwd, "shared", "ambiguous", [
      { provider: "relay", model: "gpt-6.1-sol", priority: 0 },
      { provider: "relay", model: "gpt-6.2-sol", priority: 0 }
    ]);
  });

  await it("orders enabled providers by priority and reports ties", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "config.example.yaml");
    const fixture = `api-keys:
  claude:
    - name: first
      base-url: https://example.invalid
      headers: { X-Fixture: ignored }
      keys: [{ api-key: placeholder }]
      models: [{ name: a, alias: shared }, { name: c, alias: tied }]
    - name: second
      priority: 2
      excluded-models: [tied]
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

  await it("ranks a shared route by its highest eligible API key priority", async (t) => {
    const cwd = proxyFixture(t);
    fs.writeFileSync(
      path.join(cwd, "config.example.yaml"),
      `api-keys:
  claude:
    - name: primary
      priority: -2
      models: [{ name: claude-primary, alias: shared }]
      keys:
        - { api-key: excluded, priority: 50, excluded-models: [shared] }
        - { api-key: high, priority: 7 }
        - api-key: zero
          priority: 0
          models:
            - { name: claude-primary, alias: shared }
            - { name: claude-primary, alias: zero }
        - api-key: inherited
          priority: null
          models:
            - { name: claude-primary, alias: shared }
            - { name: claude-primary, alias: inherited }
    - name: fallback
      priority: 3
      models: [{ name: claude-fallback, alias: shared }]
      keys: [{ api-key: backup }]
`
    );
    await checkRoute(cwd, "shared", "resolved", [
      { provider: "primary", model: "claude-primary", priority: 7 },
      { provider: "fallback", model: "claude-fallback", priority: 3 }
    ]);
    await checkRoute(cwd, "zero", "resolved", [
      { provider: "primary", model: "claude-primary", priority: 0 }
    ]);
    await checkRoute(cwd, "inherited", "resolved", [
      { provider: "primary", model: "claude-primary", priority: -2 }
    ]);
  });

  await it("explains the sample's colon-qualified upstream model IDs", async (t) => {
    const cwd = proxyFixture(t);
    const file = path.join(cwd, "config.example.yaml");
    fs.writeFileSync(
      file,
      stringify({
        "api-keys": {
          "openai-compatibility": [
            {
              name: "relay",
              models: [
                { name: "moonshotai/kimi-k2:free", alias: "kimi-k2" },
                { name: "fixture/source:preview" }
              ]
            }
          ]
        },
        oauth: {
          "model-alias": {
            copilot: [
              { name: "copilot/source:preview", alias: "preview", fork: true }
            ]
          }
        }
      })
    );
    await checkRoute(cwd, "kimi-k2", "resolved", [
      { provider: "relay", model: "moonshotai/kimi-k2:free", priority: 0 }
    ]);
    await checkRoute(cwd, "fixture/source:preview", "resolved", [
      { provider: "relay", model: "fixture/source:preview", priority: 0 }
    ]);
    await Promise.all(
      ["preview", "copilot/source:preview"].map(async (alias) => {
        await checkRoute(cwd, alias, "resolved", [
          {
            provider: "copilot",
            model: "copilot/source:preview",
            priority: null
          }
        ]);
      })
    );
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

await it("checks OAuth route visibility against the TLA+ model", (t) => {
  const cwd = proxyFixture(t);
  const source = "copilot/source";
  const alias = "shared";
  const observations = [];
  for (const fork of [false, true]) {
    for (const excluded of [[], [source], [`${source}-next`], ["*"]]) {
      for (const peerDisabled of [false, true]) {
        const oauth = {
          "model-alias": {
            copilot: [{ name: source, alias, fork }],
            claude: [{ name: "fallback", alias }]
          },
          "excluded-models": {
            copilot: excluded,
            claude: peerDisabled ? ["*"] : []
          }
        };
        fs.writeFileSync(
          path.join(cwd, "config.example.yaml"),
          stringify({ oauth })
        );
        for (const query of [alias, source, "missing"]) {
          const {
            status: code,
            stdout,
            stderr
          } = spawnSync(
            process.execPath,
            ["cliproxyapi/explain-route.ts", query],
            { cwd, encoding: "utf-8" }
          );
          assert.equal(stderr, "");
          const output: unknown = JSON.parse(stdout, (key, value: unknown) =>
            key === "priority" ? undefined : value
          );
          observations.push({
            input: { fork, excluded, peerDisabled, query },
            code,
            output
          });
        }
      }
    }
  }
  fs.writeFileSync(path.join(cwd, "routes.json"), JSON.stringify(observations));
  for (const file of ["OAuthRoutes.tla", "OAuthRoutes.cfg"]) {
    fs.copyFileSync(path.join(import.meta.dirname, file), path.join(cwd, file));
  }
  execFileSync(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve("@tlaplus-plugin/cli/tlc")),
      "-workers",
      "1",
      "-noGenerateSpecTE",
      "OAuthRoutes"
    ],
    {
      cwd,
      stdio: "inherit"
    }
  );
});

await it("classifies every bounded mixture of API, OAuth, disabled and absent routes", (t) => {
  const cwd = proxyFixture(t);
  const states = ["absent", "disabled", "oauth", -1, 0, 2] as const;
  for (const first of states) {
    for (const second of states) {
      for (const third of states) {
        const slots = [first, second, third].map((state, index) => ({
          state,
          provider: `provider-${index}`,
          model: `model-${index}`
        }));
        const api = slots.flatMap(({ state, provider, model }) =>
          typeof state === "number" || state === "disabled"
            ? [
                {
                  name: provider,
                  priority: typeof state === "number" ? state : 0,
                  disabled: state === "disabled",
                  models: [{ name: model, alias: "shared" }]
                }
              ]
            : []
        );
        const oauth = Object.fromEntries(
          slots.flatMap(({ state, provider, model }) =>
            state === "oauth"
              ? [[provider, [{ name: model, alias: "shared" }]]]
              : []
          )
        );
        fs.writeFileSync(
          path.join(cwd, "config.example.yaml"),
          stringify({
            "api-keys": { claude: api },
            oauth: { "model-alias": oauth }
          })
        );
        const ranked = slots.flatMap(({ state, provider, model }) =>
          typeof state === "number"
            ? [{ provider, model, priority: state }]
            : []
        );
        const unranked = slots.flatMap(({ state, provider, model }) =>
          state === "oauth" ? [{ provider, model, priority: null }] : []
        );
        const count = ranked.length + unranked.length;
        const conflict =
          (count > 1 && unranked.length > 0) ||
          ranked.some((route, index) =>
            ranked
              .slice(index + 1)
              .some((peer) => peer.priority === route.priority)
          );
        let status: "disabled" | "unknown" | "ambiguous" | "resolved";
        if (count === 0) {
          status = slots.some(({ state }) => state === "disabled")
            ? "disabled"
            : "unknown";
        } else {
          status = conflict ? "ambiguous" : "resolved";
        }
        const routes =
          unranked.length === 0
            ? ranked.toSorted((left, right) => right.priority - left.priority)
            : [...ranked, ...unranked];
        const result = spawnSync(
          process.execPath,
          ["cliproxyapi/explain-route.ts", "shared"],
          { cwd, encoding: "utf-8" }
        );
        const label = JSON.stringify(slots);
        assert.equal(result.stderr, "", label);
        assert.equal(result.status, status === "resolved" ? 0 : 1, label);
        assert.deepEqual(JSON.parse(result.stdout), { status, routes }, label);
      }
    }
  }
});
