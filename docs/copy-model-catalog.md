# Copy the Codex model catalog generator

Use the merged `main` of `cliproxyapi-sample` as the source for the shared generator and its tests.

1. From the destination checkout, set `sample` to the path of the updated `cliproxyapi-sample` checkout.
2. Copy the shared files.

   ```sh
   mkdir -p tests
   cp "$sample/.codex/generate-model-catalog.ts" .codex/generate-model-catalog.ts
   cp "$sample/tests/model-catalog.test.ts" tests/model-catalog.test.ts
   ```

3. Copy the `excluded-models` list into the destination's `.codex/model_catalog.override.yaml`.
   Keep the destination's `defaults` and `models`.
4. Run the tests and regenerate the destination catalog.

   ```sh
   node --test tests/model-catalog.test.ts
   pnpm generate:model-catalog
   pnpm check:model-catalog
   ```

5. Include the regenerated `.codex/model_catalog.json` with the generator, tests, and override changes.
