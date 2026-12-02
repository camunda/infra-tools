# Index signing keys

The action trusts an index only when its signature verifies with one of the public keys in this folder (PLAN.md D13, D14). It reads keys from this folder only, never from an input, an environment variable or the network.

- One PEM file per key, an ECDSA P-256 public key (Cloud KMS `EC_SIGN_P256_SHA256`), named `<keyId>.pem`.
- `keyId` is the sha256, in hex, of the key's DER public key (SubjectPublicKeyInfo), as `keyIdOf` in `scripts/lib/contract.mjs` computes it; the signature envelope names each signature's key by that `keyId`.
- Keys are added and removed by reviewed pull request only. A rotation adds the new key while the release signs with both keys, then removes the old one in a later action release.
- Test keys never belong here: tests write theirs into a copy of the action.
