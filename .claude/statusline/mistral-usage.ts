import { setTimeout as delay } from "node:timers/promises";

import type {
  Fetch,
  JsonRecord,
  Metric,
  Snapshot,
  UsageOptions,
  UsageRuntime
} from "./types.ts";

const BUDGET_URL = "https://api.mistral.ai/v1/billing/budget";

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const nowValue = (value: unknown) => {
  if (value instanceof Date) {
    return value.getTime();
  }
  return isFiniteNumber(value) ? value : Date.now();
};

const requestJson = async (
  url: string,
  headers: Record<string, string>,
  fetchFunction: Fetch,
  onUsageError: (() => void) | undefined
): Promise<JsonRecord | null> => {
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
    if (
      typeof response.status === "number" &&
      Number.isFinite(response.status)
    ) {
      if (response.status >= 200 && response.status < 300) {
        try {
          const payload: unknown = await response.json();
          if (isRecord(payload)) {
            return payload;
          }
          onUsageError?.();
        } catch {
          onUsageError?.();
        }
      } else {
        try {
          await Promise.race([
            response.body?.cancel(),
            delay(3000, undefined, { signal: controller.signal })
          ]);
        } catch {
          controller.abort();
        }
        controller.abort();
      }
    }
  } catch {
    controller.abort();
  } finally {
    clearTimeout(timeout);
  }
  return null;
};

const budgetMetric = (
  label: string,
  budget: unknown,
  now: number
): Metric | undefined => {
  const resetAt = Date.parse(
    isRecord(budget) && typeof budget.reset_at === "string"
      ? budget.reset_at
      : ""
  );
  return isRecord(budget) &&
    isFiniteNumber(budget.usage_percentage) &&
    budget.usage_percentage >= 0
    ? {
        label,
        percentage: budget.usage_percentage,
        resetsInMs: Number.isFinite(resetAt) ? Math.max(0, resetAt - now) : 0,
        type: "percentage"
      }
    : undefined;
};

const fetchUsageUncached = async (
  options: UsageOptions = {}
): Promise<Snapshot | undefined> => {
  const credential =
    typeof options.credential === "string" ? options.credential : "";
  const budget = await requestJson(
    BUDGET_URL,
    { Authorization: `Bearer ${credential}` },
    options.fetch ?? globalThis.fetch,
    options.onUsageError
  );
  if (budget === null) {
    options.onUsageError?.();
  }
  const now = nowValue(options.now);
  const metrics =
    budget === null
      ? []
      : [
          budgetMetric("api", budget.api_budget, now),
          budgetMetric("vibe", budget.vibe_budget, now)
        ].filter((metric) => metric !== undefined);
  return metrics.length > 0
    ? { groups: [{ label: "Mistral", metrics }] }
    : undefined;
};

export const fetchUsage = (
  options: UsageOptions,
  { withUsageCache }: Pick<UsageRuntime, "withUsageCache">
): Promise<Snapshot | null | undefined> | undefined => {
  const credential =
    typeof options.credential === "string" ? options.credential : "";
  return credential
    ? withUsageCache("mistral", credential, options, fetchUsageUncached)
    : undefined;
};
