import fs, { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { mock } from "node:test";
import {
  setInterval as interval,
  setTimeout as delay
} from "node:timers/promises";

const log = process.env.FIXTURE_LOG ?? "";
if (
  process.env.FIXTURE_PAUSE_DEADLINE === "1" &&
  process.argv[2] !== "--refresh-usage"
) {
  mock.timers.enable({ apis: ["setTimeout"] });
  syncBuiltinESMExports();
}

if (process.argv[2] === "--refresh-usage") {
  process.once("SIGTERM", () => process.exit(0));
  process.once("exit", () => {
    appendFileSync(log, `exit ${process.pid}\n`);
  });
  appendFileSync(log, `worker ${process.pid}\n`);
  if (process.env.FIXTURE_SCRATCH_FAILURE === "1") {
    const { writeFileSync } = fs;
    fs.writeFileSync = (...args) => {
      const [file] = args;
      if (typeof file === "string") {
        const directory = path.dirname(file);
        if (
          path.basename(directory).startsWith("codex-usage-recovery-") &&
          fs.existsSync(directory)
        ) {
          appendFileSync(log, "scratch-write-failure\n");
          throw new Error("Synthetic scratch write failure");
        }
      }
      writeFileSync(...args);
    };
    syncBuiltinESMExports();
  }
}

const { now } = Date;
Date.now = () => now() - Number(process.env.FIXTURE_AGE ?? 0);
globalThis.fetch = async (url, options) => {
  const authorization = new Headers(options?.headers).get("authorization");
  let endpoint: string;
  if (typeof url === "string") {
    endpoint = url;
  } else if (url instanceof URL) {
    endpoint = url.href;
  } else {
    endpoint = url.url;
  }
  if (
    endpoint !==
      "https://api.minimax.io/v1/api/openplatform/coding_plan/remains" ||
    authorization !== `Bearer ${process.env.MINIMAX_API_KEY}`
  ) {
    appendFileSync(log, "unexpected request\n");
    throw new Error("Unexpected provider request");
  }
  appendFileSync(log, "fetch\n");
  const release = process.env.FIXTURE_RELEASE ?? "";
  const signal = options?.signal ?? undefined;
  if (release === "") {
    await delay(Number(process.env.FIXTURE_DELAY ?? 0), undefined, { signal });
  } else {
    for await (const file of interval(25, release, {
      signal: AbortSignal.timeout(5000)
    })) {
      if (fs.existsSync(file)) {
        break;
      }
    }
  }
  return Response.json({
    base_resp: { status_code: 0 },
    model_remains: [
      {
        model_name: "MiniMax-M*",
        remains_time: 10_000_000,
        ...JSON.parse(process.env.FIXTURE_QUOTA ?? "{}")
      }
    ]
  });
};
