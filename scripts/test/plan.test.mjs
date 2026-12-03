import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { planTool } from '../lib/plan.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { recordItem } from './record-item.mjs';

const now = Date.parse('2026-10-14T12:00:00Z');
const old = '2026-10-01T00:00:00Z';

// Renovate getPkgReleases stand-in: one release list for every lookup.
const upstream = (versions, releaseTimestamp = old) => async () => ({ releases: versions.map((version) => ({ version, releaseTimestamp })) });

const java = (lines, publish = {}) => parseToolDefinition('java', { source: { datasource: 'java-version' }, verify: { sha256: true }, publish: { ...publish, lines } });

const decisions = (plan) => plan.versions.map((v) => `${v.version}: ${v.decision} (${v.reason})`);

test('a line publishes from its from on, "*" publishes newer versions in no other line', async () => {
  const plan = await planTool(java({ 21: { from: '21.0.12' }, '*': { from: '27.0.0' } }), {
    lookup: upstream(['21.0.11+10', '21.0.12+8', '21.0.13+5', '22.0.0+36', '27.0.0+35', '28.0.0+1']),
    now,
  });
  assert.deepEqual(decisions(plan), [
    '21.0.11+10: skip (before from 21.0.12)',
    '21.0.12+8: publish (new)',
    '21.0.13+5: publish (new)',
    '22.0.0+36: skip (in no line)',
    '27.0.0+35: publish (new)',
    '28.0.0+1: publish (new)',
  ]);
  assert.deepEqual(plan.versions[1], {
    version: '21.0.12+8', decision: 'publish', reason: 'new', line: '21', revision: 1, tag: 'java-21.0.12-8-r1', platforms: ['linux/amd64', 'linux/arm64'],
  });
  assert.equal(plan.versions[4].line, '*');
});

test('every line state and the removed list decide the versions', async () => {
  const tool = parseToolDefinition('java', {
    source: { datasource: 'java-version' },
    verify: { sha256: true },
    publish: {
      lines: {
        21: { from: '21.0.12', versions: ['21.0.10+7'], revisions: { '21.0.14+2': 2 } },
        25: { reason: 'stopped', revisions: { '25.0.1+8': 3 } },
        '*': { from: '27.0.0' },
      },
    },
    removed: { versions: ['17.0.18+8', '21.0.12+8', '21.0.13+5'], reason: '17: end of life; 21.0.12+8 withdrawn; 21.0.13+5 fails' },
  });
  const plan = await planTool(tool, {
    lookup: upstream(['17.0.18+8', '21.0.9+1', '21.0.10+7', '21.0.12+8', '21.0.13+5', '21.0.14+2', '25.0.1+8', '25.0.2+4', '27.0.0+35']),
    // A removed version is never built, recorded or not.
    record: [recordItem(tool, '21.0.12+8', 1, '21')],
    now,
  });
  assert.deepEqual(decisions(plan), [
    '17.0.18+8: skip (removed)',
    '21.0.9+1: skip (before from 21.0.12)',
    '21.0.10+7: publish (pinned in versions)',
    '21.0.12+8: skip (removed)',
    '21.0.13+5: skip (removed)',
    '21.0.14+2: publish (revision 2)',
    '25.0.1+8: publish (revision 3)',
    '25.0.2+4: skip (line stopped)',
    '27.0.0+35: publish (new)',
  ]);
  assert.deepEqual(plan.versions.filter((v) => v.decision === 'publish').map((v) => v.tag), [
    'java-21.0.10-7-r1', 'java-21.0.14-2-r2', 'java-25.0.1-8-r3', 'java-27.0.0-35-r1',
  ]);
});

test('every build of the same X.Y.Z is kept and ordered; identity is the exact string', async () => {
  const plan = await planTool(java({ 21: { from: '21.0.12' } }), {
    lookup: upstream(['21.0.12+101.0.LTS', '21.0.11+10.0.LTS', '21.0.12+8.0.LTS', '21.0.12+8.0.LTS']),
    now,
  });
  assert.deepEqual(decisions(plan), [
    '21.0.11+10.0.LTS: skip (before from 21.0.12)',
    '21.0.12+8.0.LTS: publish (new)',
    '21.0.12+101.0.LTS: publish (new)',
  ]);
});

test('versions newer than minAge wait; a line can override minAge; pinned versions never wait', async () => {
  const recent = '2026-10-14T06:00:00Z';
  const tool = java({ 21: { from: '21.0.12' }, 25: { from: '25.0.4', minAge: '1 hour' }, 26: { versions: ['26.0.1+8'] }, '*': { from: '27.0.0' } });
  const plan = await planTool(tool, { lookup: upstream(['21.0.13+5', '25.0.5+3', '26.0.1+8', '27.0.1+2'], recent), now });
  assert.deepEqual(decisions(plan), [
    '21.0.13+5: wait (released less than 1 day ago)',
    '25.0.5+3: publish (new)',
    '26.0.1+8: publish (pinned in versions)',
    '27.0.1+2: wait (released less than 1 day ago)',
  ]);
});

test('unstable versions are skipped by the tool versioning, unless pinned', async () => {
  const node = parseToolDefinition('node', {
    source: { datasource: 'node-version', versioning: 'semver' },
    verify: { sha256: true },
    publish: { lines: { 26: { from: '26.11.0', versions: ['26.0.0-rc.1'] }, '*': { from: '27.0.0' } } },
  });
  const plan = await planTool(node, { lookup: upstream(['27.1.0', '26.0.0-rc.1', '26.11.1', '27.0.0', '27.1.0-rc.1']), now });
  assert.deepEqual(decisions(plan), [
    '26.0.0-rc.1: publish (pinned in versions)',
    '26.11.1: publish (new)',
    '27.0.0: publish (new)',
    '27.1.0-rc.1: skip (unstable)',
    '27.1.0: publish (new)',
  ]);
});

// A java tool whose upstream versions are looked up per platform, from x64 and aarch64 version lists.
const perArchJava = (lines, perArch, lookups = []) => {
  const tool = parseToolDefinition('java', {
    source: { datasource: 'java-version', packageName: 'java-jdk?os=linux&architecture={arch}' },
    verify: { sha256: true },
    publish: { lines },
    install: { archFolders: { amd64: 'x64', arm64: 'aarch64' } },
  });
  const names = { x64: 'java-jdk?os=linux&architecture=x64', aarch64: 'java-jdk?os=linux&architecture=aarch64' };
  const lookup = async (config) => {
    lookups.push(config);
    const arch = Object.keys(names).find((a) => names[a] === config.packageName);
    return { releases: perArch[arch].map((version) => ({ version, releaseTimestamp: old })) };
  };
  return { tool, lookup, names };
};

test('with {arch} in the package name, a version missing on one platform is published on the others', async () => {
  const lookups = [];
  const { tool, lookup, names } = perArchJava({ 21: { from: '21.0.12', versions: ['21.0.11+9'] } }, { x64: ['21.0.11+9', '21.0.12+8', '21.0.13+5'], aarch64: ['21.0.12+8'] }, lookups);
  const plan = await planTool(tool, { lookup, now });
  // One lookup per platform, with the tool cache arch folder in place of {arch}; the order does not matter.
  assert.deepEqual(lookups.map((c) => `${c.datasource} ${c.packageName}`).sort(), Object.values(names).map((name) => `java-version ${name}`).sort());
  assert.deepEqual(decisions(plan), ['21.0.11+9: publish (pinned in versions)', '21.0.12+8: publish (new)', '21.0.13+5: publish (new)']);
  assert.deepEqual(plan.versions[2], {
    version: '21.0.13+5', decision: 'publish', reason: 'new', line: '21', revision: 1, tag: 'java-21.0.13-5-r1', platforms: ['linux/amd64'], missing: ['linux/arm64'], released: old.replace('Z', '.000Z'),
  });
  assert.deepEqual(plan.versions[1].platforms, ['linux/amd64', 'linux/arm64']);
  assert.equal(plan.versions[1].missing, undefined);
});

test('a platform upstream adds is the next revision, which builds it and reuses the recorded platforms', async () => {
  const { tool, lookup } = perArchJava({ 21: { from: '21.0.12' } }, { x64: ['21.0.12+8', '21.0.13+5', '21.0.14+2'], aarch64: ['21.0.12+8', '21.0.13+5'] });
  const record = [
    recordItem(tool, '21.0.12+8', 1, '21', { platforms: ['linux/amd64'] }),
    recordItem(tool, '21.0.13+5', 1, '21'),
    recordItem(tool, '21.0.14+2', 1, '21', { platforms: ['linux/amd64'] }),
  ];
  const plan = await planTool(tool, { lookup, record, now });
  assert.deepEqual(decisions(plan), [
    '21.0.12+8: publish (adds linux/arm64 to java-21.0.12-8-r1)',
    '21.0.13+5: skip (published)',
    '21.0.14+2: skip (published)',
  ]);
  assert.deepEqual(plan.versions[0], {
    version: '21.0.12+8', decision: 'publish', reason: 'adds linux/arm64 to java-21.0.12-8-r1', line: '21', revision: 2, tag: 'java-21.0.12-8-r2', platforms: ['linux/arm64'], reuse: 'java-21.0.12-8-r1',
  });
  // Published without a platform upstream still lacks: tracked, with what the completeness check reports.
  assert.deepEqual(plan.versions[2], {
    version: '21.0.14+2', decision: 'skip', reason: 'published', line: '21', revision: 1, tag: 'java-21.0.14-2-r1', platforms: ['linux/amd64'], missing: ['linux/arm64'], released: old.replace('Z', '.000Z'),
  });
});

test('a platform added once the install block changed builds every platform again: reused layers would keep the old path', async () => {
  const { lookup } = perArchJava({ 21: { from: '21.0.12' } }, { x64: ['21.0.12+8'], aarch64: ['21.0.12+8'] });
  const relocated = parseToolDefinition('java', {
    source: { datasource: 'java-version', packageName: 'java-jdk?os=linux&architecture={arch}' },
    verify: { sha256: true },
    publish: { lines: { 21: { from: '21.0.12' } } },
    install: { cacheFolder: 'Java_Temurin-Hotspot_jdk', archFolders: { amd64: 'x64', arm64: 'aarch64' } },
  });
  const record = [recordItem(java({ 21: { from: '21.0.12' } }), '21.0.12+8', 1, '21', { platforms: ['linux/amd64'] })];
  const plan = await planTool(relocated, { lookup, record, now });
  assert.deepEqual(plan.versions, [
    {
      version: '21.0.12+8',
      decision: 'publish',
      reason: 'adds linux/arm64 to java-21.0.12-8-r1, every platform built again: its install block changed',
      line: '21',
      revision: 2,
      tag: 'java-21.0.12-8-r2',
      platforms: ['linux/amd64', 'linux/arm64'],
    },
  ]);
});

test('a manual revision builds every platform only when above the recorded one', async () => {
  // r2 added linux/arm64 to r1; a manual revision 2 is that one, recorded already; 3 builds every platform again.
  const record = [recordItem(java({ 21: { from: '21.0.12' } }), '21.0.12+8', 2, '21')];
  const plan = (revision) => planTool(java({ 21: { from: '21.0.12', revisions: { '21.0.12+8': revision } } }), { lookup: upstream(['21.0.12+8']), record, now });
  assert.deepEqual((await plan(2)).versions, [{ version: '21.0.12+8', decision: 'skip', reason: 'published', line: '21', revision: 2, tag: 'java-21.0.12-8-r2', platforms: ['linux/amd64', 'linux/arm64'] }]);
  assert.deepEqual((await plan(3)).versions, [
    { version: '21.0.12+8', decision: 'publish', reason: 'revision 3', line: '21', revision: 3, tag: 'java-21.0.12-8-r3', platforms: ['linux/amd64', 'linux/arm64'] },
  ]);
});

test('a recorded version is published already; a revision bump plans the new tag; a tag without a record is planned again', async () => {
  // java-21.0.11-9-r1 may exist in the registry, pushed by a run whose record commit failed: without a record it is not
  // published, and the plan builds it again (PLAN.md D3).
  const tool = java({ 21: { from: '21.0.11', revisions: { '21.0.13+5': 2 } }, '*': { from: '27.0.0' } });
  const record = [recordItem(tool, '21.0.12+8', 1, '21'), recordItem(tool, '21.0.13+5', 1, '21')];
  const plan = await planTool(tool, { lookup: upstream(['21.0.11+9', '21.0.12+8', '21.0.13+5', '27.0.0+35']), record, now });
  assert.deepEqual(decisions(plan), [
    '21.0.11+9: publish (new)',
    '21.0.12+8: skip (published)',
    '21.0.13+5: publish (revision 2)',
    '27.0.0+35: publish (new)',
  ]);
});

test('the plan reads git only: it sends no registry request', async () => {
  // Its module graph never loads the registry client, and a plan makes no request of its own.
  const imports = async (file, seen = new Set()) => {
    if (seen.has(file.href)) return seen;
    seen.add(file.href);
    const source = await readFile(file, 'utf8');
    for (const [, path] of source.matchAll(/^import .* from '(\.{1,2}\/[^']+)';$/gm)) await imports(new URL(path, file), seen);
    return seen;
  };
  const graph = [...(await imports(new URL('../plan.mjs', import.meta.url)))].map((href) => href.split('/scripts/')[1]);
  assert.ok(graph.includes('lib/plan.mjs') && graph.includes('lib/repository.mjs'), graph.join(', '));
  assert.deepEqual(graph.filter((file) => /registry|oci-layout/.test(file)), []);
  const { fetch } = globalThis;
  globalThis.fetch = () => assert.fail('the plan sent a request');
  try {
    const tool = java({ 21: { from: '21.0.12' } });
    const plan = await planTool(tool, { lookup: upstream(['21.0.12+8']), record: [recordItem(tool, '21.0.12+8', 1, '21')], now });
    assert.deepEqual(decisions(plan), ['21.0.12+8: skip (published)']);
  } finally {
    globalThis.fetch = fetch;
  }
});

test('planning twice with the same records and upstream builds nothing the second time', async () => {
  const tool = java({ 21: { from: '21.0.12' } });
  const lookup = upstream(['21.0.12+8', '21.0.13+5']);
  const first = await planTool(tool, { lookup, now });
  const builds = first.versions.filter((v) => v.decision === 'publish');
  assert.deepEqual(builds.map((v) => v.tag), ['java-21.0.12-8-r1', 'java-21.0.13-5-r1']);
  // The run pushes and records them.
  const record = builds.map((v) => recordItem(tool, v.version, v.revision, v.line, { platforms: v.platforms }));
  const second = await planTool(tool, { lookup, record, now });
  assert.deepEqual(second.versions.filter((v) => v.decision === 'publish'), []);
});

test('a failed upstream lookup is retried with backoff, so a transient error does not fail the plan (ADR 0012)', async () => {
  const answers = [null, new Error('ECONNRESET'), { releases: [{ version: '27.0.0+35', releaseTimestamp: old }] }];
  const lookup = async () => {
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const plan = await planTool(java({ '*': { from: '27.0.0' } }), { lookup, now, retryDelays: [0, 0] });
  assert.deepEqual(decisions(plan), ['27.0.0+35: publish (new)']);
});

test('upstream outages that persist past the retries fail the plan, never read as "no versions"', async () => {
  const tool = java({ '*': { from: '27.0.0' } });
  const plan = (options) => planTool(tool, { lookup: upstream(['27.0.0+35']), now, retryDelays: [0], ...options });
  // Renovate's getPkgReleases returns null when a lookup fails.
  await assert.rejects(plan({ lookup: async () => null }), { message: 'java: no upstream versions from java-version java (lookup failed or empty)' });
  await assert.rejects(plan({ lookup: async () => ({ releases: [] }) }), { message: 'java: no upstream versions from java-version java (lookup failed or empty)' });
  await assert.rejects(plan({ lookup: async () => { throw new Error('ECONNRESET'); } }), { message: 'ECONNRESET' });
});

test('pinned versions and revisions must exist upstream', async () => {
  const tool = java({ 21: { versions: ['21.0.10+7'], revisions: { '21.0.11+9': 2 } }, '*': { from: '27.0.0' } });
  await assert.rejects(planTool(tool, { lookup: upstream(['21.0.12+8', '27.0.0+35']), now }), {
    message: 'java: not found upstream: 21.0.10+7, 21.0.11+9',
  });
});

test('a version without a release date cannot wait for minAge: it is published and the reason says so', async () => {
  const lookup = async () => ({ releases: [{ version: '27.0.1+0' }] });
  const plan = await planTool(java({ '*': { from: '27.0.0' } }), { lookup, now });
  assert.deepEqual(decisions(plan), ['27.0.1+0: publish (new, no release date: minAge not applied)']);
});

test('the plan links the upstream project, its source repository first, for the tool releases', async () => {
  const plan = (result) => planTool(java({ '*': { from: '27.0.0' } }), { lookup: async () => ({ releases: [{ version: '27.0.0+35', releaseTimestamp: old }], ...result }), now });
  assert.equal((await plan({ sourceUrl: 'https://github.com/adoptium/jdk', homepage: 'https://adoptium.net' })).upstream, 'https://github.com/adoptium/jdk');
  assert.equal((await plan({ homepage: 'https://adoptium.net' })).upstream, 'https://adoptium.net');
  assert.equal((await plan({})).upstream, null);
});
