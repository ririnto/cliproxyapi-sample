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

const root = path.resolve(import.meta.dirname, "..");
const binary = spawnSync("sh", ["-c", "command -v cliproxyapi"], {
  encoding: "utf-8"
}).stdout.trim();
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const modelIds = ["gpt-6.1-terra", "gpt-6.1-sol", "gpt-6.2-sol"];

await it("advertises persistent mode and its turn budget in the local Codex picker", () => {
  const catalog: unknown = JSON.parse(
    fs.readFileSync(path.join(root, ".codex/model_catalog.json"), "utf-8")
  );
  assert.ok(isRecord(catalog) && Array.isArray(catalog.models));
  for (const id of modelIds) {
    const model: unknown = catalog.models.find(
      (entry: unknown) => isRecord(entry) && entry.slug === id
    );
    assert.ok(
      isRecord(model) && Array.isArray(model.supported_reasoning_levels),
      id
    );
    assert.ok(
      model.supported_reasoning_levels.some(
        (level: unknown) => isRecord(level) && level.effort === "persistent"
      ),
      id
    );
    assert.ok(
      isRecord(model.model_messages) &&
        isRecord(model.model_messages.persistent_turn_budget),
      id
    );
  }
});

await it(
  "routes persistent to medium while preserving ordinary efforts",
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
    const sample: unknown = parse(
      fs.readFileSync(path.join(root, "config.example.yaml"), "utf-8")
    );
    assert.ok(isRecord(sample));
    const configFile = path.join(directory.path, "config.yaml");
    fs.writeFileSync(
      configFile,
      stringify({
        "config-version": 8,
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
              models: modelIds.map((id) => ({
                name: `openai/${id}`,
                alias: id,
                thinking: {
                  levels: ["low", "medium", "high", "xhigh", "max"],
                  modes: ["persistent"]
                }
              }))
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
      assert.ok(
        captured !== undefined && isRecord(captured.reasoning),
        `Missing reasoning for ${model}/${effort}: ${JSON.stringify(captured)}`
      );
      assert.equal(
        captured.reasoning.effort,
        effort === "disabled" ? "medium" : effort,
        `${model}/${effort}`
      );
      assert.equal(captured.model, `openai/${model}`);
      await sendCases(index + 1);
    };
    await sendCases();
  }
);
