# Copy the Codex model catalog generator

Use a checkout of the merged sample as `$sample`.
Keep the destination's own provider settings, model exclusions and reasoning levels.

1. Copy the shared generator into the destination checkout.

   ```sh
   mkdir -p .codex
   cp "$sample/.codex/generate-model-catalog.ts" .codex/generate-model-catalog.ts
   ```

2. Edit the destination's `.codex/models.yaml`.
   Use the [sample policy](../.codex/models.yaml) as a format reference.
   Use plain YAML mappings and sequences.
   Expand aliases and remove duplicate keys.
   Keep one entry per slug.
   Set `defaults.prefer_websockets` only if it applies across the destination.
   Use `exclude-effort` on individual models and keep a supported default.

3. With the destination's Node.js, pnpm, `yaml` and Ultracite dependencies installed,
   generate and check against the same saved official Codex `models.json`.

   ```sh
   node .codex/generate-model-catalog.ts ./models.json
   node .codex/generate-model-catalog.ts ./models.json --check
   ```

4. Review the generated `.codex/model_catalog.json` and run the destination's tests.
   The sample's `node --test tests/model-catalog.test.ts` also uses its own proxy
   generator and fixtures.
   Run it in the sample checkout.
