# Operations: rotate the signing key

For a planned change of the key that signs the index (ADR 0017), with no suspicion of compromise: a key reaching its age limit, a change of key algorithm or location. For a key that may have leaked, use `docs/runbooks/operations/revoke-a-key.md` instead. Rotation is dual signing: no consumer ever has an action that cannot verify the index.

## Likely causes

- The key, or its project, is planned to change.
- A release failed to sign because a key version was disabled on purpose (`docs/runbooks/release/sign.md`): this is the end of a rotation.

## Procedure

1. Create the new key, in the key ring of the signing project, with `roles/cloudkms.signer` for the pool `infra-tools-signing` on it, in `camunda/infra-core`. Export its public key as PEM and name it by its key id, the sha256 of the DER public key: `openssl pkey -pubin -in new.pem -outform DER | openssl dgst -sha256`, then `<keyId>.pem`.
2. Add `keys/<keyId>.pem` to the keyring of the action, in `camunda/infra-global-github-actions` (`infra-tools/keys/`; `action/keys/` until the action has moved), in a pull request that a code owner reviews (P1, P7 of ADR 0021). Release the action (`infra-tools-X.Y.Z`).
3. Make the release sign with both keys: add the new key version to the repository variable `SIGNING_KEY_VERSIONS` (space-separated KMS key version names, each optionally followed by `=<keyId>`), which the `sign` job signs with. An action that does not know a key ignores its signature, so this is safe at any time after step 1, and old actions keep verifying with the old key.
4. Wait for the consumers to bump to the action release of step 2 (Renovate pull requests). Find the stragglers: search for `infra-global-github-actions/infra-tools@` in the repositories that use it, and check each pinned release.
5. Stop signing with the old key: remove it from the key versions of the `sign` job. Remove `keys/<old keyId>.pem` from the action in a pull request, and release the action.
6. Disable the old key version in Cloud KMS, then destroy it when nothing needs it (`gcloud kms keys versions disable <version> --key <key> --keyring <ring> --location <location> --project <project>`).

## Verify

One release signed by both keys verifies with an action that has the old keyring and with one that has the new keyring: `index.envelope.json` lists two signatures, and the action's tests accept either key. After step 5, a release verifies with the new key only.

## Agents

An agent may read the registries, the release assets and the repositories that pin the action unattended; every key, Terraform, KMS and action change needs a person.
