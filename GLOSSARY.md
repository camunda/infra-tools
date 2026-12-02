# infra-tools

Publishes the tools CI jobs need as OCI artifacts in registries next to the runners, and installs them in jobs with one action step, on GitHub-hosted and self-hosted runners alike.

## Language

### Tools

**Tool**:
A program a CI job needs, published by infra-tools and named by a short identifier (`java`, `node`, `jq`).
_Avoid_: package (reserved for apt), dependency, binary

**Plain tool**:
A tool that is ready to use after the action, with nothing else to run.
_Avoid_: setup tool, binary tool

**Tool-cache tool**:
A tool with an official `setup-*` action: infra-tools only places it in the tool cache, and the `setup-*` action still configures it.
_Avoid_: cached tool, setup tool

**Tool cache**:
The runner folder where `setup-*` actions look for a tool version before downloading it.
_Avoid_: hostedtoolcache, Actions cache

**Tool definition**:
The description of one tool: where its versions come from, which ones are published, how it is installed and how it is tested.
_Avoid_: tool config, recipe

**Tool onboarding**:
The reviewed addition of a tool: its tool definition, plus the checks specific to that tool, such as how its `setup-*` action uses the tool cache.
_Avoid_: tool request, tool migration

**Version line**:
A group of a tool's versions sharing a major or a minor (or every version in no other line) that is published under one rule.
_Avoid_: line image, series, track, range

**Revision**:
The rebuild number of one tool version; a new revision replaces the published tool image of that version, because the build changed or a platform was added.

**Removed version**:
A tool version its tool definition lists as removed: it is never built and leaves the next release's index; older releases keep it.
_Avoid_: retired version, ignored version

### Publication

**Upstream**:
The third party that publishes a tool's versions (Adoptium, `dl.google.com`, Maven Central, …).
_Avoid_: source registry, origin

**Tool image**:
A single-layer image holding exactly one tool version at one revision, for the platforms available when it was built; it is stored, never run.
_Avoid_: line image, toolset image, bundle image, runner image

**Reconciler**:
The scheduled process that publishes every upstream version within a tool's version lines that is not published yet.
_Avoid_: publisher, Renovate bot

**Tool failure**:
A tool version that fails to build or test; the reconciler retries it on every run until it builds or is removed.
_Avoid_: build failure, broken version

**Run failure**:
A step of a reconciler or release run that fails for a reason other than a tool failure, such as a registry push or a release publication.
_Avoid_: pipeline failure, job failure

**Failure issue**:
The GitHub issue tracking one failure, with what happened and how to fix it; it follows the failure's state, closing once the failure is gone and reopening while it lasts.
_Avoid_: fix PR, alert, incident

**Failure alert**:
The Slack line in `#infra-alerts` that calls a person to a failure issue: as soon as the issue opens or reopens, except for a reconciler run failure, only once its step has kept failing for a day.
_Avoid_: notification, page, ping

**Record**:
The in-repository account of every published tool version of one tool, written by the reconciler once the push succeeded; a version without a record is not published.
_Avoid_: catalog, published list, inventory

**Record commit**:
The reconciler's commit adding newly published tool versions to the records.
_Avoid_: catalog commit, publish commit

**Tool release**:
A GitHub release documenting one published tool image.

**Release**:
A versioned release `X.Y.Z` of the index of tools, with its signature; a draft, without its tag, until it is published.
_Avoid_: toolset release, toolset version

**Index**:
The signed list, per platform, of every tool version available in a release with its layer digest; `latest` is the index of the newest release.
_Avoid_: manifest, toolset

**Statement**:
The text a release signs: the digest of its index, the hash of its list of tools, its release number and the time it was issued.
_Avoid_: attestation, certificate

**Envelope**:
A statement together with its signatures, one per active key, published next to the index.
_Avoid_: signature file, bundle

**Keyring**:
The public keys the action accepts signatures from, shipped inside the action.
_Avoid_: trust store, key list

**Minimum release**:
The lowest release number the action accepts, shipped inside the action, so that an older signed index cannot be replayed.
_Avoid_: floor, minimum version

**Sign job**:
The only job of a release that can sign: it rebuilds the index on its own and signs the statement only if it matches the index that was pushed.
_Avoid_: signer, signing step

### Distribution

**Registry**:
An OCI registry storing tool images, the index and the apt repository.

**Source registry**:
The registry every tool image is first published to, and the one GitHub-hosted runners read from.
_Avoid_: upstream, origin, primary

**Mirror**:
A registry next to a runner set that serves the same content, with the same digests, as the source registry.
_Avoid_: cache, proxy, replica

**Runner set**:
A group of self-hosted runners sharing one configuration and one cloud location.
_Avoid_: runner group, node pool

**apt repository**:
The curated set of Ubuntu packages, with their required dependencies, published as one OCI artifact next to the tools.
_Avoid_: PPA, apt mirror, apt cache

### Consumption

**Selector**:
A tool name with an optional version prefix (`java@21`), resolved to the highest matching version in the index the action reads.
_Avoid_: version constraint, version spec

**Present**:
A tool is present when the tool cache holds a complete version matching its selector, whatever installed it.
_Avoid_: installed, pre-installed, cached

**Install figures**:
What one action run reports per selected tool: whether it was present, installed or failed, its version, and for an installed tool its size, duration and the registry it came from, together with the digest of the index it read.
_Avoid_: metrics, telemetry, stats
