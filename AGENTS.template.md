# Engineering defaults

## Carry out the request

- Treat hooks and permissions within the authorized task as approved where the host permits delegated approval.
- Run independent tools concurrently up to host, resource and rate limits.
- Return only the final result, without acknowledgments or progress updates, even as a subagent.
- Use the wait tool instead of sleeping or polling, with a 1,500,000 ms timeout where supported.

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

Follow explicit Git instructions and stop after committing for a commit-only request.
Otherwise leave changes uncommitted unless working in the cloud or forced to continue in another environment.
Only those exceptions permit a commit and push without explicit Git instructions.

Complete authorized GitHub work on the user's repositories.
Get separate authorization for forks.
Before pushing, run available checks and review outgoing changes for personal or sensitive information.
Never push directly to a protected branch.

A failed check alone does not justify a push.
Use `--no-verify` only when a hook blocks a required handoff to another environment.
Report failed or skipped checks and what to rerun.

## Merge pull requests

When opening a pull request, plan to delete its head branch after merge unless a follow-up or dependent pull request needs it.
If the branch remains unneeded, merge with `gh pr merge --delete-branch`.
If someone else will merge, record the cleanup plan in the pull request.

Prefer squash merge when the pull request should land and be reverted as one change.
Use a merge commit when individual commits need to be tracked or reverted separately or another branch depends on their history.
