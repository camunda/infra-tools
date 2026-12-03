# The action lives in `infra-global-github-actions`, and `infra-tools` is private

The action moves to `camunda/infra-global-github-actions`, in the folder `infra-tools/`, which holds `action.yml`, `setup.sh`, the public keys (`keys/`), `min-release`, the action's tests and the Renovate preset (ADR 0019). It has its own release family, `infra-tools-X.Y.Z`, and consumers pin it as `camunda/infra-global-github-actions/infra-tools@<sha> # infra-tools-X.Y.Z`, which the existing Renovate preset of that repository already bumps. `camunda/infra-tools` becomes private once consumers have moved, and keeps the tool definitions, scripts, workflows, records, the release, the signing, the ADRs and the runbooks. Consumers need the action and the index; the repository that builds, signs and publishes them does not need to be public, and actions of a private repository cannot be used in public or internal repositories ([GitHub Enterprise Cloud docs](https://docs.github.com/en/enterprise-cloud@latest/actions/how-tos/reuse-automations/share-with-your-enterprise)), so public consumer repositories could not use it, and the action cannot stay next to them.

| Repository | Holds |
| --- | --- |
| `camunda/infra-global-github-actions` (public), `infra-tools/` | `action.yml`, `setup.sh`, `keys/`, `min-release`, the action's tests, the Renovate preset `renovate-infra-tools.json5` |
| `camunda/infra-tools` (private) | tool definitions, scripts, workflows, records, release, signing, ADRs, runbooks |

The contract between them is the index and the statement, `infra-tools-index/v1` (ADR 0016, ADR 0017), defined in those ADRs and in a schema file that both repositories test against. A change that crosses the repositories follows a fixed order:

- **Key rotation**: add the key to the action, release the action, consumers bump, sign with both keys, remove the old key.
- **A higher `min-release`**: a pull request and a release of the action.
- **A breaking index change**: the action reads both types first, in an action release, and only then does an index use the new one.

The internal package grants read access to `infra-global-github-actions` for its CI ("Manage Actions access"). Consumers no longer see this repository's release notes: the release notes of the action carry what they need.

The action moves with camunda/infra-global-github-actions#952, and from then on `infra-global-github-actions/infra-tools/` is its only source. What still uses the action here follows afterwards, as an accepted risk (PLAN.md A20, F1–F5): this repository keeps a frozen copy (`action.yml` and `action/`) for its action tests, the release's smoke test and the sign job's keyring, until the tests move to `infra-global-github-actions`, the smoke test runs the newest released action as consumers pin it, and the sign job reads a keyring of its own checked against the action's; then the copy is deleted.

What the action trusts is its own folder, so that folder is protected in `infra-global-github-actions` before its first consumer (P3 to P6 follow the move, PLAN.md A21):

- **P1**: `CODEOWNERS` assigns `infra-tools/keys/**`, `infra-tools/action.yml`, `infra-tools/**/*.sh` and `infra-tools/min-release` to the infra team.
- **P2**: `CODEOWNERS` owns itself: `/.github/CODEOWNERS` belongs to the repository admins or the infra team.
- **P3**: the `main` ruleset requires code owner review and at least 1 approval, dismisses stale approvals on push and requires approval of the last push.
- **P4**: nothing bypasses those rules for `infra-tools/**` except through a pull request.
- **P5**: a tag ruleset lets only the release App create `infra-tools-*` tags, and nobody move or delete them.
- **P6**: only the release App writes the release-please branches.
- **P7**: required CI on changes to `infra-tools/**` checks that each key is a valid P-256 PEM named by its keyId, and that tests reject a bad signature, an unknown key, a wrong digest and a lower release.
- **P8**: the action reads keys only from its own folder, never from an input, an environment variable or the network, enforced by a test.

## Considered Options

- **Keep the action in `infra-tools`**: the repository could not become private, and the keys and `min-release` that consumers trust would be reviewed under the rules of a repository that also holds the signing workflow.
- **A third repository for the action**: more settings to protect and a second place for consumers' pins, when `infra-global-github-actions` already ships the shared actions, the Renovate presets and their release process.

## Consequences

- A contract change needs two pull requests in two repositories, in the order above. The order is part of the contract: it keeps an index from ever reaching an action that cannot read it.
- The protections P1 to P8 are repository settings of `infra-global-github-actions`, not files of this repository. They are in place before the action moves, and the agreement of its owners is part of the move.
- Consumers change the path of their `uses:` once, and Renovate bumps the pin as before.
- Minutes of GitHub-hosted runners are billed for a private repository, so the builds of ADR 0022 cost money once it is private.
