# Upstream artifacts are verified by checksum and signature before they are packed

Each tool's `install.sh` checks what it downloads before anything is packed into a tool image: against upstream's checksum always, and against upstream's signature or Sigstore attestation too when upstream publishes one, with the signing keys, or the workflow that signs the attestation, pinned in this repository and changed only by a reviewed commit. Each `tool.json` declares its checks (`verify`), and the build fails unless `install.sh` ran exactly those: a declared check is never skipped, and a tool without any says why (`verify.none`). A failed check fails the build, a tool failure like any other (ADR 0012), so a tampered or truncated download never becomes a tool image that a release then signs and every runner installs. The build also exports the sha256 of each upstream artifact, which the record keeps as `upstream` in the platform's entry (ADR 0015); the tool image does not carry it. A rebuild of the same version, a new revision, must download the same bytes, so an artifact that upstream replaced in place is noticed, not repacked.

What each tool's upstream offers when this was decided:

| Tool | Checksum | Signature |
| --- | --- | --- |
| node | `SHASUMS256.txt` | `SHASUMS256.txt.sig` (detached; the clearsigned `.asc` is not checked by `gpgv` on its own), signed with the Node.js release keys pinned in `tools/node/keys/`, expired and revoked keys rejected |
| java (Adoptium) | `package.checksum` (sha256) in the Adoptium API | `.sig` files, Adoptium GPG key (to verify) |
| maven | `.sha512` files (`downloads.apache.org`, older versions on `archive.apache.org`; Maven Central has `.sha1` only) | `.asc` files on Maven Central, Apache `KEYS`; the builder image needs `gpgv` |
| jq | `sha256sum.txt` | none with a key; from 1.8.2, a keyless Sigstore attestation (`jq-attestation.json`): a SLSA provenance signed in GitHub Actions by `ci.yml` at the release tag, checked with cosign |
| gcloud | none known (to verify) | none known |

A tool whose upstream has neither a checksum nor a signature is still onboarded, with the accepted risk in its `tool.json` (`verify.none`, the reason) and a comment in its `install.sh`: its `upstream` digest in the record is null, so nothing can be compared on a rebuild. Whether a tool's upstream offers more is settled at onboarding.

## Considered Options

- **Trust TLS and the upstream host**: whoever controls a release page or a CDN account replaces the artifact together with its checksum, and every consumer then installs what we signed.
- **Checksums only**: a checksum served next to its artifact proves integrity, not origin. We use it where it is all there is, and add the signature wherever upstream signs.
- **Fetch the signing keys at build time**: a key from the host that serves the artifact adds nothing. Pinned keys change in a reviewed commit, so an upstream key change fails the build until a person has looked at it.
- **Verify attestations with `gh attestation verify`**: it checks the same bundle, but reports every failure as the same message, and a policy naming only the repository accepts any of its workflows and refs.
- **Verify attestations offline, with Sigstore's trust root committed**: builds would not depend on Sigstore's TUF repository, but the root would need updating whenever Sigstore rotates keys or logs. cosign fetches it at each build instead, checked against the root it ships.
- **Refuse tools whose upstream has no checksum or signature**: gcloud has neither, and CI needs it; the accepted-risk note keeps the gap visible instead.

## Consequences

- The verification happens in the build, not in the action: the action verifies the signed index (ADR 0017), which covers what we built from what we checked.
- Same-origin checksums prove integrity only, and a compromised upstream that also signs is not caught. This is accepted, and recording the sha256 limits it to the first build of a version.
- The builder image carries the verification tools (`gpgv`, and cosign from Sigstore's image, pinned by digest), and each key or signing workflow a `tool.json` pins is one more thing to update when upstream changes it.
- An attestation check needs Sigstore's TUF repository at build time: while it is unreachable, the build fails as a tool failure and the next run retries. It pins the signing workflow at the version's ref and the asset's name, not only its digest: a bundle lists every asset of a release, and a workflow signing from a branch would let an older attested binary pass for a newer version.
- The check that `install.sh` ran exactly the declared checks catches a forgotten or undeclared check, not a malicious `install.sh`, which could record checks it never ran: `install.sh`, its keys and `build/` are protected by code-owner review, which is what this decision rests on.
- A tool failure caused by a failed check is never fixed by skipping the check: it is fixed by understanding what upstream changed, or the version is `removed` (ADR 0020).
