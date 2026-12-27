import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { parse } from "yaml";

interface Route {
  provider: string;
  model: string;
  priority: number | null;
}

const mapping = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Expected a mapping");
  }
  return Object.fromEntries(Object.entries(value));
};

const rows = (value: unknown) => {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a list");
  }
  return value.map(mapping);
};

const identifier = (value: unknown, pattern: RegExp) => {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new TypeError("Expected a model or provider ID");
  }
  return value;
};

const providerIdentifier = (value: unknown) =>
  identifier(value, /^[\w.-]+(?:\/[\w.-]+)*$/u);

const modelIdentifier = (value: unknown) =>
  identifier(value, /^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?$/u);

const exclusionList = (value: unknown = []): unknown[] => {
  if (!Array.isArray(value)) {
    throw new TypeError("Invalid exclusion list");
  }
  return value;
};

const trimModelId = (id: string) =>
  id.replaceAll(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

// Go uses simple lowercase mapping, which maps dotted capital I to one rune.
const lowercaseModelId = (id: string) =>
  Array.from(id, (character) =>
    character === "\u0130" ? "i" : character.toLowerCase()
  ).join("");

const matchesExclusion = (pattern: unknown, modelId: string) => {
  if (typeof pattern !== "string") {
    return false;
  }
  const [prefix, ...segments] = lowercaseModelId(trimModelId(pattern)).split(
    "*"
  );
  const suffix = segments.pop();
  if (suffix === undefined) {
    return prefix === modelId;
  }
  if (
    prefix.length + suffix.length > modelId.length ||
    !modelId.startsWith(prefix) ||
    !modelId.endsWith(suffix)
  ) {
    return false;
  }
  const middle = modelId.slice(prefix.length, modelId.length - suffix.length);
  let offset = 0;
  for (const segment of segments) {
    const index = middle.indexOf(segment, offset);
    if (index === -1) {
      return false;
    }
    offset = index + segment.length;
  }
  return true;
};

const apiPriority = (keyPriority: unknown, groupPriority: unknown) => {
  const priority = keyPriority ?? groupPriority ?? 0;
  if (typeof priority !== "number" || !Number.isSafeInteger(priority)) {
    throw new TypeError("Invalid priority");
  }
  return priority;
};

const apiRoutes = (config: Record<string, unknown>, alias: string) => {
  const routes: Route[] = [];
  let disabled = false;
  const modelId = lowercaseModelId(alias);
  for (const [family, groups] of Object.entries(
    mapping(config["api-keys"] ?? {})
  )) {
    const compatible = family === "openai-compatibility";
    for (const group of rows(groups)) {
      const keys = compatible ? [] : rows(group.keys ?? []);
      const byModel = new Map<string, Route>();
      for (const key of keys.length === 0 ? [group] : keys) {
        const matches = rows(key.models ?? group.models ?? [])
          .map((model) => {
            const name =
              typeof model.name === "string"
                ? trimModelId(model.name)
                : model.name;
            const configuredAlias =
              typeof model.alias === "string"
                ? trimModelId(model.alias) || undefined
                : model.alias;
            return {
              name,
              alias: configuredAlias ?? name,
              disabled: model.disabled
            };
          })
          .filter((model) => model.alias === alias);
        for (const model of matches) {
          const priority = apiPriority(key.priority, group.priority);
          const exclusions = compatible
            ? []
            : exclusionList(
                key["excluded-models"] ?? group["excluded-models"] ?? []
              );
          const excluded = exclusions.some((pattern) =>
            matchesExclusion(pattern, modelId)
          );
          if (group.disabled === true || model.disabled === true || excluded) {
            disabled = true;
          } else {
            const name = modelIdentifier(model.name);
            if (priority > (byModel.get(name)?.priority ?? -Infinity)) {
              byModel.set(name, {
                provider: providerIdentifier(group.name),
                model: name,
                priority
              });
            }
          }
        }
      }
      routes.push(...byModel.values());
    }
  }
  return { routes, disabled };
};

const oauthRoutes = (oauth: Record<string, unknown>, alias: string) => {
  const routes: Route[] = [];
  let disabled = false;
  const settings = mapping(oauth.settings ?? {});
  const aliases = mapping(oauth["model-alias"] ?? {});
  const excluded = mapping(oauth["excluded-models"] ?? {});
  for (const provider of Object.keys({
    ...settings,
    ...aliases,
    ...excluded
  })) {
    const exclusions = exclusionList(excluded[provider]);
    const names = new Set<string>();
    const entries = rows(aliases[provider] ?? []);
    for (const entry of entries) {
      if (
        entry.alias === alias ||
        (entry.fork === true && entry.name === alias)
      ) {
        names.add(modelIdentifier(entry.name));
      }
    }
    if (
      rows(settings[provider] ?? []).some(({ name }) => name === alias) &&
      !entries.some(({ name, fork }) => name === alias && fork !== true)
    ) {
      names.add(alias);
    }
    if (exclusions.includes(alias)) {
      disabled = true;
    }
    for (const model of names) {
      const modelId = lowercaseModelId(model);
      if (exclusions.some((pattern) => matchesExclusion(pattern, modelId))) {
        disabled = true;
      } else {
        routes.push({
          provider: providerIdentifier(provider),
          model: modelIdentifier(model),
          priority: null
        });
      }
    }
  }
  return { routes, disabled };
};

const explain = (config: Record<string, unknown>, alias: string) => {
  const api = apiRoutes(config, alias);
  const oauth = oauthRoutes(mapping(config.oauth ?? {}), alias);
  const routes = [...api.routes, ...oauth.routes];
  if (routes.length === 0) {
    return {
      status: api.disabled || oauth.disabled ? "disabled" : "unknown",
      routes
    };
  }
  const priorities = new Set(routes.map(({ priority }) => priority));
  if (routes.length > 1 && priorities.has(null)) {
    return { status: "ambiguous", routes };
  }
  routes.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  return {
    status: priorities.size === routes.length ? "resolved" : "ambiguous",
    routes
  };
};

const [alias, ...extra] = process.argv.slice(2);
if (!alias || alias.startsWith("-") || extra.length > 0) {
  process.stdout.write('{"status":"invalid-arguments","routes":[]}\n');
  process.exitCode = 2;
} else {
  try {
    await using sample = await open(
      new URL("../config.example.yaml", import.meta.url),
      constants.O_NOFOLLOW + constants.O_NONBLOCK
    );
    const stat = await sample.stat();
    if (!stat.isFile()) {
      throw new TypeError("Expected a regular sample file");
    }
    const result = explain(
      mapping(parse(await sample.readFile("utf-8"), { logLevel: "error" })),
      alias
    );
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.status === "resolved" ? 0 : 1;
  } catch {
    process.stdout.write('{"status":"invalid-config","routes":[]}\n');
    process.exitCode = 2;
  }
}
