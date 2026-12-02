// Records (published/<tool>.json, PLAN.md D2): what was published, per version, as contract version items (contract.mjs). A
// record item is written only once its tool image is pushed, from the tool definition (layout), the plan (version, line,
// revision, tag) and the OCI layout the build pushed; never from the registry.
import { versionItemErrors } from './contract.mjs';
import { archFolder, PLATFORMS } from './tool-definition.mjs';
import { compareVersions, folderVersion } from './versions.mjs';

// Whether a record item was built with the tool's install block (its tool cache path): a new revision can reuse its platforms
// only then, since their layers hold that path.
export const sameLayout = (tool, item) =>
  item.cacheFolder === tool.install.cacheFolder && item.addToPath === tool.install.addToPath && Object.entries(item.platforms).every(([p, layer]) => layer.archFolder === archFolder(tool, p));

// The record item of a pushed tool image. target: { version, line, revision, tag } (lib/build.mjs buildTarget). built: the
// platforms of its OCI layout ({ 'linux/amd64': { manifest, digest, size, mediaType } }, oci-layout.mjs layoutPlatforms).
// upstream: the sha256 of the upstream artifact per built platform, null without one. reused: the platforms of the record item
// it replaces that its image index lists as they are (their record entries). Throws when the item breaks the contract.
export function recordItem(tool, { version, line, revision, tag }, { built, upstream = {}, reused = {}, publishedAt }) {
  const platforms = {};
  for (const p of PLATFORMS) {
    if (built[p]) {
      const { manifest, digest, size, mediaType } = built[p];
      platforms[p] = { archFolder: archFolder(tool, p), manifest, digest, size, mediaType, upstream: upstream[p] ?? null };
    } else if (reused[p]) platforms[p] = reused[p];
  }
  const { cacheFolder, addToPath } = tool.install;
  const item = { version, line, folderVersion: folderVersion(version), revision, tag, cacheFolder, addToPath, platforms, publishedAt };
  const errors = versionItemErrors(tool.name, item, { record: true });
  if (errors.length) throw new Error(errors.join('\n'));
  return item;
}

// Adds pushed record items to a tool's record items: a version not recorded yet, or a higher revision, which replaces the
// version's item (D6). One at the recorded revision or below is left out: a recorded tag is never pushed again. Returns the
// record items, sorted, and the pushed items it recorded.
export function mergeRecord(items, pushed) {
  const versions = new Map(items.map((item) => [item.version, item]));
  const recorded = [];
  for (const item of [...pushed].sort((a, b) => compareVersions(a.version, b.version) || a.revision - b.revision)) {
    if ((versions.get(item.version)?.revision ?? 0) >= item.revision) continue;
    versions.set(item.version, item);
    recorded.push(item);
  }
  return { items: [...versions.values()].sort((a, b) => compareVersions(a.version, b.version)), recorded };
}
