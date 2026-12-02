// Pushes a tool image from the OCI layout Bake writes (build/out/<tag>), so the pushed bytes are the tested ones, and reads
// what its record item holds from that layout.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MEDIA_TYPES, manifestBytes, sha256 } from './oci.mjs';

// The annotation holding the build commit (build/docker-bake.hcl), on the image index.
const BUILD_COMMIT = 'org.opencontainers.image.revision';

const platformOf = ({ platform }) => `${platform.os}/${platform.architecture}`;

// The image index of a layout as it is pushed, its bytes, and a reader of its blobs. The layout's index.json holds one image
// index, with one manifest per platform; or, built for one platform, its image manifest, annotated with the build commit (Bake
// rejects index annotations on one platform), which gets an image index here. Manifests are kept as they are stored:
// re-serializing them would change their digests.
async function readLayout(dir) {
  const blob = (digest) => readFile(join(dir, 'blobs', ...digest.split(':')));
  const { manifests } = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'));
  if (manifests?.length !== 1) throw new Error(`${dir}: expected one image index or image manifest in index.json, got ${manifests?.length}`);
  let indexBytes;
  if (manifests[0].mediaType === MEDIA_TYPES.index) indexBytes = await blob(manifests[0].digest);
  else {
    const { mediaType, digest, size, platform } = manifests[0];
    const commit = JSON.parse(await blob(digest)).annotations?.[BUILD_COMMIT];
    indexBytes = manifestBytes({
      schemaVersion: 2,
      mediaType: MEDIA_TYPES.index,
      manifests: [{ mediaType, digest, size, platform }],
      ...(commit && { annotations: { [BUILD_COMMIT]: commit } }),
    });
  }
  return { blob, index: JSON.parse(indexBytes), indexBytes };
}

// The platforms of a layout's tool image, each with its manifest digest and its single layer ({ 'linux/amd64': { manifest,
// digest, size, mediaType } }): what its record item holds per platform.
export async function layoutPlatforms(dir) {
  const { blob, index } = await readLayout(dir);
  const platforms = {};
  for (const descriptor of index.manifests) {
    if (descriptor.platform?.os !== 'linux' || descriptor.platform.architecture === 'unknown') continue;
    const { layers } = JSON.parse(await blob(descriptor.digest));
    if (layers?.length !== 1) throw new Error(`${dir}: expected one layer for ${platformOf(descriptor)}, got ${layers?.length}`);
    const [{ digest, size, mediaType }] = layers;
    platforms[platformOf(descriptor)] = { manifest: descriptor.digest, digest, size, mediaType };
  }
  return platforms;
}

// The image index descriptors of the platforms of a record item a new revision reuses (ADR 0011), read by their recorded
// manifest digests: the bytes are checked against the digest, so the registry cannot swap them.
export async function reusedManifests(registry, item, platforms) {
  return Promise.all(
    platforms.map(async (p) => {
      const digest = item.platforms[p]?.manifest;
      if (!digest) throw new Error(`${item.tag}: no ${p} manifest recorded to reuse`);
      const { bytes, mediaType } = await registry.manifestBytes(digest);
      if (sha256(bytes) !== digest) throw new Error(`${registry.repository}@${digest}: manifest does not match its digest`);
      const [os, architecture] = p.split('/');
      return { mediaType: mediaType ?? JSON.parse(bytes).mediaType, digest, size: bytes.length, platform: { os, architecture } };
    }),
  );
}

// Pushes the layout's tool image under tag, overwriting it if it exists: whether it may is the caller's to check (the record).
// reuse: descriptors of platform manifests the registry holds (reusedManifests), which the image index also lists, as they are:
// their layers keep their digests, and only the layout's platforms are built and pushed. Returns the digest of the image index.
export async function pushOciLayout(registry, dir, tag, { reuse = [] } = {}) {
  const { blob, index, indexBytes: built } = await readLayout(dir);
  for (const descriptor of index.manifests) {
    const bytes = await blob(descriptor.digest);
    const manifest = JSON.parse(bytes);
    for (const { digest } of [manifest.config, ...manifest.layers]) await registry.ensureBlob(await blob(digest));
    await registry.putManifestBytes(bytes, descriptor.mediaType, descriptor.digest);
  }
  let indexBytes = built;
  if (reuse.length) {
    const platforms = new Set(index.manifests.map(platformOf));
    const reused = reuse.filter((d) => !platforms.has(platformOf(d)));
    indexBytes = manifestBytes({ ...index, manifests: [...reused, ...index.manifests].sort((a, b) => platformOf(a).localeCompare(platformOf(b))) });
  }
  return registry.putManifestBytes(indexBytes, index.mediaType, tag);
}
