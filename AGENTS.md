# CLIProxyAPI Sample

Keep real keys and account files out of samples.
Use an isolated proxy and mock providers unless the user authorizes live requests.
Keep the `.template.md` suffix on the [user template](AGENTS.template.md) so Codex loads only checkout instructions here.

## Change configuration

Use the [generator table](README.md#개발-검증) to find the source and regeneration command.
For new picker entries or offline checks, follow the [picker policy](README.md#codex-선택기-정책).
Review generated diffs for unrelated upstream changes.

Write SQL keywords and unquoted identifiers in uppercase, preserving the declared SQLite cache schema and result labels shared by installed clients.

## Check changes

Test observable behavior through actual consumers, commands, or rendered interfaces.
Remove tests that merely compare fixed source or configuration strings or restate declared inputs.
Document workflows and non-obvious contracts instead of duplicating values discoverable in code, configuration, or CLI help.
Keep code self-explanatory and omit redundant comments.
Preserve mandatory notices, non-obvious safety constraints, and actual security or output contracts.

Run `pnpm check` before handoff.
For Copilot payload changes, confirm the [local proxy checks](README.md#로컬-검사와-ci) ran without skips.
