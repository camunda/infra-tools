import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolsJson, toolsJsonBytes } from '../lib/contract.mjs';
import { checkPullRequest, latestToolsJson, previewComment, previewCommentUpdate } from '../lib/pull-request.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { recordItem } from './record-item.mjs';

const now = Date.parse('2026-10-14T12:00:00Z');
const old = '2026-10-01T00:00:00Z';

const java = (lines, removed) => parseToolDefinition('java', {
  source: { datasource: 'java-version' },
  verify: { sha256: true },
  publish: { lines },
  install: { cacheFolder: 'Java_Temurin-Hotspot_jdk', archFolders: { amd64: 'x64', arm64: 'aarch64' } },
  ...(removed && { removed: { versions: removed, reason: 'test' } }),
});
const maven = (lines) => parseToolDefinition('maven', { source: { datasource: 'maven' }, verify: { sha256: true }, publish: { lines }, install: { addToPath: 'bin' } });

// Renovate getPkgReleases stand-in, per tool datasource; records which datasources were looked up.
const upstreamOf = (versionsByDatasource, lookedUp = []) => async ({ datasource }) => {
  lookedUp.push(datasource);
  return { releases: versionsByDatasource[datasource].map((version) => ({ version, releaseTimestamp: old })) };
};

const check = ({ plan, ...options }) => checkPullRequest({
  baseTools: {},
  records: {},
  previousTools: null,
  repository: 'camunda/infra-tools',
  ...options,
  plan: { now, ...plan },
});
const builds = (result) => result.builds.map((b) => `${b.tool} ${b.version} ${b.tag} (${b.reason})`);

test('a PR changing a tool builds its planned versions and its latest recorded version per major; other tools are not planned', async () => {
  const lookedUp = [];
  const tool = java({ 17: { from: '17.0.17' }, 21: { from: '21.0.12' } });
  const result = await check({
    tools: [tool, maven({ '*': { from: '3.9.16' } })],
    changedFiles: ['tools/java/install.sh'],
    records: { java: [['17.0.17+10', '17'], ['17.0.18+8', '17'], ['21.0.12+8', '21'], ['21.0.13+5', '21']].map(([v, line]) => recordItem(tool, v, 1, line)) },
    plan: { lookup: upstreamOf({ 'java-version': ['17.0.17+10', '17.0.18+8', '21.0.12+8', '21.0.13+5', '21.0.14+2'] }, lookedUp) },
  });
  assert.deepEqual(builds(result), [
    'java 17.0.18+8 java-17.0.18-8-r1 (latest published of major 17)',
    'java 21.0.13+5 java-21.0.13-5-r1 (latest published of major 21)',
    'java 21.0.14+2 java-21.0.14-2-r1 (planned: new)',
  ]);
  assert.deepEqual(lookedUp, ['java-version']);
});

test('a PR changing the shared build plans every tool; a PR changing neither plans none', async () => {
  const tools = [java({ 21: { from: '21.0.12' } }), maven({ '*': { from: '3.9.16' } })];
  const lookup = upstreamOf({ 'java-version': ['21.0.12+8'], maven: ['3.9.16'] });
  const records = { java: [recordItem(tools[0], '21.0.12+8', 1, '21')], maven: [recordItem(tools[1], '3.9.16', 1, '*')] };
  for (const file of ['build/tool.Dockerfile', 'build/test.Dockerfile', 'scripts/lib/build.mjs']) {
    assert.deepEqual(builds(await check({ tools, changedFiles: [file], records, plan: { lookup } })), [
      'java 21.0.12+8 java-21.0.12-8-r1 (latest published of major 21)',
      'maven 3.9.16 maven-3.9.16-r1 (latest published of major 3)',
    ], file);
  }
  const lookedUp = [];
  const result = await check({ tools, changedFiles: ['README.md', 'scripts/lib/plan.mjs'], records, plan: { lookup: upstreamOf({}, lookedUp) } });
  assert.deepEqual(result.builds, []);
  assert.deepEqual(lookedUp, []);
});

test('a PR changing the build files of recorded versions without a revision bump warns; a bump plans them again', async () => {
  const lines = { 3.9: { versions: ['3.9.15', '3.9.16'], revisions: { '3.9.16': 2 } } };
  const records = { maven: [recordItem(maven(lines), '3.9.15', 1, '3.9'), recordItem(maven(lines), '3.9.16', 2, '3.9')] };
  const run = (tool, changedFiles, baseTools = { maven: maven(lines) }) => check({ tools: [tool], baseTools, changedFiles, records, plan: { lookup: upstreamOf({ maven: ['3.9.15', '3.9.16'] }) } });
  const warning = (files) => `maven: ${files} changed, but these published versions keep their tool image unless their revision is bumped: 3.9.15 (maven-3.9.15-r1), 3.9.16 (maven-3.9.16-r2)`;

  assert.deepEqual((await run(maven(lines), ['tools/maven/install.sh', 'tools/maven/test.sh'])).warnings, [warning('tools/maven/install.sh')]);
  assert.deepEqual((await run(maven(lines), ['build/tool-dir'])).warnings, [warning('build/tool-dir')]);
  const relocated = parseToolDefinition('maven', { source: { datasource: 'maven' }, verify: { sha256: true }, publish: { lines }, install: { addToPath: 'bin', cacheFolder: 'Maven' } });
  assert.deepEqual((await run(relocated, ['tools/maven/tool.json'])).warnings, [warning('tools/maven/tool.json (install)')]);
  assert.deepEqual((await run(maven(lines), ['tools/maven/tool.json'], {})).warnings, [warning('tools/maven/tool.json (install)')]);

  // Test files and the publish block do not change tool images.
  for (const file of ['tools/maven/test.sh', 'build/test.Dockerfile', 'tools/maven/tool.json']) {
    assert.deepEqual((await run(maven(lines), [file])).warnings, [], file);
  }

  const bumped = await run(maven({ 3.9: { versions: ['3.9.15', '3.9.16'], revisions: { '3.9.15': 2, '3.9.16': 3 } } }), ['tools/maven/install.sh']);
  assert.deepEqual(bumped.warnings, []);
  assert.deepEqual(builds(bumped), ['maven 3.9.15 maven-3.9.15-r2 (planned: revision 2)', 'maven 3.9.16 maven-3.9.16-r3 (planned: revision 3)']);
});

test('a recorded version out of every line, even delisted upstream, still gets its warning and its latest-per-major dry run', async () => {
  // Line 17 was removed, and 17.0.18+8 is no longer listed upstream: consumers can still install it until it is removed.
  const tool = java({ 21: { from: '21.0.13' } });
  const records = { java: [recordItem(tool, '17.0.18+8', 2, '17'), recordItem(tool, '21.0.13+5', 1, '21')] };
  const result = await check({ tools: [tool], changedFiles: ['tools/java/install.sh'], records, plan: { lookup: upstreamOf({ 'java-version': ['21.0.13+5', '21.0.14+2'] }) } });
  assert.deepEqual(result.warnings, [
    'java: tools/java/install.sh changed, but these published versions keep their tool image unless their revision is bumped: 17.0.18+8 (java-17.0.18-8-r2), 21.0.13+5 (java-21.0.13-5-r1)',
  ]);
  assert.deepEqual(builds(result), [
    'java 17.0.18+8 java-17.0.18-8-r2 (latest published of major 17)',
    'java 21.0.13+5 java-21.0.13-5-r1 (latest published of major 21)',
    'java 21.0.14+2 java-21.0.14-2-r1 (planned: new)',
  ]);

  // A version the PR removes is neither warned about nor built.
  const removing = await check({ tools: [java({ 21: { from: '21.0.13' } }, ['17.0.18+8'])], changedFiles: ['tools/java/install.sh'], records, plan: { lookup: upstreamOf({ 'java-version': ['21.0.13+5'] }) } });
  assert.deepEqual(builds(removing), ['java 21.0.13+5 java-21.0.13-5-r1 (latest published of major 21)']);
  assert.match(removing.warnings[0], /: 21\.0\.13\+5 \(java-21\.0\.13-5-r1\)$/);
});

// A release's tools.json of record items (contract.mjs toolsJson), as the release built it from the records.
const released = (release, tools) => JSON.parse(toolsJsonBytes(toolsJson(release, tools)));
const link = (tag) => `[${tag}](https://github.com/camunda/infra-tools/releases/tag/${tag})`;

test('a version the PR no longer removes gets its warning, its dry run and is back in the next release', async () => {
  const base = java({ 21: { from: '21.0.13' } }, ['17.0.18+8']);
  const records = { java: [recordItem(base, '17.0.18+8', 1, '17'), recordItem(base, '21.0.13+5', 1, '21')] };
  const result = await check({
    tools: [java({ 21: { from: '21.0.13' } })],
    baseTools: { java: base },
    changedFiles: ['tools/java/tool.json', 'tools/java/install.sh'],
    records,
    plan: { lookup: upstreamOf({ 'java-version': ['21.0.13+5'] }) },
    previousTools: released('1.2.0', { java: [records.java[1]] }),
  });
  assert.deepEqual(result.warnings, [
    'java: tools/java/install.sh changed, but these published versions keep their tool image unless their revision is bumped: 17.0.18+8 (java-17.0.18-8-r1), 21.0.13+5 (java-21.0.13-5-r1)',
  ]);
  assert.deepEqual(builds(result), ['java 17.0.18+8 java-17.0.18-8-r1 (latest published of major 17)', 'java 21.0.13+5 java-21.0.13-5-r1 (latest published of major 21)']);
  assert.match(result.notes, new RegExp(`\\| java \\| 17\\.0\\.18\\+8 \\| 17 \\| amd64, arm64 \\| ${link('java-17.0.18-8-r1').replace(/[[\]().]/g, '\\$&')} \\|`));
});

test('the release notes preview starts from the latest release\'s tools.json, merged with the records and the planned versions, minus removed', async () => {
  const before = { java: java({ 17: { from: '17.0.18' }, 21: { from: '21.0.12' } }), maven: maven({ '*': { from: '3.9.15' } }) };
  const head = { java: java({ 17: { from: '17.0.18' }, 21: { from: '21.0.12', revisions: { '21.0.12+8': 2 } } }, ['17.0.18+8']), maven: before.maven };
  const records = {
    java: [recordItem(before.java, '17.0.18+8', 1, '17'), recordItem(before.java, '21.0.12+8', 1, '21')],
    // maven 3.9.16 was recorded after release 1.2.0: the next release adds it too.
    maven: [recordItem(before.maven, '3.9.15', 1, '*'), recordItem(before.maven, '3.9.16', 1, '*')],
  };
  const result = await check({
    tools: [head.java, head.maven],
    baseTools: before,
    changedFiles: ['tools/java/tool.json'],
    plan: { lookup: upstreamOf({ 'java-version': ['17.0.18+8', '21.0.12+8', '21.0.13+5'] }) },
    previousTools: released('1.2.0', { java: records.java, maven: [records.maven[0]] }),
    records,
  });
  assert.equal(result.notes, [
    'Index: next release, previous: `1.2.0-tools`',
    '',
    '### ➕ Added',
    '',
    '| Tool | Version | Line | Platforms | Tool release |',
    '| --- | --- | --- | --- | --- |',
    `| java | 21.0.13+5 | 21 | amd64, arm64 | ${link('java-21.0.13-5-r1')} |`,
    `| maven | 3.9.16 | * | amd64, arm64 | ${link('maven-3.9.16-r1')} |`,
    '',
    '### 🔁 Replaced',
    '',
    '| Tool | Version | Line | Revision | Tool release |',
    '| --- | --- | --- | --- | --- |',
    `| java | 21.0.12+8 | 21 | r1 → r2 | ${link('java-21.0.12-8-r2')} |`,
    '',
    '### ➖ Removed',
    '',
    '| Tool | Version | Line | Tool release |',
    '| --- | --- | --- | --- |',
    `| java | 17.0.18+8 | 17 | ${link('java-17.0.18-8-r1')} |`,
    '',
  ].join('\n'));

  // Without a release to start from, every version is new.
  const first = await check({ tools: [head.java, head.maven], changedFiles: ['tools/java/tool.json'], plan: { lookup: upstreamOf({ 'java-version': ['21.0.12+8'] }) }, records });
  assert.match(first.notes, /^Index: next release\n\n### ➕ Added\n/);
  assert.doesNotMatch(first.notes, /17\.0\.18\+8/);
});

test('a manual revision the PR sets must be above the recorded one, which the reconciler can have raised', async () => {
  // r2 added linux/arm64 to r1 without a revision in tool.json.
  const base = maven({ 3.9: { versions: ['3.9.16'] } });
  const run = (revisions, baseTools = { maven: base }) => check({
    tools: [maven({ 3.9: { versions: ['3.9.16'], revisions } })],
    baseTools,
    changedFiles: ['tools/maven/tool.json', 'tools/maven/install.sh'],
    records: { maven: [recordItem(base, '3.9.16', 2, '3.9')] },
    plan: { lookup: upstreamOf({ maven: ['3.9.16'] }) },
  });
  const stale = await run({ '3.9.16': 2 });
  assert.deepEqual(stale.errors, [
    'maven 3.9.16: revision 2 is not above r2, its recorded revision, so nothing would be built; set it to 3 or more in tools/maven/tool.json',
  ]);
  assert.match(previewComment(stale), /> \[!CAUTION\]\n> maven 3\.9\.16: revision 2 is not above r2/);
  const bumped = await run({ '3.9.16': 3 });
  assert.deepEqual(bumped.errors, []);
  assert.deepEqual(builds(bumped), ['maven 3.9.16 maven-3.9.16-r3 (planned: revision 3)']);
  // A revision the PR does not change is not checked again.
  assert.deepEqual((await run({ '3.9.16': 2 }, { maven: maven({ 3.9: { versions: ['3.9.16'], revisions: { '3.9.16': 2 } } }) })).errors, []);
});

test('a platform upstream adds is built alone in dry run, and the next release replaces the version with it', async () => {
  const tool = parseToolDefinition('java', {
    source: { datasource: 'java-version', packageName: 'java-jdk?architecture={arch}' },
    verify: { sha256: true },
    publish: { lines: { 21: { from: '21.0.13' } } },
    install: { cacheFolder: 'Java_Temurin-Hotspot_jdk', archFolders: { amd64: 'x64', arm64: 'aarch64' } },
  });
  // Upstream has 21.0.13+5 on both platforms now.
  const lookup = async () => ({ releases: [{ version: '21.0.13+5', releaseTimestamp: old }] });
  const records = { java: [recordItem(tool, '21.0.13+5', 1, '21', { platforms: ['linux/amd64'] })] };
  const result = await check({ tools: [tool], changedFiles: ['tools/java/install.sh'], records, plan: { lookup }, previousTools: released('1.2.0', records) });
  assert.deepEqual(result.builds.map((b) => `${b.tag} ${b.platforms} (${b.reason})`), ['java-21.0.13-5-r2 linux/arm64 (planned: adds linux/arm64 to java-21.0.13-5-r1)']);
  assert.match(result.notes, /\| java \| 21\.0\.13\+5 \| 21 \| r1 → r2 \|/);
});

test('a PR changing no tool has no release notes preview', async () => {
  const result = await check({ tools: [maven({ '*': { from: '3.9.16' } })], changedFiles: ['README.md'], plan: { lookup: upstreamOf({}) } });
  assert.equal(result.notes, null);
});

test('the latest release\'s tools.json is read from its asset, and is none without a release, an asset or a tools.json of this type', async () => {
  const tools = released('1.2.0', { java: [recordItem(java({ 21: { from: '21.0.13' } }), '21.0.13+5', 1, '21')] });
  const release = { tag_name: '1.2.0', assets: [{ id: 7, name: 'index.envelope.json' }, { id: 8, name: 'tools.json' }] };
  const downloaded = [];
  const download = async (asset) => {
    downloaded.push(asset.id);
    return toolsJsonBytes(tools);
  };
  assert.deepEqual(await latestToolsJson({ latestRelease: release, download }), { tools, reason: null });
  assert.deepEqual(downloaded, [8]);
  assert.deepEqual(await latestToolsJson({ latestRelease: null, download }), { tools: null, reason: 'no published release' });
  assert.deepEqual(await latestToolsJson({ latestRelease: { tag_name: '1.1.0', assets: [] }, download }), { tools: null, reason: 'release 1.1.0 has no tools.json asset' });
  const older = async () => Buffer.from(JSON.stringify({ release: '1.1.0', index: 'ghcr.io/camunda/infra-tools:1.1.0-tools', tools: {} }));
  assert.deepEqual(await latestToolsJson({ latestRelease: release, download: older }), { tools: null, reason: 'the tools.json of release 1.2.0 is not infra-tools-tools/v1' });
  await assert.rejects(latestToolsJson({ latestRelease: release, download: async () => Buffer.from('{"type":"infra-tools-tools/v1","release":"x"}') }), /invalid release/);
});

// Issue comments of a PR, as the GitHub REST API lists them.
const comment = (id, login, body) => ({ id, user: { login }, body });

test('the release notes preview comment is created once, then updated on each push', async () => {
  const preview = previewComment({ builds: [], warnings: [], notes: 'Index: next release' });
  assert.deepEqual(previewCommentUpdate([comment(1, 'someone', 'LGTM')], preview), { body: preview });
  const comments = [comment(1, 'someone', preview), comment(2, 'github-actions[bot]', 'other'), comment(3, 'github-actions[bot]', preview)];
  assert.deepEqual(previewCommentUpdate(comments, 'new preview'), { id: 3, body: 'new preview' });
});

test('a push that no longer changes tools updates the release notes preview comment to say so, and posts none without one', async () => {
  assert.equal(previewComment({ builds: [], warnings: [], notes: null }), null);
  assert.equal(previewCommentUpdate([comment(1, 'someone', 'LGTM')], null), null);
  const old = previewComment({ builds: [], warnings: [], notes: 'Index: next release' });
  const update = previewCommentUpdate([comment(1, 'someone', 'LGTM'), comment(2, 'github-actions[bot]', old)], null);
  assert.equal(update.id, 2);
  assert.match(update.body, /^<!-- infra-tools: pull request checks -->\n## Next release preview\n\nNo tool changes/);
});
