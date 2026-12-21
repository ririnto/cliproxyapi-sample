import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delayMs } from "node:timers/promises";

import type { ProviderUpdate } from "./statusline/codex-footer.ts";
import {
  display,
  isRecord,
  list,
  record,
  renderFooter,
  renderProvider
} from "./statusline/codex-footer.ts";
import type { UsageRuntime } from "./statusline/types.ts";
import {
  CODEX_CONTENTION_WAIT_MS,
  withCodexUsageCache
} from "./statusline/usage-cache.ts";

type RefreshMessage = ProviderUpdate | { providerCount: number };

const responseBudgetMs = 800;

/** @type {UsageRuntime["requestJson"]} */
const requestJson: UsageRuntime["requestJson"] = async (
  url,
  headers,
  fetchFunction,
  onUsageError
) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, 3000);
  try {
    const response = await fetchFunction(url, {
      headers,
      method: "GET",
      signal: controller.signal
    });
    if (!Number.isFinite(response.status)) {
      return { status: undefined };
    }
    if (response.status < 200 || response.status >= 300) {
      try {
        await Promise.race([
          response.body?.cancel(),
          delayMs(3000, undefined, { signal: controller.signal })
        ]);
      } catch {
        if ((process.env.STATUSLINE_DEBUG ?? "") !== "") {
          console.error(
            `[statusline-usage] Failed to cancel HTTP ${response.status} response body.`
          );
        }
      }
      controller.abort();
      return { status: response.status };
    }
    try {
      /**
       * @type {unknown}
       */
      const payload: unknown = await response.json();
      if (!isRecord(payload)) {
        onUsageError?.();
        return { status: response.status };
      }
      return { payload, status: response.status };
    } catch {
      onUsageError?.();
      return { status: response.status };
    }
  } catch {
    return { status: undefined };
  } finally {
    clearTimeout(timeout);
  }
};

const usageRuntime = { withUsageCache: withCodexUsageCache, requestJson };

/**
 * @param {unknown} rawProvider - One entry from the Codex provider list.
 */
const collectProvider = async (rawProvider: unknown, index: number) => {
  const noUsage: ProviderUpdate = {
    index,
    key: null,
    rows: null,
    fetchedAt: null
  };
  const { module, name, credentialEnv, enabled, showAbove } =
    record(rawProvider);
  if (
    enabled === false ||
    typeof name !== "string" ||
    typeof module !== "string" ||
    path.basename(module) !== module ||
    !module.endsWith(".ts")
  ) {
    process.send?.(noUsage);
    return;
  }
  const credential =
    typeof credentialEnv === "string" ? process.env[credentialEnv] : undefined;
  if (
    typeof credentialEnv === "string" &&
    (credential === undefined || credential.length === 0)
  ) {
    process.send?.(noUsage);
    return;
  }
  try {
    const { fetchUsage } = record(
      await import(new URL(`statusline/${module}`, import.meta.url).href)
    );
    if (typeof fetchUsage === "function") {
      let cacheKey: string | null = null;
      const publish = (key: string | null, snapshot: unknown) => {
        cacheKey = key;
        if (process.connected) {
          process.send?.(renderProvider(index, key, snapshot, name, showAbove));
        }
      };
      const snapshot: unknown = await Reflect.apply(fetchUsage, undefined, [
        { credential, onCachedUsage: publish },
        usageRuntime
      ]);
      publish(cacheKey, snapshot);
    } else {
      process.send?.(noUsage);
    }
  } catch {
    if (process.env.STATUSLINE_DEBUG === "1") {
      console.error("[statusline] provider usage unavailable");
    }
  }
};

const collectAddons = async () => {
  let providers: unknown[] | null = null;
  try {
    providers = list(
      JSON.parse(
        await readFile(
          new URL("statusline/providers.json", import.meta.url),
          "utf-8"
        )
      )
    );
  } catch {
    if (process.env.STATUSLINE_DEBUG === "1") {
      console.error("[statusline] provider registry unavailable");
    }
  }
  if (providers !== null) {
    process.send?.({
      providerCount: providers.length
    } satisfies RefreshMessage);
    await Promise.all(providers.map(collectProvider));
  }
};

/**
 * @param {unknown} cwd - Active thread working directory.
 */
const workspaceBranch = async (cwd: unknown) => {
  if (typeof cwd !== "string" || cwd.length === 0) {
    return "";
  }
  try {
    const git = spawn("git", ["branch", "--show-current"], {
      cwd,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 150
    });
    let stdout = "";
    git.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 4096) {
        git.kill("SIGKILL");
      }
    });
    const result: unknown[] = await once(git, "close");
    const [code] = result;
    return code === 0 ? display(stdout.trim()) : "";
  } catch {
    return "";
  }
};

const uri = "ui://my-statusline/footer";
const stateKey = "com.openai/codex-statusline-state";
const tool = {
  name: "statusline",
  title: "Statusline",
  inputSchema: { type: "object", properties: {} },
  _meta: {
    "openai/ui": { entrypoints: [{ type: "statusline", resourceUri: uri }] }
  }
};
const resource = { name: "footer", uri, mimeType: "application/json" };

const reportAddonFailure = () => {
  if (process.env.STATUSLINE_DEBUG === "1") {
    console.error("[statusline] provider usage collection unavailable");
  }
};

const runServer = async () => {
  let refreshReady: Promise<void> | null = null;
  let nextRefresh = 0;
  const providers: ProviderUpdate[] = [];
  const refreshAddons = async () => {
    if (refreshReady === null && performance.now() >= nextRefresh) {
      const ready = Promise.withResolvers<undefined>();
      const reported = new Set<number>();
      const collect = async () => {
        const child = fork(import.meta.filename, ["--refresh-usage"], {
          detached: true,
          stdio: ["ignore", "ignore", "ignore", "ipc"]
        });
        child.on("message", (update: RefreshMessage) => {
          if ("providerCount" in update) {
            providers.length = update.providerCount;
          } else {
            const previous = providers[update.index];
            if (
              update.rows !== null ||
              update.key !== (previous?.key ?? null)
            ) {
              providers[update.index] = update;
            }
            reported.add(update.index);
            if (
              reported.size === providers.length &&
              providers.some(({ rows }) => rows !== null && rows.length > 0)
            ) {
              ready.resolve(undefined);
            }
          }
        });
        child.channel?.unref();
        child.unref();
        await once(child, "close");
      };
      refreshReady = ready.promise;
      collect()
        .catch(reportAddonFailure)
        .finally(() => {
          nextRefresh = performance.now() + 15_000;
          refreshReady = null;
          ready.resolve(undefined);
        })
        .catch(reportAddonFailure);
    }
    await refreshReady;
  };
  const readFooter = async (state: unknown, deadline: number) => {
    let branch = "";
    const lookupBranch = async () => {
      branch = await workspaceBranch(
        record(record(record(state).thread).workspace).cwd
      );
    };
    const timer = new AbortController();
    try {
      await Promise.race([
        delayMs(Math.max(0, deadline - performance.now()), undefined, {
          signal: timer.signal
        }),
        Promise.all([lookupBranch(), refreshAddons()])
      ]);
    } finally {
      timer.abort();
    }
    const now = Date.now();
    return {
      contents: [
        {
          uri,
          mimeType: resource.mimeType,
          text: JSON.stringify(renderFooter(state, branch, providers, now))
        }
      ]
    };
  };
  /**
   * @param {string} method - MCP request method.
   * @param {unknown} rawParams - MCP request parameters.
   */
  const respond = async (
    method: string,
    rawParams: unknown,
    deadline: number
  ) => {
    const params = record(rawParams);
    switch (method) {
      case "initialize": {
        return {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "statusline", version: "2.0" }
        };
      }
      case "ping": {
        return {};
      }
      case "tools/list": {
        return { tools: [tool] };
      }
      case "tools/call": {
        return params.name === tool.name
          ? {
              content: [
                { type: "text", text: `The statusline resource is ${uri}.` }
              ]
            }
          : null;
      }
      case "resources/list": {
        return { resources: [resource] };
      }
      case "resources/templates/list": {
        return { resourceTemplates: [] };
      }
      case "resources/read": {
        return params.uri === uri
          ? await readFooter(record(params._meta)[stateKey], deadline)
          : null;
      }
      default: {
        return null;
      }
    }
  };
  const handleRequest = async (line: string) => {
    const deadline = performance.now() + responseBudgetMs;
    let request: Record<string, unknown> | null = null;
    let reply = null;
    try {
      request = record(JSON.parse(line));
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error;
      }
      reply = { error: { code: -32_700, message: "Parse error" } };
    }
    if (request !== null) {
      if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
        reply = { error: { code: -32_600, message: "Invalid request" } };
      } else if (Object.hasOwn(request, "id")) {
        const result = await respond(request.method, request.params, deadline);
        if (result !== null) {
          reply = { result };
        } else if (
          request.method === "resources/read" ||
          request.method === "tools/call"
        ) {
          reply = { error: { code: -32_602, message: "Invalid parameters" } };
        } else {
          reply = { error: { code: -32_601, message: "Method not found" } };
        }
      }
    }
    if (reply !== null) {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: request?.id ?? null, ...reply })}\n`
      );
    }
  };
  for await (const line of createInterface({
    input: process.stdin,
    crlfDelay: Number.POSITIVE_INFINITY
  })) {
    handleRequest(line).catch(() => {
      if (process.env.STATUSLINE_DEBUG === "1") {
        console.error("[statusline] MCP response unavailable");
      }
    });
  }
};

if (process.argv[2] === "--refresh-usage") {
  process.on("error", reportAddonFailure);
  setTimeout(() => process.exit(1), CODEX_CONTENTION_WAIT_MS + 20_000).unref();
  try {
    await collectAddons();
  } finally {
    if (process.connected) {
      process.disconnect?.();
    }
  }
} else {
  await runServer();
}
