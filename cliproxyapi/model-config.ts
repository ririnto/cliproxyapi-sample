import fs from "node:fs";

import { isMap, isScalar, parseDocument, visit } from "yaml";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type CatalogModel = Record<string, unknown> & { slug: string };

export const parseModels = (value: unknown): CatalogModel[] => {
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

export const readWindow = (value: unknown) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("Expected a positive context window");
  }
  return value;
};

const readRouteModel = (raw: unknown) => {
  const model = readMap(raw);
  return {
    alias: readString(model.alias),
    name: readString(model.name),
    display_name: readString(model.display_name),
    efforts: readList(model.efforts).map(readString),
    context_window:
      model.context_window === undefined
        ? undefined
        : readWindow(model.context_window)
  };
};

const readYamlWithSequenceMerge = (
  file: URL,
  sequenceField: string
): unknown => {
  const document = parseDocument(fs.readFileSync(file, "utf-8"), {
    merge: true
  });
  if (document.errors.length > 0) {
    throw document.errors[0];
  }

  visit(document, {
    Pair(_key, pair) {
      if (
        isScalar(pair.key) &&
        pair.key.value === sequenceField &&
        isMap(pair.value)
      ) {
        const [entry] = pair.value.items;
        if (
          pair.value.items.length === 1 &&
          isScalar(entry?.key) &&
          entry.key.source === "<<"
        ) {
          pair.value = entry.value;
        }
      }
    }
  });
  return document.toJS();
};

export const readModelConfig = () => {
  const modelConfig = readMap(
    readYamlWithSequenceMerge(
      new URL("models.yaml", import.meta.url),
      "efforts"
    )
  );
  const defaultContextWindow = readWindow(modelConfig.default_context_window);
  const url = readString(
    readList(modelConfig.sources)
      .map(readMap)
      .find(({ type }) => type === "codex-catalog")?.url
  );
  const { claude, codex } = readMap(modelConfig.routes);
  const routes = Object.fromEntries(
    (
      [
        ["claude", claude],
        ["codex", codex]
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
  return { defaultContextWindow, routes, url };
};

export const readCatalogOverrides = () =>
  parseModels(
    readYamlWithSequenceMerge(
      new URL("../.codex/model_catalog.override.yaml", import.meta.url),
      "supported_reasoning_levels"
    )
  );

export const mergeCatalogModels = (
  upstreamModels: CatalogModel[],
  overrideModels: CatalogModel[]
): CatalogModel[] => {
  const overridesBySlug = new Map(
    overrideModels.map((model) => [model.slug, model])
  );
  const [template] = upstreamModels;
  if (template === undefined) {
    throw new Error("Official Codex catalog requires at least one model");
  }
  const upstreamSlugs = new Set(upstreamModels.map(({ slug }) => slug));
  const lastPriority = upstreamModels.at(-1)?.priority;
  if (typeof lastPriority !== "number" || !Number.isSafeInteger(lastPriority)) {
    throw new TypeError("Invalid final upstream model priority");
  }
  return [
    ...upstreamModels.map((model) => ({
      ...model,
      ...overridesBySlug.get(model.slug)
    })),
    ...overrideModels
      .filter(({ slug }) => !upstreamSlugs.has(slug))
      .map((model, index) => ({
        ...template,
        ...model,
        priority: lastPriority + index + 1
      }))
  ];
};

export const resolveRouteContextWindows = (
  { defaultContextWindow, routes }: ReturnType<typeof readModelConfig>,
  catalog: CatalogModel[]
) => {
  const modelsBySlug = new Map(catalog.map((model) => [model.slug, model]));
  const requestsByAlias = new Map<string, Set<number>>();
  for (const { models } of Object.values(routes).flat()) {
    for (const { alias, context_window: requested } of models) {
      const requests = requestsByAlias.get(alias) ?? new Set<number>();
      requests.add(requested ?? defaultContextWindow);
      requestsByAlias.set(alias, requests);
    }
  }
  return new Map(
    Array.from(requestsByAlias, ([alias, requests]) => {
      const model = modelsBySlug.get(alias);
      const maximum = readWindow(
        model?.max_context_window ?? model?.context_window
      );
      const window = Math.min(maximum, ...requests);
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
