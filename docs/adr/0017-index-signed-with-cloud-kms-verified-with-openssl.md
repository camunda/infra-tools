# The index is signed with a Cloud KMS key and verified with openssl

Each release signs a statement, `{"type":"infra-tools-index/v1","index":"sha256:…","tools":"sha256:…","release":"X.Y.Z","issued":"…"}`: the digest of the index, the hash of the release's `tools.json`, the release number and the time. The exact bytes of the statement are signed with a Cloud KMS `EC_SIGN_P256_SHA256` key, once per active key. The envelope is the statement (base64) with a list of `{keyId, signature}`. It is pushed as an OCI artifact tagged `sha256-<hex>.sig`, where `<hex>` is the digest of the index it signs, to `ghcr.io` and to every mirror next to the index, and attached to the release next to `tools.json`. The signature says one thing: this index was built from reviewed `main` by `release.yml` (ADR 0022).

Signing runs in its own `sign` job, in the environment `release-signing`, which deploys from `main` only, with `id-token: write` and `contents: read` (the repository and the previous release's assets) as its only permissions, and no `npm ci`: it uses built-in Node modules only. It rebuilds `tools.json` and the index from git and the previous signed release (ADR 0018) and signs only if the result equals the index that was pushed, so what is signed is what git and the previous release say, whatever an earlier job pushed. The signing identity is a workload identity pool `infra-tools-signing` in an existing project, whose provider accepts only `repository == camunda/infra-tools`, `ref == refs/heads/main`, `job_workflow_ref == camunda/infra-tools/.github/workflows/release.yml@refs/heads/main` and `environment == release-signing`. The key `infra-tools-index` sits in a dedicated key ring of that project, and `roles/cloudkms.signer` is granted on that key only, to that pool only.

The action holds the public keys, `keys/<keyId>.pem` in its own folder (the keyId is the sha256 of the DER public key), pinned by the consumer's `@<sha>`. It verifies with `openssl dgst -sha256 -verify` and accepts an index only when all of these hold:

- a signature on the statement is valid for a key of its keyring;
- `index` equals the digest the action computed from the bytes it read;
- `release` is not below the action's `min-release`;
- `release` equals `X.Y.Z` when `X.Y.Z-tools` was requested.

Rotation is dual signing. The new key is added to the action's keyring and the action released, the release signs with both keys (an action that lacks a key ignores its signature), and once consumers run an action that knows the new key, the old key stops signing and leaves the keyring. `expires` is in the statement, reserved and not enforced yet.

## Considered Options

- **Keyless attestations** (Sigstore, GitHub artifact attestations): the identity comes from the workflow, as with our pool, but every runner would need a verifier (`cosign` or the `gh` CLI) and a trust root that has its own update path. A key pinned in the action is checked by one `openssl` call.
- **Signing the bare index digest**: no release number, so no `min-release` and no requested-release check, and nothing to bind `tools.json` to, which the next release builds on (ADR 0018).
- **Keys fetched at runtime** (from the registry, a release asset or a URL): whoever controls that place controls the trust. Keys in the action change only by a reviewed commit and reach consumers only when they bump.
- **How others do it**: apt signs one `Release` file that lists the hashes of everything else, ships its keys with the distribution and has `Valid-Until`: our statement is the same shape, and `expires` is the same idea. Go's checksum database is a transparency log, where monitors can detect different content served to different clients, at the price of running a log and monitors. TUF adds roles, thresholds, expiry and recovery from key compromise, with the metadata and tooling that come with them. We take the smallest part that fits: one statement, pinned keys, a floor.

## Consequences

- An old pinned action trusts a compromised key forever: nothing in the signed data tells it to stop. Recovery is to disable the key version, add a new key and have consumers bump the action (runbook `operations/revoke-a-key.md`).
- Without a freshness check, an older signed index still verifies above `min-release`. This is accepted, and enforcing `expires` is the later fix.
- A signed release number is never reused (ADR 0018), since the number is part of what was signed.
- Admins of the project that holds the key can grant themselves signer rights without an alert. The group is small and the project exists already; an `AsymmetricSign` audit alert is the answer if the group grows.
- The action needs `openssl`, which may be missing in `container:` jobs. It checks first and fails with a clear message, as it does for curl and jq.
