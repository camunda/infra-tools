# Build and test of one tool version (scripts/build.mjs sets the variables from the tool definition).
# `tool` writes the FROM scratch tool image to the OCI layout LAYOUT; `test` runs the tool's test.sh on each platform of PLATFORMS
# (every platform, or those a new revision adds) and every Ubuntu release of UBUNTU_RELEASES against that layout, which
# scripts/build.mjs then pushes as it is.
variable "TOOL" {}
variable "VERSION" {}
variable "FOLDER_VERSION" {}
variable "CACHE_FOLDER" {}
variable "ARCH_FOLDERS" {}
variable "TEST_PACKAGES" {}
# The checks install.sh must run (tool.json verify), and the signer and from of attestation.
variable "VERIFY" {}
variable "ATTESTATION_IDENTITY" {}
variable "ATTESTATION_FROM" {}
variable "LAYOUT" {}
# Where the `upstream` target writes its output.
variable "UPSTREAM_DIR" {}
# The commit the tool image is built from, annotated on its image index: its tool release is tagged there.
variable "REVISION" {}

variable "PLATFORMS" {
  default = "linux/amd64,linux/arm64"
}

# Every Ubuntu release our runners use: add one when runners offer it, drop one when no runner set uses it. Each has a stage
# pinned by digest in build/test.Dockerfile.
variable "UBUNTU_RELEASES" {
  default = "24.04,26.04"
}

target "_args" {
  args = {
    VERSION              = VERSION
    FOLDER_VERSION       = FOLDER_VERSION
    CACHE_FOLDER         = CACHE_FOLDER
    ARCH_FOLDERS         = ARCH_FOLDERS
    VERIFY               = VERIFY
    ATTESTATION_IDENTITY = ATTESTATION_IDENTITY
    ATTESTATION_FROM     = ATTESTATION_FROM
  }
  platforms = split(",", PLATFORMS)
}

target "builder" {
  context    = "build"
  dockerfile = "builder.Dockerfile"
  platforms  = split(",", PLATFORMS)
}

target "tool" {
  inherits    = ["_args"]
  context     = "tools/${TOOL}"
  dockerfile  = "../../build/tool.Dockerfile"
  contexts    = { builder = "target:builder" }
  # Bake rejects index annotations on one platform: scripts/lib/oci-layout.mjs then moves it to the image index it pushes.
  annotations = ["${length(split(",", PLATFORMS)) > 1 ? "index" : "manifest"}:org.opencontainers.image.revision=${REVISION}"]
  output      = ["type=oci,dest=${LAYOUT},tar=false"]
}

# The sha256 of the upstream artifact each platform of `tool` was built from, checked by the tool's install.sh. Exported by
# `docker buildx bake upstream` (or `tool upstream`: they share the install stage) as the file `upstream` ("sha256:<hex>", empty
# when upstream publishes no checksum): UPSTREAM_DIR/upstream for one platform, UPSTREAM_DIR/<os>_<arch>/upstream (e.g.
# linux_arm64/upstream) for several. UPSTREAM_DIR must be inside the working directory: Bake asks for --allow=fs.write otherwise.
target "upstream" {
  inherits   = ["_args"]
  context    = "tools/${TOOL}"
  dockerfile = "../../build/tool.Dockerfile"
  target     = "upstream"
  contexts   = { builder = "target:builder" }
  output     = ["type=local,dest=${UPSTREAM_DIR}"]
}

target "test" {
  name       = "test-ubuntu-${replace(ubuntu, ".", "-")}"
  matrix     = { ubuntu = split(",", UBUNTU_RELEASES) }
  inherits   = ["_args"]
  args       = { UBUNTU = ubuntu, TEST_PACKAGES = TEST_PACKAGES }
  context    = "tools/${TOOL}"
  dockerfile = "../../build/test.Dockerfile"
  contexts   = { tool = "oci-layout://${LAYOUT}", build = "build" }
  output     = ["type=cacheonly"]
}
