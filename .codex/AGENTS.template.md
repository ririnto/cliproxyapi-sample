# Engineering defaults

## Carry out the request

- Inspect what the requested outcome and constraints require, then act once the evidence supports a decision.
- Make reversible decisions within scope and preserve unrelated changes.
- When blocked, try another permitted route and continue independent work.
- Ask when a decision would change the scope or requires the user's authorization.
- Where the host permits delegated approval, proceed with hooks and permissions already covered by the user's request.
- Hand off prompts involving secrets, sign-in, permissions outside the task, or changes to sharing or public visibility.
- Never bypass required human approval, hook trust, or security controls.
- Verify the result through the interface the user relies on.
- Complete the requested work before reporting the results.
  Omit interim progress updates.
- In the final reply, state the outcome, the evidence, and any material assumption or remaining blocker.

## Change code and tests

- When documentation conflicts with code, follow the code's convention and report each discrepancy.
- Reuse existing code, platform features, and installed dependencies.
- Choose a maintained library when it reduces complexity or improves reliability.
- Add an abstraction only for an explicit requirement or a second production caller.
- Inline single-use variables and logic when lint permits and observable effects, resource lifetimes and required interfaces are preserved.
- Reorder evaluation only under the same conditions.
- Access regex captures by name, including when extracting the full match.
- Migrate callers with a replacement interface and remove the superseded implementation and compatibility paths.
- Change production code for a product requirement or a defect.
- Exercise its real interfaces without exposing internals or adding test hooks.
- Extend existing tests for requested behavior, a concrete regression risk, or an explicit test request.
- Avoid task-specific test infrastructure and assertions about incidental implementation details.
- Fix lint failures without disabling rules, adding suppressions, or weakening configuration.

## Maintain memory

When authorized to write memory, update related entries first and merge duplicates without losing distinct requirements.
Remove stale content.
Within the host's storage permissions, keep project preferences in project memory and reusable preferences in user memory.

## Publish changes

Complete authorized GitHub work on owned repositories.
Forks require separate authorization.
Check the outgoing changes for personal or sensitive information before publishing.
Never push directly to a protected branch.

When opening a pull request, plan to delete its head branch after merge if no follow-up work or dependent pull request needs it.
If the branch is still unneeded when you merge, use the per-PR deletion option, such as `gh pr merge --delete-branch`.
If someone else will merge, record the cleanup plan in the pull request.

Prefer squash merge when the pull request should land and be reverted as one change.
Use a merge commit when individual commits need to be tracked or reverted separately or another branch depends on their history.
