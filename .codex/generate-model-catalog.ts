import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

const root = path.resolve(import.meta.dirname, "..");
const overridesDocument = parseDocument(
  fs.readFileSync(
    path.join(import.meta.dirname, "model_catalog.override.yaml"),
    "utf-8"
  ),
  { merge: true }
);
if (overridesDocument.errors.length > 0) {
  throw overridesDocument.errors[0];
}
visit(overridesDocument, {
  Pair(_key, pair) {
    if (isMap(pair.value) && pair.value.items.length === 1) {
      const [entry] = pair.value.items;
      if (
        isScalar(entry?.key) &&
        typeof entry.key.value === "symbol" &&
        entry.key.source === "<<"
      ) {
        const { value } = entry;
        if (
          isSeq(value) ||
          (isAlias(value) && isSeq(value.resolve(overridesDocument)))
        ) {
          pair.value = value;
        }
      }
    }
  }
});
const overrideConfig: unknown = overridesDocument.toJS();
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

const parseModels = (value: unknown): CatalogModel[] => {
  if (!isRecord(value) || !Array.isArray(value.models)) {
    throw new TypeError("Model catalog requires a models array");
  }
  const models = value.models.map((model) => {
    if (!isRecord(model) || typeof model.slug !== "string") {
      throw new TypeError("Model catalog entry requires a slug");
    }
    return { ...model, slug: model.slug };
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

const readDefaults = (defaults: unknown) => {
  if (!isRecord(defaults)) {
    throw new TypeError("Model catalog defaults must be a mapping");
  }
  const { context_window: contextWindow, ...modelDefaults } = defaults;
  if (
    contextWindow !== undefined &&
    (typeof contextWindow !== "number" ||
      !Number.isSafeInteger(contextWindow) ||
      contextWindow <= 0)
  ) {
    throw new TypeError("Expected a positive default context window");
  }
  return (model: CatalogModel) => ({
    ...model,
    ...modelDefaults,
    ...(contextWindow !== undefined && {
      context_window:
        typeof model.context_window === "number"
          ? Math.min(model.context_window, contextWindow)
          : contextWindow
    }),
    slug: model.slug
  });
};

const readExcludedSlugs = (
  excludedModels: unknown,
  upstreamSlugs: ReadonlySet<string>
) => {
  if (
    !Array.isArray(excludedModels) ||
    !excludedModels.every((slug: unknown) => typeof slug === "string")
  ) {
    throw new TypeError("Expected excluded-models to be a list of model slugs");
  }
  const excludedSlugs = new Set(excludedModels);
  for (const slug of excludedSlugs) {
    if (!upstreamSlugs.has(slug)) {
      throw new Error(`Unknown base model in excluded-models: ${slug}`);
    }
  }
  return excludedSlugs;
};

const resolveModelCatalog = (catalogOverrides: unknown, source: unknown) => {
  if (!isRecord(catalogOverrides)) {
    throw new TypeError("Expected a model catalog override mapping");
  }
  const { defaults = {}, "excluded-models": excludedModels = [] } =
    catalogOverrides;
  const applyDefaults = readDefaults(defaults);
  const overrideModels = parseModels(catalogOverrides);
  const overridesBySlug = new Map(
    overrideModels.map((model) => [model.slug, model])
  );
  const upstreamModels = parseModels(source);
  const upstreamSlugs = new Set(upstreamModels.map(({ slug }) => slug));
  const excludedSlugs = readExcludedSlugs(excludedModels, upstreamSlugs);
  const [template] = upstreamModels;
  if (template === undefined) {
    throw new Error("Official Codex catalog requires at least one model");
  }
  const reasoningDescriptions = new Map<string, string>();
  for (const { supported_reasoning_levels: levels } of upstreamModels) {
    if (Array.isArray(levels)) {
      for (const level of levels) {
        if (
          isRecord(level) &&
          typeof level.effort === "string" &&
          typeof level.description === "string" &&
          !reasoningDescriptions.has(level.effort)
        ) {
          reasoningDescriptions.set(level.effort, level.description);
        }
      }
    }
  }
  const lastPriority = upstreamModels.at(-1)?.priority;
  if (typeof lastPriority !== "number" || !Number.isSafeInteger(lastPriority)) {
    throw new TypeError("Invalid final upstream model priority");
  }
  const originalModels: CatalogModel[] = [
    ...upstreamModels.map((model) => ({
      ...applyDefaults(model),
      ...overridesBySlug.get(model.slug)
    })),
    ...overrideModels
      .filter(({ slug }) => !upstreamSlugs.has(slug))
      .map((model, index) => ({
        ...applyDefaults(template),
        ...model,
        priority: lastPriority + index + 1
      }))
  ];
  const versions = modelVersions(originalModels);
  const latestByLane = new Map<string, ModelVersion>();
  for (const { slug } of originalModels) {
    const version = versions.get(slug);
    const current = version && latestByLane.get(version.lane);
    if (
      version !== undefined &&
      (current === undefined || isNewer(version, current))
    ) {
      latestByLane.set(version.lane, version);
    }
  }
  const models = originalModels.map((base) => {
    const { slug, supported_reasoning_levels: levels } = base;
    const version = versions.get(slug);
    const latest = version && latestByLane.get(version.lane);
    return {
      ...base,
      ...(Array.isArray(levels) && {
        supported_reasoning_levels: levels.map((level: unknown) =>
          typeof level === "string"
            ? {
                effort: level,
                description: reasoningDescriptions.get(level) ?? level
              }
            : level
        )
      }),
      ...((base.upgrade !== null && base.upgrade !== undefined) ||
      (latest !== undefined && latest.slug !== slug)
        ? { visibility: overridesBySlug.get(slug)?.visibility ?? "hide" }
        : {})
    };
  });
  return models.filter(({ slug }) => !excludedSlugs.has(slug));
};

const check = process.argv.at(-1) === "--check";
const args = process.argv.slice(2, check ? -1 : undefined);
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
  {
    models: resolveModelCatalog(
      overrideConfig,
      JSON.parse(
        sourcePath === undefined
          ? await fetchSource(
              "https://raw.githubusercontent.com/openai/codex/refs/heads/main/codex-rs/models-manager/models.json"
            )
          : fs.readFileSync(sourcePath === "-" ? 0 : sourcePath, "utf-8")
      )
    )
  },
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
