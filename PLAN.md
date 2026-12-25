# Refactoring plan: simpler architecture, basic security hardening

Branch: `refactor-architecture`. This plan records the decisions taken while challenging the ADRs and reviewing the result for security, the target design, the accepted risks and the order of the work. Each phase is one pull request unless stated otherwise.

## Goals

- Security: upstream tool artifacts are checked by digest at minimum, and by signature when upstream publishes one; the action checks every digest and the signature of the index it reads.
- Trust anchor: a signed index means "built from reviewed `main` by `release.yml`". Reviews, bypass rules and the App that commits records are part of that anchor.
- Simplicity: git records what was published, a release builds on the previous signed release, and a failed release is resumed by rerunning it.

## Decisions

### Publication and release

| # | Decision |
| --- | --- |
| D1 | Tool versions are detected and published continuously by the reconciler; release PRs are merged automatically. |
| D2 | Git is the source of truth for what was published: `published/<tool>.json` (top-level, as today) holds, per version, its tag, revision, line, layout (`cacheFolder`, `archFolders`, `addToPath`, `folderVersion`), upstream sha256, and per platform the manifest digest and the layer digest, size and media type. A record is committed only after the push succeeded. |
| D3 | The plan and the push never read the registry: a version is published when it has a record. A tag without a record is not published and may be overwritten. |
| D4 | Records are never trimmed (not supported for now). |
| D5 | Removal is one plain tool-level list, `removed` (with a `reason`): a listed version is never built and leaves the next release index. It replaces `retired`, `"retired": "all"` and `ignoredVersions`. Deleting a line does not remove its versions. |
| D6 | A new revision replaces a version as today: the index points to the new revision only. Deleting old packages is not part of the release. |
| D7 | Release index = the previous release's signed `tools.json` + records changed in `git diff <previous tag>..<target>` − `removed` at the target. The previous `tools.json` is trusted only after its statement is verified (release field equal to the previous version, `tools` hash matching). The first signed release is built from all records. A mistake in a past release is carried until its version is `removed`. |
| D8 | A release is resumed by rerunning the workflow; each step checks its own end state. A release dropped before signing is abandoned by deleting its draft and reverting its release PR; once signed, its number is never reused (`Release-As` for the next one). |

### Action

| # | Decision |
| --- | --- |
| D9 | The action moves to `camunda/infra-global-github-actions/infra-tools/` (release family `infra-tools-X.Y.Z`, pinned by consumers as `@<sha> # infra-tools-X.Y.Z`, bumped by the existing Renovate preset). `camunda/infra-tools` becomes private once consumers have moved. |
| D10 | The action reads the `latest` index by default; its `index` input accepts a tag or a digest. It records the resolved index digest in the job summary and `tool-installs.jsonl`. |
| D11 | The action resolves the tag once per registry, hashes the raw index bytes locally, then reads only by digest (index, platform manifests, layers), the `ghcr.io` fallback of a later read, `no_match` and validate mode included; every manifest body is hashed before parsing. One shared fetch-and-verify function. A verification failure on a mirror counts as a mirror failure; an index that fails its checks on the mirror (forged signature, unknown key, bad bytes) sends the action to `ghcr.io` for the reference the input asked for (tag or digest), never for the mirror's digest; `ghcr.io` must pass the same checks. Fail closed after rollout. |
| D12 | The action reads each tool's layout from the index annotations, not from a `tool.json` of its own. Index changes are additive only; a breaking change is a new type (`infra-tools-index/v2`), read by an action release before any index uses it. |
| D13 | Index signature: the release signs the exact bytes of a statement `{"type":"infra-tools-index/v1","index":"sha256:…","tools":"sha256:…","release":"X.Y.Z","issued":"…"}` with a Cloud KMS `EC_SIGN_P256_SHA256` key, one signature per active key. The signature artifact (`sha256-<hex>.sig`, statement + `{keyId, signature}` list) is pushed to `ghcr.io` and every mirror; the statement, `tools.json` and the signatures are also release assets. |
| D14 | Public keys live in the action, `infra-tools/keys/<keyId>.pem` (keyId = sha256 of the DER public key), pinned by the consumer's `@<sha>`. The action verifies with `openssl dgst -sha256 -verify`: a valid signature from its keyring, `index` equal to the digest it computed, `release` not below its `infra-tools/min-release`, and `release` equal to `X.Y.Z` when `X.Y.Z-tools` was requested. Rotation: sign with both keys, release the action with the new key, retire the old one. `expires` is reserved in the statement, not enforced yet. |
| D15 | Mirrors have no tag immutability: the signed statement and digest-only reads detect a moved tag. Only the release job's identity may write to the mirrors. |
| D16 | Consumers' Renovate reads `https://camunda.github.io/infra-tools/<tool>.json` (`{"releases":[{"version":"…","releaseTimestamp":"…"}]}`), a public Pages site of the private repository deployed by the release. A preset `renovate-infra-tools.json5` in `infra-global-github-actions` holds the regex manager (the `name@x.y.z` lines inside the `uses: …/infra-tools@` step), the `customDatasources` entry and the versioning per tool. Version prefixes (`node@26`) follow `latest`. |
| D17 | ADR 0008 (apt packages over OCI) stays decided and is implemented later: apt artifacts go into the signed index and are copied to mirrors like tool images. |
| D18 | The release tests from `refactor-architecture` run against dev infrastructure: a dev signing pool and test key, the records role in dev Vault, no mirrors. Prod infra-core changes carry no test allowance and are applied after the tests. |

### Security hardening

| # | Decision |
| --- | --- |
| M1 | Signing runs in its own `sign` job with no `npm ci`: built-in Node modules only, `id-token: write` only, environment `release-signing`. It rebuilds the index from git and the previous signed `tools.json`, and signs only if the result equals the pushed digest. Only the jobs that plan load npm packages (Renovate, A18), with `npm ci --ignore-scripts`. Renovate waits at least 3 days for npm updates (`minimumReleaseAge`) and never automerges `lockFileMaintenance`. |
| M2 | The record step is split: `record` (no token, no npm package) writes the record files and uploads them as an artifact; `commit` (git and jq only, no npm) accepts only `published/<tool>.json` changes with valid JSON, the expected keys, versions matching `^[0-9A-Za-z][0-9A-Za-z.+_-]*$` and new items laid out as their `tool.json` says, then mints the token, commits and pushes. A dedicated App installed only on `camunda/infra-tools` pushes records; its Vault role is bound to repository, workflow and `refs/heads/main`. The ADR states that this App counts as a maintainer. |
| M3 | Before the merge (repository settings, outside the pull request), revised on 2026-12-03: `main-pr-requirements` requires a code owner review with no minimum count of approvals, and squash or rebase merges only; `CODEOWNERS` owns every path (for now one maintainer for everything) except `CHANGELOG.md` and the release-please manifest, so release PRs auto-merge with no App bypassing the review (the Releases App key is on a Vault path shared roles read); bypass: the records App always, team 811245 only through a pull request, none for Renovate (2740), Infra - Misc (133946) or the Releases App; nobody bypasses the `main` ruleset; only the Releases App writes `release-please--**`; only the Releases App creates tags (GitHub refused GitHub Actions as a bypass actor, so the tool releases use the Releases App token), nobody moves or deletes them; immutable releases enabled right after the merge, before the first release PR merges. |
| M4 | Signer identity: a new workload identity pool `infra-tools-signing` in an existing project (502682377344 or the mirror's project), whose provider accepts only `repository == camunda/infra-tools`, `ref == refs/heads/main`, `job_workflow_ref == camunda/infra-tools/.github/workflows/release.yml@refs/heads/main` and `environment == release-signing`. A dedicated key ring and key `infra-tools-index` in that project; `roles/cloudkms.signer` on the key only, granted only to that pool. The `release-signing` environment deploys from `main` only. |

### Action-side protection (in `infra-global-github-actions`)

| # | Requirement |
| --- | --- |
| P1 | `CODEOWNERS`: `infra-tools/keys/**`, `infra-tools/action.yml`, `infra-tools/**/*.sh` and `infra-tools/min-release` owned by the infra team. |
| P2 | `CODEOWNERS` owns itself: `/.github/CODEOWNERS` owned by the repository admins or infra. |
| P3 | `main` ruleset: code owner review, at least 1 approval, stale approvals dismissed on push, approval of the last push required. |
| P4 | No bypass of those rules for `infra-tools/**` except through a pull request. |
| P5 | Tag ruleset: only the release App creates `infra-tools-*` tags; they are never moved or deleted. |
| P6 | Release-please branches are writable only by the release App. |
| P7 | Required CI on changes to `infra-tools/**`: each key is a valid P-256 PEM named by its keyId; tests reject a bad signature, an unknown key, a wrong digest and a lower release. |
| P8 | The action reads keys only from its own folder, never from an input, an environment variable or the network, enforced by a test. |

## Target design

### Reconciler (idempotent)

1. Plan: upstream versions within the tool's lines, minus `removed`, minus the versions recorded in `published/<tool>.json`. No registry read. A platform upstream adds to a recorded version is the next revision (ADR 0011), from the recorded revision.
2. Build: download the upstream artifact, verify its checksum and its signature when upstream has one, build and test the tool image; the upstream sha256 goes into the record item, not the image.
3. Push the tag, overwriting it if it exists without a record. A new revision reuses the other platforms' manifests by the digests recorded in git.
4. `record` job: write the records, upload them as an artifact.
5. `commit` job: validate, commit with a conventional message (`feat(node): publish 26.14.0`), which feeds release-please, and push with the dedicated App. A failed commit is repaired by the next run, which rebuilds and overwrites the unrecorded tag.

### Release (resumable)

01. release-please opens the release PR from the commits since the last release; it is merged automatically, and release-please creates the draft `X.Y.Z` at the merge commit.
02. Build `tools.json` and the index (D7).
03. Verify each new entry: its manifest digest on `ghcr.io` equals the record, and every layer is present (HEAD).
04. Push `X.Y.Z-tools` to `ghcr.io`.
05. Copy each new entry and `X.Y.Z-tools` to every mirror, with the same digests.
06. `sign` job (M1, M4): rebuild, compare, sign the statement, push the signature artifact everywhere.
07. Add the release assets (`tools.json`, statement, signatures) and the notes.
08. Smoke test: the action at the release's commit (`uses: ./`) installs from `X.Y.Z-tools`; once the action has moved (ADR 0021), the newest released action does.
09. Publish the draft, which creates the tag.
10. Move `latest` on the mirrors, then on `ghcr.io`.
11. Deploy the per-tool Renovate files to GitHub Pages.

The logic lives in this repository's scripts, not in shared actions.

### Action

1. Resolve the index once: the `index` input (tag or digest), else `latest`; mirror first, `ghcr.io` as fallback (ADR 0007).
2. Hash the raw index bytes; fetch `sha256-<hex>.sig`; verify the statement (D14).
3. Read platform manifests and layers by digest, hashing each; read the layout from the index annotations; extract into the tool cache.
4. Record the index digest in the job summary and `tool-installs.jsonl`.

### Upstream verification per tool

| Tool | Checksum | Signature |
| --- | --- | --- |
| node | `SHASUMS256.txt` | `SHASUMS256.txt.sig` (detached), Node.js release keys pinned in `tools/node/keys/` |
| java (Adoptium) | API `package.checksum` (sha256) | `.sig`, Adoptium GPG key (to verify) |
| maven | `.sha512` (downloads.apache.org, older versions on archive.apache.org; Central has `.sha1` only) | `.asc` on Central, Apache KEYS; the builder image needs `gpgv` |
| jq | `sha256sum.txt` | none with a key; keyless Sigstore attestation from 1.8.2 on, checked with cosign (`verify.attestation`) |
| gcloud | none known (to verify) | none known |

Keys and signing workflows are pinned in the repository. Each `tool.json` declares its checks (`verify`); a tool with neither checksum nor signature says why in `verify.none`.

### Two repositories

| Repository | Holds |
| --- | --- |
| `camunda/infra-global-github-actions` (public), `infra-tools/` | `action.yml`, `setup.sh`, `keys/`, `min-release`, action tests, Renovate preset `renovate-infra-tools.json5` |
| `camunda/infra-tools` (private) | tool definitions, scripts, workflows, records, release, signing, ADRs, runbooks |

The contract between them is the index and statement format (`infra-tools-index/v1`), defined in an ADR and a schema file both repositories test against. Cross-repository changes follow a fixed order: key rotation (add key, action release, consumers bump, dual-sign, remove old key), `min-release` raise (action PR and release), breaking index change (action reads both types first). The internal package grants read access to `infra-global-github-actions` for its CI ("Manage Actions access"). Consumers no longer see the infra-tools release notes: the action's release notes carry what they need.

## Accepted risks

| # | Risk | Why acceptable | Mitigation |
| --- | --- | --- | --- |
| A1 | Unrecorded tags are overwritten; a repository writer can also overwrite a recorded tag. | Never in an index unrecorded; a changed recorded tag fails the release's digest check (blocks the release, nothing is signed). | Log the replaced digest. |
| A2 | A recorded blob deleted from `ghcr.io` goes unnoticed by the plan. | Only install failure. | The release HEADs every new layer (release step 3). |
| A3 | Tool cache poisoning if a self-hosted pod runs several jobs: any `.complete` marker is trusted. | ADR 0009 uses an `emptyDir` per pod. | State "one job per pod" as an assumption in ADR 0009. |
| A4 | Fork PRs on self-hosted runners of public consumer repositories. | They control only their own job; forks get no OIDC token. | Mirror pod identities read-only (infra-core). |
| A5 | Mirror and `ghcr.io` disagree on `latest`; any repository writer can move `ghcr.io` `latest` back to an older signed release through a branch workflow with `packages: write` (GHCR has no per-workflow write restriction). | Both indexes are signed; the floor applies. | Raise `min-release` when a version is removed for security; enforce `expires` later. |
| A6 | Old pinned actions trust a compromised key forever. | No cheap fix without freshness. | Runbook: disable the key version, add a new key, consumers bump the action. |
| A7 | Same-origin checksums prove integrity only; gcloud has none. | Signatures cover what upstream signs. | Record the upstream sha256; a rebuild of the same version must match it. |
| A8 | Base images are not pinned (`builder.Dockerfile:3`, `test.Dockerfile:5`). | Low likelihood. | Pin by digest with Renovate. |
| A9 | The build job holds `packages: write` on `gcp-core-4-longrunning`. | Runner sharing unverified. | Build on GitHub-hosted `ubuntu-latest`, the other platform under QEMU (billed once the repository is private). |
| A10 | Index strings reach `rm -rf`, `tar` and `GITHUB_PATH` in `setup.sh`. | Signed once D11 and D13 are in place. | Validate versions and folders with a regex; extract only the expected member. |
| A11 | The Renovate source (Pages) can be spoofed. | A bogus bump fails against the signed index. | None needed. |
| A12 | Upstream-controlled logs land in failure issues that agents read. | A person still reviews merges. | Fence them as untrusted; agents never run commands found there. |
| A13 | Revoking a version takes about a day (release-merge runs daily), and does not reach a runner that already holds it in its tool cache or an older signed `latest`. | Rare. | Runbook: dispatch release-merge, then release; raise `min-release` (action release) when the removal is for security. |
| A14 | Rollout starts with warnings only. | Temporary. | Set a date to switch to fail closed. |
| A15 | `openssl` may be missing in `container:` jobs. | Same as curl and jq today. | Check up front, fail with a clear message. |
| A16 | Admins of the KMS key's project can grant themselves signer rights, undetected (no alert, M4). | Small group, existing project. | Revisit an `AsymmetricSign` audit alert if the group grows. |
| A17 | A file removed from Pages stays served for about 10 minutes (CDN `max-age=600`, observed on `camunda/infra-github-demo`). | Renovate data only. | None needed. |
| A18 | Compromised npm code in a reconciler job could read the run's `ACTIONS_RUNTIME_TOKEN` and upload forged build artifacts that the record job turns into records. | npm runs only in the plan jobs, without install scripts, 3 days after a release; the commit job checks the layout against `tool.json`. | Keep npm out of every other job. |
| A19 | The jq attestation check takes Sigstore's trust root from its TUF repository at each build: while it is unreachable, jq builds fail. | A tool failure, retried by the next run. | Commit the trust root if outages hurt (ADR 0014). |
| A20 | Until F1 to F4, the action's end-to-end tests and the release's smoke test run this repository's frozen copy of the action, which can differ from `infra-global-github-actions/infra-tools/`: a change there is released with shellcheck and the keyring check only. | No consumer yet; the copy is only read. | F1 to F4, in order. |
| A21 | Until P3 to P6 are set in `infra-global-github-actions`, its `CODEOWNERS` is not enforced: any writer of that repository can change the action's keys or `min-release`. | No consumer yet. | Set P3 to P6 before the first consumer pins the action. |

## ADR changes

New:

| # | Title | Effect |
| --- | --- | --- |
| 0014 | Upstream artifacts verified by checksum and signature | – |
| 0015 | Git records what was published (`published/<tool>.json`, record and commit jobs, dedicated App as maintainer, no trimming) | Supersedes the catalog part of 0004; amends 0005 and 0011 |
| 0016 | The action reads the `latest` index, by digest after one lookup, layout from annotations; effects on consumers (a `removed` version breaks exact pins at once; jobs of one run may resolve different versions) | Amends 0006, 0007, 0010 |
| 0017 | Index signed with Cloud KMS, verified with openssl (statement, signing pool, `sign` job without npm, keys in the action, `min-release`, rotation) | – |
| 0018 | Resumable release built on the previous signed release (D7, D8, release order) | Supersedes 0013 |
| 0019 | Renovate reads a public Pages site of the private repository | Supersedes the Renovate part of 0004 |
| 0020 | One `removed` list per tool | Amends 0012 |
| 0021 | The action lives in `infra-global-github-actions`; `infra-tools` is private; the contract between them; action-side protection P1–P8 | Amends 0006 |
| 0022 | Reviewed `main` is the trust anchor (M3) | – |

Amended: 0005, 0006, 0007 (no mirror tag immutability; only the release identity writes mirrors), 0008 (apt artifacts in the signed index, copied to mirrors), 0009 (one job per pod), 0010, 0011, 0012. Superseded: 0004, 0013. Unchanged: 0001, 0002, 0003.

## Implementation

One pull request from `refactor-architecture`, tested locally, then in CI, then with real releases from the branch. Releases, tags, packages and mirror contents may be wiped for the branch tests (no consumer yet: no compatibility shims).

### Scope

- One tool of each kind: jq (plain tool: checksum path, small and fast) and node (tool-cache tool: checksum and GPG signature path, two platforms, `setup-node`). java, maven and gcloud are removed on the branch and onboarded again after the merge with the `onboard-tool` skill.
- Records start empty: no migration of `published/`; the first signed release is built from all records.
- The action stays in `infra-tools/action/` for the pull request, so one pull request is testable end to end; it moves to `infra-global-github-actions/infra-tools/` after the merge.

### Outside the pull request

Each item needs a go before it is done.

| Item | Where | For |
| --- | --- | --- |
| Dev pool `infra-tools-signing-dev` and test key `infra-tools-index-test` for the branch tests; prod pool `infra-tools-signing` (`main` only) and key `infra-tools-index` | `infra-core` Terraform | Signing |
| Dedicated records App, Infra Tools Records, and its Vault role (`github-actions-infra-tools-records-ci`, named in the workflow, not the shared `VAULT_JWT_ROLE`) | Org admin | M2 |
| Environments `release-signing`, `github-pages` and `records` (the commit job, M2), temporarily allowing the branch | Repository settings | Signing, Pages and record commits from the branch |
| Rulesets, `CODEOWNERS`, bypass cleanup, tag ruleset (M3) | Repository settings | Before the merge |
| Consumer search, then wipe of releases, tags, GHCR versions and mirror repositories | GitHub, registries | Branch release tests |
| Dev signing pool and test key, records role in dev Vault (D18); prod pool, key and records role without test allowance, applied after the tests | `infra-core`, Vault | Branch release tests, then merge |
| Branch protection on `refactor-architecture` during the test window (pull request and code owner review): not set | Repository settings | Branch release tests |
| Branch releases, tags, packages and records (`published/`) deleted again before the merge | GitHub, registries | Merge |

The branch signs only with the test key, committed in `action/keys/` on the branch only; it never enters the prod keyring, so nothing signed from the branch can be replayed after the merge. A CI check fails when a test key reaches `main`, and everything the branch released or recorded is deleted before the merge, so the reconciler republishes on `main` and the first prod release starts from those records (bootstrap).

### Gated steps (prepared, waiting for a go)

The release tests run against dev infrastructure (D18): no test allowance reaches prod.

1. Push `refactor-architecture` and open the draft pull request (`camunda/infra-tools`).
2. infra-core dev (local branch `infra-1138-infra-tools-signing`, worktree `infra-core.worktrees/infra-1138-infra-tools-signing`, never a pull request): dev pool `infra-tools-signing-dev` and test keys `infra-tools-index-test` and `infra-tools-index-test-2`, applied from the branch: `make init`, `make plan`, `make apply-non-interactive` in `camunda-ci/terraform/google/dev` (lease `tfc/camunda-ci-dev-gcp`). Another branch's dev apply removes them once the lease lapses (4 hours): apply again from the branch when needed.
3. Records App (org admin): create Infra Tools Records with `contents: write`, install it on `camunda/infra-tools` only, and make it a bypass actor of the `main-pr-requirements` ruleset in place of Infra - Misc (M3); once `vault-prod` is applied (7: `read-products-infra`, which the shared roles hold, then denies `products/infra/ci/infra-tools/*`), a Vault admin stores its key in prod Vault: `vault kv put secret/products/infra/ci/infra-tools/record INFRA_TOOLS_RECORDS_GITHUB_APP_ID=<app id> INFRA_TOOLS_RECORDS_GITHUB_APP_INSTALLATION_ID=<installation id> INFRA_TOOLS_RECORDS_GITHUB_APP_PRIVATE_KEY=@<key>.pem`. The commit job reads the ID and the private key; the installation ID is kept with them. The test window did without it: the branch's records were pushed with the Infra - Misc App, so no test key of the App exists.
4. `camunda/infra-tools` settings for the test window: variables `SIGNING_WIF_PROVIDER=projects/502682377344/locations/global/workloadIdentityPools/infra-tools-signing-dev/providers/gha-provider`, `SIGNING_KEY_VERSIONS=projects/ci-30-162810/locations/europe-west1/keyRings/infra-tools-signing-dev/cryptoKeys/infra-tools-index-test/cryptoKeyVersions/1=<keyId>` (`SIGNING_SERVICE_ACCOUNT` unset); environments `release-signing`, `records` and `github-pages` deploying from `main` and `refactor-architecture`; Pages built by workflow, public.
5. Wipe: GitHub releases and tags, GHCR package versions, mirror repositories (no consumer found in the `camunda` org).
6. Test key: `gcloud kms keys versions get-public-key 1 --key infra-tools-index-test --keyring infra-tools-signing-dev --location europe-west1 --project ci-30-162810`, committed as `action/keys/<keyId>.pem` with its keyId in `action/keys/test-keys.txt`; then the release tests R1 to R10, without mirrors (R2 on mirror runners after the merge).
7. infra-core prod: draft pull request camunda/infra-core#15582 (pool `infra-tools-signing` for `release.yml` on `main` only, key `infra-tools-index` bound to it; Vault role `github-actions-infra-tools-records-ci` bound to `main`), plans `camunda-ci-prod-gcp` (6 to add) and `vault-prod` (2 to add when last planned, before the deny in `read-products-infra`, now 1 more to change), apply; then commit the prod public key as `action/keys/<keyId>.pem` (`gcloud kms keys versions get-public-key 1 --key infra-tools-index --keyring infra-tools-signing --location europe-west1 --project ci-30-162810`) and set the variables `SIGNING_WIF_PROVIDER=projects/502682377344/locations/global/workloadIdentityPools/infra-tools-signing/providers/gha-provider` and `SIGNING_KEY_VERSIONS=projects/ci-30-162810/locations/europe-west1/keyRings/infra-tools-signing/cryptoKeys/infra-tools-index/cryptoKeyVersions/1=<keyId>`.
8. Before merge. Done on 2026-12-03: the branch rebuilt on `main` without its test commits (record and release commits, their reverts, the test keys, the test tool definitions, the test-window workflow changes; local backup tag `backup/refactor-architecture-before-cleanup`); the other TEST WINDOW markers removed; the release-please manifest back to `main`'s 1.7.0; `action/min-release` set to 1.8.0, the first release signed on `main`; the branch's releases, tags and GHCR versions deleted; environments back to `main` only. Then, on 2026-12-03: Infra Tools Records (App 6037446) and its Vault secret; infra-core #15582 merged and applied; the prod key committed (keyId `ed567d637f43f8ef92337c22b121a4a398b0daefe3806af47702d6f7a3875d71`), `SIGNING_WIF_PROVIDER` and `SIGNING_KEY_VERSIONS` set to prod; the M3 rulesets applied (`main-pr-requirements`, `main`, `release-please-branches`, `tags-creation`, `tags-immutable`). Left: the pull request marked ready. Pages serves the branch's `jq.json` and `node.json` until the first release on `main` replaces them. The pull request deletes `main`'s old-format records (`published/`), so `Check the records are unchanged` fails on it, once, by design: it merges with the team's bypass. Right after the merge, in order: enable immutable releases (`gh api -X PUT repos/camunda/infra-tools/immutable-releases`), so the first release is immutable; then re-enable the Reconcile workflow and start a run, not before the merge: until then `main`'s scheduled run has the old code, whose plan fails without the wiped releases.
9. After merge. Done on 2026-12-03: the dev pool `infra-tools-signing-dev`, the test key versions (destroyed on 2027-01-02) and their bindings removed (`camunda-ci-dev-gcp`, 9 destroyed; the key ring and key names stay, as KMS keeps them; dev Vault not checked); the action moved: camunda/infra-global-github-actions#952 makes `infra-tools/` its only source, synced one last time from `73db933`. The action tests move there too (F2), instead of running here against a checkout of the shared repository. Left: the follow-ups below, and P3 to P6 before the first consumer.

### Action move follow-ups

Until these are done, this repository keeps a frozen copy of the action (`action.yml`, `action/`), which is no longer changed here (A20). Each is one pull request, in this order.

| # | Step | After |
| --- | --- | --- |
| F1 | Release smoke test: `uses: ./` in `release.yml` becomes the newest released action, `camunda/infra-global-github-actions/infra-tools@<sha> # infra-tools-X.Y.Z`, bumped by Renovate. | `infra-tools-1.0.0` |
| F2 | Action tests to `infra-global-github-actions`: `action-registry.mjs`, `action-index.mjs` and their fixtures, `action.test.mjs`, the action jobs of `ci.yml`; the local end-to-end run takes the action at its pinned commit. | — |
| F3 | Keyring of the sign job: `action/keys/` becomes `keys/` (`KEYS_DIR`, `check-keys.mjs`), with a CI check that it equals the action's `keys/` at the pinned commit. | `infra-tools-1.0.0` |
| F4 | Delete `action.yml` and `action/`; update `CODEOWNERS`, `.github/zizmor.yml`, the runbooks (`rotate-a-key`, `sign`, `smoke`) and the docs. | F1 to F3 |
| F5 | The schema file of `infra-tools-index/v1` that both repositories test against. | — |

### Order

01. Contract commit (main session): schemas for records, `tools.json`, statement and index annotations; signing adapter (KMS or local key) and registry adapter interfaces; test skeletons. Every workstream starts from it.
02. Fan-out: five builder subagents in parallel, one per workstream (below).
03. Integration (main session): rebase each workstream branch onto `refactor-architecture`, W1 to W5, running the whole test suite after each.
04. Local end-to-end run.
05. Draft pull request; CI.
06. Wipe (with a go).
07. Release tests from the branch, R1 to R10.
08. Review: two reviewer subagents in parallel, a security reviewer (fresh threat model against this plan) and the `code-review` skill (standards and spec); fix loop.
09. Before merge: gated step 8, M3 rules on, pull request ready, rebase-and-merge.
10. After merge: first signed release; action pull request to `infra-global-github-actions` (P1–P8 in place first); consumers migrate their `uses:` path; Pages and Renovate preset live; repository switched to private; java, maven and gcloud onboarded again.

### Subagents

Agents never write to `refactor-architecture` concurrently. Each builder works in its own worktree (`isolation: worktree`) on its own branch, `refactor-architecture--w<N>`, created from the contract commit; the main session rebases their commits onto `refactor-architecture` one at a time, keeping history linear, and the result stays one pull request. Shared interfaces are fixed by the contract commit; `scripts/test/fake-registry.mjs` has one owner (W4). Seven agents in total: five builders, two reviewers.

| Workstream | Owns | Tests |
| --- | --- | --- |
| W1 Tools | `tools/jq`, `tools/node`, `build/` (`gpgv`, upstream sha256 exported for the record), removal of java, maven and gcloud | `install.sh` against fixtures: valid, tampered, bad signature |
| W2 Reconciler | Records, plan from git, `removed` list, `record` and `commit` jobs, overwrite of unrecorded tags, `reconcile.yml` | The plan sends no registry request; the commit validator rejects paths outside `published/`, invalid JSON, bad versions and symlinks |
| W3 Release and signing | `tools.json`, index from the previous release + diff, verification, mirror copy, `scripts/sign.mjs` (built-in modules only), statement, assets, release order, Pages, `latest`, `release.yml` | Deterministic index digest (golden); merge with `removed`; a Node signature verified by the `openssl` CLI |
| W4 Action | `action/setup.sh` (digest-only reads, hashing, signature verification, `latest`, layout from annotations, `min-release`, `keys/`), `action.yml`, `fake-registry.mjs` | Tamper tests (below) |
| W5 Docs | ADRs 0014 to 0022 and amendments, `GLOSSARY.md`, runbooks, `docs/tool-definition.md`, `README.md` | Lint |

### Tests

- Unit (`node --test`): record schema, plan from records, `removed`, commit validator, `tools.json` merge, deterministic index, statement sign and verify (Node crypto and `openssl`), install script checks.
- Action (`setup.sh` against `fake-registry.mjs`): install from `latest` and from a digest; failures on index bytes not matching their digest, a tampered platform manifest, a bad signature, an unknown key, a release below `min-release`, a requested `X.Y.Z-tools` with another release, a mirror serving another `latest` (fallback to `ghcr.io` by the tag asked for) or a wrong blob (fallback by digest), missing `openssl`; validate mode by digest.
- Local end-to-end (Docker): two `registry:2` containers as `ghcr.io` and mirror, a local openssl key as signer; plan, real jq and node builds, push, record, release index, sign, mirror copy, action install from both; a second run changes nothing; an unrecorded tag overwritten, a new revision and a removed version replayed.
- CI on the draft pull request: the `ci.yml` jobs (unit, dry run, action on x64, arm64, mirror and validate) against `ghcr.io` once R1 has published `latest`.
- Release tests from the branch (`workflow_dispatch` on the branch, release-please `target-branch` set to it):

| # | Scenario | Pass |
| --- | --- | --- |
| R1 | Bootstrap: reconcile publishes jq and node, the dedicated App commits records, release PR merged into the branch, draft, signing, assets, publication, `latest`, Pages | Statement verifies; Pages serves `jq.json` and `node.json` |
| R2 | Consumer smoke test: `camunda/infra-github-demo` uses `camunda/infra-tools@<branch sha>` with jq, and node with `setup-node`, on GitHub-hosted and self-hosted mirror runners | Installs pass; the index digest is logged |
| R3 | Resume: failure injected at the mirror copy (dispatch input), then rerun | Completes, no duplicates |
| R4 | Pass: release 1.8.2 stopped after its draft was dropped (draft deleted, release PR reverted) and was released again under the same number, never signed before; a signed number is refused ("a release number is never reused", seen when 1.8.1 was proposed again), and the release moves on with `Release-As`. release-please ignores a commit that changes no file. |
| R5 | New revision: jq `revisions` bumped | The index points to `-r2` only |
| R6 | `removed`: one node version listed | Leaves the next index and Pages |
| R7 | Tampering: fake `latest`, swapped manifest in a test repository | The action fails |
| R8 | Reconcile twice | No commit, no push |
| R9 | Rotation: a second test key signs alongside | Actions with old and new keyrings verify |
| R10 | Renovate: demo repository with the preset (local copy) and an exact `node@x.y.z` | Bump PR opened |

### Release test results (branch, dev infrastructure)

| # | Result |
| --- | --- |
| R1 | Pass: reconcile published jq 1.8.2 and node 26.13.1, 26.14.0, recorded by the Misc App; release 1.8.0 signed with the dev test key (statement verified with openssl), smoke test, `latest` = `1.8.0-tools`, Pages files served. |
| R2 | Pass on GitHub-hosted x64 and arm64 from `camunda/infra-github-demo` (private repository, internal package pulled with its job token); mirror runners after the merge. |
| R3 | Pass: a failure injected at `sign` opened its failure issue; rerunning the failed jobs completed 1.8.1 and closed it. |
| R4 | The number rule held: release-please proposed 1.8.1 again after a revert, and the release refused it ("a release number is never reused"); the draft was deleted and the next release moved on with `Release-As`. A release PR made only of an empty commit is ignored by release-please (no file in the package path). |
| R5 | Pass: 1.8.1 indexes `jq-1.8.2-r2` only; notes list it as replaced. |
| R6 | Pass: node 26.13.1 left the 1.8.1 index and Pages; notes list it as removed. |
| R7 | Pass on `ghcr.io`: an unsigned index, by tag and by digest, is refused ("no signature"), nothing installed. |
| R8 | Pass: a second reconcile planned nothing, pushed nothing, committed nothing. |
| R9 | Pass: 1.8.2 is signed with both test keys; each signature verifies on its own with openssl. |
| R10 | Pass: the preset against the live Pages files proposes jq 1.8.2 and node 26.14.0 for exact pins, nothing for current ones. |

## Open checks

- Public Pages from a private repository: validated on `camunda/infra-github-demo` (2026-12-02): `public: true` accepted, file served anonymously at `https://camunda.github.io/infra-github-demo/`, then restored; the private site address changed on the way back.
- release-please behavior after a release PR is reverted and its draft deleted (D8).
- Adoptium and Maven signatures and a machine-readable checksum for gcloud (when they are onboarded again).
- Source of the public keys the `sign` job uses to verify the previous statement (a copy in `camunda/infra-tools`, checked in CI against the action's `keys/`).
- Agreement of the `infra-global-github-actions` owners to P1–P8, and its current rulesets and bypass actors.
- Renovate: whether a regex manager can match selector lines inside the action step (`matchStringsStrategy: "recursive"`), and versioning per tool.
- Immutable releases availability; storage of the dedicated App's key, readable only by `camunda/infra-tools` workflows.
- One job per runner pod (ARC); read-only mirror pod identities.
- The tool releases job creates tool tags with the Releases App token: GitHub refuses GitHub Actions as a ruleset bypass actor, and the M3 tag ruleset lets only the Releases App create tags.
- Node.js release keys pinned in `tools/node/keys/` expire (one on 2027-06-04): pin them again from `nodejs/release-keys` before, or builds signed with that key fail.
- Billing of GitHub-hosted builds, arm64 included, once the repository is private; anything else relying on the repository being public.

## Out of scope

- Deleting old packages from the registries.
- apt over OCI (ADR 0008), implemented later.
- Trimming the record files.
- Enforcing `expires` (statement freshness).
