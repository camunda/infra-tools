# syntax=docker/dockerfile:1
# Build-platform image where every tool is downloaded, verified and installed (download, verify-sha256, verify-gpg,
# install-tool); never published.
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

COPY --chmod=755 tool-dir verify-sha256 verify-gpg /usr/local/bin/

COPY --chmod=755 <<'SCRIPT' /usr/local/bin/install-tool
#!/usr/bin/env bash
# Runs <tool dir>/install.sh with VERSION, TARGETARCH, ARCH (tool cache arch folder), DEST and UPSTREAM set, then marks DEST
# complete. install.sh checks what it downloads against upstream's checksum or signature (verify-sha256, verify-gpg) and writes
# the sha256 of the upstream artifact to UPSTREAM (verify-sha256 does); the file stays empty when upstream publishes no checksum.
set -euo pipefail
DEST="$(tool-dir)"
ARCH="$(basename "${DEST}")"
UPSTREAM=/upstream
mkdir -p "${DEST}"
: >"${UPSTREAM}"
export VERSION TARGETARCH ARCH DEST UPSTREAM
"$1/install.sh"
touch "${DEST}.complete"
if [[ -s "${UPSTREAM}" ]] && ! grep -Eqx 'sha256:[0-9a-f]{64}' "${UPSTREAM}"; then
  echo "install-tool: invalid upstream digest in ${UPSTREAM}: $(cat "${UPSTREAM}")" >&2
  exit 1
fi
SCRIPT
