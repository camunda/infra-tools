# syntax=docker/dockerfile:1
# Tool image (ADR 0002, ADR 0003): one layer holding opt/hostedtoolcache/<folder>/<version>/<arch>. Context: tools/<tool>.
# hadolint ignore=DL3006
FROM --platform=$BUILDPLATFORM builder AS install
ARG TARGETARCH
ARG VERSION
ARG FOLDER_VERSION
ARG CACHE_FOLDER
ARG ARCH_FOLDERS
ARG VERIFY
ARG ATTESTATION_IDENTITY
ARG ATTESTATION_FROM
COPY --chmod=755 . /src/
RUN install-tool /src

# The sha256 of the upstream artifact (sha256:<hex>; empty when upstream publishes no checksum) as the file /upstream: not part of
# the tool image, exported by the `upstream` target of build/docker-bake.hcl.
FROM scratch AS upstream
COPY --from=install /upstream /upstream

FROM scratch
COPY --from=install /opt/hostedtoolcache/ /opt/hostedtoolcache/
