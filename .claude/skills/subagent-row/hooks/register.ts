import type { AgentInfo, Register } from "claude-code";

export const unstyled = (text: string) => {
  let result = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\u001B") {
      // A colour sequence ends at `m`; a stray escape is simply dropped.
      index = Math.max(index, text.indexOf("m", index));
      continue;
    }
    result += text[index];
  }
  return result;
};
const rgb = (red: number, green: number, blue: number) =>
  `\u001B[38;2;${red};${green};${blue}m`;
const RESET = "\u001B[0m";
const BOLD = "\u001B[1m";
const DIM = rgb(132, 144, 156);
const SAND = rgb(246, 226, 183);
const GREEN = rgb(171, 223, 167);
const BLUE = rgb(143, 179, 239);
const STEEL = rgb(166, 190, 211);
const PINK = rgb(233, 144, 169);
const PEACH = rgb(242, 181, 144);

const PCT_GREEN = 70;
const PCT_YELLOW = 90;
const BAR_STEPS = 8;
const ENDED = new Set(["completed", "failed", "killed"]);
/** The cells a ` · ` takes beyond the text either side of it. */
const DOT_WIDTH = 1;

const numberText = (value: number) => {
  const [divisor, suffix] =
    value >= 1_000_000 ? ([1_000_000, "M"] as const) : ([1000, "k"] as const);

  return value >= 1000
    ? `${(value / divisor).toFixed(1).replace(/\.0$/u, "")}${suffix}`
    : String(Math.round(value));
};

const elapsedText = (milliseconds: number) => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (hours > 0) {
    return `${hours}h${minutes > 0 ? `${minutes}m` : ""}`;
  }
  if (minutes >= 10) {
    return `${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
  }
  return `${seconds}s`;
};

const barColor = (percentage: number) => {
  if (percentage <= PCT_GREEN) {
    return GREEN;
  }
  return percentage <= PCT_YELLOW ? PEACH : PINK;
};

/** `used` is the latest request's prompt size, `size` the model's window. */
const contextText = (used: number, size: number) => {
  const percentage = size > 0 ? Math.min(100, (used / size) * 100) : 0;
  const steps = Math.max(
    percentage > 0 ? 1 : 0,
    Math.min(BAR_STEPS, Math.round((percentage / 100) * BAR_STEPS))
  );

  return `${barColor(percentage)}${"▰".repeat(steps)}${DIM}${"▱".repeat(BAR_STEPS - steps)} ${Math.round(percentage)}% / ${numberText(size)}${RESET}`;
};

/** The output an agent has generated so far, over every request its ledger counts. */
const outputOf = (usage: AgentInfo["usage"]) => {
  let output = 0;
  for (const entry of usage ?? []) {
    output += entry.output_tokens;
  }
  return output;
};

const plain = (value: string | number | undefined) =>
  unstyled(String(value ?? ""))
    .replaceAll(/[\p{Cc}\u{2028}\u{2029}]+/gu, " ")
    .trim();

const styled = (color: string, text: string) => `${color}${text}${RESET}`;
const dot = `${DIM}·${RESET}`;
const join = (cells: string[]) => cells.filter(Boolean).join(` ${dot} `);
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦\u{20000}-\u{3FFFD}]/u;
const width = (text: string) =>
  Array.from(unstyled(text), (char) => (WIDE.test(char) ? 2 : 1)).reduce(
    (cells, size) => cells + size,
    0
  );

export type Row = AgentInfo & { columns?: number };

const statusWord = (status: AgentInfo["status"]) => {
  if (status === "failed") {
    return styled(PINK, "failed");
  }
  if (status === "killed") {
    return styled(DIM, "stopped");
  }
  const waiting =
    status === "idle" || status === "waiting" || status === "pending";
  return waiting ? styled(DIM, status) : "";
};

const elapsedOf = (agent: Row, now: number, stopped?: number) =>
  ENDED.has(agent.status) && stopped === undefined
    ? ""
    : styled(DIM, elapsedText((stopped ?? now) - agent.startTime));

const directoryOf = (agent: Row, sessionCwd: string) => {
  if (!agent.cwd || !sessionCwd || agent.cwd === sessionCwd) {
    return "";
  }
  return styled(BLUE, `⌥ ${plain(agent.cwd.split("/").at(-1)) || agent.cwd}`);
};

const leftOf = (agent: Row) =>
  [
    `${SAND}${BOLD}${titleOf(agent)}${RESET}`,
    agent.model !== undefined && agent.model !== ""
      ? styled(STEEL, plain(agent.model))
      : "",
    agent.effort === undefined ? "" : styled(DIM, plain(agent.effort)),
    agent.label ? styled(DIM, plain(agent.label)) : ""
  ].filter(Boolean);

const titleOf = (agent: Row) =>
  agent.name !== undefined &&
  agent.name !== "" &&
  agent.type !== "" &&
  agent.name !== agent.type
    ? `${plain(agent.name)} ${DIM}(${plain(agent.type)})${RESET}`
    : plain(agent.name ?? agent.type);

const shareOf = (agent: Row) => {
  const output = agent.usage ? outputOf(agent.usage) : undefined;
  const size = agent.contextWindowSize ?? 0;

  if (output !== undefined && size > 0) {
    return contextText(Math.max(0, agent.tokenCount - output), size);
  }
  return output === undefined && agent.tokenCount > 0
    ? styled(DIM, `↑ ${numberText(agent.tokenCount)} tokens`)
    : "";
};

const headOf = (left: string[], room: number) => {
  const kept: string[] = [];
  const used = () =>
    kept.reduce((sum, item) => sum + width(item), 0) + kept.length;

  for (const [index, cell] of left.entries()) {
    const separator = index === left.length - 1 ? DOT_WIDTH + 1 : 0;
    if (used() + separator + width(cell) > room) {
      break;
    }
    kept.push(cell);
  }
  const description = kept.length === left.length ? (kept.pop() ?? "") : "";
  return description
    ? `${kept.join(" ")} ${dot} ${description}`
    : kept.join(" ");
};

export const rowText = (
  agent: Row,
  now: number,
  sessionCwd: string,
  stopped?: number
) => {
  const time = elapsedOf(agent, now, stopped);
  const right = [
    [
      directoryOf(agent, sessionCwd),
      statusWord(agent.status),
      shareOf(agent),
      time
    ],
    [statusWord(agent.status), shareOf(agent), time],
    [shareOf(agent), time],
    [time]
  ].map(join);

  for (const cells of right) {
    const room =
      agent.columns !== undefined && agent.columns > 0
        ? agent.columns - width(cells) - 1
        : Number.POSITIVE_INFINITY;
    if (room < 0) {
      continue;
    }
    const head = headOf(leftOf(agent), room);
    if (head) {
      const gap = Number.isFinite(room)
        ? Math.max(1, room + 1 - width(head))
        : 1;
      return cells ? `${head}${" ".repeat(gap)}${cells}` : head;
    }
  }
  return "";
};

export const register: Register = (on) => {
  const endedAt = new Map<string, number>();

  on("ui.render", { component: "AgentRow" }, async ($, e, next) => {
    const agent = e.props;
    if (!agent.hasRow) {
      return await next(e);
    }
    const now = await $.clock.now();
    if (ENDED.has(agent.status)) {
      endedAt.set(agent.id, endedAt.get(agent.id) ?? now);
    } else {
      endedAt.delete(agent.id);
    }
    const body = rowText(
      agent,
      now,
      await $.session.cwd(),
      endedAt.get(agent.id)
    );
    return await next({ ...e, props: { ...agent, body } });
  });
};
