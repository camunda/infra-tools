// Pull request checks: what a PR changing tools or their build would publish, before it is merged.
import { indexEntriesOf, mergeTools, parseToolsJson, TOOLS_TYPE } from './contract.mjs';
import { planTool, recordedRevision } from './plan.mjs';
import { mergeRecord } from './record.mjs';
import { releaseNotes } from './release.mjs';
import { archFolder, PLATFORMS } from './tool-definition.mjs';
import { compareVersions, folderVersion, majorOf } from './versions.mjs';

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

// Manual revisions the PR sets (added or changed in a line's revisions) that are not above the recorded revision of their
// version: published tool images never change, so it would build nothing; the reconciler can have raised the revision itself
// when it added a platform, which tool.json does not show. record: the tool's record items.
function staleRevisions(tool, base, record) {
  const revisions = (t) => Object.assign({}, ...Object.values(t?.publish.lines ?? {}).map((line) => line.revisions ?? {}));
  const before = revisions(base);
  return Object.entries(revisions(tool))
    .filter(([version, revision]) => before[version] !== revision && revision <= recordedRevision(record, version))
    .map(([version, revision]) => {
      const recorded = recordedRevision(record, version);
      return `${tool.name} ${version}: revision ${revision} is not above r${recorded}, its recorded revision, so nothing would be built; set it to ${recorded + 1} or more in tools/${tool.name}/tool.json`;
    });
}

// The record item a planned version (planTool's) gets once the reconciler publishes it: the platforms it builds are
// placeholders, new to the index, and those it reuses are the recorded ones.
function plannedItem(tool, v, recorded) {
  const platforms = {};
  for (const p of PLATFORMS) {
    if (v.platforms.includes(p)) platforms[p] = { archFolder: archFolder(tool, p), manifest: `planned:${v.tag}`, digest: `planned:${v.tag}:${p}`, size: 0, mediaType: null, upstream: null };
    else if (v.reuse && recorded?.platforms[p]) platforms[p] = recorded.platforms[p];
  }
  const { cacheFolder, addToPath } = tool.install;
  return { version: v.version, line: v.line, folderVersion: folderVersion(v.version), revision: v.revision, tag: v.tag, cacheFolder, addToPath, platforms };
}

// tools: every tool definition at the PR head; baseTools: the PR base's, by name. changedFiles: paths changed by the PR.
// plan: planTool's options (lookup, now). records: the record items of every tool, by name. previousTools: the tools.json of
// the latest release (contract.mjs parseToolsJson; null without one, latestToolsJson). repository: owner/name, for tool release
// links. Planned as the reconciler plans them: a version that fails is planned, so the PR fails until it fixes the version or
// removes it (ADR 0012).
// Returns:
// - builds: the dry run, the planned versions of every changed tool plus its latest recorded version per major (record items,
//   built by scripts/build.mjs even when the tool definition no longer publishes them, unless it removes them);
// - errors: manual revisions the PR sets that are not above the recorded revision of their version;
// - warnings: recorded versions whose build files changed without a revision bump (published tool images never change);
// - notes: the release notes of the next release once the planned versions are published, or null when no tool changed: the
//   latest release's tools.json merged with the records and the planned versions, minus the versions the PR's tool
//   definitions remove (PLAN.md D7).
export async function checkPullRequest({ tools, baseTools, changedFiles, plan: planOptions, records, previousTools, repository }) {
  const builds = [];
  const errors = [];
  const warnings = [];
  const planned = {};
  const changedTools = tools.filter((t) => toolFiles(t, changedFiles).length);
  for (const tool of changedTools) {
    const record = records[tool.name] ?? [];
    errors.push(...staleRevisions(tool, baseTools[tool.name], record));
    const plan = await planTool(tool, { ...planOptions, record });
    planned[tool.name] = plan.versions.filter((v) => v.decision === 'publish');
    const plannedVersions = new Set(planned[tool.name].map((v) => v.version));
    // A version stays available to consumers until it is removed, even out of every line or delisted upstream: available
    // versions come from the record, not the plan, removed as the PR's tool definition says. A planned revision replaces its
    // recorded tool image.
    const available = record.filter((item) => !tool.removed.versions.includes(item.version) && !plannedVersions.has(item.version));
    const changed = imageFiles(tool, toolFiles(tool, changedFiles), baseTools[tool.name]);
    if (changed.length && available.length) {
      const versions = available.map((item) => `${item.version} (${item.tag})`);
      warnings.push(`${tool.name}: ${changed.join(', ')} changed, but these published versions keep their tool image unless their revision is bumped: ${versions.join(', ')}`);
    }
    const latest = new Map();
    for (const item of available) {
      const m = majorOf(item.version);
      if (!latest.has(m) || compareVersions(item.version, latest.get(m).version) > 0) latest.set(m, item);
    }
    // Built on the platforms the reconciler would build, or a recorded version on those it holds.
    const build = (version, revision, tag, platforms, reason) => ({ tool: tool.name, version, revision, tag, platforms: platforms.join(','), reason });
    const toolBuilds = [
      ...planned[tool.name].map((v) => build(v.version, v.revision, v.tag, v.platforms, `planned: ${v.reason}`)),
      ...[...latest].map(([m, item]) => build(item.version, item.revision, item.tag, Object.keys(item.platforms), `latest published of major ${m}`)),
    ];
    builds.push(...toolBuilds.sort((a, b) => compareVersions(a.version, b.version)));
  }
  if (!changedTools.length) return { builds, errors, warnings, notes: null };

  // The next release's tools as the release would build them, once the reconciler has recorded the planned versions.
  const changed = {};
  for (const tool of tools) {
    const record = records[tool.name] ?? [];
    const items = (planned[tool.name] ?? []).map((v) => plannedItem(tool, v, record.find((item) => item.version === v.version)));
    changed[tool.name] = mergeRecord(record, items).items;
  }
  const removed = Object.fromEntries(tools.map((tool) => [tool.name, tool.removed.versions]));
  const next = mergeTools({ previous: previousTools?.tools ?? {}, changed, removed });
  const before = previousTools ? indexEntriesOf(previousTools) : [];
  const after = indexEntriesOf({ tools: next });
  return { builds, errors, warnings, notes: releaseNotes({ previousVersion: previousTools?.release, repository, before, after }) };
}

// The tools.json of the latest release, the starting point of the release notes preview, or null without one: no published
// release (latestRelease: GitHub's latest release, null when missing), or one without a tools.json asset of this type, as
// releases before the signed index. download(asset): the asset's bytes. Returns { tools, reason }: tools null with the reason.
export async function latestToolsJson({ latestRelease, download }) {
  if (!latestRelease) return { tools: null, reason: 'no published release' };
  const asset = latestRelease.assets?.find((a) => a.name === 'tools.json');
  if (!asset) return { tools: null, reason: `release ${latestRelease.tag_name} has no tools.json asset` };
  const bytes = await download(asset);
  if (JSON.parse(bytes)?.type !== TOOLS_TYPE) return { tools: null, reason: `the tools.json of release ${latestRelease.tag_name} is not ${TOOLS_TYPE}` };
  return { tools: parseToolsJson(bytes), reason: null };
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
