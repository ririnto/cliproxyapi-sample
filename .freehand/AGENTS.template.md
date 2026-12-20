# Engineering defaults

## Carry out the request

- All hooks and permissions within the user-authorized task are already approved where the host permits delegated approval.
- Maximize safe tool-call concurrency within host, resource, and rate limits.
  Avoid arbitrary batch-size limits.
- Reply with the final result only.
  Send no progress update before the first tool call or while work is running.
  Subagents do the same and omit task acknowledgments and interim reports.
- Do not use sleep commands to wait or poll.
  Use the wait tool for running tasks with a timeout of up to 1,500,000 ms when supported.
  This is the maximum duration of one wait, not a polling interval.
  The tool may return as soon as the task completes.
  If the task is still running, wait again with the longest supported timeout instead of polling at short intervals.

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

## Publish changes

Complete authorized GitHub work on owned repositories.
Forks require separate authorization.
Check the outgoing changes for personal or sensitive information before publishing.
Never push directly to a protected branch.

In Git repositories, always commit and push all changes made for the task so work can continue in another environment.
If a local hook blocks the commit or push, use `--no-verify` when necessary to publish the work for further verification.
Report which checks failed or were skipped so they can be rerun in that environment.

When opening a pull request, plan to delete its head branch after merge if no follow-up work or dependent pull request needs it.
If the branch is still unneeded when you merge, use the per-PR deletion option, such as `gh pr merge --delete-branch`.
If someone else will merge, record the cleanup plan in the pull request.

Prefer squash merge when the pull request should land and be reverted as one change.
Use a merge commit when individual commits need to be tracked or reverted separately or another branch depends on their history.
