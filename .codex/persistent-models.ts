type Model = Record<string, unknown> & { slug: string };
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const persistentSlugs = (policy: unknown) => {
  if (!isRecord(policy) || !Array.isArray(policy.models)) {
    throw new TypeError("Expected a model policy");
  }
  const slugs = new Set<string>();
  for (const model of policy.models) {
    if (!isRecord(model) || typeof model.slug !== "string") {
      throw new TypeError("Expected a model slug");
    }
    if (model.modes !== undefined) {
      if (
        !Array.isArray(model.modes) ||
        model.modes.length !== 1 ||
        model.modes[0] !== "persistent"
      ) {
        throw new TypeError("Expected modes: [persistent]");
      }
      slugs.add(model.slug);
    }
  }
  return slugs;
};

export const withPersistentProviderModels = (
  catalog: unknown,
  policy: unknown
) => {
  if (!isRecord(catalog)) {
    throw new TypeError("Expected a provider catalog");
  }
  const slugs = persistentSlugs(policy);
  return Object.fromEntries(
    Object.entries(catalog).map(([provider, entries]) => [
      provider,
      (provider.startsWith("codex-") || provider === "copilot") &&
      Array.isArray(entries)
        ? entries.map((model: unknown) => {
            if (
              !isRecord(model) ||
              typeof model.id !== "string" ||
              !slugs.has(model.id)
            ) {
              return model;
            }
            if (!isRecord(model.thinking)) {
              throw new TypeError(`Missing thinking for ${model.id}`);
            }
            const modes: unknown[] = Array.isArray(model.thinking.modes)
              ? model.thinking.modes
              : [];
            return {
              ...model,
              thinking: {
                ...model.thinking,
                modes: [...new Set([...modes, "persistent"])]
              }
            };
          })
        : entries
    ])
  );
};

export const withPersistentModels = <T extends Model>(
  models: T[],
  policy: unknown
): T[] => {
  const slugs = persistentSlugs(policy);
  const template = models.find(
    (model) =>
      isRecord(model.model_messages) &&
      isRecord(model.model_messages.persistent_turn_budget)
  );
  const instructionTemplate = models.find(
    (model) =>
      isRecord(model.model_messages) &&
      typeof model.model_messages.persistent_instructions === "string" &&
      model.model_messages.persistent_instructions.trim() !== ""
  );
  return models.map((model) => {
    if (!slugs.has(model.slug)) {
      return model;
    }
    const levels: unknown = model.supported_reasoning_levels;
    if (
      !Array.isArray(levels) ||
      !levels.every(
        (level: unknown) => isRecord(level) && typeof level.effort === "string"
      )
    ) {
      throw new Error(`Missing reasoning levels for ${model.slug}`);
    }
    const supported: unknown[] = levels;
    const messages = model.model_messages;
    const sourceMessages = template?.model_messages;
    const sourceInstructions = instructionTemplate?.model_messages;
    return {
      ...model,
      supported_reasoning_levels: supported.some(
        (level: unknown) => isRecord(level) && level.effort === "persistent"
      )
        ? supported
        : [
            ...supported,
            {
              effort: "persistent",
              description: "Keep working on long-running tasks"
            }
          ],
      ...(isRecord(messages) &&
        isRecord(sourceMessages) && {
          model_messages: {
            ...messages,
            ...(isRecord(sourceInstructions) &&
              (typeof messages.persistent_instructions !== "string" ||
                messages.persistent_instructions.trim() === "") && {
                persistent_instructions:
                  sourceInstructions.persistent_instructions
              }),
            persistent_turn_budget:
              messages.persistent_turn_budget ??
              sourceMessages.persistent_turn_budget
          }
        })
    };
  });
};

export const proxyCodexModels = (
  models: Model[],
  policy: unknown,
  config: unknown
) => {
  const selected = persistentSlugs(policy);
  const native = withPersistentModels(models, policy).map((model) => {
    const messages = model.model_messages;
    return typeof model.base_instructions !== "string" &&
      isRecord(messages) &&
      typeof messages.instructions_template === "string"
      ? { ...model, base_instructions: messages.instructions_template }
      : model;
  });
  const bySlug = new Map(native.map((model) => [model.slug, model]));
  const apiKeys =
    isRecord(config) && isRecord(config["api-keys"])
      ? config["api-keys"]
      : undefined;
  const groups: unknown[] =
    apiKeys && Array.isArray(apiKeys.codex) ? apiKeys.codex : [];
  for (const group of groups) {
    if (isRecord(group) && Array.isArray(group.models)) {
      for (const model of group.models) {
        if (
          isRecord(model) &&
          typeof model.alias === "string" &&
          typeof model.name === "string" &&
          selected.has(model.alias) &&
          !bySlug.has(model.name)
        ) {
          const source = bySlug.get(model.alias);
          if (!source) {
            throw new Error(`Missing native template for ${model.alias}`);
          }
          bySlug.set(model.name, { ...source, slug: model.name });
        }
      }
    }
  }
  return [...bySlug.values()];
};
