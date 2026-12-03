import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { parse, stringify } from "yaml";

import type { CatalogModel } from "./model-config.ts";
import {
  isRecord,
  mergeCatalogModels,
  parseModels,
  readCatalogOverrides,
  readModelConfig,
  readWindow,
  resolveRouteContextWindows
} from "./model-config.ts";

const root = path.resolve(import.meta.dirname, "..");
/** @param {string} url URL of the upstream source file. */
const fetchSource = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(`Could not load ${url}: HTTP ${response.status}`);
  }
  return await response.text();
};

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
  for (
    let index = 0;
    index < Math.max(candidate.version.length, current.version.length);
    index += 1
  ) {
    const part = candidate.version[index] ?? 0n;
    const previous = current.version[index] ?? 0n;
    if (part !== previous) {
      return part > previous;
    }
  }
  return false;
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

/** @param {CatalogModel[]} upstreamModels Official upstream model records. */
const resolveUpstreamAliases = (upstreamModels: CatalogModel[]) => {
  const versions = modelVersions(upstreamModels);
  /** @type {Map<string, ModelVersion>} */
  const latestListedByLane = new Map<string, ModelVersion>();
  for (const { slug, visibility } of upstreamModels) {
    const version = versions.get(slug);
    const current = version && latestListedByLane.get(version.lane);
    if (
      visibility === "list" &&
      version !== undefined &&
      (current === undefined || isNewer(version, current))
    ) {
      latestListedByLane.set(version.lane, version);
    }
  }

  /** @type {Record<string, string>} */
  const aliases: Record<string, string> = Object.fromEntries(
    upstreamModels.flatMap(({ slug }) => {
      const version = versions.get(slug);
      if (version === undefined) {
        return [];
      }
      const target = latestListedByLane.get(version.lane);
      return target !== undefined && isNewer(target, version)
        ? [[slug, target.slug]]
        : [];
    })
  );
  return { aliases, latestListedByLane };
};

const modelConfig = readModelConfig();

/**
 * @param {string} upstream Upstream configuration.
 */
const applyTemplate = (upstream: string) => {
  /** @type {unknown} */
  const proxyOverrides: unknown = parse(
    fs.readFileSync("cliproxyapi/config.overrides.yaml", "utf-8")
  );
  if (!Array.isArray(proxyOverrides)) {
    throw new TypeError("CLIProxyAPI overrides require a list of edits");
  }
  let proxy = upstream;
  for (const override of proxyOverrides) {
    if (
      !isRecord(override) ||
      typeof override.anchor !== "string" ||
      typeof override.insert !== "string"
    ) {
      throw new TypeError("CLIProxyAPI override requires an anchor and insert");
    }
    const { anchor, comment, insert } = override;
    const original = `\n${anchor}\n`;
    if (proxy.split(original).length !== 2) {
      throw new Error(`Expected one CLIProxyAPI upstream anchor: ${anchor}`);
    }
    const indent = anchor.length - anchor.trimStart().length;
    const retained =
      comment === true
        ? anchor
            .split("\n")
            .map((line) => `${line.slice(0, indent)}# ${line.slice(indent)}`)
            .join("\n")
        : anchor;
    proxy = proxy.replace(original, () => `\n${retained}\n${insert}\n`);
  }
  return proxy;
};

/**
 * @param {string} template Upstream sample.
 * @param {CatalogModel[]} catalog Official Codex models.
 */
const renderConfig = (template: string, catalog: CatalogModel[]) => {
  const { aliases, latestListedByLane } = resolveUpstreamAliases(catalog);
  const codexAliases = Object.entries(aliases).map(([alias, name]) => ({
    name,
    alias,
    fork: true
  }));
  const effortOrder = ["max", "xhigh", "high", "medium", "low"];
  const effortFields = {
    claude: "output_config.effort",
    codex: "reasoning.effort"
  } as const;
  const { defaultContextWindow, routes: apiKeys } = modelConfig;
  const routeWindows = resolveRouteContextWindows(
    modelConfig,
    mergeCatalogModels(catalog, readCatalogOverrides())
  );
  const rules = (["claude", "codex"] as const).flatMap((protocol) => {
    const field = effortFields[protocol];
    const effortsByModel = new Map(
      apiKeys[protocol].flatMap(({ models }) =>
        models.map(
          (model) =>
            [
              protocol === "claude" ? model.alias : model.name,
              model.efforts
            ] as const
        )
      )
    );
    return effortOrder.flatMap((requested, index) => {
      const byTarget = new Map<string, string[]>();
      for (const [name, supported] of effortsByModel) {
        if (!supported.includes(requested)) {
          const forwarded =
            effortOrder
              .slice(0, index)
              .findLast((level) => supported.includes(level)) ??
            effortOrder.find((level) => supported.includes(level));
          if (forwarded === undefined) {
            throw new Error(`No usable reasoning effort for ${name}`);
          }
          byTarget.set(forwarded, [...(byTarget.get(forwarded) ?? []), name]);
        }
      }
      return [...byTarget].map(([forwarded, names]) => ({
        models: names.map((name) => ({
          name,
          protocol,
          match: [{ [field]: requested }]
        })),
        params: { [field]: forwarded }
      }));
    });
  });
  const apiKeyGroups = Object.fromEntries(
    Object.entries(apiKeys).map(([protocol, groups]) => [
      protocol,
      groups.map(({ models, ...route }) => ({
        ...route,
        models: models.map((model) => ({
          name: model.name,
          alias: model.alias,
          "display-name": model.display_name,
          "max-context-length": routeWindows.get(model.alias),
          "is-compat": true,
          thinking: { levels: effortOrder }
        }))
      }))
    ])
  );
  const entries = new Map(catalog.map((model) => [model.slug, model]));
  const codexContext = [
    ...[...latestListedByLane.values()].map(({ slug }) => slug),
    ...Object.keys(aliases)
  ].map((slug) => {
    const target = entries.get(aliases[slug] ?? slug);
    return {
      name: slug,
      "max-context-length": Math.min(
        readWindow(target?.max_context_window ?? target?.context_window),
        defaultContextWindow
      )
    };
  });
  const sections = [
    {
      marker: "routes",
      indent: 0,
      quote: false,
      value: { "api-keys": apiKeyGroups }
    },
    {
      marker: "effort-overrides",
      indent: 6,
      quote: false,
      value: rules
    },
    { marker: "codex-aliases", indent: 6, quote: true, value: codexAliases },
    { marker: "codex-context", indent: 6, quote: true, value: codexContext }
  ];
  let proxy = template;
  for (const { marker, indent, quote, value } of sections) {
    const padding = " ".repeat(indent);
    const placeholder = `\n${padding}# @${marker}\n`;
    if (proxy.split(placeholder).length !== 2) {
      throw new Error(`Expected one @${marker} in CLIProxyAPI template`);
    }
    const block = stringify(value, {
      aliasDuplicateObjects: false,
      defaultKeyType: "PLAIN",
      defaultStringType: quote ? "QUOTE_DOUBLE" : "PLAIN",
      lineWidth: 0
    })
      .trimEnd()
      .replaceAll(/^/gmu, padding);
    proxy = proxy.replaceAll(placeholder, () => `\n${block}\n`);
  }

  return proxy;
};

const check = process.argv.at(-1) === "--check";
const args = process.argv.slice(2, check ? -1 : undefined);
const [sourcePath] = args;
if (args.length > 1 || sourcePath === "" || sourcePath?.startsWith("--")) {
  throw new Error(
    "Usage: node cliproxyapi/generate-config.ts [<source> | -] [--check]"
  );
}
const [catalogText, upstream] = await Promise.all([
  sourcePath === undefined
    ? fetchSource(modelConfig.url)
    : fs.readFileSync(sourcePath === "-" ? 0 : sourcePath, "utf-8"),
  fetchSource(
    "https://raw.githubusercontent.com/router-for-me/CLIProxyAPI/refs/heads/main/config.example.yaml"
  )
]);
const catalog = parseModels(JSON.parse(catalogText));
const input = renderConfig(applyTemplate(upstream), catalog);
const file = "config.example.yaml";
using staging = fs.mkdtempDisposableSync(
  path.join(tmpdir(), "model-generation-")
);
const staged = path.join(staging.path, path.basename(file));
fs.writeFileSync(staged, input);
execFileSync("pnpm", ["exec", "ultracite", "fix", staged], { cwd: root });
const content = fs.readFileSync(staged, "utf-8");
const target = path.resolve(file);
if (!fs.existsSync(target) || fs.readFileSync(target, "utf-8") !== content) {
  if (check) {
    throw new Error(`Regenerate stale model configuration: ${file}`);
  }
  const temporaryPath = `${target}.tmp`;
  fs.writeFileSync(temporaryPath, content);
  fs.renameSync(temporaryPath, target);
}
