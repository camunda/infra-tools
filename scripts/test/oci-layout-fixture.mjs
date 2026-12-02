// An OCI layout as Bake's oci exporter writes it, for tests: index.json → image index → one manifest per platform; or, for one
// platform, index.json → its image manifest, annotated with the build commit (Bake rejects index annotations on one platform).
// Manifests are pretty-printed, so a push that re-serializes them would change their digests.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../lib/oci.mjs';

const pretty = (json) => Buffer.from(JSON.stringify(json, null, 2));

// Writes the layout of one tool version (tool: its name and version, e.g. 'maven 3.9.16') to dir; content changes its layers,
// as a rebuild does. Returns the digest of its image index (index, for several platforms) and, per architecture, its layer digest
// and size and its manifest descriptor ({ digest, size }).
export async function writeLayout(dir, { tool = 'maven 3.9.16', platforms = ['amd64', 'arm64'], content = '', commit = 'abc123' } = {}) {
  const blob = async (bytes) => {
    await writeFile(join(dir, 'blobs/sha256', sha256(bytes).slice(7)), bytes);
    return { digest: sha256(bytes), size: bytes.length };
  };
  await mkdir(join(dir, 'blobs/sha256'), { recursive: true });
  const written = {};
  for (const architecture of platforms) {
    const config = await blob(Buffer.from(`{"architecture":"${architecture}","os":"linux"}`));
    const layer = await blob(Buffer.from(`${tool} ${architecture} layer${content && ` ${content}`}`));
    const manifest = {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      config: { mediaType: 'application/vnd.oci.image.config.v1+json', ...config },
      layers: [{ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', ...layer }],
      ...(platforms.length === 1 && { annotations: { 'org.opencontainers.image.revision': commit } }),
    };
    written[architecture] = { layer: layer.digest, size: layer.size, manifest: await blob(pretty(manifest)) };
  }
  const descriptors = platforms.map((architecture) => ({ mediaType: 'application/vnd.oci.image.manifest.v1+json', ...written[architecture].manifest, platform: { architecture, os: 'linux' } }));
  if (platforms.length === 1) {
    const [descriptor] = descriptors;
    await writeFile(join(dir, 'index.json'), JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [{ ...descriptor, annotations: { 'org.opencontainers.image.ref.name': 'latest' } }] }));
    // The image index the push makes of it, with the build commit.
    const index = { schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [descriptor], annotations: { 'org.opencontainers.image.revision': commit } };
    return { index: sha256(Buffer.from(JSON.stringify(index))), platforms: written };
  }
  const index = await blob(pretty({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: descriptors, annotations: { 'org.opencontainers.image.revision': commit } }));
  await writeFile(join(dir, 'index.json'), JSON.stringify({ schemaVersion: 2, manifests: [{ mediaType: 'application/vnd.oci.image.index.v1+json', ...index }] }));
  return { index: index.digest, platforms: written };
}
