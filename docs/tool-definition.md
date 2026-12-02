# Tool definition and build

`tool.json` has three blocks: `source` (Renovate lookup options, passed as-is), `publish` (which versions are published) and `install` (tool cache layout), plus `setup` on tool-cache tools (their `setup-*` action, for the usage snippet of their tool releases) and `test` (the apt packages its test needs); unknown blocks and options are rejected. Blocks with only defaults can be left out.

| Option | Default | Explanation |
| --- | --- | --- |
| `source.datasource` | required | Renovate source listing the tool's versions (e.g. `node-version`, `github-releases`, `java-version`). |
| `source.packageName` | tool name | Package to look up in that source; `{arch}` makes one lookup per platform. |
| `source.versioning` | the source's default | Version scheme Renovate reads versions with and that tells stable versions (e.g. `semver`, `maven`); versions are ordered by every number, build metadata included, and `from` follows that order. |
| `source.extractVersion` | none | Regex turning an upstream tag into a version (e.g. `v26.11.1` → `26.11.1`). |
| `publish.lines` | required | Version lines to publish, keyed by a major (`"21"`), a minor (`"1.25"`) or `"*"` (versions in no other line). |
| `publish.minAge` | `1 day` | Wait after an upstream release before building it; a line can override it. |
| `install.cacheFolder` | tool name | Tool cache folder, matching what the tool's `setup-*` action expects (e.g. `Java_Temurin-Hotspot_jdk`). |
| `install.archFolders` | `{"amd64": "x64", "arm64": "arm64"}` | Arch folder per platform, as the `setup-*` action expects it (e.g. `aarch64` for Java). |
| `install.addToPath` | none | Folder added to `PATH`: the tool is a plain tool (`tools` input); without it, a tool-cache tool (`tool-cache` input). |
| `setup.action` | none | Tool-cache tools only: the `setup-*` action that configures the tool (e.g. `actions/setup-java`), with `setup.versionInput` (its version input, e.g. `java-version`) and `setup.with` (other inputs, e.g. `{"distribution": "temurin"}`). The usage snippet passes it the resolved version. |
| `test.packages` | none | apt packages the tool's `test.sh` needs on top of the Ubuntu image, as runners have them (e.g. `["openjdk-21-jre-headless"]` for maven, a Java runtime); without any, the test stage skips apt. |

Line options (`publish.lines.<key>`):

| Option | Explanation |
| --- | --- |
| `from` | Publish every version of the line from this one on (inclusive). Required on `"*"`. Without it, nothing new is published. |
| `versions` | Older versions of the line, always published (pins). Must be older than `from`. Not on `"*"`. |
| `ignoredVersions` | Versions of the line never published, such as a version that fails to build for good (ADR 0012); the line's `reason` says why, and is required with them. |
| `revisions` | Rebuild number per version, replacing an already published layer (e.g. `{"26.11.1": 2}`); must be above the highest published revision of that version, which the reconciler also raises by itself when a platform is added. |
| `retired` | Versions of the line dropped from the next release index (older releases keep them), or `"all"` for every published version of the line (then only `reason` is allowed). |
| `minAge` | Overrides `publish.minAge` for the line. |
| `reason` | Why the line exists (JSON has no comments). |

Each version belongs to exactly one line: lines never overlap (`26` and `26.11` together, or a line at or above `"*".from`, are rejected), and `"*"` covers versions in no other line from its `from` on. A line's state follows from its options: with `from`, it publishes new versions; with only `versions`, only those; with neither, nothing new (stopped, kept for `retired` or `revisions`); with `"retired": "all"`, its versions leave the next release.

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
  }
}
```

Lines, per upstream version: find its line (the explicit line it belongs to, else `"*"` from its `from` on, else none → skip); `"retired": "all"`, `ignoredVersions` or `retired` → skip; in `versions` or `revisions` → publish (no stability or `minAge` check); older than `from` or no `from` → skip; unstable → skip; newer than `minAge` → wait; otherwise publish. Validation rejects unknown options, line keys that are not a major, a minor or `"*"`, empty lines (none of `from`, `versions`, `revisions` or `retired`), line options naming versions outside their line, `versions` at or above `from`, `"*"` without `from` or with `versions` or `"retired": "all"`, other options next to `"retired": "all"`, nested lines and lines at or above `"*".from`. The catalog, index annotations and release notes record each version's line.

- Build stages (`build/tool.Dockerfile`): `builder` image (build platform, never published) → `install` stage: `install-tool` runs `install.sh` with `VERSION`, `TARGETARCH`, `ARCH` (tool cache arch folder) and `DEST`, then marks `DEST` complete → `FROM scratch` tool image holding `/opt/hostedtoolcache/<cacheFolder>/<folder version>/<arch>`, its image index annotated with the build commit (`org.opencontainers.image.revision`).
- Test stage (`build/test.Dockerfile`): each Ubuntu release our runners use (`UBUNTU_RELEASES`) on the target platform with the tool's `test.packages` (apt skipped when it has none), layer copied in, `test.sh` run with `VERSION` and `TOOL_DIR`; never published.
- Version differences: `if version ≥ X` in the default `install.sh` and `test.sh`.
- Versions with build metadata: `+` is written as `-` in folder names and tags (`java-21.0.12-101.0.LTS-r1`).
