// Copies the tool images new to a release from the source registry to a mirror, same digests (ADR 0007). Mirrors have no tag
// immutability (D15): the copy reads the source by digest once its tag is checked against the record, and replaces a mirror tag
// pointing to other content.
import { duration, size } from './log.mjs';
import { toolImageErrors } from './publish-index.mjs';

// Copies the tool image of a version item (tool image index, platform manifests, config and layers) to the mirror: true once
// copied, false when the mirror's tag already holds the source's digest. The tag goes last, so an interrupted copy leaves the tag
// as it was and is redone. log: called with each line of the copy (one per layer, then a total), so a long copy shows its progress.
export async function copyToolImage(source, mirror, tool, item, { log = () => {} } = {}) {
  const digest = await source.digest(item.tag);
  const mirrored = (await mirror.exists(item.tag)) ? await mirror.digest(item.tag) : null;
  if (mirrored === digest) {
    log(`${mirror.repository}:${item.tag} already holds ${digest}, nothing to copy`);
    return false;
  }
  const index = await source.manifestAt(digest);
  const errors = toolImageErrors(tool, item, JSON.parse(index.bytes));
  if (errors.length) throw new Error(errors.join('\n'));
  const copied = { count: 0, bytes: 0 };
  let present = 0;
  for (const descriptor of JSON.parse(index.bytes).manifests) {
    const manifest = await source.manifestAt(descriptor.digest);
    const { config, layers } = JSON.parse(manifest.bytes);
    for (const { digest: blob } of [config, ...layers]) {
      const name = `blob ${blob.slice(0, 'sha256:'.length + 8)}…`;
      if (await mirror.hasBlob(blob)) {
        present++;
        log(`${name} present, skipped`);
        continue;
      }
      const start = Date.now();
      const bytes = await source.blob(blob);
      await mirror.uploadBlob(bytes);
      const took = Date.now() - start;
      copied.count++;
      copied.bytes += bytes.length;
      log(`${name} ${size(bytes.length)} copied in ${duration(took)} (${size((bytes.length * 1000) / Math.max(took, 1))}/s)`);
    }
    await mirror.putManifestBytes(manifest.bytes, manifest.mediaType, descriptor.digest);
  }
  await mirror.putManifestBytes(index.bytes, index.mediaType, item.tag);
  log(`${item.tag}: ${copied.count} blobs copied (${size(copied.bytes)}), ${present} present`);
  if (mirrored) log(`replaced ${mirror.repository}:${item.tag} (${mirrored} → ${digest})`);
  return true;
}
