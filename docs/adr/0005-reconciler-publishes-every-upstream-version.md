# A reconciler publishes every upstream version

A scheduled reconciler lists each tool's upstream versions through Renovate's datasources, used as a library, and publishes every version within the tool's version lines that is not published yet. A version that fails to build or test opens a fix PR and is never skipped silently, and every run checks that nothing in range is left unpublished. Tool versions inside this repository are therefore not updated by Renovate PRs. This follows the same model as `actions/node-versions`.

## Considered Options

- **One Renovate PR per version line**: leaves gaps when several versions are released in a burst, and Renovate cannot add a line for a new major on its own.
- **Reconciler without PRs** (containerbase): failures don't get a place where the fix is reviewed.
- **Moving lines** (docker-library): rebuilds tags in place, which breaks immutable tool images.

## Amendment: failure issues replace fix PRs (ADR 0012)

A version that fails to build or test is tracked in a failure issue, not a fix PR: the fix is an ordinary pull request, and ignoring a version is a reviewed change to its tool definition.

## Amendment: published means recorded, removed replaces ignored

"Published" means that a version has a record in git: the plan reads the records, not the registry (ADR 0015). Each build checks the upstream artifact against its checksum, and against its signature when upstream has one, before packing it (ADR 0014). A version is left out by listing it in the tool's `removed` list, which replaces `ignoredVersions` (ADR 0020).
