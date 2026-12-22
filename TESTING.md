# Testing

How the repo's dependencies are covered by tests. Renovate automerges a dependency only while this holds.

## CI actions

| Dependency | Usage path | Covered by |
|---|---|---|
| `camunda/infra-global-github-actions/teams/infra/pull-request/validate-title` | Accepts a valid PR title (`lint.yml`, job `Lint`) | Runs on every PR, Renovate PRs included. |
| | Rejects an invalid PR title | `lint.yml`, job `Validate PR title rejects`: runs the action with a subject pattern no title matches and asserts it fails. Part of the `Check Lint` gate. |

Both usages are pinned together, so the Renovate PR for the action runs both tests against the new version.

## ⚠️ Accepted risks

### validate-title default pattern and types

The rejection test passes its own `subject-pattern`, so the action's default `types` and `subject-pattern` are not asserted to reject. A workflow cannot supply an invalid PR title without opening a throwaway PR. Every PR title in this repo is validated with the defaults in the `Lint` job, so a default that rejects valid titles fails CI at once; a default that accepts invalid titles is caught in review of the release notes. Signed off by the maintainers in [PR 145](https://github.com/camunda/infra-tools/pull/145).

### Other infra-global-github-actions actions

`generate-github-app-token-from-vault-secrets`, `configure-maintenance-pull-request`, `rerun-failed-run` and the `fossa/*` actions have no test of their own: their workflows (`maintenance.yml`, `release-merge.yml`, `check-licenses.yml`) run on schedule, on release or on the default branch, not on the Renovate PR. Their patch and minor updates automerge anyway because the actions are owned by the same team, ship with release notes and are pinned by SHA, and a broken release is fixed by pinning the previous one. Majors stay manual. Signed off by the maintainers in the request that opened this rule.
