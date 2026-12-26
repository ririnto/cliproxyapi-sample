import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parse,
  parseDocument,
  stringify,
  visit
} from "yaml";

import { selectModelVersions } from "../.codex/model-versions.ts";
import {
  proxyCodexModels,
  withPersistentProviderModels
} from "../.codex/persistent-models.ts";

const root = path.resolve(import.meta.dirname, "..");
const persistentPolicy: unknown = parseDocument(
  fs.readFileSync(path.join(root, ".codex/models.yaml"), "utf-8")
).toJS();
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

const readIsCompat = (value: unknown) => {
  if (typeof value !== "boolean") {
    throw new TypeError("Expected a boolean for is-compat");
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
const readModel = (model: Record<string, unknown>) => {
  const context = model["max-context-length"];
  return {
    name: readString(model.name),
    contextWindow: context === undefined ? undefined : readWindow(context)
  };
};

const readRouteModel = (raw: unknown) => {
  const model = readMap(raw);
  const { "is-compat": isCompat = defaultIsCompat } = model;
  return {
    ...readModel(model),
    alias: readString(model.alias),
    isCompat: readIsCompat(isCompat),
    display_name: readString(model.display_name),
    efforts: readList(model.efforts).map(readString),
    modes: readList(model.modes ?? []).map(readString)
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
          (isAlias(value) && isSeq(value.resolve(modelsDocument)))
        ) {
          pair.value = value;
        }
      }
    }
  }
});
const modelConfig = readMap(modelsDocument.toJS());
const defaults = readMap(modelConfig.defaults);
const defaultIsCompat = readIsCompat(defaults["is-compat"]);
const defaultContextWindow = readWindow(defaults["max-context-length"]);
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

const applyTemplate = (upstream: string) => {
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
  claude: "output_config.effort",
  "openai-compatibility": "reasoning_effort"
} as const;

const renderConfig = (template: string, catalog: CatalogModel[]) => {
  const routeWindows = resolveRouteContextWindows(catalog);
  const rules = (["claude", "openai-compatibility"] as const).flatMap(
    (protocol) => {
      const field = effortFields[protocol];
      const models = apiKeys[protocol].flatMap((group) => group.models);
      return effortOrder.flatMap((requested, index) => {
        const byTarget = new Map<string, string[]>();
        for (const { name, efforts: supported } of models) {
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
          "is-compat": model.isCompat,
          thinking: {
            levels: [
              ...effortOrder,
              ...(protocol === "claude" && model.modes.includes("persistent")
                ? ["disabled"]
                : [])
            ],
            ...(model.modes.length > 0 && { modes: model.modes })
          }
        }))
      }))
    ])
  );
  const entries = new Map(catalog.map((model) => [model.slug, model]));
  const { latest } = selectModelVersions(
    catalog.filter(({ visibility }) => visibility === "list")
  );
  const codexSlugs = new Set([...latest, ...codexContextWindows.keys()]);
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
    } else {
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
const providerCatalog = withPersistentProviderModels(
  JSON.parse(
    await fetchSource(
      "https://raw.githubusercontent.com/router-for-me/models/refs/heads/main/models.json"
    )
  ),
  persistentPolicy
);
const input = renderConfig(applyTemplate(upstream), catalog);
const file = "config.example.yaml";
for (const [output, inputText] of [
  [file, input],
  [
    ".codex/proxy_model_catalog.json",
    JSON.stringify(
      {
        models: proxyCodexModels(
          catalog,
          persistentPolicy,
          parseDocument(input).toJS()
        )
      },
      null,
      2
    )
  ],
  [
    ".codex/proxy_provider_catalog.json",
    JSON.stringify(providerCatalog, null, 2)
  ]
] as const) {
  using staging = fs.mkdtempDisposableSync(
    path.join(tmpdir(), "model-generation-")
  );
  const staged = path.join(staging.path, path.basename(output));
  fs.writeFileSync(staged, inputText);
  execFileSync("pnpm", ["exec", "ultracite", "fix", staged], { cwd: root });
  const content = fs.readFileSync(staged, "utf-8");
  const target = path.join(root, output);
  if (!fs.existsSync(target) || fs.readFileSync(target, "utf-8") !== content) {
    if (check) {
      throw new Error(`Regenerate stale model configuration: ${output}`);
    }
    const temporaryPath = `${target}.tmp`;
    fs.writeFileSync(temporaryPath, content);
    fs.renameSync(temporaryPath, target);
  }
}
