# Upstream artifacts are verified by checksum and signature before they are packed

Each tool's `install.sh` checks what it downloads before anything is packed into a tool image: against upstream's checksum always, and against upstream's signature too when upstream publishes one, with the signing keys pinned in this repository and changed only by a reviewed commit. A failed check fails the build, a tool failure like any other (ADR 0012), so a tampered or truncated download never becomes a tool image that a release then signs and every runner installs. The build also exports the sha256 of each upstream artifact, which the record keeps as `upstream` in the platform's entry (ADR 0015); the tool image does not carry it. A rebuild of the same version, a new revision, must download the same bytes, so an artifact that upstream replaced in place is noticed, not repacked.

What each tool's upstream offers when this was decided:

| Tool | Checksum | Signature |
| --- | --- | --- |
| node | `SHASUMS256.txt` | `SHASUMS256.txt.sig` (detached; the clearsigned `.asc` is not checked by `gpgv` on its own), signed with the Node.js release keys pinned in `tools/node/keys/`, expired and revoked keys rejected |
| java (Adoptium) | `package.checksum` (sha256) in the Adoptium API | `.sig` files, Adoptium GPG key (to verify) |
| maven | `.sha512` files (`downloads.apache.org`, older versions on `archive.apache.org`; Maven Central has `.sha1` only) | `.asc` files on Maven Central, Apache `KEYS`; the builder image needs `gpgv` |
| jq | `sha256sum.txt` | none with a key: 1.8.2 and later only have a keyless Sigstore provenance (`jq-attestation.json`), not checked yet (it needs cosign and a trust root in the builder image) |
| gcloud | none known (to verify) | none known |

A tool whose upstream has neither a checksum nor a signature is still onboarded, with an accepted-risk note in its `tool.json` and a comment in its `install.sh`: its `upstream` digest in the record is null, so nothing can be compared on a rebuild. Whether a tool's upstream offers more is settled at onboarding.

## Considered Options

- **Trust TLS and the upstream host**: whoever controls a release page or a CDN account replaces the artifact together with its checksum, and every consumer then installs what we signed.
- **Checksums only**: a checksum served next to its artifact proves integrity, not origin. We use it where it is all there is, and add the signature wherever upstream signs.
- **Fetch the signing keys at build time**: a key from the host that serves the artifact adds nothing. Pinned keys change in a reviewed commit, so an upstream key change fails the build until a person has looked at it.
- **Refuse tools whose upstream has no checksum or signature**: gcloud has neither, and CI needs it; the accepted-risk note keeps the gap visible instead.

## Consequences

- The verification happens in the build, not in the action: the action verifies the signed index (ADR 0017), which covers what we built from what we checked.
- Same-origin checksums prove integrity only, and a compromised upstream that also signs is not caught. This is accepted, and recording the sha256 limits it to the first build of a version.
- The builder image carries the verification tools (`gpgv`), and each key an `install.sh` pins is one more thing to rotate when upstream does.
- A tool failure caused by a failed check is never fixed by skipping the check: it is fixed by understanding what upstream changed, or the version is `removed` (ADR 0020).
