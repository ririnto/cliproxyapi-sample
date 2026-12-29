import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseDocument } from "yaml";

const versionedSlug =
  /^gpt-(?<version>[0-9]+(?:\.[0-9]+)*)-(?<lane>[A-Za-z]+)$/u;

const isNewer = (candidate: readonly bigint[], current: readonly bigint[]) => {
  for (
    let index = 0;
    index < Math.max(candidate.length, current.length);
    index += 1
  ) {
    const part = candidate[index] ?? 0n;
    const previous = current[index] ?? 0n;
    if (part !== previous) {
      return part > previous;
    }
  }
  return false;
};

export const selectModelVersions = (
  models: readonly { readonly slug: string }[]
) => {
  const byLane = new Map<string, { slug: string; version: bigint[] }>();
  const versioned = new Set<string>();
  for (const { slug } of models) {
    const groups = versionedSlug.exec(slug)?.groups;
    if (groups) {
      versioned.add(slug);
      const version = groups.version.split(".").map(BigInt);
      const current = byLane.get(groups.lane);
      if (!current || isNewer(version, current.version)) {
        byLane.set(groups.lane, { slug, version });
      }
    }
  }
  const latest = Array.from(byLane.values(), ({ slug }) => slug);
  for (const slug of latest) {
    versioned.delete(slug);
  }
  return { latest, older: versioned };
};

const root = path.resolve(import.meta.dirname, "..");
const fetchSource = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(`Could not load ${url}: HTTP ${response.status}`);
  }
  return await response.text();
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type CatalogModel = Record<string, unknown> & {
  slug: string;
  supported_reasoning_levels?: ReturnType<typeof readLevels>;
};

const identifier = (value: unknown, field: string) => {
  if (typeof value !== "string" || !/^[\w.-]+(?:\/[\w.-]+)*$/u.test(value)) {
    throw new TypeError(`Invalid ${field}`);
  }
  return value;
};

const uniqueList = (value: unknown, field: string) => {
  if (!Array.isArray(value)) {
    throw new TypeError(`Expected an array for ${field}`);
  }
  const items = value.map((item: unknown) => identifier(item, field));
  if (new Set(items).size !== items.length) {
    throw new Error(`Duplicate entry in ${field}`);
  }
  return items;
};

const efforts = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent"
]);
const effortName = (value: unknown) => {
  if (typeof value !== "string" || !efforts.has(value)) {
    throw new TypeError("Invalid reasoning effort");
  }
  return value;
};

const readLevels = (value: unknown) => {
  if (!Array.isArray(value) || !value.length) {
    throw new TypeError("Expected nonempty supported_reasoning_levels");
  }
  const levels = value.map((level: unknown) => {
    if (typeof level === "string") {
      return { effort: effortName(level) };
    }
    if (
      !isRecord(level) ||
      typeof level.description !== "string" ||
      !level.description.trim()
    ) {
      throw new TypeError("Expected a reasoning level with a description");
    }
    return {
      ...level,
      effort: effortName(level.effort),
      description: level.description
    };
  });
  if (new Set(levels.map(({ effort }) => effort)).size !== levels.length) {
    throw new Error("Duplicate reasoning effort");
  }
  return levels;
};

const checkCapabilities = (model: Record<string, unknown>) => {
  if (model.input_modalities !== undefined) {
    const inputs = uniqueList(model.input_modalities, "input_modalities");
    if (
      !inputs.length ||
      inputs.some((input) => !["text", "image", "audio"].includes(input))
    ) {
      throw new TypeError("Invalid input_modalities");
    }
  }
  for (const key of ["prefer_websockets", "supports_image_detail_original"]) {
    if (model[key] !== undefined && typeof model[key] !== "boolean") {
      throw new TypeError(`Invalid ${key}`);
    }
  }
  for (const key of [
    "available_in_plans",
    "additional_speed_tiers",
    "experimental_supported_tools"
  ]) {
    if (model[key] !== undefined) {
      uniqueList(model[key], key);
    }
  }
  if (
    model.service_tiers !== undefined &&
    (!Array.isArray(model.service_tiers) ||
      !model.service_tiers.every(isRecord))
  ) {
    throw new TypeError("Invalid service_tiers");
  }
};

const checkMetadata = (model: Record<string, unknown>) => {
  for (const key of ["display_name", "description"]) {
    const value = model[key];
    if (value !== undefined && (typeof value !== "string" || !value.trim())) {
      throw new TypeError(`Invalid ${key}`);
    }
  }
  for (const key of ["context_window", "max_context_window"]) {
    const value = model[key];
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    ) {
      throw new TypeError(`Invalid ${key}`);
    }
  }
  if (
    model.visibility !== undefined &&
    model.visibility !== "list" &&
    model.visibility !== "hide"
  ) {
    throw new TypeError("Invalid visibility");
  }
  checkCapabilities(model);
  if (model.default_reasoning_level !== undefined) {
    effortName(model.default_reasoning_level);
  }
};

const readPriority = (priority: unknown) => {
  if (
    typeof priority !== "number" ||
    !Number.isInteger(priority) ||
    priority < 0 ||
    priority > 2_147_483_647
  ) {
    throw new TypeError("Invalid model priority");
  }
  return priority;
};

const indexModels = (value: Record<string, unknown>) => {
  if (!Array.isArray(value.models)) {
    throw new TypeError("Model catalog requires a models array");
  }
  const models = new Map<string, CatalogModel>();
  for (const model of value.models) {
    if (!isRecord(model)) {
      throw new TypeError("Invalid model entry");
    }
    const slug = identifier(model.slug, "model slug");
    checkMetadata(model);
    const entry: CatalogModel = { ...model, slug };
    if (model.supported_reasoning_levels !== undefined) {
      entry.supported_reasoning_levels = readLevels(
        model.supported_reasoning_levels
      );
    }
    models.set(slug, entry);
  }
  if (models.size !== value.models.length) {
    throw new Error("Duplicate model slug");
  }
  return models;
};

const resolveLevels = (
  model: CatalogModel,
  excluded: unknown,
  descriptions: ReadonlyMap<string, string>
) => {
  const supported = model.supported_reasoning_levels;
  if (!supported) {
    if (excluded !== undefined || model.default_reasoning_level !== undefined) {
      throw new TypeError("Expected nonempty supported_reasoning_levels");
    }
    return model;
  }
  const removed = new Set(
    uniqueList(excluded === undefined ? [] : excluded, "exclude-effort")
  );
  if (excluded !== undefined && removed.size === 0) {
    throw new Error("Expected a nonempty exclude-effort list");
  }
  for (const effort of removed) {
    if (!supported.some((level) => level.effort === effort)) {
      throw new Error(`Unknown exclude-effort for ${model.slug}: ${effort}`);
    }
  }
  const remaining = supported.filter(({ effort }) => !removed.has(effort));
  if (!remaining.length) {
    throw new Error(`No reasoning efforts remain for ${model.slug}`);
  }
  const selected = model.default_reasoning_level ?? remaining[0].effort;
  if (!remaining.some(({ effort }) => effort === selected)) {
    throw new Error(
      `Set default_reasoning_level for ${model.slug} to a remaining supported effort`
    );
  }
  return {
    ...model,
    default_reasoning_level: selected,
    supported_reasoning_levels: remaining.map((level) =>
      "description" in level
        ? level
        : {
            ...level,
            description: descriptions.get(level.effort) ?? level.effort
          }
    )
  };
};

const policyFields = new Set([
  "slug",
  "display_name",
  "description",
  "visibility",
  "context_window",
  "max_context_window",
  "prefer_websockets",
  "default_reasoning_level",
  "multi_agent_reasoning_effort",
  "supported_reasoning_levels",
  "exclude-effort",
  "modes",
  "input_modalities",
  "supports_image_detail_original",
  "available_in_plans",
  "service_tiers",
  "additional_speed_tiers",
  "experimental_supported_tools",
  "apply_patch_tool_type",
  "tool_mode"
]);

const checkPolicy = (
  config: Record<string, unknown>,
  overrides: Iterable<CatalogModel>
) => {
  for (const key of Object.keys(config)) {
    if (!["defaults", "excluded-models", "models"].includes(key)) {
      throw new Error(`Unknown catalog policy key: ${key}`);
    }
  }
  for (const model of overrides) {
    for (const key of Object.keys(model)) {
      if (!policyFields.has(key)) {
        throw new Error(`Invalid policy field for ${model.slug}: ${key}`);
      }
    }
    for (const key of ["tool_mode", "apply_patch_tool_type"]) {
      const value = model[key];
      if (value !== undefined && value !== null) {
        identifier(value, key);
      }
    }
  }
};

const applyPersistentModes = (
  upstream: ReadonlyMap<string, CatalogModel>,
  overrides: Iterable<CatalogModel>
) => {
  const budgetTemplate = [...upstream.values()].find(
    ({ model_messages }) =>
      isRecord(model_messages) &&
      isRecord(model_messages.persistent_turn_budget)
  )?.model_messages;
  const instructionTemplate = [...upstream.values()].find(
    ({ model_messages }) =>
      isRecord(model_messages) &&
      typeof model_messages.persistent_instructions === "string" &&
      model_messages.persistent_instructions.trim() !== ""
  )?.model_messages;
  for (const { slug, modes } of [...overrides].filter(
    (model) => model.modes !== undefined
  )) {
    if (
      !Array.isArray(modes) ||
      modes.length !== 1 ||
      modes[0] !== "persistent"
    ) {
      throw new TypeError("Expected modes: [persistent]");
    }
    const model = upstream.get(slug);
    if (!model?.supported_reasoning_levels) {
      throw new Error(`Missing reasoning levels for ${slug}`);
    }
    if (
      !model.supported_reasoning_levels.some(
        ({ effort }) => effort === "persistent"
      )
    ) {
      model.supported_reasoning_levels = [
        ...model.supported_reasoning_levels,
        {
          effort: "persistent",
          description: "Keep working on long-running tasks"
        }
      ];
    }
    const messages = model.model_messages;
    if (isRecord(messages) && isRecord(budgetTemplate)) {
      model.model_messages = {
        ...messages,
        ...(isRecord(instructionTemplate) &&
          (typeof messages.persistent_instructions !== "string" ||
            messages.persistent_instructions.trim() === "") && {
            persistent_instructions: instructionTemplate.persistent_instructions
          }),
        persistent_turn_budget:
          messages.persistent_turn_budget ??
          budgetTemplate.persistent_turn_budget
      };
    }
  }
};

const resolveModelCatalog = (config: unknown, source: unknown) => {
  if (!isRecord(config) || !isRecord(source)) {
    throw new TypeError(
      "Expected a YAML policy mapping and a JSON source object"
    );
  }
  const { defaults = {}, "excluded-models": excludedModels = [] } = config;
  if (
    !isRecord(defaults) ||
    Object.keys(defaults).some(
      (key) => !["context_window", "prefer_websockets"].includes(key)
    )
  ) {
    throw new TypeError(
      "Expected defaults with optional context_window and prefer_websockets"
    );
  }
  checkMetadata(defaults);
  const overrides = indexModels(config);
  checkPolicy(config, overrides.values());
  const upstream = indexModels(source);
  const template = upstream.values().next().value;
  if (!template) {
    throw new Error("Official Codex catalog requires at least one model");
  }
  const excluded = new Set(uniqueList(excludedModels, "excluded-models"));
  for (const slug of excluded) {
    if (!upstream.has(slug)) {
      throw new Error(`Unknown base model in excluded-models: ${slug}`);
    }
  }
  let priority = 0;
  for (const model of upstream.values()) {
    priority = Math.max(priority, readPriority(model.priority));
    if ("exclude-effort" in model || "exclude_effort" in model) {
      throw new Error("exclude-effort belongs in the local policy");
    }
  }
  for (const slug of overrides.keys()) {
    if (!upstream.has(slug)) {
      priority = readPriority(priority + 1);
      upstream.set(slug, {
        ...template,
        slug,
        priority,
        upgrade: null,
        visibility: "list"
      });
    }
  }
  applyPersistentModes(upstream, overrides.values());
  const descriptions = new Map<string, string>();
  for (const model of upstream.values()) {
    for (const level of model.supported_reasoning_levels ?? []) {
      if ("description" in level && !descriptions.has(level.effort)) {
        descriptions.set(level.effort, level.description);
      }
    }
  }
  const models = Array.from(upstream.values(), (base) => {
    const {
      "exclude-effort": removed,
      modes: _modes,
      ...fields
    }: Record<string, unknown> = overrides.get(base.slug) ?? {};
    const cap = defaults.context_window;
    const model: CatalogModel = {
      ...base,
      ...defaults,
      ...(typeof cap === "number" && {
        context_window: Math.min(
          typeof base.context_window === "number" ? base.context_window : cap,
          cap
        )
      }),
      ...fields
    };
    if (
      typeof model.context_window === "number" &&
      typeof model.max_context_window === "number" &&
      model.context_window > model.max_context_window
    ) {
      throw new Error(`Context exceeds max_context_window for ${model.slug}`);
    }
    const resolved = resolveLevels(model, removed, descriptions);
    if (
      fields.multi_agent_reasoning_effort !== undefined &&
      resolved.supported_reasoning_levels?.some(
        ({ effort }) => effort === fields.multi_agent_reasoning_effort
      ) !== true
    ) {
      throw new Error(
        `Set multi_agent_reasoning_effort for ${model.slug} to a remaining supported effort`
      );
    }
    return resolved;
  }).filter(({ slug }) => !excluded.has(slug));
  const { older } = selectModelVersions(models);
  return {
    ...source,
    models: models.map((model) => {
      const upgraded =
        model.upgrade !== null &&
        model.upgrade !== undefined &&
        !(isRecord(model.upgrade) && excluded.has(String(model.upgrade.model)));
      return (older.has(model.slug) || upgraded) &&
        overrides.get(model.slug)?.visibility === undefined
        ? { ...model, visibility: "hide" }
        : model;
    })
  };
};

if (import.meta.main) {
  const document = parseDocument(
    fs.readFileSync(new URL("models.yaml", import.meta.url), "utf-8"),
    { schema: "core", stringKeys: true, resolveKnownTags: false }
  );
  const problem = document.errors.at(0) ?? document.warnings.at(0);
  if (problem !== undefined) {
    throw problem;
  }
  const policy: unknown = document.toJS({ maxAliasCount: 0 });

  const args = process.argv.slice(2);
  const check = args.includes("--check");
  if (check) {
    args.splice(args.indexOf("--check"), 1);
  }
  const sourcePath = args.at(0);
  if (
    args.length > 1 ||
    sourcePath === "" ||
    sourcePath?.startsWith("--") === true
  ) {
    throw new Error(
      "Usage: node .codex/generate-model-catalog.ts [<source> | -] [--check]"
    );
  }
  const source: unknown = JSON.parse(
    sourcePath === undefined
      ? await fetchSource(
          "https://raw.githubusercontent.com/openai/codex/refs/heads/main/codex-rs/models-manager/models.json"
        )
      : fs.readFileSync(sourcePath === "-" ? 0 : sourcePath, "utf-8")
  );
  if (!isRecord(source) || !isRecord(policy)) {
    throw new TypeError("Expected catalog and policy mappings");
  }
  const file = "model_catalog.json";
  const input = JSON.stringify(resolveModelCatalog(policy, source), null, 2);
  using staging = fs.mkdtempDisposableSync(
    path.join(tmpdir(), "model-generation-")
  );
  const staged = path.join(staging.path, file);
  fs.writeFileSync(staged, input);
  execFileSync("pnpm", ["exec", "ultracite", "fix", staged], { cwd: root });
  const content = fs.readFileSync(staged, "utf-8");
  const target = path.join(import.meta.dirname, file);
  if (!fs.existsSync(target) || fs.readFileSync(target, "utf-8") !== content) {
    if (check) {
      throw new Error(`Regenerate stale model configuration: .codex/${file}`);
    }
    const temporaryPath = `${target}.tmp`;
    fs.writeFileSync(temporaryPath, content);
    fs.renameSync(temporaryPath, target);
  }
}
