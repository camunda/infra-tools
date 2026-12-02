# Operations: revoke the signing key

For a signing key that may have been used by someone else (ADR 0017). An action that already has the key in its keyring trusts it until the action is replaced, and nothing in a signed index tells it to stop. The only fix is to make consumers move to an action without the key, so the order matters and speed matters.

## Likely causes

- The key, or the credentials of the signing identity (the pool `infra-tools-signing`, the `release-signing` environment, the `release.yml` workflow on `main`), may have been exposed or misused.
- A signature appeared that no release of ours produced.
- Someone with rights on the key's project granted themselves signer rights without a reason. Nothing alerts on this today; Cloud Audit Logs may show it.

## Procedure

1. Disable the key version in Cloud KMS now, so that nothing more can be signed with it: `gcloud kms keys versions disable <version> --key <key> --keyring <ring> --location <location> --project <project>`. Releases then fail in the `sign` step, which is expected (`docs/runbooks/release/sign.md`).
2. Find out what happened before anything is signed again. Look at the release runs of `release.yml`, the grants on the pool and the key, and the Cloud Audit Logs of the key (`AsymmetricSign` calls, when data access logs are enabled). Close the way in: the environment `release-signing`, the pool conditions, the `main` rules (ADR 0022).
3. Create a new key and give it to the pool as in `docs/runbooks/operations/rotate-a-key.md`, steps 1 and 2, but in a single pull request of the action that adds the new key and removes the compromised one. Release the action.
4. Sign the next release with the new key only. The first signed release after a revocation is not a dual-signed one.
5. Get every consumer to bump to the new action release, fast: search `infra-global-github-actions/infra-tools@` in the repositories that use it, merge the Renovate pull requests, and ask owners of pinned jobs to move. Old pinned actions keep trusting the compromised key until they are bumped (accepted risk, no cheap fix without freshness).
6. If an index signed with the compromised key was published, revoke its bad versions (`docs/runbooks/operations/revoke-a-version.md`) and release again with the new key.
7. When no consumer pins an action with the old key, destroy the key version in Cloud KMS.

## Verify

A release signed by the new key verifies with the new action; an action that has only the old key rejects it as signed by an unknown key, which is why consumers must bump. The old key version is `DISABLED` in Cloud KMS, and no pinned action of the consumers still has the old keyring (search again).

## Agents

An agent may read the registries, the release assets, the logs and the repositories that pin the action unattended; every key, Terraform, KMS, ruleset and action change needs a person. This runbook is for a person, who may decide that it is an incident.
