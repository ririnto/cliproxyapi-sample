import path from "node:path";
import { stripVTControlCharacters } from "node:util";

/**
 * @param {unknown} value - Candidate JSON object.
 * @returns {value is Record<string, unknown>} Result.
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {unknown} value - Value to read as a JSON object.
 */
export const record = (value: unknown) => (isRecord(value) ? value : {});

/**
 * @param {unknown} value - Value to read as an array.
 * @returns {unknown[]} Result.
 */
export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/**
 * @param {unknown} value - Candidate numeric value.
 * @returns {value is number} Whether the value is finite.
 */
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const neutral = "#999999";

const dim = "#84909C";

/**
 * @param {unknown} value - Candidate numeric value.
 */
const finite = (value: unknown) => (isFiniteNumber(value) ? value : null);

/**
 * @param {unknown} value - Text from a status snapshot or addon.
 */
export const display = (value: unknown) =>
  typeof value === "string"
    ? stripVTControlCharacters(value)
        .replaceAll(/[\p{Cc}\u{2028}\u{2029}]/gu, " ")
        .slice(0, 180)
    : "";

/**
 * @param {number} value - Count to display.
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
 * @param {number} value - A provider's usage, read against the one beside it.
 */
const preciseCount = (value: number) => {
  const [divisor, suffix] =
    value >= 1_000_000 ? ([1_000_000, "M"] as const) : ([1000, "k"] as const);
  return value >= 1000
    ? `${(value / divisor).toFixed(2)}${suffix}`
    : String(Math.round(value));
};

/**
 * @param {number} minutes - Duration in minutes.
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
interface Metric {
  label: Span;
  value: Span;
  /** Reset countdown text, empty when the metric has none. */
  reset: string;
  resetsAtMs: number | null;
  window: QuotaWindow | null;
}
interface ProviderRow {
  name: Span;
  metrics: Metric[];
  /** Trailing note, such as the age of a cached reading. */
  note: Span | null;
  codexWindows: QuotaWindow[];
}

export interface ProviderUpdate {
  index: number;
  key: string | null;
  rows: ProviderRow[] | null;
  fetchedAt: number | null;
}

/**
 * @param {string} value - Text to display.
 * @param {string} color - Foreground color.
 * @param {"bold" | "normal"} weight - Text weight.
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
 * @param {string} value - Allowance or context to display.
 * @param {number} percent - Percentage of the total allowance remaining.
 * @returns {Span} Result.
 */
const quota = (value: string, percent: number): Span => {
  if (percent < 10) {
    return colored(value, "#E990A9");
  }
  return colored(value, percent < 30 ? "#F2B590" : "#ABDFA7");
};

/**
 * @param {Record<string, unknown>} metric - Normalized provider metric.
 */
const allowance = (metric: Record<string, unknown>) => {
  if (metric.type === "credit") {
    const remaining = finite(metric.remaining);
    if (remaining !== null) {
      const value =
        metric.currency === "USD"
          ? `$${remaining.toFixed(2)}`
          : preciseCount(remaining);
      return {
        span: colored(value, "#ABDFA7"),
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
      metric.type === "budget" ? `$${used.toFixed(2)}` : preciseCount(used);
    const maximum =
      metric.type === "budget" ? `$${total.toFixed(2)}` : preciseCount(total);
    return {
      span: quota(`${value}/${maximum}`, (left * 100) / total),
      usedPercent: (used * 100) / total
    };
  }
  return null;
};

/**
 * @param {unknown} rawGroup - Provider group received from a collector.
 * @param {string} name - Configured provider name.
 * @param {number} showAbove - Minimum percentage used.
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
          label: colored(label, neutral),
          value: remaining.span,
          reset: "",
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
      name: colored(groupLabel || name, "#A6BED3"),
      metrics,
      note: null,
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
 * @param {Span[]} line - Styled footer row.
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

const tokenCount = (value: unknown) =>
  isFiniteNumber(value) && value > 0 ? count(value) : "";

/**
 * @param {unknown} rawUsage - Thread context, tokens, and cost.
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
      quota("▰".repeat(filled), 100 - usedPercent),
      colored("▱".repeat(8 - filled), dim),
      " ",
      quota(`${usedPercent}%`, 100 - usedPercent),
      ...(capacity === null ? [] : [colored(` / ${count(capacity)}`, dim)])
    ]);
  } else if (capacity !== null) {
    items.push([colored(count(capacity), dim)]);
  }
  const tokens = record(total);
  const cache = [
    tokens.cache_read_input_tokens,
    tokens.cache_write_input_tokens
  ]
    .map(tokenCount)
    .filter((text) => text !== "");
  const input = tokenCount(tokens.total_input_tokens);
  if (input !== "") {
    items.push([
      colored(
        `in ${input}${cache.length > 0 ? `(${cache.join(", ")})` : ""}`,
        dim
      )
    ]);
  }
  const output = tokenCount(tokens.output_tokens);
  if (output !== "") {
    items.push([colored(`out ${output}`, dim)]);
  }
  return items;
};

/**
 * @param {unknown} account - Codex account snapshot.
 * @param {QuotaWindow[]} displayedWindows - Provider windows already shown.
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
            label: period,
            remaining: quota(`${left}% left`, left),
            reset
          }
        ];
      });
    });
};

/**
 * @param {Span[]} row - Provider line.
 */
const text = (span: Span) =>
  typeof span === "string" ? span : span.children[0];

// Characters a terminal draws across two cells, such as Korean, CJK and
// full-width forms.
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/u;
const cells = (span: Span) => {
  let size = 0;
  for (const char of text(span)) {
    size += WIDE.test(char) ? 2 : 1;
  }
  return size;
};

/**
 * @param {Span} span - Text to pad.
 * @param {number} size - Cells to fill.
 * @param {"start" | "end"} align - The side the text starts from.
 */
const pad = (span: Span, size: number, align: "start" | "end") => {
  const value = text(span);
  const gap = " ".repeat(Math.max(0, size - cells(span)));
  const joined = align === "end" ? `${gap}${value}` : `${value}${gap}`;
  return typeof span === "string"
    ? joined
    : colored(joined, span.props.color, span.props.weight);
};

/** The widest cells of each part, over the rows that share a column. */
interface Column {
  name: number;
  metrics: { label: number; value: number; tail: number }[];
}

const columnOf = (rows: ProviderRow[]): Column => {
  const column: Column = { name: 0, metrics: [] };
  for (const row of rows) {
    column.name = Math.max(column.name, cells(row.name));
    for (const [index, metric] of row.metrics.entries()) {
      const part = column.metrics[index] ?? {
        label: 0,
        value: 0,
        tail: 0
      };
      column.metrics[index] = part;
      part.label = Math.max(part.label, cells(metric.label));
      part.value = Math.max(part.value, cells(metric.value));
      part.tail = Math.max(part.tail, metric.reset.length);
    }
  }
  return column;
};

/** A provider's own width before any padding. */
const rowWidth = (row: ProviderRow) =>
  cells(row.name) +
  2 +
  row.metrics.reduce(
    (size, metric) =>
      size +
      (size > 0 ? 3 : 0) +
      cells(metric.label) +
      1 +
      cells(metric.value) +
      (metric.reset === "" ? 0 : 3 + metric.reset.length),
    0
  ) +
  (row.note === null ? 0 : 3 + cells(row.note));

const lineCells = (line: Span[]) =>
  line.reduce((size, span) => size + cells(span), 0);

const resetText = (metric: Metric, now: number) => {
  if (metric.resetsAtMs === null) {
    return metric.reset;
  }
  if (metric.resetsAtMs <= now) {
    return "";
  }
  return duration(Math.floor((metric.resetsAtMs - now) / 60_000));
};

/** A row drawn to its column's cells; the time of each metric ends at the right. */
const drawRow = (row: ProviderRow, column: Column, now: number) => {
  const spans: Span[] = [pad(row.name, column.name, "start"), "  "];
  for (const [index, metric] of row.metrics.entries()) {
    const part = column.metrics[index];
    const reset = resetText(metric, now);
    if (part !== undefined) {
      spans.push(
        ...(index === 0 ? [] : [colored(" · ", dim)]),
        pad(metric.label, part.label, "end"),
        " ",
        pad(metric.value, part.value, "end"),
        ...(reset === ""
          ? []
          : [colored(` ↻${reset.padStart(part.tail, " ")}`, dim)])
      );
    }
  }
  if (row.note !== null) {
    spans.push(colored(" · ", dim), row.note);
  }
  return spans;
};

/** The thread's run state, left out while it is ready. */
const runStateItems = (agent: unknown): Span[][] => {
  const state = display(record(agent).state);
  if (state === "" || state === "ready") {
    return [];
  }
  return [
    [
      colored(
        state,
        state === "working" || state === "thinking" ? "#F2B590" : dim
      )
    ]
  ];
};

/** The account's own quotas, one row per quota family. */
const nativeRowsOf = (account: unknown, displayedWindows: QuotaWindow[]) => {
  const rows: ProviderRow[] = [];
  for (const item of rateLimitItems(account, displayedWindows)) {
    let row = rows.at(-1);
    if (row === undefined || text(row.name) !== item.name) {
      row = {
        name: colored(item.name, "#A6BED3"),
        metrics: [],
        note: null,
        codexWindows: []
      };
      rows.push(row);
    }
    row.metrics.push({
      label: colored(item.label, neutral),
      value: item.remaining,
      reset: item.reset.replace(/^ ↻/u, ""),
      resetsAtMs: null,
      window: null
    });
  }
  return rows;
};

const staleUsageMs = 30 * 60_000;

const formatFetchedAt = (fetchedAt: number) =>
  `${new Date(fetchedAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** Codex refuses a tree of more than 256 nodes; stay below it with room. */
const maxNodes = 240;
/** Codex shows two footer lines inline and up to four in fullscreen. */
const maxProviderLines = 3;

/**
 * @param {unknown} state - Codex statusline snapshot.
 * @param {ProviderUpdate[]} providers - Usage from installed addons.
 */
export const renderFooter = (
  state: unknown,
  branch: string,
  providers: readonly ProviderUpdate[],
  now: number
) => {
  let oldestCachedAt = Number.POSITIVE_INFINITY;
  const addonRows: ProviderRow[] = providers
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
        note: colored(`cached ${formatFetchedAt(fetchedAt)}`, dim)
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
    ...runStateItems(record(thread).agent),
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
  const nativeRows = nativeRowsOf(
    account,
    addonRows.flatMap((row) => row.codexWindows)
  );
  // Two providers share a line when both fit; the first rows go in first.
  const rows = [...nativeRows, ...addonRows];
  const pairs: { first: ProviderRow; second: ProviderRow | null }[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const first = rows[index];
    const second = rows[index + 1];
    if (second !== undefined && rowWidth(first) + rowWidth(second) + 5 <= 120) {
      pairs.push({ first, second });
      index += 1;
    } else {
      pairs.push({ first, second: null });
    }
  }
  const packed = pairs.slice(0, maxProviderLines);
  const left = packed.filter(({ second }) => second !== null);
  const leftColumn = columnOf(left.map(({ first }) => first));
  const rightColumn = columnOf(
    left.flatMap(({ second }) => (second === null ? [] : [second]))
  );
  const columnWidth = Math.max(
    0,
    ...left.map(({ first: row }) => lineCells(drawRow(row, leftColumn, now)))
  );
  const lines: Span[][] = packed.map(({ first, second }) => {
    const head = drawRow(
      first,
      second === null ? columnOf([first]) : leftColumn,
      now
    );
    return second === null
      ? head
      : [
          ...head,
          "\u00A0".repeat(Math.max(0, columnWidth - lineCells(head) + 2)),
          colored("\u2502\u00A0\u00A0", dim),
          ...drawRow(second, rightColumn, now)
        ];
  });
  let nodes = 1 + header.length + lines.length;
  while (nodes > maxNodes && lines.length > 0) {
    const dropped = lines.pop();
    nodes -= 1 + (dropped?.length ?? 0);
  }
  return {
    type: "text",
    children: [
      ...preventSoftWrap(header),
      ...lines.flatMap((line) => ["\n", ...preventSoftWrap(line)])
    ]
  };
};
