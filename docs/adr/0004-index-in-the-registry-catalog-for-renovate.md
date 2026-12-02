# Index in the registry, catalog for Renovate

_Superseded by ADR 0015 (the catalog) and ADR 0019 (Renovate). The index as a registry artifact stands, and is read as ADR 0016 describes._

Each release's index is an OCI artifact (`X.Y.Z-tools`) that references the existing tool image layers. The action therefore needs only a registry, and mirrors serve the index the same way they serve the tools. Renovate cannot perform the registry token exchange, so consumers' Renovate reads the catalog (`published/<tool>.json`) at the release tag through the GitHub contents API instead. The `tools.json` release asset exists only for people and scripts.

## Considered Options

- **`tools.json` release asset as the action's index**: the action would need the GitHub API, and mirrors could not serve it.
- **Release assets for Renovate**: cannot be read while the repository is internal.

## Amendment: the record, the signed index and Pages replace the catalog and the contents API

The catalog is now the record of each tool (`published/<tool>.json`), committed after a push succeeded and never derived from the registry (ADR 0015). Consumers' Renovate reads a public GitHub Pages site deployed by the release, not the contents API, because the repository is private (ADR 0019). The index is still an OCI artifact in the registry, but the action reads `latest` by default, by digest after one lookup, and verifies its signature (ADR 0016, ADR 0017). The `tools.json` release asset is no longer only for people and scripts: the next release is built on it (ADR 0018).
