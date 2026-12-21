# pstack models for Claude Code

```text
# defaults: 3
# budget: large (xhigh)
```

## Choose a column

Use `normal` for a scoped change with a reproducible check.
Choose `harder` when components interact, the expected behavior is unclear, or checks are expensive to run.
For `perf-issue`, use `normal` for application CPU work and `harder` for specialized kernel optimization.
A blank `harder` cell uses `normal`.
Each comma-separated alias gets one panel seat.
The cross-judge pool supplies one judge only when the parent is from another vendor.

## Role assignments

Each entry pairs a Claude family alias with its effort.

| role | normal | harder |
| --- | --- | --- |
| feature, refactoring | haiku xhigh | sonnet high |
| bug-fix | haiku high | sonnet high |
| perf-issue | sonnet high | opus high |
| hillclimb | haiku high | opus high |
| judgment and prose | haiku medium | sonnet high |
| arena runners | haiku xhigh, sonnet medium | haiku xhigh, opus high |
| arena cross-judge pool | opus medium | |
| swarm workers | haiku medium | |
| interrogate reviewers | haiku medium, sonnet low | sonnet low, opus high |
