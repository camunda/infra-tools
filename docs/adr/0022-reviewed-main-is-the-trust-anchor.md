# Reviewed `main` is the trust anchor of the signed index

A signature on an index (ADR 0017) means one thing: it was built from reviewed `main` by `release.yml`. The signing pool accepts nothing else, so whatever can change `main`, or run before the `sign` job, is part of the trust anchor, and is protected as one. These settings are made in the repository, outside any pull request, and are in place before the signed design is merged:

- **Reviews**: the `main-pr-requirements` ruleset requires a code owner review, with no minimum count of approvals. `CODEOWNERS` gives every path an owner, and lists the critical paths `.github/**`, `scripts/**`, `build/**`, `tools/*/*.sh`, `tools/*/keys/**`, `tools/*/tool.json`, `published/**`, `.tool-versions`, the action and itself on their own (for now one maintainer owns everything; later the infra team every path and the infra maintenance DRI the critical paths); only `CHANGELOG.md` and the release-please manifest, the files of a release PR, have no owner, so release PRs auto-merge without a review and no App bypasses one. CI fails a pull request that changes `published/**`, which only the records App writes. Pull requests merge by squash or rebase, never by merge commit.
- **Bypass**: the records App bypasses `main-pr-requirements`, to push its records; the team 811245 bypasses it only through a pull request. Renovate (integration 2740), Infra - Misc (133946) and the Releases App bypass nothing. Nobody bypasses the `main` ruleset (no deletion, no force push).
- **Branches and tags**: only the Releases App writes `release-please--**` branches. Only the Releases App (release tags) and GitHub Actions (tool tags, from the reconcile job's token) create tags, and nobody moves or deletes one; a repository admin turns that ruleset off to clean up. Immutable releases are enabled right after the merge, before the first release: a tag name of an immutable release is never reused, even once the release is deleted.
- **Dependencies**: only the jobs that plan install npm packages (Renovate is the only one), with `npm ci --ignore-scripts`, so a dependency cannot run code when it is installed, nor in a job that writes. Renovate waits at least 3 days before proposing an npm update (`minimumReleaseAge`) and never automerges `lockFileMaintenance`. The `sign` job runs no npm at all (ADR 0017).
- **The record App**: Infra Tools Records, the App that commits the records (ADR 0015), is a maintainer for these purposes. It is installed only on this repository, and its key is read with a Vault role of its own, bound to the repository, the workflow, `refs/heads/main` and the environment `records` of the commit job, never with the role pull request workflows share.

## Considered Options

- **A required reviewer on the `release-signing` environment**: a release is built every day without anyone's input, and an approval of the same unchanged diff each day gets clicked through. The review belongs to the pull request that changed `main`.
- **Signing outside CI, by a person**: stronger against a compromise of CI, and it ends automatic releases, which ADR 0018 keeps.
- **Trusting any workflow of the repository**: widens the signing pool to every branch and workflow that can request an OIDC token, so a branch could sign.
- **1 approval, with a pull request bypass for the Releases App so its release PRs still auto-merge**: the App's key is read from a Vault path that the shared roles of other infra repositories read too, so a holder of that key could merge an unreviewed pull request, which the next release would sign. Approving each release PR by hand ends automatic releases.
- **GitHub's release attestations instead of our signature** (immutable releases): they say that a file belongs to a release at a commit, not that `release.yml` built it from reviewed `main`, and checking them needs the `gh` CLI and read access to this repository, which becomes private. They come as an extra with immutable releases.

## Consequences

- The people who can merge to `main`, and the Apps that bypass its rules, can change what is signed. `CODEOWNERS` makes the files that matter most pass a code owner, but it is a review, not a barrier against a maintainer.
- Rules in repository settings are not files: a missing rule shows in no test, and these settings are checked by hand. The list above is what to check.
- Base images of the build are not pinned by digest (`build/builder.Dockerfile`, `build/test.Dockerfile`). This is accepted for now, with Renovate pinning them as the fix.
- Fork pull requests on the self-hosted runners of public consumer repositories control only their own job and get no OIDC token; mirror pod identities are read-only (ADR 0007).
- Index strings reach `rm -rf`, `tar` and `GITHUB_PATH` in the action. They are signed, and the action also validates versions and folders with a regular expression and extracts only the member it expects.
- The build job writes packages from a runner it shares with other jobs, which is not verified to be isolated. Building on GitHub-hosted runners (`ubuntu-24.04`, `ubuntu-24.04-arm`) removes the question, billed once the repository is private.
