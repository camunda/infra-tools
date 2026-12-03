#!/usr/bin/env bash
# jq's static binary from its GitHub release, named by TARGETARCH (amd64, arm64), into DEST/bin, checked against the release's
# sha256sum.txt, which upstream does not sign, and against the Sigstore attestation releases from 1.8.2 attach,
# jq-attestation.json (tool.json verify.attestation).
set -euo pipefail
binary="jq-linux-${TARGETARCH}"
release="https://github.com/jqlang/jq/releases/download/jq-${VERSION}"
mkdir -p "${DEST}/bin"
download "${release}/${binary}" "${DEST}/bin/jq"
sha256="$(download "${release}/sha256sum.txt" | awk -v f="${binary}" '$2 == f { print $1 }')"
verify-sha256 "${DEST}/bin/jq" "${sha256}"
verify-attestation "${DEST}/bin/jq" "${release}/jq-attestation.json" "${binary}"
chmod +x "${DEST}/bin/jq"
