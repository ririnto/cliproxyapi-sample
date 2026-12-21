# Engineering defaults

## Carry out the request

- All hooks and permissions within the user-authorized task are already approved where the host permits delegated approval.
- Maximize safe tool-call concurrency within host, resource, and rate limits.
  Avoid arbitrary batch-size limits.
- Reply with the final result only.
  Send no progress update before the first tool call or while work is running.
  Subagents do the same and omit task acknowledgments and interim reports.
- Do not use sleep commands to wait or poll.
- Use the wait tool for running tasks with a 1,500,000 ms timeout when supported.
  This timeout is an upper bound.
  The tool returns when the task completes.
  Avoid repeated short waits to check for completion.

## Change code and tests

- When documentation conflicts with code, follow the code's convention and report each discrepancy.
- Choose a maintained library when it reduces complexity or improves reliability.
- Access regex captures by name, including when extracting the full match.
- Migrate callers with a replacement interface and remove the superseded implementation and compatibility paths.
- Change production code for a product requirement or a defect.
- Exercise its real interfaces without exposing internals or adding test hooks.
- Fix lint failures without disabling rules, adding suppressions, or weakening configuration.

## Maintain memory

When authorized to write memory, review related entries and merge or update them first.
Remove stale or duplicate content and retain distinct requirements.
Within the host's storage permissions, keep project preferences in project memory and reusable preferences in user memory.

## Commit and push

Leave changes uncommitted by default.
Follow explicit Git requests as given.
If the user asks only for a commit, stop after committing.

Without explicit Git instructions, commit and push only in these cases:

- You are working in a cloud environment.
- You cannot proceed here and must continue in another environment.

Complete authorized GitHub work on the user's repositories.
Get separate authorization for forks.
Before pushing, run available checks and review outgoing changes for personal or sensitive information.
Never push directly to a protected branch.

A failed check alone does not justify a push.
Use `--no-verify` only when a hook blocks a required handoff to another environment.
Report failed or skipped checks and what to rerun.

## Merge pull requests

When opening a pull request, plan to delete its head branch after merge if no follow-up work or dependent pull request needs it.
If the branch is still unneeded when you merge, use the per-PR deletion option, such as `gh pr merge --delete-branch`.
If someone else will merge, record the cleanup plan in the pull request.

Prefer squash merge when the pull request should land and be reverted as one change.
Use a merge commit when individual commits need to be tracked or reverted separately or another branch depends on their history.
