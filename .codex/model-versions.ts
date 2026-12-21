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
