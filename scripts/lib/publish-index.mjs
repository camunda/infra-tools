// A release in the registries: its new tool images checked against their records, its index and its signature artifact pushed, and
// latest moved. Each function checks its end state first and does nothing once it is reached (D8). The registries are read by
// digest wherever a tag could have moved (D15).
import { ENVELOPE_ARTIFACT_TYPE, ENVELOPE_MEDIA_TYPE, indexOf, signatureTag } from './contract.mjs';
import { indexEntries } from './oci-index.mjs';
import { EMPTY_CONFIG, manifestBytes, MEDIA_TYPES, sha256 } from './oci.mjs';

const platformOf = ({ platform }) => `${platform?.os}/${platform?.architecture}`;

// The errors of the image index of a tool image against its version item: each recorded platform's manifest digest (D2).
export function toolImageErrors(tool, item, index) {
  return Object.entries(item.platforms).flatMap(([platform, { manifest }]) => {
    const found = (index.manifests ?? []).find((d) => platformOf(d) === platform);
    if (!found) return [`${tool} ${item.version}: ${item.tag} has no ${platform} manifest`];
    return found.digest === manifest ? [] : [`${tool} ${item.version}: ${item.tag} ${platform} manifest is ${found.digest}, recorded: ${manifest}`];
  });
}

// Checks the tool images of entries ({ tool, item }: version items new to the release) on registry: each platform manifest is the
// recorded one, its single layer the recorded digest, size and media type, and its blobs present (HEAD). Throws every error at once.
export async function verifyEntries(registry, entries) {
  const errors = [];
  for (const { tool, item } of entries) {
    const at = `${tool} ${item.version}`;
    if (!(await registry.exists(item.tag))) {
      errors.push(`${at}: ${registry.repository}:${item.tag} not found`);
      continue;
    }
    const tagErrors = toolImageErrors(tool, item, await registry.manifest(item.tag));
    errors.push(...tagErrors);
    if (tagErrors.length) continue;
    for (const [platform, layer] of Object.entries(item.platforms)) {
      const { layers = [], config } = JSON.parse((await registry.manifestAt(layer.manifest)).bytes);
      const [found] = layers;
      if (layers.length !== 1 || found.digest !== layer.digest || found.size !== layer.size || found.mediaType !== layer.mediaType) {
        errors.push(`${at} ${platform}: layer ${JSON.stringify(layers.map((l) => [l.digest, l.size, l.mediaType]))}, recorded: ${JSON.stringify([[layer.digest, layer.size, layer.mediaType]])}`);
        continue;
      }
      for (const digest of [config.digest, layer.digest]) if (!(await registry.hasBlob(digest))) errors.push(`${at} ${platform}: blob ${digest} missing on ${registry.repository}`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}

// Pushes the index of tools.json as <release>-tools: its per-platform manifests reference the tool image layers already pushed,
// so no layer is uploaded twice. With source, the registry the tool images come from, a layer the registry lacks is copied from it
// first, so a mirror's index never references a missing blob. Returns its digest and whether it was pushed: a tag holding it
// already is kept, a tag pointing elsewhere replaced.
export async function pushIndex(registry, tools, { source, log = () => {} } = {}) {
  const { index, manifests, digest } = indexOf(tools);
  const tag = `${tools.release}-tools`;
  const before = (await registry.exists(tag)) ? await registry.digest(tag) : null;
  if (before === digest) return { digest, pushed: false };
  if (source) {
    for (const layer of new Set(Object.values(manifests).flatMap((m) => m.layers.map((l) => l.digest)))) {
      if (await registry.hasBlob(layer)) continue;
      await registry.uploadBlob(await source.blob(layer));
      log(`${registry.repository}: layer ${layer} copied from ${source.repository}`);
    }
  }
  await registry.ensureBlob(Buffer.from('{}'));
  for (const manifest of Object.values(manifests)) await registry.putManifest(manifest);
  await registry.putManifest(index, tag);
  if (before) log(`replaced ${registry.repository}:${tag} (${before} → ${digest})`);
  return { digest, pushed: true };
}

// The signature artifact of an index (D13), pushed as signatureTag(index digest) next to it: an OCI manifest with an empty config
// and one layer, the envelope's bytes (contract.mjs envelopeBytes).
export const signatureManifest = (envelope) => ({
  schemaVersion: 2,
  mediaType: MEDIA_TYPES.manifest,
  artifactType: ENVELOPE_ARTIFACT_TYPE,
  config: EMPTY_CONFIG,
  layers: [{ mediaType: ENVELOPE_MEDIA_TYPE, digest: sha256(envelope), size: envelope.length }],
});

// The envelope bytes of the signature artifact of index digest on registry, null when it has none.
export async function readSignature(registry, digest) {
  const tag = signatureTag(digest);
  if (!(await registry.exists(tag))) return null;
  const { layers = [] } = await registry.manifest(tag);
  if (layers.length !== 1 || layers[0].mediaType !== ENVELOPE_MEDIA_TYPE) throw new Error(`${registry.repository}:${tag} is not a signature artifact`);
  return registry.blob(layers[0].digest);
}

// Pushes envelope (bytes) as the signature artifact of index digest. Returns whether it was pushed: a tag holding it already is
// kept, a tag pointing elsewhere replaced.
export async function pushSignature(registry, digest, envelope) {
  const manifest = signatureManifest(envelope);
  const tag = signatureTag(digest);
  if ((await registry.exists(tag)) && (await registry.digest(tag)) === sha256(manifestBytes(manifest))) return false;
  await registry.ensureBlob(Buffer.from('{}'));
  await registry.ensureBlob(envelope);
  await registry.putManifest(manifest, tag);
  return true;
}

// Points tag to the manifest at digest, read by digest from the same registry. Returns whether it moved.
export async function moveTag(registry, tag, digest) {
  if ((await registry.exists(tag)) && (await registry.digest(tag)) === digest) return false;
  const { bytes, mediaType } = await registry.manifestAt(digest);
  await registry.putManifestBytes(bytes, mediaType, tag);
  return true;
}

// The entries of the index at tag, [] when the tag is missing.
export async function readIndex(registry, tag) {
  if (!(await registry.exists(tag))) return [];
  const index = await registry.manifest(tag);
  const manifests = {};
  for (const { digest } of index.manifests) manifests[digest] = await registry.manifest(digest);
  return indexEntries(index, manifests);
}
