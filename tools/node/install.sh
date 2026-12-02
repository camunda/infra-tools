#!/usr/bin/env bash
# Node.js binary distribution, unpacked into DEST. ARCH is the tool cache arch folder, which is also Node.js's (x64, arm64).
# The tarball is checked against the release's SHASUMS256.txt, which is checked against its detached signature
# (SHASUMS256.txt.sig) with the release keys pinned in keys/: the armored keys of the active releasers, copied from
# https://github.com/nodejs/release-keys (keys/, commit 481637f813e912c4aa3622d7964ab426c97b8e8d, file name = primary key
# fingerprint). Update them from there when a release fails with an unknown or expired key.
set -euo pipefail
dist="https://nodejs.org/dist/v${VERSION}"
tarball="node-v${VERSION}-linux-${ARCH}.tar.xz"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
download "${dist}/SHASUMS256.txt" "${work}/SHASUMS256.txt"
download "${dist}/SHASUMS256.txt.sig" "${work}/SHASUMS256.txt.sig"
verify-gpg "${work}/SHASUMS256.txt.sig" "${work}/SHASUMS256.txt" "$(dirname "${BASH_SOURCE[0]}")"/keys/*.asc
download "${dist}/${tarball}" "${work}/${tarball}"
sha256="$(awk -v f="${tarball}" '$2 == f { print $1 }' "${work}/SHASUMS256.txt")"
verify-sha256 "${work}/${tarball}" "${sha256}"
tar xJf "${work}/${tarball}" -C "${DEST}" --strip-components=1
