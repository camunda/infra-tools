# The action reads the `latest` index, by digest after one lookup

The action installs from the index tagged `latest`, not from the index of the release it is pinned to. Its `index` input takes a tag (`X.Y.Z-tools`) or a digest to read another one. The pin of the action now pins the action's code and keys only (ADR 0021); tool versions move with the index, and an exact selector (`node@26.14.0`) is what pins a tool. The action resolves the tag once, mirror first and `ghcr.io` as fallback (ADR 0007), hashes the raw index bytes locally, and from then on reads only by digest: the index, the platform manifests and the layers, on the `ghcr.io` fallback too, in the `no_match` error path and in validate mode. Every manifest body is hashed before it is parsed, by one function shared by all reads. A verification failure on a mirror counts as a mirror failure, so the action falls back to `ghcr.io`, which must pass the same checks: an index that fails its checks on the mirror (a forged signature, an unknown key, bad bytes) sends the action to `ghcr.io` for the reference the input asked for, tag or digest, never for the digest the mirror served, so a mirror whose `latest` was moved costs a warning, not the install; a later read that fails on the mirror is made on `ghcr.io` by the digest already verified. The action reads each tool's layout (`cacheFolder`, `archFolder`, `addToPath`, `folderVersion`) from the index annotations, not from a `tool.json` of its own, and records the index digest it resolved in the job summary and in `tool-installs.jsonl` (ADR 0010). The index is signed (ADR 0017): the digest the action computed must be the one in the verified statement.

Index changes are additive only. Every action since the first reads `latest`, so a change an older action would misread breaks all of them at once. A breaking change is a new statement and index type (`infra-tools-index/v2`), which an action release reads before any index uses it, with the order of changes in ADR 0021.

## Considered Options

- **Keep reading the index of the pinned release**: a new tool version then reaches consumers only through a new action pin, and the action's own releases (ADR 0021) would have to follow every tool release.
- **Resolve the tag again on every read**: a registry that moves `latest` between two reads of the same run would mix two indexes. One lookup, then digests, means one run reads one index.
- **A `tool.json` in the action for the layouts**: a second source of truth to keep in step with the index, and a way for the two to disagree.
- **Fail closed from the first release**: verification fails closed once consumers have moved; until then a failure warns, and a date is set to switch (accepted risk, temporary).

## Consequences

- A tool already in the tool cache still needs the index, which holds its layout: when no registry answers, the step fails even for present tools.
- A `removed` version (ADR 0020) breaks exact pins at once: it leaves the next index, so a job selecting `node@26.10.0` fails when `latest` moves, not when its consumer next bumps the action. Renovate's data drops the version too (ADR 0019), so a bump arrives, but the job fails first.
- The jobs of one workflow run may resolve different versions: `node@26` resolves against `latest` at the time of each job, and a release can land between two jobs. Exact selectors, or the `index` input with a digest, give every job the same version; the digest in the job summary shows which index each used.
- A mirror and `ghcr.io` may serve different `latest` indexes for a while. Both are signed, and the minimum release (ADR 0017) rejects an older one.
- Validate mode reads the index the same way, so selectors are checked against the index a job would install from.
