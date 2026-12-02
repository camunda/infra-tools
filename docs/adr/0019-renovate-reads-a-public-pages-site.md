# Renovate reads a public GitHub Pages site of the private repository

Consumers' Renovate reads one file per tool from `https://camunda.github.io/infra-tools/<tool>.json`, in the shape of its custom datasources: `{"releases":[{"version":"…","releaseTimestamp":"…"}]}`. The release deploys the files as its last step (ADR 0018), from the same `tools.json` it signed, so they list the versions of the latest index. `camunda/infra-tools` becomes private (ADR 0021), which leaves no way for consumers' Renovate to read its files, and the site of a private repository can still be made public: it holds only tool names, versions and release timestamps. A preset, `renovate-infra-tools.json5` in `camunda/infra-global-github-actions`, holds what consumers need: the regex manager for the `name@x.y.z` lines inside the `uses: …/infra-tools@` step, the `customDatasources` entry and the versioning of each tool. Selectors with a version prefix (`node@26`) follow `latest` and need no bump. This replaces the Renovate half of ADR 0004.

Public Pages for a private repository was validated on `camunda/infra-github-demo` on 2026-12-02: `public: true` was accepted, the file was served anonymously at `https://camunda.github.io/infra-github-demo/`, and the setting was restored. The site address of the private repository changed on the way back, so the public address of this repository is checked after the setting is toggled.

## Considered Options

- **Release assets**: cannot be read anonymously once the repository is private, and could not be read while it was internal either (ADR 0004).
- **The GitHub contents API on the records** (ADR 0004's way): needs a token that reads a private repository in the Renovate configuration of every consumer.
- **A separate public data repository**: one more repository, with its own App, pushes and rules, to hold what the release already produces. A site deployed by the release adds no credential.
- **The registry**: Renovate cannot do the token exchange that registries ask for (ADR 0004).

## Consequences

- The Pages site is the one public surface of a private repository. It carries tool names, versions and timestamps only.
- The site is not signed, so a compromised deployment could list versions the index does not hold. The worst result is a bump pull request whose job fails against the signed index.
- A file removed from the site is still served for about 10 minutes, because the CDN caches it with `max-age=600` (observed on `camunda/infra-github-demo`). It only affects Renovate data.
- A failed deployment is a release run failure (runbook `release/pages.md`): consumers' Renovate sees the previous files until a rerun.
