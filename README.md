# infra-tools

Publishes the tools CI jobs need as OCI artifacts in registries next to the runners, and installs them in jobs with one action step, on GitHub-hosted and self-hosted runners alike ([camunda/team-infrastructure#1138](https://github.com/camunda/team-infrastructure/issues/1138)).

Work in progress: phase 1 is tracked in [#7](https://github.com/camunda/infra-tools/issues/7). The PoC implementation is on the [`poc`](https://github.com/camunda/infra-tools/tree/poc) branch.

- [Tool definition](docs/tool-definition.md)
- [Glossary](GLOSSARY.md)
- [Architecture decisions](docs/adr/)
- [Runbooks](docs/runbooks/)

## Status

The refactoring of `PLAN.md` is merged: git records what was published ([ADR 0015](docs/adr/0015-git-records-what-was-published.md)), the action reads a signed `latest` index by digest ([ADR 0016](docs/adr/0016-the-action-reads-the-latest-index.md), [ADR 0017](docs/adr/0017-index-signed-with-cloud-kms-verified-with-openssl.md)), a release is built on the previous signed release and resumed by rerunning it ([ADR 0018](docs/adr/0018-resumable-release-built-on-the-previous-signed-release.md)), and the action moves to `camunda/infra-global-github-actions` while this repository becomes private ([ADR 0021](docs/adr/0021-the-action-lives-in-infra-global-github-actions.md)). This README describes the design the refactoring ends in. Until java, maven and gcloud are onboarded again, only `jq` and `node` are published, and the action's only source is now `camunda/infra-global-github-actions` (`infra-tools/`): this repository keeps a frozen copy (`action.yml` and `action/`) for its own tests, the release's smoke test and the sign job's keyring until those move too ([PLAN.md](PLAN.md) F1–F5).

## Publication

The [Reconcile](.github/workflows/reconcile.yml) workflow publishes every upstream version within the version lines of `tools/*/tool.json`, every 2 hours, on push to `main` and on demand. It plans from upstream and the records, never from the registry: a version is published when it has a record. For each missing version it builds and tests the tool image, after checking the upstream artifact against its checksum and, when upstream signs it, its signature or attestation ([ADR 0014](docs/adr/0014-upstream-artifacts-verified-by-checksum-and-signature.md)), and pushes it to `ghcr.io/camunda/infra-tools`, overwriting a tag that has no record. The `record` job then writes the records, `published/<tool>.json`, and the `commit` job validates them and pushes one commit per run to `main` with a dedicated GitHub App, which counts as a maintainer. A commit that fails is repaired by the next run. Run it now:

```sh
gh workflow run reconcile.yml
```

See what the next run would publish (reads upstream and the records, not the registry):

```sh
GITHUB_TOKEN="$(gh auth token)" node scripts/plan.mjs
```

### Fix a tool version that fails to build

A version that fails to build or test is a tool failure: it is listed, with its error, in the failure issue of its tool and major (label `tool-failure`, [ADR 0012](docs/adr/0012-failure-issues-instead-of-fix-prs.md)), and the run stays green. Reproduce it with `node scripts/build.mjs <tool> <version>`, then fix it in a pull request that refers to the issue, usually an `if version ≥ X` in `install.sh` or `test.sh`, or remove the version: add it to the tool's `removed` list in `tool.json`, with a `reason` ([ADR 0020](docs/adr/0020-one-removed-list-per-tool.md)). A failed checksum or signature is never skipped: see the runbook. Every run builds the version again until then, and closes the issue once it is published or removed; closing it by hand changes nothing, a run reopens it while the version fails. Any other reconciler failure (plan, push, record, commit, a version in range neither published nor failed) is a run failure: it fails the run and opens the failure issue of its step (label `run-failure`). Each issue carries its procedure from [`docs/runbooks/`](docs/runbooks/). Opening or reopening a tool failure issue alerts `#infra-alerts`; a run failure issue alerts it only once its step has kept failing for a day, so an outage that ends on its own calls no one.

## Releases

Record commits keep a release-please release PR open ([Release](.github/workflows/release.yml), config in `.github/config/`) while no release is waiting to be published. Every day, the [Release merge](.github/workflows/release-merge.yml) workflow enables GitHub auto-merge on it as the Infra - Releases App (the repository setting "Allow auto-merge" must be on): GitHub merges it once its required checks pass; a release PR still open the next day (a required check fails), or any other failure of the workflow, alerts `#infra-alerts`. The App bypasses the `main` ruleset through pull requests ([ADR 0022](docs/adr/0022-reviewed-main-is-the-trust-anchor.md)), so the workflow acts only on a release PR the App opened from release-please's branch, changing nothing but `CHANGELOG.md` and `.github/config/.release-please-manifest.json`, and merges only the head commit it checked. The merge creates release `X.Y.Z` as a draft, without its tag, which the Release workflow then completes ([ADR 0018](docs/adr/0018-resumable-release-built-on-the-previous-signed-release.md)):

1. builds `tools.json` and the index from the previous release's signed `tools.json`, the records changed since and the `removed` versions;
2. verifies each new entry against its record on `ghcr.io`, then pushes the `X.Y.Z-tools` index to `ghcr.io/camunda/infra-tools`;
3. copies each new entry and the index to every mirror;
4. signs the index in the `sign` job, and pushes the signature next to it;
5. adds `tools.json`, `index.envelope.json` and the notes to the draft;
6. smoke tests the action at the release's commit against `X.Y.Z-tools` (the newest released action once it has moved, [ADR 0021](docs/adr/0021-the-action-lives-in-infra-global-github-actions.md));
7. publishes the draft, which creates tag `X.Y.Z`;
8. moves `latest` on the mirrors, then on `ghcr.io`;
9. deploys the per-tool files that Renovate reads to GitHub Pages ([ADR 0019](docs/adr/0019-renovate-reads-a-public-pages-site.md)).

Each step does nothing once done, so running the workflow again (`gh workflow run release.yml -R camunda/infra-tools`) resumes a release after any failure; a failed step opens its failure issue (label `run-failure`), with its procedure from [`docs/runbooks/release/`](docs/runbooks/release/). A release that cannot be finished is dropped before it is signed by deleting its draft and reverting its release PR; once signed, its number is never reused ([`operations/drop-a-release.md`](docs/runbooks/operations/drop-a-release.md)). A published version is taken out of the next release with `removed` ([`operations/revoke-a-version.md`](docs/runbooks/operations/revoke-a-version.md)).

### Signing

The `sign` job signs a statement (the digest of the index, the hash of `tools.json`, the release number) with a Cloud KMS key, from `release.yml` on `main` only ([ADR 0017](docs/adr/0017-index-signed-with-cloud-kms-verified-with-openssl.md)). Its public keys, the keyring, live in the action, and `min-release` there is the lowest release the action accepts. The signature means "built from reviewed `main` by `release.yml`", so the reviews and rules on `main` are part of it ([ADR 0022](docs/adr/0022-reviewed-main-is-the-trust-anchor.md)). Rotate or revoke a key with [`operations/rotate-a-key.md`](docs/runbooks/operations/rotate-a-key.md) and [`operations/revoke-a-key.md`](docs/runbooks/operations/revoke-a-key.md).

### Build a tool version locally

Build and test a tool version locally, for both platforms (needs a Buildx builder with the `docker-container` driver):

```sh
cd scripts && node build.mjs jq 1.8.2
```

## Using the tools

Jobs use one action step, pinned by commit; the pin fixes the action's code and its keys, not the tool versions ([ADR 0006](docs/adr/0006-one-action-with-tools-and-tool-cache-inputs.md), [ADR 0021](docs/adr/0021-the-action-lives-in-infra-global-github-actions.md)):

```yaml
- id: tools
  uses: camunda/infra-global-github-actions/infra-tools@<sha> # infra-tools-X.Y.Z
  with:
    tools: |
      jq@1
    tool-cache: |
      node@26
- uses: actions/setup-node@v7
  with:
    node-version: ${{ fromJSON(steps.tools.outputs.versions).node }}
```

Until the action has moved, the path is `camunda/infra-tools@<sha>`. The action installs from the `latest` index by default, and its `index` input takes a tag (`X.Y.Z-tools`) or a digest to read another one. It resolves the tag once, hashes the index bytes, verifies the signature against its keyring and then reads everything by digest, from the mirror first and `ghcr.io` as the fallback (an index that fails its checks on the mirror is read again from `ghcr.io` by the tag or digest asked for); the digest of the index it read is in the job summary and in the install figures. An exact selector (`node@26.14.0`) pins a tool version, and Renovate bumps it from the Pages files; a selector with a prefix (`node@26`) follows `latest`, so the jobs of one run can resolve different versions, and a `removed` version fails exact pins at once ([ADR 0016](docs/adr/0016-the-action-reads-the-latest-index.md)).

## Two repositories

| Repository | Holds |
| --- | --- |
| `camunda/infra-global-github-actions` (public), `infra-tools/` | `action.yml`, `setup.sh`, `keys/`, `min-release`, the action's tests, the Renovate preset `renovate-infra-tools.json5` |
| `camunda/infra-tools` (private once consumers have moved) | tool definitions, scripts, workflows, records, release, signing, ADRs, runbooks |

The contract between them is the index and the statement, `infra-tools-index/v1`. Changes that cross both repositories follow the order in [ADR 0021](docs/adr/0021-the-action-lives-in-infra-global-github-actions.md).

## Mirrors

Self-hosted runner sets read the index and tool layers from a mirror of `ghcr.io` in their own cloud ([ADR 0007](docs/adr/0007-ghcr-source-registry-with-mirrors.md)), set once per runner set with `INFRA_TOOLS_MIRROR` in the runner environment; workflows don't change. The log shows the registry each tool came from; when the mirror fails, or fails a digest or signature check, the action warns and falls back to `ghcr.io`, which must pass the same checks. A job opts out with `INFRA_TOOLS_MIRROR: ""` in its `env`.

| Runners | Mirror | Managed in |
| --- | --- | --- |
| GKE (`camunda-ci`) | Artifact Registry repository `europe-west1-docker.pkg.dev/ci-30-162810/infra-tools`, read with the runner pod's Workload Identity | [`camunda/infra-core`](https://github.com/camunda/infra-core): `camunda-ci/terraform/google/prod/artifact-registry-repository.tf`, `INFRA_TOOLS_MIRROR` in the runner sets' `default-config` |
| EKS (`camunda-ci-eks`) | ECR repository `463214588456.dkr.ecr.eu-central-1.amazonaws.com/camunda/infra-tools`, read with the runner pod's IRSA role; `INFRA_TOOLS_MIRROR` is set once a release has filled it (#16) | [`camunda/infra-core`](https://github.com/camunda/infra-core): `camunda-ci-eks/terraform/aws/prod/ecr.tf`, the release's role in `prod/github-oidc.tf`, the read policy in `modules/env-common/policies.tf` |

The [Release](.github/workflows/release.yml) workflow fills them before it publishes a release: it copies each new entry and the release's index, with their manifests and layers, logged in with GitHub OIDC as `infra-tools-mirror-sa` (Artifact Registry) and the IAM role `infra-tools-mirror` (ECR), both limited to `main`, and checks the digests. No credential is stored, and only the release's identity writes to the mirrors; their tags are not immutable, because `latest` moves on every release. A release is published only once every mirror holds its index, so a failed copy delays the release, in the failure issue of the mirror's step, and the next run copies it. `latest` moves on the mirrors first, then on `ghcr.io`. Another mirror is one more `--mirror` of `scripts/release.mjs` in that workflow, with a login step for its cloud.

## Development

Prerequisites: the Node.js version pinned in [`.tool-versions`](.tool-versions) (`asdf install`), [pre-commit](https://pre-commit.com) and `make`. `make help` lists the targets.

Run the tests (Node.js [`node:test`](https://nodejs.org/api/test.html) suites in `scripts/test/`, after installing the dependencies of `scripts/` with `npm ci --ignore-scripts` when its lock file changed):

```sh
make test
```

Run a single test file:

```sh
cd scripts && node --test test/renovate.test.mjs
```

Run the linters (the pre-commit hooks, the same ones as in CI):

```sh
make lint
```

Install the hooks once to run them, and the commit message check, on every commit:

```sh
pre-commit install
```
