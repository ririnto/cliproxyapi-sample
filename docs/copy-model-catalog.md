# Copy the Codex model catalog generator

Set `sample` to the absolute path of this checkout and work from the destination repository.
Keep its provider settings, exclusions and reasoning levels.

```sh
mkdir -p .codex
cp -i "$sample/.codex/generate-model-catalog.ts" .codex/
```

Use the [sample policy](../.codex/models.yaml) to check the structure of the destination's `.codex/models.yaml`.
Keep one entry per slug and expand YAML aliases.
When excluding an effort, choose a default that the model still supports.

Install Node.js, pnpm, `yaml` and Ultracite in the destination.
The generator runs `pnpm exec ultracite fix` on the staged catalog.
If Ultracite reports a missing linter configuration, configure the destination first using its own presets or the sample's [linter](../oxlint.config.ts) and [formatter](../oxfmt.config.ts) as references.
Save the [official catalog](https://raw.githubusercontent.com/openai/codex/refs/heads/main/codex-rs/models-manager/models.json) as `models.json` outside `.codex`.
Use that same file for both commands because the generated catalog already omits excluded models.

```sh
node .codex/generate-model-catalog.ts ./models.json
node .codex/generate-model-catalog.ts ./models.json --check
```

Keep `match` inside each model entry when copying `requests.payload.override-raw`.
CLIProxyAPI ignores a rule-level `match`, so the rule would then apply to every request from the matched models.

Review `.codex/model_catalog.json` and run the destination's tests.
Run `node --test tests/model-catalog.test.ts` in the sample checkout only, since it also needs the proxy generator and fixtures.
