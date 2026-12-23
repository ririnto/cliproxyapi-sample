import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:net";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { it, suite } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { parse, stringify } from "yaml";

const root = path.resolve(import.meta.dirname, "..");

interface Message {
  role: string;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }[];
}

interface UpstreamRequest {
  model: string;
  messages: unknown[];
  stream?: boolean;
  reasoningEffort?: unknown;
  metadata?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const parseUpstreamRequest = (text: string): UpstreamRequest => {
  const value: unknown = JSON.parse(text);
  if (
    !isRecord(value) ||
    typeof value.model !== "string" ||
    !Array.isArray(value.messages)
  ) {
    throw new Error(`unexpected upstream request: ${text}`);
  }
  return {
    model: value.model,
    stream: value.stream === true,
    messages: value.messages.map((message: unknown) => message),
    reasoningEffort: value.reasoning_effort,
    metadata: value.metadata
  };
};

const located = spawnSync("sh", ["-c", "command -v cliproxyapi"], {
  encoding: "utf-8"
});
const proxyBinary = located.status === 0 ? located.stdout.trim() : undefined;

const listeningPort = (server: Server) => {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("server is not listening on a TCP port");
  }
  return address.port;
};

const freePort = async () => {
  const probe = createNetServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = listeningPort(probe);
  probe.close();
  return port;
};

const waitFor = async (
  check: () => Promise<boolean>,
  attempts: number
): Promise<boolean> => {
  if (await check()) {
    return true;
  }
  if (attempts <= 1) {
    return false;
  }
  await delay(100);
  return await waitFor(check, attempts - 1);
};

const upstream = async () => {
  const recorded: UpstreamRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      const body = parseUpstreamRequest(
        Buffer.concat(chunks).toString("utf-8")
      );
      recorded.push(body);
      const common = {
        id: "chatcmpl-upstream",
        created: 1,
        model: body.model
      };
      if (body.stream === true) {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        const events = [
          {
            ...common,
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "ok" },
                finish_reason: null
              }
            ]
          },
          {
            ...common,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
          }
        ];
        response.end(
          `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`
        );
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          ...common,
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "ok" },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        })
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: listeningPort(server),
    recorded,
    close: () => {
      server.close();
    }
  };
};

const proxy = async (t: TestContext, upstreamPort: number) => {
  if (proxyBinary === undefined) {
    throw new Error("cliproxyapi is not installed");
  }
  const directory = fs.mkdtempDisposableSync(
    path.join(os.tmpdir(), "cliproxyapi-sample-test-")
  );
  t.after(() => {
    directory.remove();
  });
  const parsed: unknown = parse(
    fs.readFileSync(path.join(root, "config.example.yaml"), "utf-8")
  );
  if (!isRecord(parsed) || !isRecord(parsed.requests)) {
    throw new Error("config.example.yaml has no requests");
  }
  const apiKeys = parsed["api-keys"];
  const compatible = isRecord(apiKeys)
    ? apiKeys["openai-compatibility"]
    : undefined;
  const mistral: unknown = Array.isArray(compatible)
    ? compatible.find(
        (route: unknown) => isRecord(route) && route.name === "mistral"
      )
    : undefined;
  if (!isRecord(mistral) || !Array.isArray(mistral.models)) {
    throw new Error("config.example.yaml has no Mistral models");
  }
  const port = await freePort();
  const configFile = path.join(directory.path, "config.yaml");
  const provider = (name: string, models: unknown[]) => ({
    name,
    "base-url": `http://127.0.0.1:${upstreamPort}/v1`,
    keys: [{ "api-key": "upstream-test-key" }],
    models
  });
  fs.writeFileSync(
    configFile,
    stringify({
      "config-version": 8,
      server: { host: "127.0.0.1", port },
      access: { "api-keys": [] },
      oauth: { "auth-dir": path.join(directory.path, "auths") },
      management: { "secret-key": "", "disable-control-panel": true },
      observability: {
        logs: { "logging-to-file": false, "request-log": false }
      },
      "api-keys": {
        "openai-compatibility": [
          provider("github_copilot", [
            { name: "github_copilot/gpt-6.2-sol", alias: "gpt-6.2-sol" }
          ]),
          provider("mistral", [
            { name: "mistral-small", alias: "mistral-small" },
            ...mistral.models.map((model: unknown) => model)
          ])
        ]
      },
      requests: parsed.requests
    })
  );
  const child = spawn(proxyBinary, ["-config", configFile, "-local-model"], {
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  child.stdout.on("data", (chunk: Buffer) => {
    log += chunk.toString("utf-8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    log += chunk.toString("utf-8");
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
  });
  const base = `http://127.0.0.1:${port}`;
  const ready = await waitFor(
    async () =>
      await fetch(`${base}/v1/models`)
        .then((response) => response.ok)
        .catch(() => false),
    150
  );
  assert.ok(ready, `proxy did not start:\n${log}`);
  const send = async (
    model: string,
    messages: Message[],
    stream = false,
    reasoningEffort?: string
  ) => {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        stream,
        reasoning_effort: reasoningEffort
      })
    });
    assert.equal(response.status, 200, await response.clone().text());
    return { text: await response.text() };
  };
  const responses = async (model: string, input: Message[]) => {
    const response = await fetch(`${base}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, input })
    });
    assert.equal(response.status, 200, await response.clone().text());
    return { text: await response.text() };
  };
  return { send, responses };
};

const setup = async (t: TestContext) => {
  const server = await upstream();
  t.after(() => {
    server.close();
  });
  const { send, responses } = await proxy(t, server.port);
  return { recorded: server.recorded, send, responses };
};

const environment = [
  { role: "system", content: "system prompt" },
  { role: "user", content: "continue" }
] satisfies Message[];
const trailing = {
  role: "developer",
  content: "<command_sessions>none</command_sessions>"
} satisfies Message;
const blankUser = { role: "user", content: "" } satisfies Message;
const call = {
  id: "call_1",
  type: "function",
  function: { name: "lookup", arguments: "{}" }
} as const;
const toolTurn = [
  { role: "user", content: "continue" },
  { role: "assistant", content: null, tool_calls: [call] },
  { role: "tool", tool_call_id: call.id, content: "result" }
] satisfies Message[];

await suite(
  "Copilot Chat Completions ending with a developer message",
  async () => {
    const skip =
      proxyBinary === undefined ? "cliproxyapi is not installed" : false;

    await it(
      "appends one empty user message after a trailing developer message",
      { skip },
      async (t) => {
        const { recorded, send } = await setup(t);
        const response = await send("gpt-6.2-sol", [...environment, trailing]);
        assert.deepEqual(recorded.at(-1)?.messages, [
          ...environment,
          trailing,
          blankUser
        ]);
        assert.equal(recorded.length, 1);
        assert.match(response.text, /"content":"ok"/u);
      }
    );

    await it("does the same for a streaming request", { skip }, async (t) => {
      const { recorded, send } = await setup(t);
      const response = await send(
        "gpt-6.2-sol",
        [...environment, trailing],
        true
      );
      assert.deepEqual(recorded.at(-1)?.messages, [
        ...environment,
        trailing,
        blankUser
      ]);
      assert.match(response.text, /^data: /mu);
    });

    await it(
      "does the same for a Responses API request",
      { skip },
      async (t) => {
        const { recorded, responses } = await setup(t);
        await responses("gpt-6.2-sol", [...environment, trailing]);
        assert.deepEqual(recorded.at(-1)?.messages, [
          ...environment,
          trailing,
          blankUser
        ]);
      }
    );

    await it(
      "keeps a developer message that follows tool results in place",
      { skip },
      async (t) => {
        const { recorded, send } = await setup(t);
        const messages = [...environment, ...toolTurn, trailing];
        await send("gpt-6.2-sol", messages);
        assert.deepEqual(recorded.at(-1)?.messages, [...messages, blankUser]);
      }
    );

    await it(
      "leaves requests that already end with a user or tool message unchanged",
      { skip },
      async (t) => {
        const { recorded, send } = await setup(t);
        await send("gpt-6.2-sol", environment);
        assert.deepEqual(recorded.at(-1)?.messages, environment);
        const withTools = [...environment, ...toolTurn];
        await send("gpt-6.2-sol", withTools);
        assert.deepEqual(recorded.at(-1)?.messages, withTools);
      }
    );

    await it(
      "maps Mistral reasoning efforts and accounts for Vibe requests",
      { skip },
      async (t) => {
        const { recorded, send } = await setup(t);
        const cases = ["mistral-5-flash", "mistral-5-nano"].flatMap((model) =>
          Object.entries({
            low: "low",
            medium: "high",
            high: "high",
            xhigh: "max",
            max: "max"
          }).map(([requested, expected]) => ({ model, requested, expected }))
        );
        await Promise.all(
          cases.map(async ({ model, requested, expected }) => {
            const messages: Message[] = [{ role: "user", content: requested }];
            await send(model, messages, false, requested);
            const request = recorded.find(
              (item) =>
                item.model === model &&
                item.messages.some(
                  (message) =>
                    isRecord(message) && message.content === requested
                )
            );
            assert.equal(request?.reasoningEffort, expected);
            assert.deepEqual(request?.metadata, { call_source: "vibe_code" });
          })
        );
      }
    );

    await it("leaves other providers unchanged", { skip }, async (t) => {
      const { recorded, send } = await setup(t);
      const messages = [...environment, trailing];
      await send("mistral-small", messages);
      assert.deepEqual(recorded.at(-1)?.messages, messages);
    });
  }
);
