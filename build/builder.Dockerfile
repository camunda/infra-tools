# syntax=docker/dockerfile:1
# Build-platform image where every tool is downloaded, verified and installed (download, verify-sha256, verify-gpg,
# verify-attestation, install-tool); never published.
# cosign checks Sigstore attestations (verify-attestation): Sigstore's image, pinned by digest, which Renovate updates.
FROM --platform=$BUILDPLATFORM ghcr.io/sigstore/cosign/cosign:v3.1.6@sha256:7d08ec40d6f6fd9ced81a498c367ee6d4dd90d73218f58a791f78661bdbef769 AS cosign

# Ubuntu 24.04 (noble), pinned by digest: Renovate updates the digest (.github/renovate.json5).
FROM --platform=$BUILDPLATFORM mirror.gcr.io/library/ubuntu:24.04@sha256:261d8cb462e9e7dba34577fd5e443220b1d9cc650157958bbab4523a5c5124e2
# gpg only turns the armored keys pinned in a tool into a keyring; gpgv checks the signatures.
# hadolint ignore=DL3008
RUN apt-get update -y \
  && apt-get install -y --no-install-recommends ca-certificates curl gpg gpgv jq unzip xz-utils \
  && rm -rf /var/lib/apt/lists/*
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

COPY --chmod=755 <<'SCRIPT' /usr/local/bin/download
#!/usr/bin/env bash
# Usage: download <url> [<file>]; writes to stdout without <file>.
set -euo pipefail
curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 ${2:+-o "$2"} "$1"
SCRIPT

COPY --from=cosign /ko-app/cosign /usr/local/bin/cosign
COPY --chmod=755 tool-dir verify-sha256 verify-gpg verify-attestation /usr/local/bin/

COPY --chmod=755 <<'SCRIPT' /usr/local/bin/install-tool
#!/usr/bin/env bash
# Runs <tool dir>/install.sh with VERSION, TARGETARCH, ARCH (tool cache arch folder), DEST, UPSTREAM and VERIFIED set, then marks
# DEST complete. install.sh checks what it downloads against upstream's checksum, signature or attestation (verify-sha256,
# verify-gpg, verify-attestation), which the tool definition turns on (VERIFY, ATTESTATION_IDENTITY and ATTESTATION_FROM from
# tool.json verify; with gpg, GPG_KEYS is the tool's keys/ folder): each check writes its name to VERIFIED, and the install
# fails unless install.sh ran exactly the checks of VERIFY. This catches a forgotten or undeclared check, not a malicious
# install.sh, which could write VERIFIED itself: install.sh, its keys and build/ are reviewed code (ADR 0014).
# verify-sha256 writes the sha256 of the upstream artifact to UPSTREAM; the file stays empty without that check.
set -euo pipefail
DEST="$(tool-dir)"
ARCH="$(basename "${DEST}")"
UPSTREAM=/upstream
VERIFIED=/verified
GPG_KEYS=""
if [[ " ${VERIFY-} " == *" gpg "* ]]; then GPG_KEYS="$1/keys"; fi
mkdir -p "${DEST}"
: >"${UPSTREAM}"
: >"${VERIFIED}"
export VERSION TARGETARCH ARCH DEST UPSTREAM VERIFIED GPG_KEYS ATTESTATION_IDENTITY ATTESTATION_FROM
"$1/install.sh"
expected="$(tr ' ' '\n' <<<"${VERIFY-}" | sed '/^$/d' | sort -u | paste -sd' ' -)"
ran="$(sort -u "${VERIFIED}" | paste -sd' ' -)"
if [[ "${ran}" != "${expected}" ]]; then
  echo "install-tool: tool.json verify expects '${expected}' for ${VERSION}, install.sh ran '${ran}'" >&2
  exit 1
fi
touch "${DEST}.complete"
if [[ -s "${UPSTREAM}" ]] && ! grep -Eqx 'sha256:[0-9a-f]{64}' "${UPSTREAM}"; then
  echo "install-tool: invalid upstream digest in ${UPSTREAM}: $(cat "${UPSTREAM}")" >&2
  exit 1
fi
SCRIPT
