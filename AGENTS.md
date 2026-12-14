# CLIProxyAPI Sample

This checkout contains proxy and client configuration samples.
Keep real keys and account files out of the samples.
Test routing with an isolated proxy and mock providers unless the user authorizes live requests.

## Edit the source configuration

- For the Codex picker and per-model effort exclusions, edit `.codex/model_catalog.override.json` and run `pnpm generate:model-catalog`.
- For proxy routes and context limits, edit `cliproxyapi/models.yaml`.
- For request filters and OAuth exclusions, edit `cliproxyapi/config.overrides.yaml`.
- Run `pnpm generate:cliproxyapi` after changing either proxy input.

Review the generated diff for unrelated upstream changes.
New picker entries inherit the first upstream model's metadata.
Set supported inputs, reasoning levels and tool restrictions in the JSON policy.
For offline verification, pass the same saved upstream JSON to `pnpm generate:model-catalog <file>` and `pnpm check:model-catalog <file>`.
Run `node --test tests/model-catalog.test.ts` for catalog or proxy changes.
Run `pnpm pre-push` separately because it checks generated files, types and lint without running those tests.

## Edit user instruction templates

Keep the `.template.md` suffix so Codex does not load installation samples as checkout instructions.

- `.claude/AGENTS.template.md` installs as `~/.claude/CLAUDE.md`.
- `.codex/AGENTS.template.md` installs as `~/.codex/AGENTS.md`.
- `.freehand/AGENTS.template.md` installs as `~/.freehand/AGENTS.md`.
