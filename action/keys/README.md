# Index signing keys

The action trusts an index only when its signature verifies with one of the public keys in this folder (PLAN.md D13, D14). It reads keys from this folder only, never from an input, an environment variable or the network.

- One PEM file per key, an ECDSA P-256 public key (Cloud KMS `EC_SIGN_P256_SHA256`), named `<keyId>.pem`.
- `keyId` is the sha256, in hex, of the key's DER public key (SubjectPublicKeyInfo), as `keyIdOf` in `scripts/lib/contract.mjs` computes it; the signature envelope names each signature's key by that `keyId`.
- Keys are added and removed by reviewed pull request only. A rotation adds the new key while the release signs with both keys, then removes the old one in a later action release.
- `test-keys.txt` lists the keyIds of the test keys, one per line. A test key sits here on a test branch only, such as `refactor-architecture` during its release tests, so that the branch's releases verify; it never reaches `main`: CI fails on `main`, and on pull requests into it, while a listed key is here (`node scripts/check-keys.mjs --no-test-keys`). Nothing a test branch signed can then verify with an action released from `main`.
- Unit tests write their keys into a copy of the action, never here. CI checks that every key here is a P-256 public key named by its keyId (`node scripts/check-keys.mjs`).
