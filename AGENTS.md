# CLIProxyAPI Sample

This checkout contains proxy and client configuration samples.
Keep real keys and account files out of the samples.
Test routing with an isolated proxy and mock providers unless the user authorizes live requests.

## Edit the source configuration

- For the Codex picker, edit `.codex/model_catalog.override.yaml` and run `pnpm generate:model-catalog`.
- For proxy routes and context limits, edit `cliproxyapi/models.yaml`.
- For request filters and OAuth exclusions, edit `cliproxyapi/config.overrides.yaml`.
- Run `pnpm generate:cliproxyapi` after changing either proxy input.

Review the generated diff for unrelated upstream changes.
New picker entries inherit the first upstream model's capabilities, so check them against the configured route.
Run `node --test tests/model-catalog.test.ts` for catalog or proxy changes.
Run `pnpm pre-push` separately because it checks generated files, types and lint without running those tests.

## Edit user instruction templates

Treat these files as repository content for their installation targets.
Keep checkout instructions here.

- `.claude/AGENTS.md` installs as `~/.claude/CLAUDE.md`.
- `.codex/AGENTS.md` installs as `~/.codex/AGENTS.md`.
- `.freehand/AGENTS.md` installs as `~/.freehand/AGENTS.md`.
