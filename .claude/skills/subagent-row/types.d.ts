declare module "claude-code" {
  export type AgentStatus =
    | "pending"
    | "running"
    | "waiting"
    | "idle"
    | "completed"
    | "failed"
    | "killed";
  export type ModelEffort = "low" | "medium" | "high" | "xhigh" | "max";
  export interface ModelUsage {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens: number;
    cache_creation_input_tokens: number;
  }
  export type TurnUsage = ModelUsage & {
    ephemeral_5m_input_tokens?: number;
    ephemeral_1h_input_tokens?: number;
    model: string;
  };
  export interface AgentInfo {
    id: string;
    teammateId?: string;
    description: string;
    type: string;
    status: AgentStatus;
    parentId?: string;
    spawnedBy?: string;
    name?: string;
    kind: "local_agent" | "in_process_teammate";
    taskStatus:
      | "pending"
      | "running"
      | "completed"
      | "failed"
      | "killed"
      | "paused";
    label: string;
    startTime: number;
    cwd: string;
    model?: string;
    effort?: ModelEffort | number;
    contextWindowSize?: number;
    tokenCount: number;
    tokenSamples: number[];
    usage?: TurnUsage[];
    hasRow: boolean;
  }
  export type AgentRowProps = AgentInfo & {
    rowIds: string[];
    columns?: number;
    body?: string;
    isHidden: boolean;
  };
  export interface RenderInput {
    surface: "terminal" | "desktop" | "vscode" | "mobile";
    component: "AgentRow";
    requestId: string;
    plugin?: string;
    props: AgentRowProps;
  }
  export type PluginOptions = Readonly<
    Record<string, string | number | boolean | readonly string[]>
  >;
  export interface PluginInterface {
    clock: { now: () => Promise<number> };
    session: { cwd: () => Promise<string> };
  }
  export interface On {
    (
      pattern: "ui.render",
      matcher: { component: "AgentRow" },
      hook: (
        $: PluginInterface,
        e: RenderInput,
        next: (event: RenderInput) => Promise<unknown>
      ) => unknown
    ): unknown;
    (pattern: "session.cwd", hook: () => { value: string }): unknown;
  }
  export type Register = (on: On, options: PluginOptions) => unknown;
}
