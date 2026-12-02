// Plan of one tool: every upstream version gets a decision, publish, wait or skip, with its reason, and the
// upstream project link (its source repository, else its homepage, else null) for the tool releases.
import { sameLayout } from './record.mjs';
import { renovateLookup, versioningFor } from './renovate.mjs';
import { archFolder, lineFor, parseDuration, PLATFORMS, revisionOf } from './tool-definition.mjs';
import { compareVersions, sortVersions, tagFor } from './versions.mjs';

// A version is published once its record (published/<tool>.json) has it: the plan reads git, never the registry (PLAN.md D3).
// A version is published as soon as one platform has it upstream, with the platforms it has (ADR 0011): every planned
// version has its platforms to build, and the ones upstream lacks (missing) with its upstream release date (released, null
// without one), for the completeness check to report. Once recorded, a platform upstream adds is planned as the next revision
// (the recorded one plus one): it builds only the platforms added and reuses the others by the manifest digests of its record
// item (reuse, its tag), unless the tool's install block changed since, which builds every platform again. A manual revision
// above the recorded one builds every platform again.
// lookup: Renovate's getPkgReleases or a stand-in. record: the tool's record items (parseRecord), [] before its first
// publication. retryDelays: the waits before each retry of a failed lookup. The plan reads no GitHub state (ADR 0012): a
// version that fails is planned again on every run, until it builds or the tool removes it (removed).
export async function planTool(tool, { lookup = renovateLookup, record = [], now = Date.now(), retryDelays = LOOKUP_RETRY_DELAYS }) {
  const scheme = await versioningFor(tool.source);
  const { upstream, link } = await upstreamVersions(tool, lookup, retryDelays);
  const pinned = Object.values(tool.publish.lines).flatMap((line) => [...(line.versions ?? []), ...Object.keys(line.revisions ?? {})]);
  const notFound = pinned.filter((version) => !upstream.has(version));
  if (notFound.length) throw new Error(`${tool.name}: not found upstream: ${sortVersions(notFound).join(', ')}`);
  const recorded = new Map(record.map((item) => [item.version, item]));
  const versions = [];
  for (const version of sortVersions(upstream.keys())) {
    const line = lineFor(tool, version);
    let [decision, reason] = decide(tool, line, version, scheme);
    // Some datasources (java-version, maven) give no release date: minAge cannot apply, and the reason says so.
    const released = Date.parse(upstream.get(version).releaseTimestamp);
    if (decision === 'publish' && reason === 'new') {
      const minAge = line.minAge ?? tool.publish.minAge;
      if (Number.isNaN(released)) reason = 'new, no release date: minAge not applied';
      else if (now - released < parseDuration(minAge)) [decision, reason] = ['wait', `released less than ${minAge} ago`];
    }
    if (decision !== 'publish') {
      versions.push({ version, decision, reason });
      continue;
    }
    const available = PLATFORMS.filter((p) => upstream.get(version).platforms.has(p));
    const missing = PLATFORMS.filter((p) => !available.includes(p));
    const waiting = missing.length ? { missing, released: Number.isNaN(released) ? null : new Date(released).toISOString() } : {};
    const { added, replaces, ...target } = nextTarget(tool, version, available, recorded.get(version));
    if (target.published) versions.push({ version, decision: 'skip', reason: 'published', line: line.key, ...target.published, ...waiting });
    else {
      if (added) reason = `adds ${added.join(', ')} to ${replaces}${target.reuse ? '' : ', every platform built again: its install block changed'}`;
      versions.push({ version, decision, reason, line: line.key, ...target, ...waiting });
    }
  }
  return { tool: tool.name, versions, upstream: link };
}

// What publishing a version takes, given the platforms upstream has it for (available) and its record item (item, none before
// its first publication): its revision and tag and the platforms to build; when it only adds platforms (added) to the recorded
// tool image (replaces, its tag), also the tag whose other platforms it reuses (reuse), unless the install block changed since,
// which builds every available platform; or { published: { revision, tag, platforms } } when the record item has every
// available platform. A manual revision (revisions in its line) above the recorded one builds every available platform.
function nextTarget(tool, version, available, item) {
  const recorded = item?.revision ?? 0;
  const manual = revisionOf(tool, version);
  if (manual > recorded) return { revision: manual, tag: tagFor(tool.name, version, manual), platforms: available };
  const platforms = Object.keys(item.platforms);
  const added = available.filter((p) => !platforms.includes(p));
  if (!added.length) return { published: { revision: recorded, tag: item.tag, platforms } };
  const revision = Math.max(recorded + 1, manual);
  const next = { revision, tag: tagFor(tool.name, version, revision), added, replaces: item.tag };
  // Reused platforms keep their layers, and so the tool cache path they were built with.
  return sameLayout(tool, item) ? { ...next, platforms: added, reuse: item.tag } : { ...next, platforms: available };
}

// The recorded revision of a tool version in its record items, 0 when not recorded.
export const recordedRevision = (record, version) => record.find((item) => item.version === version)?.revision ?? 0;

// Waits before each retry of a failed upstream lookup (ADR 0012): the plan fails only when the lookup keeps failing.
const LOOKUP_RETRY_DELAYS = [2000, 4000, 8000];

// A lookup's result, retried after each of delays while it throws or finds no versions, which an outage gives (Renovate's
// getPkgReleases returns null when a lookup fails); the last error throws.
async function lookupRetrying(lookup, config, delays, describe) {
  for (let retry = 0; ; retry++) {
    let error;
    try {
      const result = await lookup(config);
      if (result?.releases?.length) return result;
      error = new Error(`${describe} (lookup failed or empty)`);
    } catch (err) {
      error = err;
    }
    if (retry >= delays.length) throw error;
    console.log(`${error.message}, retried in ${delays[retry] / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, delays[retry]));
  }
}

// Upstream versions by exact version string, with the platforms they exist for, and the upstream project link. `{arch}` in the package name makes one lookup per
// platform (with the tool cache arch folder); otherwise one lookup covers every platform.
async function upstreamVersions(tool, lookup, retryDelays) {
  const { packageName } = tool.source;
  const lookups = packageName.includes('{arch}')
    ? PLATFORMS.map((platform) => [[platform], packageName.replaceAll('{arch}', archFolder(tool, platform))])
    : [[PLATFORMS, packageName]];
  const results = await Promise.all(
    // An outage must fail the run, never read as "no versions".
    lookups.map(([, name]) => lookupRetrying(lookup, { ...tool.source, packageName: name }, retryDelays, `${tool.name}: no upstream versions from ${tool.source.datasource} ${name}`)),
  );
  const upstream = new Map();
  results.forEach((result, i) => {
    for (const found of result.releases) {
      const entry = upstream.get(found.version) ?? { ...found, platforms: new Set() };
      lookups[i][0].forEach((platform) => entry.platforms.add(platform));
      upstream.set(found.version, entry);
    }
  });
  const link = results.map((r) => r.sourceUrl ?? r.homepage).find(Boolean) ?? null;
  return { upstream, link };
}

// A version's rule, in order: removed (never built, recorded or not), no line, pinned (no stability or minAge check), outside
// from, unstable, then new.
function decide(tool, line, version, scheme) {
  if (tool.removed.versions.includes(version)) return ['skip', 'removed'];
  if (!line) return ['skip', 'in no line'];
  if (line.revisions?.[version]) return ['publish', `revision ${line.revisions[version]}`];
  if (line.versions?.includes(version)) return ['publish', 'pinned in versions'];
  if (!line.from) return ['skip', 'line stopped'];
  if (compareVersions(version, line.from) < 0) return ['skip', `before from ${line.from}`];
  if (!scheme.isVersion(version) || !scheme.isStable(version)) return ['skip', 'unstable'];
  return ['publish', 'new'];
}
