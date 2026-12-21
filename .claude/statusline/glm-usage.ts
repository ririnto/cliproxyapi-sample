const USAGE_URL = "https://api.z.ai/api/monitor/usage/quota/limit";

const isRecord = (value: unknown): value is import("./types.ts").JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const nowValue = (value: unknown) => {
  if (value instanceof Date) {
    return value.getTime();
  }
  return isFiniteNumber(value) ? value : Date.now();
};

const resetAfter = (timestamp: unknown, now: number) =>
  isFiniteNumber(timestamp) && timestamp > 0
    ? Math.max(0, Math.trunc(timestamp - now))
    : 0;

const percentageMetric = (
  label: string,
  percentage: unknown,
  resetsInMs: number
): import("./types.ts").Metric | undefined =>
  isFiniteNumber(percentage) && percentage >= 0 && percentage <= 100
    ? {
        label,
        percentage,
        resetsInMs: Math.max(0, resetsInMs || 0),
        type: "percentage"
      }
    : undefined;

const snapshot = (
  metrics: (import("./types.ts").Metric | undefined)[],
  label: string | undefined
) => {
  const validMetrics = metrics.filter((metric) => metric !== undefined);
  return validMetrics.length
    ? {
        groups: [
          label !== undefined && label !== ""
            ? { label, metrics: validMetrics }
            : { metrics: validMetrics }
        ]
      }
    : undefined;
};

const TIER_LABELS: Record<string, string> = {
  lite: "Lite",
  max: "Max",
  pro: "Pro"
};

const fetchUsageData = async (
  credential: string,
  options: import("./types.ts").UsageOptions,
  requestJson: import("./types.ts").UsageRuntime["requestJson"]
) => {
  const { payload } = await requestJson(
    USAGE_URL,
    {
      Authorization: `Bearer ${credential}`,
      "Content-Type": "application/json"
    },
    options.fetch ?? globalThis.fetch,
    options.onUsageError
  );
  const data = isRecord(payload?.data) ? payload.data : null;
  const successful = Boolean(payload?.success);
  const limits: unknown[] | null =
    successful && Array.isArray(data?.limits) ? data.limits : null;
  if (limits === null) {
    options.onUsageError?.();
  }
  const now = nowValue(options.now);
  const metrics = (limits ?? [])
    .filter(isRecord)
    .filter(
      (limit) =>
        (limit.type === "TOKENS_LIMIT" || limit.type === "CREDIT_LIMIT") &&
        ((limit.unit === 3 && limit.number === 5) ||
          (limit.unit === 6 && limit.number === 1))
    )
    .map((limit) =>
      percentageMetric(
        limit.unit === 3 ? "5h" : "7d",
        limit.percentage,
        resetAfter(limit.nextResetTime, now)
      )
    );
  const level =
    typeof data?.level === "string"
      ? TIER_LABELS[data.level.toLowerCase()]
      : undefined;
  return snapshot(
    metrics,
    level === undefined || level === "" ? undefined : `Z.AI (${level})`
  );
};

export const fetchUsage = async (
  options: import("./types.ts").UsageOptions,
  { withUsageCache, requestJson }: import("./types.ts").UsageRuntime
) => {
  const credential =
    typeof options.credential === "string" ? options.credential : "";
  return credential
    ? await withUsageCache(
        "zai",
        credential,
        options,
        async (cachedOptions) =>
          await fetchUsageData(credential, cachedOptions, requestJson)
      )
    : undefined;
};
