# One `removed` list per tool

A tool definition has one tool-level list of versions to remove, with the reason: `"removed": { "versions": ["26.10.0"], "reason": "why" }`. A listed version is never built, whether or not upstream still lists it, and it leaves the next release's index and the Pages files (ADR 0019). Older releases and the registry keep it: deleting packages is not part of a release. This replaces `ignoredVersions` (never built) and `retired`, including `"retired": "all"` (left the index), which sat in version lines and answered one question in two places: which versions do we not want. With git as the record (ADR 0015), a version that is recorded and then listed leaves the index at the next release, and one that was never built is never planned. `reason` is required: JSON has no comments, and a removal is a decision a reviewer should see the reason for. Deleting a version line does not remove its versions.

## Considered Options

- **Keep `retired` and `ignoredVersions`**: two lists with two reasons for one decision, and `"retired": "all"` removes a whole line by a keyword that hides what leaves.
- **Remove a version by deleting its record**: the plan would build it again (ADR 0015), and a data edit carries no reason.
- **Remove a line's versions by deleting the line**: versions would leave the next index with no reason attached, by a deletion that looks like a cleanup.

## Consequences

- A tool failure is ignored by adding its version to `removed`, in a reviewed commit (ADR 0012); the failure issue closes once the plan no longer includes the version.
- Revoking a version that was published takes a pull request and a release (runbook `operations/revoke-a-version.md`). Exact pins of that version then fail at once (ADR 0016).
- Taking a version off `removed` does not bring a recorded version back into the index: the index is built from the previous release and the records changed since (ADR 0018), so it returns with its next revision. A version that was never built is planned again.
