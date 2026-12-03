import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { CatalogModel } from "../cliproxyapi/model-config.ts";
import {
  mergeCatalogModels,
  parseModels,
  readCatalogOverrides,
  readModelConfig,
  resolveRouteContextWindows
} from "../cliproxyapi/model-config.ts";

const root = path.resolve(import.meta.dirname, "..");
/** @param {string} url URL of the upstream source file. */
const fetchSource = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(`Could not load ${url}: HTTP ${response.status}`);
  }
  return await response.text();
};

const modelConfig = readModelConfig();

const versionedLanePattern =
  /^gpt-(?<version>[0-9]+(?:\.[0-9]+)*)-(?<lane>[A-Za-z]+)$/u;

interface ModelVersion {
  slug: string;
  lane: string;
  version: bigint[];
}

/** @type {(candidate: ModelVersion, current: ModelVersion) => boolean} */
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

/** @param {CatalogModel[]} models Source model records. */
const modelVersions = (models: CatalogModel[]) => {
  /** @type {Map<string, ModelVersion>} */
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

/** @param {CatalogModel[]} originalModels Merged upstream and local models. */
const resolveModelCatalog = (originalModels: CatalogModel[]) => {
  const routeWindows = resolveRouteContextWindows(modelConfig, originalModels);
  const versions = modelVersions(originalModels);
  /** @type {Map<string, ModelVersion>} */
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
  /** @type {CatalogModel[]} */
  return originalModels.map((base) => {
    const { slug } = base;
    const version = versions.get(slug);
    const latest = version && latestByLane.get(version.lane);
    const routeWindow = routeWindows.get(slug);
    const contextWindow =
      routeWindow ??
      (typeof base.context_window === "number"
        ? Math.min(base.context_window, modelConfig.defaultContextWindow)
        : undefined);
    return {
      ...base,
      ...((base.upgrade !== null && base.upgrade !== undefined) ||
      (latest !== undefined && latest.slug !== slug)
        ? { visibility: "hide" }
        : {}),
      ...(contextWindow === undefined ? {} : { context_window: contextWindow })
    };
  });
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
    "Usage: node scripts/update-model-catalog.ts [<source> | -] [--check]"
  );
}
const input = JSON.stringify(
  {
    models: resolveModelCatalog(
      mergeCatalogModels(
        parseModels(
          JSON.parse(
            sourcePath === undefined
              ? await fetchSource(modelConfig.url)
              : fs.readFileSync(sourcePath === "-" ? 0 : sourcePath, "utf-8")
          )
        ),
        readCatalogOverrides()
      )
    )
  },
  null,
  2
);
{
  const file = ".codex/model_catalog.json";
  using staging = fs.mkdtempDisposableSync(
    path.join(tmpdir(), "model-generation-")
  );
  const staged = path.join(staging.path, path.basename(file));
  fs.writeFileSync(staged, input);
  execFileSync("pnpm", ["exec", "ultracite", "fix", staged], { cwd: root });
  const content = fs.readFileSync(staged, "utf-8");
  const target = path.join(root, file);
  if (!fs.existsSync(target) || fs.readFileSync(target, "utf-8") !== content) {
    if (check) {
      throw new Error(`Regenerate stale model configuration: ${file}`);
    }
    const temporaryPath = `${target}.tmp`;
    fs.writeFileSync(temporaryPath, content);
    fs.renameSync(temporaryPath, target);
  }
}
