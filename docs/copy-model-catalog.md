# Copy the Codex model catalog generator

Set `sample` to the absolute path of this checkout and work from the destination repository.
Keep its provider settings and [picker policy](../README.md#codex-선택기-정책).

## Install the generator

```sh
mkdir -p .codex
cp -i "$sample/.codex/generate-model-catalog.ts" "$sample/.codex/model-versions.ts" .codex/
```

Copy both files from the same revision.
Compare the destination's `.codex/models.yaml` with the [sample policy](../.codex/models.yaml).

Install Node.js, pnpm, `yaml` and Ultracite in the destination.
The generator runs `pnpm exec ultracite fix` on the staged catalog.
If Ultracite reports a missing linter configuration, configure the destination first using its own presets or the sample's [linter](../oxlint.config.ts) and [formatter](../oxfmt.config.ts) as references.

## Check the destination

Use the [offline procedure](../README.md#오프라인-생성과-검사) to obtain `models.json`.
If the destination has no package scripts for the catalog, run the generator directly.

```sh
node .codex/generate-model-catalog.ts ./models.json
node .codex/generate-model-catalog.ts ./models.json --check
```

Review `.codex/model_catalog.json` and run the destination's tests.
Run `node --test tests/model-catalog.test.ts` in the sample checkout only, since it also needs the proxy generator and fixtures.
