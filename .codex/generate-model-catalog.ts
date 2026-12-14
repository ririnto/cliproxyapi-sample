import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseDocument } from "yaml";

const root = path.resolve(import.meta.dirname, "..");
const document = parseDocument(
  fs.readFileSync(new URL("models.yaml", import.meta.url), "utf-8"),
  { schema: "core", stringKeys: true, resolveKnownTags: false }
);
const problem = document.errors.at(0) ?? document.warnings.at(0);
if (problem !== undefined) {
  throw problem;
}
const policy: unknown = document.toJS({ maxAliasCount: 0 });

const fetchSource = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(`Could not load ${url}: HTTP ${response.status}`);
  }
  return await response.text();
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type CatalogModel = Record<string, unknown> & { slug: string };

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

const validateCapabilities = (model: Record<string, unknown>) => {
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

const validateMetadata = (model: Record<string, unknown>) => {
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
  validateCapabilities(model);
  if (model.default_reasoning_level !== undefined) {
    effortName(model.default_reasoning_level);
  }
  if (model.supported_reasoning_levels !== undefined) {
    readLevels(model.supported_reasoning_levels);
  }
};

const readPriority = (priority: unknown) => {
  if (
    typeof priority !== "number" ||
    !Number.isSafeInteger(priority) ||
    priority < 0
  ) {
    throw new TypeError("Invalid model priority");
  }
  return priority;
};

const parseModels = (value: unknown): CatalogModel[] => {
  if (!isRecord(value) || !Array.isArray(value.models)) {
    throw new TypeError("Model catalog requires a models array");
  }
  const models = value.models.map((model: unknown) => {
    if (!isRecord(model)) {
      throw new TypeError("Invalid model entry");
    }
    const slug = identifier(model.slug, "model slug");
    validateMetadata(model);
    return { ...model, slug };
  });
  if (new Set(models.map(({ slug }) => slug)).size !== models.length) {
    throw new Error("Duplicate model slug");
  }
  return models;
};

const versionedLanePattern =
  /^gpt-(?<version>[0-9]+(?:\.[0-9]+)*)-(?<lane>[A-Za-z]+)$/u;

interface ModelVersion {
  slug: string;
  lane: string;
  version: bigint[];
}

const isNewer: (candidate: ModelVersion, current: ModelVersion) => boolean = (
  candidate,
  current
): boolean => {
  let newer = false;
  for (
    let index = 0;
    index < Math.max(candidate.version.length, current.version.length);
    index += 1
  ) {
    const part = candidate.version[index] ?? 0n;
    const previous = current.version[index] ?? 0n;
    if (part !== previous) {
      newer = part > previous;
      break;
    }
  }
  return newer;
};

const modelVersions = (models: CatalogModel[]) => {
  const versions = new Map<string, ModelVersion>();
  for (const { slug } of models) {
    const { lane, version } = versionedLanePattern.exec(slug)?.groups ?? {};
    if (lane !== undefined && version !== undefined) {
      versions.set(slug, {
        slug,
        lane,
        version: version.split(".").map(BigInt)
      });
    }
  }
  return versions;
};

const resolveLevels = (
  model: CatalogModel,
  excluded: unknown,
  descriptions: ReadonlyMap<string, string>
) => {
  const levels = model.supported_reasoning_levels;
  if (
    levels === undefined &&
    excluded === undefined &&
    model.default_reasoning_level === undefined
  ) {
    return model;
  }
  const supported = readLevels(levels);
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
  "supported_reasoning_levels",
  "exclude-effort",
  "input_modalities",
  "supports_image_detail_original",
  "available_in_plans",
  "service_tiers",
  "additional_speed_tiers",
  "experimental_supported_tools",
  "apply_patch_tool_type",
  "tool_mode"
]);

const validatePolicy = (
  config: Record<string, unknown>,
  overrides: CatalogModel[]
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
  validateMetadata(defaults);
  const overrides = parseModels(config);
  validatePolicy(config, overrides);
  const bySlug = new Map(overrides.map((model) => [model.slug, model]));
  const upstream = parseModels(source);
  const [template] = upstream;
  if (upstream.length === 0) {
    throw new Error("Official Codex catalog requires at least one model");
  }
  const slugs = new Set(upstream.map(({ slug }) => slug));
  const excluded = new Set(uniqueList(excludedModels, "excluded-models"));
  for (const slug of excluded) {
    if (!slugs.has(slug)) {
      throw new Error(`Unknown base model in excluded-models: ${slug}`);
    }
  }
  const descriptions = new Map<string, string>();
  let priority = 0;
  for (const model of upstream) {
    priority = Math.max(priority, readPriority(model.priority));
    if ("exclude-effort" in model || "exclude_effort" in model) {
      throw new Error("exclude-effort belongs in the local policy");
    }
    if (model.supported_reasoning_levels !== undefined) {
      for (const level of readLevels(model.supported_reasoning_levels)) {
        if ("description" in level && !descriptions.has(level.effort)) {
          descriptions.set(level.effort, level.description);
        }
      }
    }
  }
  const additions = overrides.filter(({ slug }) => !slugs.has(slug));
  const models = [
    ...upstream,
    ...additions.map(({ slug }, index) => ({
      ...template,
      slug,
      priority: readPriority(priority + index + 1),
      upgrade: null,
      visibility: "list"
    }))
  ]
    .map((base: CatalogModel) => {
      const { "exclude-effort": removed, ...fields }: Record<string, unknown> =
        bySlug.get(base.slug) ?? {};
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
      return resolveLevels(model, removed, descriptions);
    })
    .filter(({ slug }) => !excluded.has(slug));
  const versions = modelVersions(models);
  const latestByLane = new Map<string, ModelVersion>();
  for (const version of versions.values()) {
    const current = latestByLane.get(version.lane);
    if (!current || isNewer(version, current)) {
      latestByLane.set(version.lane, version);
    }
  }
  return {
    ...source,
    models: models.map((model) => {
      const version = versions.get(model.slug);
      const older =
        version !== undefined &&
        latestByLane.get(version.lane)?.slug !== model.slug;
      const upgraded =
        model.upgrade !== null &&
        model.upgrade !== undefined &&
        !(isRecord(model.upgrade) && excluded.has(String(model.upgrade.model)));
      return (older || upgraded) &&
        bySlug.get(model.slug)?.visibility === undefined
        ? { ...model, visibility: "hide" }
        : model;
    })
  };
};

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
const input = JSON.stringify(
  resolveModelCatalog(
    policy,
    JSON.parse(
      sourcePath === undefined
        ? await fetchSource(
            "https://raw.githubusercontent.com/openai/codex/refs/heads/main/codex-rs/models-manager/models.json"
          )
        : fs.readFileSync(sourcePath === "-" ? 0 : sourcePath, "utf-8")
    )
  ),
  null,
  2
);
{
  const file = "model_catalog.json";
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
