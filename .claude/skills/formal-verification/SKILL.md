---
name: formal-verification
description: Check OAuth route visibility and API/OAuth resolution when routing or explanation code changes.
---

# Check route resolution

Run from the repository root:

```sh
pnpm check:formal
node --test --test-name-pattern='OAuth route visibility|classifies every bounded mixture' tests/model-catalog.test.ts
```

Both commands must exit zero.
The model checks use disposable sample files and do not contact live providers.

## Contracts

[OAuthRoutes.tla](../../../tests/OAuthRoutes.tla) checks 48 combinations of forks, exclusions, peer availability and requested aliases.
The test supplies actual CLI output as model input and checks that every expected input is present.

[RouteResolution.lean](assets/RouteResolution.lean) models the final resolution in [explain-route.ts](../../../cliproxyapi/explain-route.ts).
The optional integer represents each eligible route's priority.
OAuth routes have no priority.

| Production decision | Lean guarantee |
| --- | --- |
| No routes | Disabled if any candidate was disabled, unknown otherwise. |
| Multiple routes with OAuth | Ambiguous, even if integer priorities differ. |
| Duplicate priorities | Ambiguous. |
| Remaining nonempty routes | Resolved exactly when priorities are distinct. |

The proof covers arbitrary finite priority lists, including negative priorities.
It does not verify configuration parsing, upstream provider behavior, route construction, API authentication or sorting.
The actual CLI replay checks all 216 three-provider combinations including disabled and missing routes, order and exit status.

## Check a suspected regression

In a disposable copy, invert the OAuth ambiguity guard, ignore priority collisions, or report disabled routes as unknown.
Change the equivalent Lean model decision and confirm its theorem fails.
Confirm the actual CLI replay also fails when the production decision is changed.
Restore the source and rerun both commands.
