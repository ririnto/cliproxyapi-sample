import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import { createServer as createProbe } from "node:net";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { parse, stringify } from "yaml";

import {
  withPersistentModels,
  withPersistentProviderModels
} from "../.codex/persistent-models.ts";

const root = path.resolve(import.meta.dirname, "..");
const binary = spawnSync("sh", ["-c", "command -v cliproxyapi"], {
  encoding: "utf-8"
}).stdout.trim();
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

await it(
  "routes persistent to medium while retaining ordinary efforts and other models",
  { skip: binary === "" ? "cliproxyapi is not installed" : false },
  async (t) => {
    using directory = fs.mkdtempDisposableSync(
      path.join(os.tmpdir(), "persistent-routing-")
    );
    const recorded: Record<string, unknown>[] = [];
    const upstream = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString());
        assert.ok(isRecord(body));
        recorded.push(body);
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.end(
          `data: ${JSON.stringify({ type: "response.completed", response: { id: "resp_mock", object: "response", status: "completed", model: body.model, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })}\n\n`
        );
      });
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    t.after(() => {
      upstream.close();
    });
    const address = upstream.address();
    assert.ok(address !== null && typeof address !== "string");
    const probe = createProbe();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const proxyAddress = probe.address();
    assert.ok(proxyAddress !== null && typeof proxyAddress !== "string");
    const closed = once(probe, "close");
    probe.close();
    await closed;
    const catalogPath = path.join(root, ".codex/proxy_model_catalog.json");
    const catalog: unknown = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));
    assert.ok(isRecord(catalog) && Array.isArray(catalog.models));
    const providerPath = path.join(root, ".codex/proxy_provider_catalog.json");
    const providers: unknown = JSON.parse(
      fs.readFileSync(providerPath, "utf-8")
    );
    assert.ok(isRecord(providers) && Array.isArray(providers["codex-pro"]));
    const providerModels: unknown[] = providers["codex-pro"];
    const modelIds = ["gpt-6.1-terra", "gpt-6.1-sol", "gpt-6.2-sol"];
    const samplePath = fs.existsSync(path.join(root, "config.example.yaml"))
      ? "config.example.yaml"
      : "cliproxyapi/config.example.yaml";
    const sample: unknown = parse(
      fs.readFileSync(path.join(root, samplePath), "utf-8")
    );
    assert.ok(isRecord(sample));
    const upstreamNames = new Map<string, string>();
    const configFile = path.join(directory.path, "config.yaml");
    fs.writeFileSync(
      configFile,
      stringify({
        "config-version": 8,
        models: { catalog: providerPath, "codex-catalog": catalogPath },
        server: { host: "127.0.0.1", port: proxyAddress.port },
        access: { "api-keys": [] },
        oauth: { "auth-dir": path.join(directory.path, "auth") },
        management: { "disable-control-panel": true },
        requests: sample.requests,
        "api-keys": {
          codex: [
            {
              name: "openai",
              "base-url": `http://127.0.0.1:${address.port}/v1`,
              keys: [{ "api-key": "mock-key" }],
              models: modelIds.map((id) => {
                const providerModel = providerModels.find(
                  (entry: unknown) => isRecord(entry) && entry.id === id
                );
                assert.ok(
                  isRecord(providerModel) && isRecord(providerModel.thinking)
                );
                const groups = isRecord(sample["api-keys"])
                  ? sample["api-keys"].codex
                  : undefined;
                const group: unknown = Array.isArray(groups)
                  ? groups.find(
                      (entry: unknown) =>
                        isRecord(entry) && entry.name === "openai"
                    )
                  : undefined;
                const configuredModel: unknown =
                  isRecord(group) && Array.isArray(group.models)
                    ? group.models.find(
                        (entry: unknown) =>
                          isRecord(entry) && entry.alias === id
                      )
                    : undefined;
                const configured = isRecord(configuredModel)
                  ? configuredModel
                  : { name: id, alias: id, thinking: providerModel.thinking };
                assert.equal(typeof configured.name, "string");
                upstreamNames.set(id, String(configured.name));
                return configured;
              })
            }
          ]
        }
      })
    );
    const child = spawn(binary, ["-config", configFile, "-local-model"], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let logs = "";
    child.stdout.on("data", (chunk: Buffer) => {
      logs += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      logs += chunk.toString();
    });
    t.after(async () => {
      if (child.exitCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
    });
    const base = `http://127.0.0.1:${proxyAddress.port}`;
    const waitFor = async (attempts: number): Promise<boolean> => {
      const ready = await fetch(`${base}/v1/models`)
        .then((response) => response.ok)
        .catch(() => false);
      if (ready || attempts === 0) {
        return ready;
      }
      await delay(100);
      return await waitFor(attempts - 1);
    };
    const ready = await waitFor(100);
    assert.ok(ready, logs);
    const waitForCatalog = async (attempts: number): Promise<unknown> => {
      const listing = await fetch(`${base}/v1/models?client_version=0.180.0`);
      const listed: unknown = await listing.json();
      const models: unknown[] =
        isRecord(listed) && Array.isArray(listed.models) ? listed.models : [];
      const active = modelIds.every((id) =>
        models.some(
          (model) =>
            isRecord(model) &&
            model.slug === id &&
            Array.isArray(model.supported_reasoning_levels) &&
            model.supported_reasoning_levels.some(
              (level: unknown) =>
                isRecord(level) && level.effort === "persistent"
            )
        )
      );
      if (active || attempts === 0) {
        return listed;
      }
      await delay(100);
      return await waitForCatalog(attempts - 1);
    };
    const listed = await waitForCatalog(50);
    assert.ok(isRecord(listed) && Array.isArray(listed.models));
    for (const id of modelIds) {
      const model: unknown = listed.models.find(
        (entry: unknown) => isRecord(entry) && entry.slug === id
      );
      assert.ok(
        isRecord(model) && Array.isArray(model.supported_reasoning_levels)
      );
      assert.ok(
        model.supported_reasoning_levels.some(
          (level: unknown) => isRecord(level) && level.effort === "persistent"
        ),
        `${id} is missing runtime persistent support`
      );
      assert.ok(
        isRecord(model.model_messages) &&
          isRecord(model.model_messages.persistent_turn_budget),
        `${id} is missing its runtime turn budget`
      );
    }

    const cases = modelIds.flatMap((model) =>
      ["low", "medium", "high", "xhigh", "max", "disabled"].map((effort) => ({
        model,
        effort
      }))
    );
    const sendCases = async (index = 0): Promise<void> => {
      const entry = cases[index];
      if (entry === undefined) {
        return;
      }
      const { model, effort } = entry;
      const response = await fetch(`${base}/v1/responses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          input: [{ role: "user", content: "test" }],
          reasoning: { effort },
          stream: false
        })
      });
      assert.equal(response.status, 200, await response.text());
      const captured = recorded.at(-1);
      assert.ok(captured !== undefined && isRecord(captured.reasoning));
      assert.equal(
        captured.reasoning.effort,
        effort === "disabled" ? "medium" : effort,
        `${model}/${effort}`
      );
      assert.equal(captured.model, upstreamNames.get(model));
      await sendCases(index + 1);
    };
    await sendCases();
  }
);

await it("adds only persistent capability and its required budget without replacing ordinary metadata", () => {
  const budget = {
    instructions: "Continue the task",
    deadline_template: "Deadline {{ deadline }}",
    budget_seconds: 86_400
  };
  const source = [
    {
      slug: "template",
      supported_reasoning_levels: [
        { effort: "persistent", description: "Persistent" }
      ],
      model_messages: { persistent_turn_budget: budget }
    },
    {
      slug: "target",
      supported_reasoning_levels: [
        { effort: "low", description: "Low" },
        { effort: "high", description: "High" }
      ],
      model_messages: {
        persistent_instructions: "Keep working",
        other: "retained"
      }
    },
    {
      slug: "other",
      supported_reasoning_levels: [{ effort: "medium", description: "Medium" }]
    },
    {
      slug: "missing-instructions",
      supported_reasoning_levels: [{ effort: "medium", description: "Medium" }],
      model_messages: { persistent_instructions: null }
    }
  ];
  const before = structuredClone(source);
  const policy = {
    models: [
      { slug: "target", modes: ["persistent"] },
      { slug: "missing-instructions", modes: ["persistent"] }
    ]
  };
  const result = withPersistentModels(source, policy);
  assert.deepEqual(source, before);
  assert.deepEqual(result[0], source[0]);
  assert.deepEqual(result[2], source[2]);
  assert.deepEqual(
    result[1].supported_reasoning_levels.slice(0, -1),
    source[1].supported_reasoning_levels
  );
  assert.deepEqual(result[1].model_messages, {
    ...source[1].model_messages,
    persistent_turn_budget: budget
  });
  assert.deepEqual(result[3].model_messages, {
    persistent_instructions: "Keep working",
    persistent_turn_budget: budget
  });
  assert.deepEqual(withPersistentModels(result, policy), result);
  const providers = {
    "codex-pro": [
      { id: "target", thinking: { levels: ["low", "high"], modes: ["ultra"] } }
    ],
    claude: [{ id: "target", thinking: { levels: ["high"] } }]
  };
  assert.deepEqual(withPersistentProviderModels(providers, policy), {
    ...providers,
    "codex-pro": [
      {
        id: "target",
        thinking: { levels: ["low", "high"], modes: ["ultra", "persistent"] }
      }
    ]
  });
  assert.throws(
    () =>
      withPersistentModels(source, {
        models: [{ slug: "target", modes: ["direct"] }]
      }),
    /Expected modes/u
  );
});
