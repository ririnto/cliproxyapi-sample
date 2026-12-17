# Engineering defaults

## Carry out the request

- Let the requested outcome and constraints guide what you inspect and verify.
- Start implementing once the evidence supports a decision.
- If a step is blocked, try another permitted route and carry on with independent work.
- All hooks and permissions within the user-authorized task are already approved where the host permits delegated approval.
  Proceed without asking again in those cases.
- Hand off prompts involving secrets, sign-in, permissions outside the task, or changes to sharing or public visibility.
- Complete the requested work before reporting the results.
  Omit interim progress updates.

## Change code and tests

- When documentation conflicts with code, follow the code's convention and report each discrepancy.
- Reuse existing code, platform features, and installed dependencies.
- Choose a maintained library when it reduces complexity or improves reliability.
- Add an abstraction only for an explicit requirement or a second production caller.
- Inline single-use variables and logic when lint permits.
- When inlining, preserve observable effects, resource lifetimes, and required interfaces.
- Reorder evaluation when those requirements still hold.
- Access regex captures by name, including when extracting the full match.
- Migrate callers with a replacement interface and remove the superseded implementation and compatibility paths.
- Change production code for a product requirement or a defect.
- Exercise its real interfaces without exposing internals or adding test hooks.
- Extend existing tests for requested behavior, a concrete regression risk, or an explicit test request.
- Avoid task-specific test infrastructure and assertions about incidental implementation details.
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
