// Record item of one published tool version, for tests: a contract version item (contract.mjs) plus publishedAt, with made-up
// digests derived from its tag and platform.
import { sha256 } from '../lib/oci.mjs';
import { archFolder, PLATFORMS } from '../lib/tool-definition.mjs';
import { folderVersion, tagFor } from '../lib/versions.mjs';

const digest = (text) => sha256(Buffer.from(text));

export const recordItem = (tool, version, revision, line, { platforms = PLATFORMS, publishedAt = '2026-10-01T00:00:00.000Z' } = {}) => {
  const tag = tagFor(tool.name, version, revision);
  const layer = (p) => ({
    archFolder: archFolder(tool, p),
    manifest: digest(`${tag} ${p} manifest`),
    digest: digest(`${tag} ${p} layer`),
    size: 100,
    mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
    upstream: digest(`${tool.name} ${version} ${p} upstream`),
  });
  const { cacheFolder, addToPath } = tool.install;
  return { version, line, folderVersion: folderVersion(version), revision, tag, cacheFolder, addToPath, platforms: Object.fromEntries(platforms.map((p) => [p, layer(p)])), publishedAt };
};
