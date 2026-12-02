# A release is built on the previous signed release and resumed by rerunning it

The index of a release is the previous release's signed `tools.json`, plus the record items changed in `git diff <previous tag>..<target>` (items, not whole record files), minus the versions `removed` at the target (ADR 0020). The previous `tools.json` is trusted only once its statement has been verified with the action's keyring at the target, the one that release ships (a key removed since no longer vouches for it): its `release` equals the previous version and its `tools` hash matches the file. The first signed release is built from all records. A version already in the index keeps its entry: the same revision must be identical, a lower one is refused, and a higher one replaces it. A mistake in a past release is therefore carried until its version is `removed`. This replaces ADR 0013's index built from the tool definitions and the catalog at the draft's target commit, and the retargeting that went with it.

A release is resumed by rerunning the workflow: each step checks its own end state and does nothing when it is reached, as in ADR 0013, which also stands for the draft release (one draft at most, the single commit point, published last, always updated with its `tag_name` and `target_commitish`). A release dropped before signing is abandoned by deleting its draft and reverting its release PR, and the next release PR then carries its commits. Once a release is signed, its number is never reused: it is part of what was signed, and the next release takes the next number with `Release-As`.

The steps, in the order that keeps everything a consumer can see for last:

01. release-please opens the release PR from the commits since the last release, it is merged automatically, and release-please creates the draft `X.Y.Z` at the merge commit.
02. Build `tools.json` and the index from the previous release, the records and `removed`.
03. Verify each new entry: its manifest digest on `ghcr.io` equals the record, and every layer is present (a HEAD request).
04. Push `X.Y.Z-tools` to `ghcr.io`.
05. Copy each new entry and `X.Y.Z-tools` to every mirror, with the same digests.
06. Sign (ADR 0017): the `sign` job rebuilds, compares, signs the statement and pushes the signature artifact to every registry.
07. Add the release assets (`tools.json`, the envelope) and the notes to the draft.
08. Smoke test: the action at the release's commit (`uses: ./`) installs from `X.Y.Z-tools`; once the action has moved (ADR 0021), the newest released action does.
09. Publish the draft, which creates the tag.
10. Move `latest` on the mirrors, then on `ghcr.io`.
11. Deploy the per-tool Renovate files to GitHub Pages (ADR 0019).

Nothing a consumer reads by default changes before step 10, and `latest` moves on the mirrors before `ghcr.io`, so `ghcr.io` never serves a `latest` that a mirror lacks. Steps 10 and 11 compare with the latest published release, so a rerun finishes them after the draft was published. The logic lives in this repository's scripts, not in shared actions.

## Considered Options

- **Rebuild the index from every record at the target** (the earlier way): no earlier release has to be trusted, but a record edited after its release silently changes what an old entry says. Building on the signed previous release makes released entries immutable.
- **Retarget a draft to a commit holding a fix** (ADR 0013): it kept the index tied to the commit of its tag, at the price of a manual procedure that moved the draft's target and made every mirror replace the index it held. Dropping the draft and reverting its release PR replaces it, and the fix lands in the next release.
- **Reuse the number of a signed release that was dropped**: two different statements for one release number, one of which may already have been read.
- **Roll back the release-please manifest**, which ADR 0013 rejected because release-please's behavior after it was unverified: reverting the release PR is now the way to drop a release, only before signing, because retargeting is gone and nothing else is left to do with a release that cannot be finished.
- **The other options of ADR 0013 stand**: building from the tip of `main`, several drafts and the shared release action are still rejected for the reasons given there.

## Consequences

- A release that fails for good before step 6 is dropped, and the next one starts clean; after step 6 it is finished, or its number is skipped.
- How release-please behaves after a release PR is reverted and its draft deleted was not verified when this was decided; the refactoring's release tests cover it.
- Revoking a version takes about a day: the release-merge workflow runs daily. Dispatching release-merge and then the release makes it quick (runbook `operations/revoke-a-version.md`).
- A mirror outage delays a release at step 5, before anything is published (ADR 0007).
- Consumers no longer see this repository's release notes: the release notes of the action carry what they need (ADR 0021).
- The release depends on the previous signed `tools.json`: a missing or unverifiable one stops the release, and does not fall back to the records.
