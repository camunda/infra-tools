# Testing

How the repo's dependencies are covered by tests. Renovate automerges a dependency only while this holds.

## CI actions

| Dependency | Usage path | Covered by |
|---|---|---|
| `camunda/infra-global-github-actions/teams/infra/pull-request/validate-title` | Accepts a valid PR title (`lint.yml`, job `Lint`) | Runs on every PR, Renovate PRs included. |
| | Rejects an invalid PR title | `lint.yml`, job `Validate PR title rejects`: runs the action with a subject pattern no title matches and asserts it fails. Part of the `Check Lint` gate. |

Both usages are pinned together, so the Renovate PR for the action runs both tests against the new version.
