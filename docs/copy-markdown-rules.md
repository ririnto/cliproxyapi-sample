# Copy the Markdown rules

Run these commands from the destination repository with `sample` set to the absolute path of this checkout.
Review existing rules before replacing them.

## Install the rules

```sh
mkdir -p rules
cp -i "$sample"/rules/*.ts "$sample"/rules/*.LICENSE rules/
```

Merge the [custom rules and their settings](../.markdownlint-cli2.jsonc) into the destination's Markdownlint CLI2 configuration.
Keep its file selection and ignores.
If the check reports dependency files, exclude `node_modules/` as the sample does in [.gitignore](../.gitignore).
If you replace a box-drawing search rule, remove its plugin only when no other rule uses it.

Install `markdownlint` and `markdownlint-cli2` with the destination's package manager.
Check compatibility with the [pnpm catalog](../pnpm-workspace.yaml) and copy `check:markdownlint-cli2` from [package.json](../package.json).

## Check the migration

Run `pnpm check:markdownlint-cli2` before and after adding a temporary Markdown file within the checked paths.
Put a box-drawing character such as U+2514 in a code block and expect `docs/no-box-drawing`.
Replace it with `+--` and check that the diagnostic disappears.
Remove the temporary file.

## Optional TypeScript script check

The [script check](../tests/checks/check-typescript-scripts.ts) runs independently of Markdownlint.
Copy it with its [allowlist](../tests/checks/typescript-script-allowlist.json) and the `check:typescript-scripts` script from the package manifest.
Run `pnpm check:typescript-scripts` at the destination Git root.
For each reported `.cjs` or `.mjs` file, migrate it to TypeScript or record its exact relative path and the host requirement that prevents migration.
