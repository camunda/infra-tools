# Git records what was published, and nothing reads the registry to decide

`published/<tool>.json` is the record of a tool: for each published version, its tag, revision, version line and layout (`cacheFolder`, `archFolders`, `addToPath`, `folderVersion`), the sha256 of its upstream artifact (ADR 0014), and per platform the manifest digest and the layer's digest, size and media type. A record is committed only after the push of its tool image succeeded, and a version is published when it has a record. The plan and the push never read the registry: the plan compares upstream's versions with the records, and a tag without a record is not published, so it may be overwritten, with the digest it replaces in the log. A new revision, whether bumped by hand or caused by a late platform (ADR 0011), starts from the recorded revision and reuses the other platforms' manifests by the digests recorded in git. Published tool images still never change (ADR 0002): a published image is one with a record. This replaces the catalog of ADR 0004, which was written from what the registry held and read at the release tag.

The record is written in two jobs so that the job holding a token never runs a script of the repository. `record` (no token, and no npm package: only the plan loads Renovate) writes the record files and uploads them as an artifact. `commit` (git and jq only, no npm) accepts only changes to `published/<tool>.json` files, each valid JSON with the expected keys and versions matching `^[0-9A-Za-z][0-9A-Za-z.+_-]*$`, every new item laid out (`cacheFolder`, `archFolder`, `addToPath`) as its `tools/<tool>/tool.json` says, then mints the token, commits with a conventional message (`feat(node): publish 26.14.0`, which feeds release-please) and pushes to `main`. The commit is pushed by a dedicated GitHub App installed only on `camunda/infra-tools`, whose Vault role is bound to the repository, the workflow and `refs/heads/main`. That App counts as a maintainer: it writes to `main` without a review, and the digests it records end up in a signed index, so whoever controls its key or its Vault role can put an image in front of every runner. A failed commit is repaired by the next run, which rebuilds the version and overwrites its unrecorded tag.

## Considered Options

- **The registry as the source of truth** (the earlier design): every plan listed tags and derived revisions from the highest one, so a deleted or re-tagged package changed what was published without a commit, and the plan needed a token that reads the package.
- **Commit the record before the push**: a record could then name a digest that was never pushed, and a record is what an index is built from. Committing after the push keeps "has a record" equal to "is published".
- **Keep the record only in the release's `tools.json`**: nothing between two releases would say what is published, and the reconciler publishes versions as upstream releases them, not once per release.
- **Push the record commit with the workflow's own token**: `main` requires review, and a push by the workflow token would not run the checks or the release-please workflow that follow.

## Consequences

- A recorded blob deleted from `ghcr.io` goes unnoticed by the plan, which only fails an install. The release checks every new entry's layers (ADR 0018), so such a version is caught before it reaches an index.
- An unrecorded tag may be overwritten. It was never in an index, and the release compares the digests it is about to index with the records.
- Records are never trimmed. They grow by one item per published version; trimming is not supported for now.
- The App's private key is the most sensitive credential of the reconciler: it is readable only by workflows of this repository.
- Records start empty on the refactoring: nothing is migrated from the earlier catalog.
