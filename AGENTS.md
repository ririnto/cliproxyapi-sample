# CLIProxyAPI Sample

Keep real keys and account files out of samples.
Use an isolated proxy and mock providers unless the user authorizes live requests.
Keep the `.template.md` suffix on the [user template](AGENTS.template.md) so Codex loads only checkout instructions here.

## Change configuration

Use the [generator table](README.md#개발-검증) to find the source and regeneration command.
For new picker entries or offline checks, follow the [picker policy](README.md#codex-선택기-정책).
Review generated diffs for unrelated upstream changes.

## Check changes

Run `pnpm exec run-s test check` before handoff.
For Copilot payload changes, confirm the [local proxy checks](README.md#로컬-검사와-ci) ran without skips.
