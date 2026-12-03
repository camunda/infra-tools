# Tool definition and build

`tool.json` has the blocks `source` (Renovate lookup options, passed as-is), `publish` (which versions are published), `verify` (the checks of what `install.sh` downloads) and `install` (tool cache layout), plus `setup` on tool-cache tools (their `setup-*` action, for the usage snippet of their tool releases), `test` (the apt packages its test needs) and `removed` (versions taken out, with the reason); unknown blocks and options are rejected. Blocks with only defaults can be left out; `verify` has none and is required.

| Option | Default | Explanation |
| --- | --- | --- |
| `source.datasource` | required | Renovate source listing the tool's versions (e.g. `node-version`, `github-releases`, `java-version`). |
| `source.packageName` | tool name | Package to look up in that source; `{arch}` makes one lookup per platform. |
| `source.versioning` | the source's default | Version scheme Renovate reads versions with and that tells stable versions (e.g. `semver`, `maven`); versions are ordered by every number, build metadata included, and `from` follows that order. |
| `source.extractVersion` | none | Regex turning an upstream tag into a version (e.g. `v26.11.1` → `26.11.1`). |
| `publish.lines` | required | Version lines to publish, keyed by a major (`"21"`), a minor (`"1.25"`) or `"*"` (versions in no other line). |
| `publish.minAge` | `1 day` | Wait after an upstream release before building it; a line can override it. |
| `verify.sha256` | required, unless `verify.none` | `true`: `install.sh` checks the download against the sha256 upstream publishes (`verify-sha256`), kept in the record as its upstream digest. Every other check comes on top of it. |
| `verify.gpg` | none | `true`: `install.sh` checks upstream's detached OpenPGP signature (`verify-gpg`, e.g. node's `SHASUMS256.txt.sig`) with only the armored public keys in the tool's `keys/` folder (`*.asc`). |
| `verify.attestation.identity` | none | The GitHub Actions workflow that signs upstream's keyless Sigstore attestation, `https://github.com/<owner>/<repo>/<workflow path>@<ref>`, its ref holding `{version}` for the version, so that the signature is tied to it (e.g. `https://github.com/jqlang/jq/.github/workflows/ci.yml@refs/tags/jq-{version}`): `install.sh` checks the download against the attestation bundle of the release (`verify-attestation`, cosign), a SLSA provenance that must list the downloaded asset by its name and sha256. |
| `verify.attestation.from` | every version | First version upstream attaches the attestation to; older versions are not checked against one. |
| `verify.none` | none | Why upstream offers nothing to check (an accepted risk, ADR 0014); it excludes every other check. |
| `install.cacheFolder` | tool name | Tool cache folder, matching what the tool's `setup-*` action expects (e.g. `Java_Temurin-Hotspot_jdk`). |
| `install.archFolders` | `{"amd64": "x64", "arm64": "arm64"}` | Arch folder per platform, as the `setup-*` action expects it (e.g. `aarch64` for Java). |
| `install.addToPath` | none | Folder added to `PATH`: the tool is a plain tool (`tools` input); without it, a tool-cache tool (`tool-cache` input). |
| `setup.action` | none | Tool-cache tools only: the `setup-*` action that configures the tool (e.g. `actions/setup-java`), with `setup.versionInput` (its version input, e.g. `java-version`) and `setup.with` (other inputs, e.g. `{"distribution": "temurin"}`). The usage snippet passes it the resolved version. |
| `test.packages` | none | apt packages the tool's `test.sh` needs on top of the Ubuntu image, as runners have them (e.g. `["openjdk-21-jre-headless"]` for maven, a Java runtime); without any, the test stage skips apt. |
| `removed.versions` | none | Versions of the tool, whatever their line, that are never built and leave the next release's index and the Pages files (older releases and the registry keep them), such as a version that fails to build for good (ADR 0012) or one that must not be installed any more. Deleting a line removes nothing, and taking a version off the list does not bring a recorded version back into the index (ADR 0020). |
| `removed.reason` | required with `removed.versions` | Why the versions are removed (JSON has no comments). |

Line options (`publish.lines.<key>`):

| Option | Explanation |
| --- | --- |
| `from` | Publish every version of the line from this one on (inclusive). Required on `"*"`. Without it, nothing new is published. |
| `versions` | Older versions of the line, always published (pins). Must be older than `from`. Not on `"*"`. |
| `revisions` | Rebuild number per version, replacing an already published layer (e.g. `{"26.11.1": 2}`); must be above the highest recorded revision of that version, which the reconciler also raises by itself when a platform is added. |
| `minAge` | Overrides `publish.minAge` for the line. |
| `reason` | Why the line exists (JSON has no comments). |

Each version belongs to exactly one line: lines never overlap (`26` and `26.11` together, or a line at or above `"*".from`, are rejected), and `"*"` covers versions in no other line from its `from` on. A line's state follows from its options: with `from`, it publishes new versions; with only `versions`, only those; with neither, nothing new (stopped, kept for `revisions`). Versions leave a release only through `removed`, never by changing or deleting a line.

```json
{
  "source": {
    "datasource": "node-version",
    "versioning": "semver",
    "extractVersion": "^v(?<version>.+)$"
  },
  "publish": {
    "lines": {
      "24": { "from": "24.22.0", "reason": "camunda/camunda ci.yml: release-notes-action-ci node-version 24" },
      "26": { "from": "26.12.0", "versions": ["26.10.0"], "reason": "camunda/camunda ci.yml: node-version 26; parent/pom.xml pins 26.10.0 (Optimize)" },
      "*": { "from": "27.0.0" }
    }
  },
  "verify": {
    "sha256": true,
    "gpg": true
  }
}
```

`verify` names every check `install.sh` runs, or `none` with the reason: the build fails unless `install.sh` ran exactly the checks `verify` turns on for the version, so a declared check is never skipped and an undeclared one never runs unseen; a `verify-gpg` or `verify-attestation` call without its `verify` option fails. This guards against mistakes, not against a malicious `install.sh`, which is reviewed code. A tool with an attestation from some version on looks like this:

```json
{
  "verify": {
    "sha256": true,
    "attestation": { "from": "1.8.2", "identity": "https://github.com/jqlang/jq/.github/workflows/ci.yml@refs/tags/jq-{version}" }
  }
}
```

Per upstream version, the plan: in `removed.versions` → skip, before anything else; already recorded (and not raised by `revisions` or a new platform) → skip; find its line (the explicit line it belongs to, else `"*"` from its `from` on, else none → skip); in `versions` or `revisions` → publish (no stability or `minAge` check); older than `from` or no `from` → skip; unstable → skip; newer than `minAge` → wait; otherwise publish. The plan reads upstream and the records only, never the registry (ADR 0015). Validation rejects unknown options (`retired` and `ignoredVersions` among them), line keys that are not a major, a minor or `"*"`, empty lines (none of `from`, `versions` or `revisions`), line options naming versions outside their line, `versions` at or above `from`, `"*"` without `from` or with `versions`, `removed.versions` without a `removed.reason`, nested lines and lines at or above `"*".from`.

The records, `published/<tool>.json`, are the publication record written by the reconciler (ADR 0015): one JSON array per tool with, for each published version, its tag, revision, line, layout (`cacheFolder`, `archFolders`, `addToPath`, folder version), the sha256 of its upstream artifact and, per platform, the manifest digest and the layer's digest, size and media type. A version has a record only after its push succeeded, and the index annotations and release notes carry each version's line from it. Records start empty and are never edited by hand.

A tool that has `removed` looks like this:

```json
{
  "removed": { "versions": ["26.10.0"], "reason": "26.10.0 ships a broken npm" }
}
```

- Build stages (`build/tool.Dockerfile`): `builder` image (build platform, never published) → `install` stage: `install-tool` runs `install.sh` with `VERSION`, `TARGETARCH`, `ARCH` (tool cache arch folder), `DEST`, `UPSTREAM` and the checks of `verify` (`VERIFY`, `ATTESTATION_IDENTITY`, and `GPG_KEYS`, the tool's `keys/` folder, with gpg), fails unless `install.sh` ran exactly those checks, then marks `DEST` complete → `upstream` stage holding `/upstream`, the sha256 of the upstream artifact, written by `install.sh` to the file `UPSTREAM` names (nothing when upstream publishes no checksum) → `FROM scratch` tool image holding `/opt/hostedtoolcache/<cacheFolder>/<folder version>/<arch>`, its image index annotated with the build commit (`org.opencontainers.image.revision`).
- Upstream verification (ADR 0014): `install.sh` checks the download with the checks `verify` declares: upstream's checksum (`verify-sha256 <file> <sha256>`), its signature with the keys pinned in the repository (`verify-gpg <signature> <file>`), its Sigstore attestation signed by the declared workflow and listing the asset by name (`verify-attestation <file> <bundle url> <asset name>`, which checks nothing before `verify.attestation.from`); a failed check fails the build as a tool failure. The sha256 it writes to `UPSTREAM` is kept in the record, and a rebuild of the same version must match it.
- Test stage (`build/test.Dockerfile`): each Ubuntu release our runners use (`UBUNTU_RELEASES`) on the target platform with the tool's `test.packages` (apt skipped when it has none), layer copied in, `test.sh` run with `VERSION` and `TOOL_DIR`; never published.
- Version differences: `if version ≥ X` in the default `install.sh` and `test.sh`.
- Versions with build metadata: `+` is written as `-` in folder names and tags (`java-21.0.12-101.0.LTS-r1`).
