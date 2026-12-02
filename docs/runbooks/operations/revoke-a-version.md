# Operations: revoke a version quickly

For a published tool version that must stop being installed: a security problem in the tool, or a build that is broken. A version leaves the index at the next release, and the release-merge workflow runs once a day, so waiting takes up to a day (ADR 0018, ADR 0020).

## Likely causes

- A published version has a vulnerability or was compromised upstream, and consumers should not get it.
- A published version is broken in a way its test did not catch.

## Procedure

1. Add the version to `removed.versions` in `tools/<tool>/tool.json` with the reason in `removed.reason`, in a pull request with a releasable commit message, for example `fix(<tool>): remove <version>`. Merge it.
2. Do not wait for the daily run. Merge the release PR now: `gh workflow run release-merge.yml -R camunda/infra-tools`. If the release PR is not open yet, wait for release-please to open it from the commit of step 1.
3. Run the release once its PR is merged: `gh workflow run release.yml -R camunda/infra-tools`, and follow it to its last step.
4. Tell the consumers. Jobs with an exact selector of the version (`<tool>@<version>`) fail at once on the new `latest` (ADR 0016). Jobs that set the `index` input to an older index, by digest or by an older `<release>-tools`, still install the version until their consumers change it. Renovate drops the version from its data once the Pages files are deployed (a removed file is still served for about 10 minutes).
5. The registries keep the version: older releases still list it, and its package versions stay on `ghcr.io` and on the mirrors. Deleting a package version is a separate decision, taken by an admin, not by the release. Do it only when keeping it is a risk.

## Verify

After the release: `docker buildx imagetools inspect ghcr.io/camunda/infra-tools:latest` shows the new index; a job selecting the version fails with an error naming it; `curl -s https://camunda.github.io/infra-tools/<tool>.json` no longer lists it (allow 10 minutes).

## Agents

An agent may read the release state and the registry unattended; the pull request that removes the version, dispatching `release-merge.yml` and `release.yml`, and deleting package versions need a person.
