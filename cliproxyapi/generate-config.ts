import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parse,
  parseDocument,
  stringify,
  visit
} from "yaml";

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
const latestListedVersionsByLane = (upstreamModels: CatalogModel[]) => {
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

  return latestListedByLane;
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

const readMap = (value: unknown) => {
  if (!isRecord(value)) {
    throw new TypeError("Expected a YAML mapping");
  }
  return value;
};

const readList = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a YAML sequence");
  }
  return value;
};

const readString = (value: unknown) => {
  if (typeof value !== "string") {
    throw new TypeError("Expected a YAML string");
  }
  return value;
};

const readWindow = (value: unknown) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("Expected a positive context window");
  }
  return value;
};

const effortOrder = ["max", "xhigh", "high", "medium", "low"];
const validEfforts = new Set([
  ...effortOrder,
  "none",
  "minimal",
  "ultra",
  "persistent"
]);

const readModel = (model: Record<string, unknown>) => {
  const name = readString(model.name);
  const context = model["max-context-length"];
  const raw = model["exclude-effort"];
  const excluded = raw === undefined ? [] : raw;
  if (
    !Array.isArray(excluded) ||
    (raw !== undefined && !excluded.length) ||
    new Set(excluded).size !== excluded.length ||
    excluded.some(
      (value: unknown) => typeof value !== "string" || !validEfforts.has(value)
    )
  ) {
    throw new Error(
      `Expected unique, known values in a nonempty exclude-effort list for ${name}`
    );
  }
  return {
    name,
    excluded: excluded.map(readString),
    contextWindow: context === undefined ? undefined : readWindow(context)
  };
};

const readRouteModel = (raw: unknown) => {
  const model = readMap(raw);
  return {
    ...readModel(model),
    alias: readString(model.alias),
    display_name: readString(model.display_name),
    efforts: readList(model.efforts).map(readString)
  };
};

const modelsDocument = parseDocument(
  fs.readFileSync(new URL("models.yaml", import.meta.url), "utf-8"),
  { merge: true }
);
if (modelsDocument.errors.length > 0) {
  throw modelsDocument.errors[0];
}
visit(modelsDocument, {
  Pair(_key, pair, ancestors) {
    if (
      isScalar(pair.key) &&
      ["exclude-effort", "exclude_effort"].includes(String(pair.key.value))
    ) {
      const keys = ancestors.filter(isPair).map(({ key }) => String(key));
      if (
        pair.key.value !== "exclude-effort" ||
        !isSeq(ancestors.at(-2)) ||
        !(
          (keys.length === 3 &&
            keys.join(".") === "oauth.codex.model-settings") ||
          (keys.length === 4 &&
            keys[0] === "routes" &&
            ["claude", "openai-compatibility"].includes(keys[1]) &&
            keys[3] === "models")
        )
      ) {
        throw new Error(
          "Place exclude-effort on a model in oauth.codex.model-settings[] or routes.<protocol>.<provider>.models[]"
        );
      }
    }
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
          (isAlias(value) && isSeq(value.resolve(modelsDocument)))
        ) {
          pair.value = value;
        }
      }
    }
  }
});
const modelConfig = readMap(modelsDocument.toJS());
const defaultContextWindow = readWindow(
  readMap(modelConfig.defaults)["max-context-length"]
);
const codexModels = readList(
  readMap(readMap(modelConfig.oauth).codex)["model-settings"]
).map((raw) => readModel(readMap(raw)));
if (new Set(codexModels.map(({ name }) => name)).size !== codexModels.length) {
  throw new Error("Duplicate model name in oauth.codex.model-settings");
}
const codexContextWindows = new Map(
  codexModels.flatMap(({ name, contextWindow }) =>
    contextWindow === undefined ? [] : [[name, contextWindow] as const]
  )
);
const catalogUrl = readString(
  readList(modelConfig.sources)
    .map(readMap)
    .find(({ type }) => type === "codex-catalog")?.url
);
const { claude, "openai-compatibility": openaiCompatibility } = readMap(
  modelConfig.routes
);
const apiKeys = Object.fromEntries(
  (
    [
      ["claude", claude],
      ["openai-compatibility", openaiCompatibility]
    ] as const
  ).map(
    ([protocol, groups]) =>
      [
        protocol,
        Object.entries(readMap(groups)).map(([name, raw]) => {
          const route = readMap(raw);
          return {
            name,
            ...route,
            models: readList(route.models).map(readRouteModel)
          };
        })
      ] as const
  )
);

const resolveRouteContextWindows = (catalog: CatalogModel[]) => {
  const modelsBySlug = new Map(catalog.map((model) => [model.slug, model]));
  const requestsByAlias = new Map<string, Set<number>>();
  for (const { models } of Object.values(apiKeys).flat()) {
    for (const { alias, contextWindow: requested } of models) {
      const requests = requestsByAlias.get(alias) ?? new Set<number>();
      requests.add(requested ?? defaultContextWindow);
      requestsByAlias.set(alias, requests);
    }
  }
  return new Map(
    Array.from(requestsByAlias, ([alias, requests]) => {
      const model = modelsBySlug.get(alias);
      const maximum = model?.max_context_window ?? model?.context_window;
      const window = Math.min(
        ...requests,
        ...(maximum === undefined ? [] : [readWindow(maximum)])
      );
      if (requests.size > 1) {
        const values = [...requests].toSorted((left, right) => left - right);
        process.stderr.write(
          `Conflicting context windows for ${alias}: ${values.join(", ")} (using ${window})\n`
        );
      }
      return [alias, window];
    })
  );
};

/**
 * @param {string} upstream Upstream configuration.
 */
const applyTemplate = (upstream: string) => {
  /** @type {unknown} */
  const proxyOverrides: unknown = parse(
    fs.readFileSync(new URL("config.overrides.yaml", import.meta.url), "utf-8")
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
    const { anchor, comment, insert, replace } = override;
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
    proxy = proxy.replace(original, () =>
      replace === true ? `\n${insert}\n` : `\n${retained}\n${insert}\n`
    );
  }
  return proxy.replace(
    '\n      config-list: ["a", "b"]\n',
    '\n      config-list:\n        - "a"\n        - "b"\n'
  );
};

const effortFields = {
  codex: "reasoning.effort",
  "openai-response": "reasoning.effort",
  openai: "reasoning_effort",
  claude: "output_config.effort"
} as const;

const effortFilter = (
  protocol: keyof typeof effortFields,
  names: string[],
  excluded: string[],
  upstream?: string
) => {
  const field = effortFields[protocol];
  return {
    models: names.flatMap((name) => {
      if (!name.trim() || name.includes("*")) {
        throw new Error(`Expected exact exclude-effort model: ${name}`);
      }
      return excluded.map((effort) => ({
        name,
        protocol,
        match: [
          {
            [field]: effort,
            ...(upstream !== undefined && { model: upstream })
          }
        ]
      }));
    }),
    params: [field]
  };
};

const catalogFilters = (template: string, catalog: CatalogModel[]) => {
  const copilot = parseDocument(template).getIn([
    "oauth",
    "model-alias",
    "copilot"
  ]);
  const routes = isSeq(copilot) ? readList(copilot.toJSON()).map(readMap) : [];
  return codexModels.flatMap(({ name, excluded }) => {
    if (!excluded.length) {
      return [];
    }
    const filters = [];
    if (catalog.some(({ slug }) => slug === name)) {
      filters.push(effortFilter("codex", [name], excluded));
    }
    for (const route of routes) {
      if (route.alias === name) {
        const upstream = readString(route.name);
        const names = [name, upstream];
        const chatNames = apiKeys["openai-compatibility"].some(({ models }) =>
          models.some((model) => model.alias === name)
        )
          ? [upstream]
          : names;
        filters.push(
          effortFilter("openai-response", names, excluded),
          effortFilter("openai", chatNames, excluded)
        );
        if (upstream.startsWith("copilot/claude-")) {
          filters.push(effortFilter("claude", names, excluded));
        }
      }
    }
    if (!filters.length) {
      throw new Error(`Unknown exclude-effort model: ${name}`);
    }
    return filters;
  });
};

/**
 * @param {string} template Upstream sample.
 * @param {CatalogModel[]} catalog Official Codex models.
 */
const renderConfig = (template: string, catalog: CatalogModel[]) => {
  const latestListedByLane = latestListedVersionsByLane(catalog);
  const filters = catalogFilters(template, catalog);
  const routeWindows = resolveRouteContextWindows(catalog);
  const rules = (["claude", "openai-compatibility"] as const).flatMap(
    (protocol) => {
      const target = protocol === "claude" ? protocol : "openai";
      const field = effortFields[target];
      const models = apiKeys[protocol].flatMap((group) => group.models);
      for (const { name, excluded } of models) {
        if (!excluded.length) {
          continue;
        }
        if (
          models.some(
            (other) =>
              other.name === name &&
              other.excluded.toSorted().join(",") !==
                excluded.toSorted().join(",")
          )
        ) {
          throw new Error(
            `Conflicting exclude-effort for the same ${protocol} upstream model: ${name}`
          );
        }
        filters.push(effortFilter(target, [name], excluded, name));
      }
      return effortOrder.flatMap((requested, index) => {
        const byTarget = new Map<string, string[]>();
        for (const { name, excluded, efforts: supported } of models) {
          if (!supported.includes(requested) && !excluded.includes(requested)) {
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
            ...(protocol !== "openai-compatibility" && { protocol }),
            match: [
              {
                [field]: requested,
                ...(models.some(
                  (other) => other.alias === name && other.name !== name
                ) && { model: name })
              }
            ]
          })),
          params: { [field]: forwarded }
        }));
      });
    }
  );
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
  const codexSlugs = new Set([
    ...Array.from(latestListedByLane.values(), ({ slug }) => slug),
    ...codexContextWindows.keys()
  ]);
  const codexContext = Array.from(codexSlugs, (slug) => {
    const target = entries.get(slug);
    return {
      name: slug,
      "max-context-length": Math.min(
        readWindow(target?.max_context_window ?? target?.context_window),
        codexContextWindows.get(slug) ?? defaultContextWindow
      )
    };
  });
  const sections = [
    {
      marker: "routes",
      indent: 0,
      value: { "api-keys": apiKeyGroups }
    },
    {
      marker: "effort-overrides",
      indent: 6,
      value: rules
    },
    { marker: "effort-filters", indent: 6, value: filters },
    { marker: "codex-context", indent: 6, value: codexContext }
  ];
  let proxy = template;
  for (const { marker, indent, value } of sections) {
    const padding = " ".repeat(indent);
    const placeholder = `\n${padding}# @${marker}\n`;
    if (proxy.split(placeholder).length !== 2) {
      throw new Error(`Expected one @${marker} in CLIProxyAPI template`);
    }
    if (Array.isArray(value) && !value.length) {
      proxy = proxy.replace(placeholder, "\n");
      continue;
    }
    const block = stringify(value, {
      aliasDuplicateObjects: false,
      defaultKeyType: "PLAIN",
      defaultStringType: "PLAIN",
      lineWidth: 0
    })
      .trimEnd()
      .replaceAll(/^/gmu, padding);
    proxy = proxy.replaceAll(placeholder, () => `\n${block}\n`);
  }

  const proxyDocument = parseDocument(proxy);
  if (proxyDocument.errors.length > 0) {
    throw proxyDocument.errors[0];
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
    ? fetchSource(catalogUrl)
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
const target = path.join(root, file);
if (!fs.existsSync(target) || fs.readFileSync(target, "utf-8") !== content) {
  if (check) {
    throw new Error(`Regenerate stale model configuration: ${file}`);
  }
  const temporaryPath = `${target}.tmp`;
  fs.writeFileSync(temporaryPath, content);
  fs.renameSync(temporaryPath, target);
}
