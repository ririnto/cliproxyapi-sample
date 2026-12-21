# CLIProxyAPI Sample

Keep real keys and account files out of samples.
Use an isolated proxy and mock providers unless the user authorizes live requests.

For configuration changes, use the [generator table](README.md#개발-검증) to find the source and regeneration command.
For new picker entries or offline checks, follow the [picker policy](README.md#codex-선택기-정책).
Review generated diffs for unrelated upstream changes.

Run `pnpm pre-push` before handing off changes.
For Copilot payload changes, install `cliproxyapi` and confirm the proxy tests ran instead of skipping.

Keep the `.template.md` suffix on the [user template](AGENTS.template.md) so Codex reads only checkout instructions here.
