// Pull request checks: what a PR changing tools or their build would publish, before it is merged.
import { mergeCatalog } from './catalog.mjs';
import { highestRevision, planTool } from './plan.mjs';
import { releaseNotes } from './release.mjs';
import { archOf, isRetired, PLATFORMS } from './tool-definition.mjs';
import { compareVersions, majorOf } from './versions.mjs';

// Files every tool version is built or tested with (build/docker-bake.hcl, scripts/build.mjs).
const SHARED_BUILD = ['build/', 'scripts/build.mjs', 'scripts/lib/build.mjs'];

// Tool files: tools/<tool>/..., plus the shared build.
const toolFiles = (tool, changedFiles) => changedFiles.filter((file) => file.startsWith(`tools/${tool.name}/`) || SHARED_BUILD.some((p) => file.startsWith(p)));

// Changed tool files that change its tool images: not its tests, and tool.json only when its install block changed (the
// publish block decides which versions are built, not what they hold).
function imageFiles(tool, files, base) {
  const test = [`tools/${tool.name}/test.sh`, 'build/test.Dockerfile'];
  return files
    .filter((file) => !test.includes(file))
    .flatMap((file) => {
      if (file !== `tools/${tool.name}/tool.json`) return [file];
      return JSON.stringify(base?.install) === JSON.stringify(tool.install) ? [] : [`${file} (install)`];
    });
}

// Manual revisions the PR sets (added or changed in a line's revisions) that are not above the highest published revision of
// their version: published tool images never change, so it would build nothing; the reconciler can have raised the
// revision itself when it added a platform, which tool.json does not show. tags: the published tags of the registry.
function staleRevisions(tool, base, tags) {
  const revisions = (t) => Object.assign({}, ...Object.values(t?.publish.lines ?? {}).map((line) => line.revisions ?? {}));
  const before = revisions(base);
  return Object.entries(revisions(tool))
    .filter(([version, revision]) => before[version] !== revision && revision <= highestRevision(tags, tool.name, version))
    .map(([version, revision]) => {
      const highest = highestRevision(tags, tool.name, version);
      return `${tool.name} ${version}: revision ${revision} is not above r${highest}, its highest published revision, so nothing would be built; set it to ${highest + 1} or more in tools/${tool.name}/tool.json`;
    });
}

// tools: every tool definition at the PR head; baseTools: the PR base's, by name. changedFiles: paths changed by the PR.
// plan: planTool's options (lookup, tags, platformsOf, now). catalogs: the catalog entries of every tool, by name. previousRelease:
// the index and version of the latest release (none: { index: [] }). toolImageLayers(tag): the layers of a published tool
// image (Registry.toolImageLayers). repository: owner/name, for tool release links. Planned as the reconciler plans them: a
// version that fails is planned, so the PR fails until it fixes the version or ignores it (ADR 0012).
// Returns:
// - builds: the dry run, the planned versions of every changed tool plus its latest published version per major (catalog
//   entries, built by scripts/build.mjs even when the tool definition no longer publishes them);
// - errors: manual revisions the PR sets that are not above the highest published revision of their version;
// - warnings: published versions whose build files changed without a revision bump (published tool images never change);
// - notes: the release notes of the next release once the planned versions are published, or null when no tool changed.
export async function checkPullRequest({ tools, baseTools, changedFiles, plan: planOptions, catalogs, previousRelease, toolImageLayers, repository }) {
  const { index: previousIndex, version: previousVersion } = previousRelease;
  const builds = [];
  const errors = [];
  const warnings = [];
  const planned = {};
  const changedTools = tools.filter((t) => toolFiles(t, changedFiles).length);
  for (const tool of changedTools) {
    errors.push(...staleRevisions(tool, baseTools[tool.name], planOptions.tags));
    const plan = await planTool(tool, planOptions);
    planned[tool.name] = plan.versions.filter((v) => v.decision === 'publish');
    const plannedVersions = new Set(planned[tool.name].map((v) => v.version));
    // A version stays available to consumers until it is retired, even out of every line or delisted upstream: available
    // versions come from the catalog, not the plan, retired as the PR's tool definition says (mergeCatalog), so a version it
    // restores is checked before it is available again. A planned revision replaces its published tool image.
    const available = (catalogs[tool.name] ?? []).filter((e) => !isRetired(tool, e.version) && !plannedVersions.has(e.version));
    const changed = imageFiles(tool, toolFiles(tool, changedFiles), baseTools[tool.name]);
    if (changed.length && available.length) {
      const versions = available.map((e) => `${e.version} (${e.tag})`);
      warnings.push(`${tool.name}: ${changed.join(', ')} changed, but these published versions keep their tool image unless their revision is bumped: ${versions.join(', ')}`);
    }
    const latest = new Map();
    for (const e of available) {
      const m = majorOf(e.version);
      if (!latest.has(m) || compareVersions(e.version, latest.get(m).version) > 0) latest.set(m, e);
    }
    // Built on the platforms the reconciler would build, or a published version on those it holds.
    const build = (version, revision, tag, platforms, reason) => ({ tool: tool.name, version, revision, tag, platforms: platforms.join(','), reason });
    const toolBuilds = [
      ...planned[tool.name].map((v) => build(v.version, v.revision, v.tag, v.platforms, `planned: ${v.reason}`)),
      ...[...latest].map(([m, e]) => build(e.version, e.revision, e.tag, e.platforms ?? PLATFORMS, `latest published of major ${m}`)),
    ];
    builds.push(...toolBuilds.sort((a, b) => compareVersions(a.version, b.version)));
  }
  if (!changedTools.length) return { builds, errors, warnings, notes: null };

  // The next index as the release would build it, once the reconciler has recorded the planned versions. Planned tool images
  // do not exist yet: the layers they build are placeholders, new to the index, and those they reuse are the published ones.
  const layers = {};
  for (const e of previousIndex) (layers[e.tag] ??= {})[e.platform] = { digest: e.digest, size: e.size, mediaType: e.mediaType };
  const nextCatalogs = {};
  for (const tool of tools) {
    const toPublish = [];
    for (const v of planned[tool.name] ?? []) {
      const reused = v.reuse ? await toolImageLayers(v.reuse) : {};
      layers[v.tag] = { ...reused, ...Object.fromEntries(v.platforms.map((p) => [p, { digest: `planned:${v.tag}`, size: 0, mediaType: null }])) };
      toPublish.push({ ...v, platforms: PLATFORMS.filter((p) => layers[v.tag][p]) });
    }
    nextCatalogs[tool.name] = mergeCatalog(tool, catalogs[tool.name] ?? [], toPublish, { now: new Date(planOptions.now).toISOString() }).entries;
    for (const e of nextCatalogs[tool.name]) if (!e.retired && !layers[e.tag]) layers[e.tag] = await toolImageLayers(e.tag);
  }
  const after = buildIndex({ tools, catalogs: nextCatalogs, previousIndex, layers });
  return { builds, errors, warnings, notes: releaseNotes({ previousVersion, repository, before: previousIndex, after }) };
}

// The catalog index the release built before PLAN.md D7, kept here for the preview until the PR check builds on the records.
// One tool version, and one tool version on one platform.
const versionKey = (e) => `${e.tool}|${e.version}`;
const keyOf = (e) => `${e.platform}|${versionKey(e)}`;

// Index = previous index + catalog entries − retired versions. layers maps each catalog tag to its layer per platform
// ({ 'linux/amd64': { digest, size, mediaType } }): a tool image holds the platforms upstream had when it was built.
// Throws when a catalog version lost its tag or a layer of its platforms, or when a layer changed without a higher revision
// (published tool images never change).
function buildIndex({ tools, catalogs, previousIndex, layers }) {
  const merged = new Map(previousIndex.map((e) => [keyOf(e), e]));
  const retired = new Set();
  const errors = [];
  for (const tool of tools) {
    for (const entry of catalogs[tool.name] ?? []) {
      if (entry.retired || isRetired(tool, entry.version)) {
        retired.add(versionKey({ tool: tool.name, version: entry.version }));
        continue;
      }
      const name = `${tool.name} ${entry.version}`;
      const tagLayers = layers[entry.tag];
      if (!tagLayers) {
        errors.push(`${name}: tag ${entry.tag} not found`);
        continue;
      }
      for (const platform of entry.platforms ?? PLATFORMS) {
        const layer = tagLayers[platform];
        if (!layer) {
          errors.push(`${name}: tag ${entry.tag} has no layer for ${platform}`);
          continue;
        }
        const indexEntry = {
          platform,
          tool: tool.name,
          version: entry.version,
          line: entry.line,
          folderVersion: entry.folderVersion,
          revision: entry.revision,
          tag: entry.tag,
          cacheFolder: entry.cacheFolder,
          archFolder: entry.archFolders[archOf(platform)],
          addToPath: entry.addToPath,
          digest: layer.digest,
          size: layer.size,
          mediaType: layer.mediaType,
        };
        const old = merged.get(keyOf(indexEntry));
        if (old && old.digest !== indexEntry.digest && indexEntry.revision <= old.revision) {
          errors.push(`${name} (${platform}): layer changed without a higher revision (r${old.revision} → r${indexEntry.revision})`);
          continue;
        }
        merged.set(keyOf(indexEntry), indexEntry);
      }
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return [...merged.values()]
    .filter((e) => !retired.has(versionKey(e)))
    .sort((a, b) => a.tool.localeCompare(b.tool) || compareVersions(a.version, b.version) || a.platform.localeCompare(b.platform));
}

// Marks the release notes preview comment, one per PR, updated on each push.
const MARKER = '<!-- infra-tools: pull request checks -->';
// Posted by the workflow's token.
const BOT = 'github-actions[bot]';

// The release notes preview comment of a checkPullRequest result, or null when no tool changed.
export function previewComment({ builds, errors = [], warnings, notes }) {
  if (notes === null) return null;
  return [
    MARKER,
    '## Next release preview',
    '',
    ...errors.flatMap((e) => ['> [!CAUTION]', `> ${e}`, '']),
    ...warnings.flatMap((w) => ['> [!WARNING]', `> ${w}`, '']),
    '**Dry run** (built and tested on every platform, never pushed):',
    '',
    ...(builds.length ? builds.map((b) => `- ${b.tool} ${b.version} \`${b.tag}\`: ${b.reason}`) : ['- nothing to build']),
    '',
    '**Release notes** of the next release, once the reconciler has published the planned versions:',
    '',
    notes,
  ].join('\n');
}

// How to bring a PR's preview comment up to date. comments: the PR's issue comments ({ id, user: { login }, body }, GitHub
// REST API); preview: previewComment's. Returns { id, body } to update the existing comment, { body } to create one, or null
// when there is nothing to post: a PR that no longer changes tools gets its stale comment replaced, and none created.
export function previewCommentUpdate(comments, preview) {
  const existing = comments.find((c) => c.user?.login === BOT && c.body?.startsWith(MARKER));
  const body = preview ?? (existing && [MARKER, '## Next release preview', '', 'No tool changes: this pull request publishes nothing.'].join('\n'));
  if (!body) return null;
  return existing ? { id: existing.id, body } : { body };
}
