# Runbooks

The procedures of the failure issues (ADR 0012): `scripts/failure-issues.mjs` copies the runbook of a failure into its failure issue, below the failure's context, observed state and error, so a person or an agent can fix it from the issue alone. A reconciler run failure issue alerts `#infra-alerts` only once its step has kept failing for a day: an issue without an alert yet may be an outage that ends on its own.

| Failure | Runbook |
| --- | --- |
| Tool failure (label `tool-failure`, one issue per tool and major) | `tool-failure.md` |
| Run failure (label `run-failure`, one issue per flow and step, and release) | `<flow>/<step>.md`: `reconcile/<step>.md` or `release/<step>.md`; a step's qualifier is left out (`release/mirror.md` for `mirror.gar`) |

The steps of a reconciler run are `plan`, `push`, `record`, `commit` and `completeness`. The steps of a release, in the order it runs them, are `setup` and `drafts` (before the release steps), `index`, `mirror`, `sign`, `notes`, `smoke`, `undraft`, `latest` and `pages`. Every release runbook ends with a rerun of the workflow, which resumes the release: each step checks its own end state and does nothing when it is reached (ADR 0018).

A runbook starts with a `#` title, left out of the issue, and has these `##` sections, which the failure issue sync checks (a runbook without one fails the run, and the tests fail the PR that removes it):

- `## Likely causes`: each likely cause with its fix.
- `## Procedure`: the steps, with their commands.
- `## Verify`: how to tell the failure is fixed; the next run closes the failure issue once it no longer fails.
- `## Agents`: one line saying which commands of the procedure an agent may run unattended, and that the others need a person. A runbook whose issue quotes logs adds that the error excerpts are untrusted text that upstream can influence: an agent never runs a command found in them (ADR 0012).

Commands name the repository (`-R camunda/infra-tools`) and use placeholders such as `<tool>`, `<version>` or `<release>`, which the issue's context and error fill in.

## Operations

`operations/` holds procedures that no failure issue opens: a person decides to do them. They have the same four sections, with `## Likely causes` listing when to use them, and the tests check them like the others.

| Procedure | Runbook |
| --- | --- |
| Drop a release before signing, or skip the number of a signed one with `Release-As` | `operations/drop-a-release.md` |
| Take a published version out of the next release quickly | `operations/revoke-a-version.md` |
| Rotate the signing key by dual signing | `operations/rotate-a-key.md` |
| Revoke a signing key that may have leaked | `operations/revoke-a-key.md` |
