# Copy the Codex model catalog generator

Use a checkout of the merged sample as `$sample`.
Keep the destination's own provider settings, model exclusions and reasoning levels.

1. Copy the shared generator into the destination checkout.

   ```sh
   mkdir -p .codex
   cp "$sample/.codex/generate-model-catalog.ts" .codex/generate-model-catalog.ts
   ```

2. Edit the destination's `.codex/model_catalog.override.json`.
   Use the [sample policy](../.codex/model_catalog.override.json) as a format reference.
   Expand any YAML anchors into JSON arrays and objects.
   Keep one entry per slug.
   Set `defaults.prefer_websockets` only if it applies across the destination.
   Keep the default effort in the supported levels.
   Configure outgoing request filters separately in `cliproxyapi/models.yaml`.

3. With the destination's Node.js, pnpm and Ultracite dependencies installed,
   generate and check against the same saved official Codex `models.json`.

   ```sh
   node .codex/generate-model-catalog.ts ./models.json
   node .codex/generate-model-catalog.ts ./models.json --check
   ```

4. Review the generated `.codex/model_catalog.json` and run the destination's tests.
   The sample's `node --test tests/model-catalog.test.ts` also uses its own proxy
   generator and fixtures.
   Run it in the sample checkout.
