import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const log = process.env.FIXTURE_LOG ?? "";
if (process.argv[2] === "--refresh-usage") {
  process.once("SIGTERM", () => process.exit(0));
  process.once("exit", () => {
    appendFileSync(log, `exit ${process.pid}\n`);
  });
  appendFileSync(log, `worker ${process.pid}\n`);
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
  await delay(Number(process.env.FIXTURE_DELAY ?? 0), undefined, {
    signal: options?.signal ?? undefined
  });
  return Response.json({
    base_resp: { status_code: 0 },
    model_remains: [
      {
        model_name: "MiniMax-M*",
        current_interval_total_count: 100,
        current_interval_usage_count: 100 - Number(process.env.FIXTURE_USED),
        remains_time: 10_000_000
      }
    ]
  });
};
