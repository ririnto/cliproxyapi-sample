import path from "node:path";
import { stripVTControlCharacters } from "node:util";

/**
 * @param {unknown} value Candidate JSON object.
 * @returns {value is Record<string, unknown>} Result.
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {unknown} value Value to read as a JSON object.
 */
export const record = (value: unknown) => (isRecord(value) ? value : {});

/**
 * @param {unknown} value Value to read as an array.
 * @returns {unknown[]} Result.
 */
export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/**
 * @param {unknown} value Candidate numeric value.
 * @returns {value is number} Whether the value is finite.
 */
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const neutral = "#999999";

const dim = "#84909C";

/**
 * @param {unknown} value Candidate numeric value.
 */
const finite = (value: unknown) => (isFiniteNumber(value) ? value : null);

/**
 * @param {unknown} value Text from a status snapshot or addon.
 */
export const display = (value: unknown) =>
  typeof value === "string"
    ? stripVTControlCharacters(value)
        .replaceAll(/[\p{Cc}\u{2028}\u{2029}]/gu, " ")
        .slice(0, 180)
    : "";

/**
 * @param {number} value Count to display.
 */
const count = (value: number) => {
  if (value >= 1_000_000) {
    return `${Number((value / 1_000_000).toFixed(1))}M`;
  }
  return value >= 1000
    ? `${Number((value / 1000).toFixed(1))}k`
    : String(Number(value.toFixed(1)));
};

/**
 * @param {number} minutes Duration in minutes.
 */
const duration = (minutes: number) => {
  const hours = Math.floor((minutes % 1440) / 60);
  if (minutes >= 1440) {
    return `${Math.floor(minutes / 1440)}d${hours > 0 ? `${hours}h` : ""}`;
  }
  const remainder = minutes % 60;
  return hours > 0
    ? `${hours}h${remainder > 0 ? `${remainder}m` : ""}`
    : `${remainder}m`;
};

type Span =
  | string
  | {
      type: "text";
      props: { color: string; weight: "bold" | "normal" };
      children: [string];
    };

interface QuotaWindow {
  period: string;
  used: number;
  resetsAt: number;
}
interface ProviderRow {
  spans: (Span | { resetsAtMs: number })[];
  codexWindows: QuotaWindow[];
}

export interface ProviderUpdate {
  index: number;
  key: string | null;
  rows: ProviderRow[] | null;
  fetchedAt: number | null;
}

/**
 * @param {string} value Text to display.
 * @param {string} color Foreground color.
 * @param {"bold" | "normal"} weight Text weight.
 * @returns {Span} Result.
 */
const colored = (
  value: string,
  color: string,
  weight: "bold" | "normal" = "normal"
): Span => ({
  type: "text",
  props: { color, weight },
  children: [value]
});

/**
 * @param {string} value Allowance or context to display.
 * @param {number} percent Percentage of the total allowance remaining.
 * @returns {Span} Result.
 */
const quota = (value: string, percent: number): Span => {
  if (percent < 10) {
    return colored(value, "#E990A9");
  }
  return colored(value, percent < 30 ? "#F2B590" : "#ABDFA7");
};

/**
 * @param {Record<string, unknown>} metric Normalized provider metric.
 */
const allowance = (metric: Record<string, unknown>) => {
  if (metric.type === "credit") {
    const remaining = finite(metric.remaining);
    if (remaining !== null) {
      const value =
        metric.currency === "USD"
          ? `$${remaining.toFixed(2)}`
          : count(remaining);
      return {
        span: colored(value, neutral),
        usedPercent: 100
      };
    }
  }
  if (metric.type === "percentage") {
    const used = finite(metric.percentage);
    if (used !== null) {
      const left = Math.max(0, 100 - used);
      return {
        span: quota(`${Number(left.toFixed(1))}% left`, left),
        usedPercent: used
      };
    }
  }
  const used = finite(metric.used);
  const total = finite(metric.total);
  if (
    (metric.type === "usage" || metric.type === "budget") &&
    used !== null &&
    total !== null &&
    total > 0
  ) {
    const left = Math.max(0, total - used);
    const value =
      metric.type === "budget" ? `$${used.toFixed(2)}` : count(used);
    const maximum =
      metric.type === "budget" ? `$${total.toFixed(2)}` : count(total);
    return {
      span: quota(`${value}/${maximum}`, (left * 100) / total),
      usedPercent: (used * 100) / total
    };
  }
  return null;
};

/**
 * @param {unknown} rawGroup Provider group received from a collector.
 * @param {string} name Configured provider name.
 * @param {number} showAbove Minimum percentage used.
 * @returns {ProviderRow[]} Result.
 */
const renderGroup = (
  rawGroup: unknown,
  name: string,
  showAbove: number
): ProviderRow[] => {
  const group = record(rawGroup);
  const groupLabel = display(group.label).replace(
    /\s+\((?:Pro|Individual)\)$/u,
    ""
  );
  const now = Date.now();
  const metrics = list(group.metrics)
    .flatMap((rawMetric) => {
      const metric = record(rawMetric);
      const label = display(metric.label);
      const remaining = allowance(metric);
      if (
        label.length === 0 ||
        remaining === null ||
        remaining.usedPercent < showAbove
      ) {
        return [];
      }
      const reset = finite(metric.resetsInMs);
      const resetsAtMs = reset !== null && reset > 0 ? now + reset : null;
      const window =
        group.deduplicateWithNativeQuota === true &&
        metric.type === "percentage" &&
        resetsAtMs !== null
          ? {
              period: label,
              used: remaining.usedPercent,
              resetsAt: resetsAtMs / 1000
            }
          : null;
      return [
        {
          label,
          remaining: remaining.span,
          resetsAtMs,
          window
        }
      ];
    })
    .slice(0, 4);
  if (metrics.length === 0) {
    return [];
  }
  return [
    {
      spans: [
        colored(groupLabel || name, "#A6BED3"),
        ...metrics.flatMap(
          ({ label: metricLabel, remaining, resetsAtMs }, index) => [
            index === 0 ? "\u00A0\u00A0" : colored(" · ", dim),
            colored(`${metricLabel} `, neutral),
            remaining,
            resetsAtMs === null ? colored("", dim) : { resetsAtMs }
          ]
        )
      ],
      codexWindows: metrics.flatMap(({ window }) =>
        window === null ? [] : [window]
      )
    }
  ];
};

export const renderProvider = (
  index: number,
  key: string | null,
  snapshot: unknown,
  name: string,
  showAbove: unknown
): ProviderUpdate => ({
  index,
  key,
  fetchedAt: finite(record(snapshot).fetchedAt),
  rows: isRecord(snapshot)
    ? list(snapshot.groups)
        .slice(0, 12)
        .flatMap((group) =>
          renderGroup(group, display(name), finite(showAbove) ?? 0.001)
        )
    : null
});

const graphemes = new Intl.Segmenter();

/**
 * @param {Span[]} line Styled footer row.
 */
const preventSoftWrap = (line: Span[]) =>
  line.map((span) => {
    const value = typeof span === "string" ? span : span.children[0];
    const wordJoiner = "\u2060";
    const joined = Array.from(graphemes.segment(value), ({ segment }) =>
      wordJoiner.concat(segment)
    ).join("");
    return typeof span === "string"
      ? joined
      : colored(joined, span.props.color, span.props.weight);
  });

/**
 * @param {unknown} rawUsage Thread context, tokens, and cost.
 */
const usageItems = (rawUsage: unknown) => {
  const { context, total, cost } = record(rawUsage);
  const { used_percentage: used, context_window_size: size } = record(context);
  const percent = finite(used);
  const capacity = finite(size);
  const dollars = finite(record(cost).total_cost_usd);
  /**
   * @type {Span[][]}
   */
  const items: Span[][] =
    dollars !== null && dollars > 0
      ? [[colored(`$${dollars.toFixed(2)}`, dim)]]
      : [];
  if (percent !== null) {
    const usedPercent = Math.max(0, Math.min(100, Math.trunc(percent)));
    const filled = Math.max(
      Number(usedPercent > 0),
      Math.round((usedPercent * 8) / 100)
    );
    items.push([
      colored("Context ", neutral),
      quota("▰".repeat(filled), 100 - usedPercent),
      colored("▱".repeat(8 - filled), dim),
      " ",
      quota(`${usedPercent}%`, 100 - usedPercent),
      colored(capacity === null ? "" : ` / ${count(capacity)}`, dim)
    ]);
  } else if (capacity !== null) {
    items.push([colored("Context ", neutral), colored(count(capacity), dim)]);
  }
  const tokens = record(total);
  for (const [key, label] of Object.entries({
    total_input_tokens: "in",
    output_tokens: "out",
    cache_read_input_tokens: "cache read",
    cache_write_input_tokens: "cache write"
  })) {
    const value = finite(tokens[key]);
    if (value !== null && value > 0) {
      items.push([colored(`${label} ${count(value)}`, dim)]);
    }
  }
  return items;
};

/**
 * @param {unknown} account Codex account snapshot.
 * @param {QuotaWindow[]} displayedWindows Provider windows already shown.
 */
const rateLimitItems = (account: unknown, displayedWindows: QuotaWindow[]) => {
  const now = Date.now() / 1000;
  return list(record(account).rate_limits)
    .slice(0, 6)
    .flatMap((limit) => {
      const {
        limit_name: name,
        limit_id: id,
        primary_limit: primary,
        secondary_limit: secondary
      } = record(limit);
      return [primary, secondary].flatMap((window) => {
        const {
          used_percent: used,
          window_minutes: minutes,
          resets_at: at
        } = record(window);
        const percent = finite(used);
        if (percent === null) {
          return [];
        }
        const period =
          typeof minutes === "number" && minutes > 0
            ? duration(minutes)
            : "limit";
        if (
          id === "codex" &&
          typeof at === "number" &&
          displayedWindows.some(
            (other) =>
              other.period === period &&
              Math.abs(other.used - percent) < 0.1 &&
              Math.abs(other.resetsAt - at) <= 90
          )
        ) {
          return [];
        }
        const left = Math.max(0, Math.round(100 - percent));
        const reset =
          typeof at === "number" && at > now
            ? ` ↻${duration(Math.floor((at - now) / 60))}`
            : "";
        return [
          {
            name: name === "codex" ? "Codex" : display(name) || "Codex",
            label: `${period} `,
            remaining: quota(`${left}% left`, left),
            reset
          }
        ];
      });
    });
};

/**
 * @param {Span[]} row Provider line.
 */
const width = (row: Span[]) =>
  row.reduce(
    (size, span) =>
      size + (typeof span === "string" ? span.length : span.children[0].length),
    0
  );

/**
 * @param {Span[][]} groups Provider groups in display order.
 */
const pack = (groups: Span[][]) => {
  const pairs = [];
  for (let index = 0; index < groups.length; index += 1) {
    const first = groups[index];
    const second = groups[index + 1];
    if (second !== undefined && width(first) + width(second) + 5 <= 120) {
      pairs.push({ first, second });
      index += 1;
    } else {
      pairs.push({ first });
    }
  }
  const column = Math.max(
    0,
    ...pairs.flatMap(({ first, second }) =>
      second === undefined ? [] : [width(first)]
    )
  );
  return pairs.flatMap(({ first, second }) => {
    if (second === undefined) {
      return [first];
    }
    if (column + width(second) + 5 > 120) {
      return [first, second];
    }
    const padding = "\u00A0".repeat(column - width(first) + 2);
    return [[...first, colored(`${padding}│\u00A0\u00A0`, dim), ...second]];
  });
};

const staleUsageMs = 30 * 60_000;

const formatFetchedAt = (fetchedAt: number) =>
  `${new Date(fetchedAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * @param {unknown} state Codex statusline snapshot.
 * @param {ProviderUpdate[]} providers Usage from installed addons.
 */
export const renderFooter = (
  state: unknown,
  branch: string,
  providers: readonly ProviderUpdate[],
  now: number
) => {
  let oldestCachedAt = Number.POSITIVE_INFINITY;
  const addonRows = providers
    .flatMap(({ rows, fetchedAt }) => {
      if (rows === null) {
        return [];
      }
      if (fetchedAt === null || now - fetchedAt <= staleUsageMs) {
        return rows;
      }
      if (rows.length > 0) {
        oldestCachedAt = Math.min(oldestCachedAt, fetchedAt);
      }
      return rows.map((row) => ({
        ...row,
        spans: [
          ...row.spans,
          colored(` · cached ${formatFetchedAt(fetchedAt)}`, dim)
        ]
      }));
    })
    .slice(0, 12);
  const { thread, account } = record(state);
  const { model, workspace, usage } = record(thread);
  const { cwd } = record(workspace);
  const { display_name: name, reasoning_level: effort } = record(model);
  const modelSpans = [colored(display(name) || "Codex", "#F6E2B7", "bold")];
  if (typeof effort === "string" && effort.length > 0) {
    modelSpans.push(colored(` ${display(effort)}`, dim));
  }
  const header = [
    modelSpans,
    ...(oldestCachedAt === Number.POSITIVE_INFINITY
      ? []
      : [[colored(`oldest cached ${formatFetchedAt(oldestCachedAt)}`, dim)]]),
    ...(typeof cwd === "string" && cwd.length > 0
      ? [[colored(display(path.basename(cwd) || cwd), "#ABDFA7")]]
      : []),
    ...(branch.length > 0 ? [[colored(branch, "#8FB3EF")]] : []),
    ...usageItems(usage)
  ].flatMap((group, index) =>
    index === 0 ? group : [colored(" · ", dim), ...group]
  );
  const nativeLimitRows = rateLimitItems(
    account,
    addonRows.flatMap((row) => row.codexWindows)
  );
  const nativeLimits = nativeLimitRows.flatMap(
    ({ name: provider, label, remaining, reset }, index) => [
      ...(index === 0 ? [] : [colored(" · ", dim)]),
      ...(index === 0 || nativeLimitRows[index - 1].name !== provider
        ? [colored(provider, "#A6BED3"), colored("\u00A0\u00A0", neutral)]
        : []),
      colored(label, neutral),
      remaining,
      colored(reset, dim)
    ]
  );
  const providerRows = addonRows.map(({ spans }) =>
    spans.map((span) =>
      typeof span !== "string" && "resetsAtMs" in span
        ? colored(
            span.resetsAtMs > now
              ? ` ↻${duration(Math.floor((span.resetsAtMs - now) / 60_000))}`
              : "",
            dim
          )
        : span
    )
  );
  if (nativeLimits.length > 0) {
    providerRows.unshift(nativeLimits);
  }
  return {
    type: "text",
    children: [
      ...preventSoftWrap(header),
      ...pack(providerRows).flatMap((line) => ["\n", ...preventSoftWrap(line)])
    ]
  };
};
