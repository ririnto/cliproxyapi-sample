# CLIProxyAPI Sample

Keep real keys and account files out of the samples.
Test routing with an isolated proxy and mock providers unless the user authorizes live requests.

## Edit the source configuration

Use the [generator table](README.md#개발-검증) to select the source file and regeneration command.
Edit per-model effort exclusions in the picker policy and OAuth exclusions in the proxy overrides.

Review the generated diff for unrelated upstream changes.
New picker entries inherit the first upstream model's metadata.
Set supported inputs, reasoning levels and tool restrictions in the Codex YAML policy.
For offline verification, pass the same saved upstream JSON to `pnpm generate:model-catalog <file>` and `pnpm check:model-catalog <file>`.
Run `node --test tests/model-catalog.test.ts` for catalog or proxy changes.
Run `pnpm pre-push` separately because it omits those tests.

## Edit user instruction templates

Keep the `.template.md` suffix so Codex does not load installation samples as checkout instructions.

- `.claude/AGENTS.template.md` installs as `~/.claude/CLAUDE.md`.
- `.codex/AGENTS.template.md` installs as `~/.codex/AGENTS.md`.
- `.freehand/AGENTS.template.md` installs as `~/.freehand/AGENTS.md`.
