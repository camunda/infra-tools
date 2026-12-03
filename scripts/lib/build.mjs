// Build of one tool version: the tool image tag and the arguments build/docker-bake.hcl reads, then the push of its tested OCI
// layout and the record item it gets.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { layoutPlatforms, pushOciLayout, reusedManifests } from './oci-layout.mjs';
import { recordItem, sameLayout } from './record.mjs';
import { checksOf, lineFor, PLATFORMS, revisionOf } from './tool-definition.mjs';
import { compareVersions, folderVersion, tagFor } from './versions.mjs';

// Throws when the tool definition does not publish the version: removed, in no line, or neither pinned (versions, revisions)
// nor at or above its line's from. Upstream stability and minAge are the plan's to check.
// recorded: the version's record item, for dry runs only: a recorded version the tool definition no longer publishes (fixed
// pin replaced, line stopped or removed, from raised) is still built, with its recorded line and revision, unless the tool
// removes it. revision: the plan's, which can be above the tool definition's once a platform was added.
export function buildTarget(tool, version, { recorded, revision: planned } = {}) {
  const where = `tools/${tool.name}/tool.json`;
  const line = lineFor(tool, version);
  let key = line?.key;
  let revision = planned ?? revisionOf(tool, version);
  const unpublished = unpublishedReason(tool, version, line);
  if (unpublished) {
    if (!recorded || tool.removed.versions.includes(version)) throw new Error(`${where}: ${tool.name} ${version} ${unpublished}`);
    ({ line: key, revision } = recorded);
  }
  const { cacheFolder, archFolders } = tool.install;
  const checks = checksOf(tool, version);
  return {
    tool: tool.name,
    version,
    line: key,
    revision,
    tag: tagFor(tool.name, version, revision),
    args: {
      TOOL: tool.name,
      VERSION: version,
      FOLDER_VERSION: folderVersion(version),
      CACHE_FOLDER: cacheFolder,
      ARCH_FOLDERS: Object.entries(archFolders).map(([arch, folder]) => `${arch}=${folder}`).join(' '),
      TEST_PACKAGES: tool.test.packages.join(' '),
      VERIFY: checks.join(' '),
      ATTESTATION_IDENTITY: checks.includes('attestation') ? tool.verify.attestation.identity.replaceAll('{version}', version) : '',
      ATTESTATION_FROM: tool.verify.attestation?.from ?? '',
    },
  };
}

// Why the tool definition does not publish a version, or undefined when it does.
function unpublishedReason(tool, version, line) {
  if (tool.removed.versions.includes(version)) return `is removed: ${tool.removed.reason}`;
  if (!line) return 'is in no version line';
  const pinned = line.versions?.includes(version) || line.revisions?.[version];
  if (!pinned && !(line.from && compareVersions(version, line.from) >= 0)) return `is not published by line ${line.key}`;
  return undefined;
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;

// The sha256 of the upstream artifact of each platform, from the files the Bake `upstream` stage exports to dir with
// platform-split local output (<dir>/<os>_<arch>/upstream, holding `sha256:<hex>`, or nothing when upstream publishes no
// checksum): null for a platform without one. Throws on any other content.
export async function upstreamDigests(dir, platforms) {
  const digests = {};
  for (const p of platforms) {
    let text = '';
    try {
      text = (await readFile(join(dir, p.replace('/', '_'), 'upstream'), 'utf8')).trim();
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (text && !DIGEST.test(text)) throw new Error(`${dir}: ${p} upstream digest ${JSON.stringify(text.slice(0, 80))} is not sha256:<hex>`);
    digests[p] = text || null;
  }
  return digests;
}

// How a build of version differs upstream from its record item (record: the tool's record items): null when the version is not
// recorded or every platform was built from the upstream artifact recorded; else the recorded tag and the platforms whose upstream
// digest differs. A rebuild of a recorded version must start from the same upstream artifact (PLAN.md A7), pushed (a new revision)
// or not (a dry run). A platform without a digest on either side has nothing to compare.
export function upstreamChange(record, version, upstream) {
  const recorded = record.find((item) => item.version === version);
  const platforms = Object.entries(upstream)
    .filter(([p, digest]) => digest && recorded?.platforms[p]?.upstream && recorded.platforms[p].upstream !== digest)
    .map(([p]) => p);
  return platforms.length ? { tag: recorded.tag, platforms } : null;
}

// Pushes the tested OCI layout of a build (dir) as its tag, and returns its record item and the digest of its image index
// (index). record: the tool's record items. A recorded tag, or a revision at or below the version's recorded one, is never
// pushed: published tool images never change. A tag without a record is not published and is overwritten (PLAN.md D3, A1),
// its replaced digest logged. reuse: the recorded tag whose other platforms the image index lists, by their recorded manifest
// digests (ADR 0011). upstream: the upstream digests of the built platforms (upstreamDigests). log: called with a line.
export async function pushBuild({ registry, tool, target, dir, record, reuse, upstream, publishedAt, log = console.log }) {
  const recorded = record.find((item) => item.version === target.version);
  if (recorded && recorded.revision >= target.revision) {
    throw new Error(`${tool.name} ${target.version} is recorded at r${recorded.revision} (${recorded.tag}); published tool images never change: bump the revision above it`);
  }
  const built = await layoutPlatforms(dir);
  let reused = {};
  let descriptors = [];
  if (reuse) {
    if (recorded?.tag !== reuse) throw new Error(`${reuse}: not the record item of ${tool.name} ${target.version}, nothing to reuse`);
    if (!sameLayout(tool, recorded)) throw new Error(`${reuse}: built with another install block, its platforms cannot be reused: build every platform`);
    const platforms = PLATFORMS.filter((p) => recorded.platforms[p] && !built[p]);
    reused = Object.fromEntries(platforms.map((p) => [p, recorded.platforms[p]]));
    descriptors = await reusedManifests(registry, recorded, platforms);
  }
  if (await registry.exists(target.tag)) log(`${registry.repository}:${target.tag} exists without a record: overwritten, it was ${await registry.digest(target.tag)}`);
  const index = await pushOciLayout(registry, dir, target.tag, { reuse: descriptors });
  return { item: recordItem(tool, target, { built, upstream, reused, publishedAt }), index };
}
