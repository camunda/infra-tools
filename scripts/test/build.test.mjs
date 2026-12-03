import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { buildTarget, pushBuild, upstreamChange, upstreamDigests } from '../lib/build.mjs';
import { parseRecord, recordJson } from '../lib/contract.mjs';
import { sha256 } from '../lib/oci.mjs';
import { mergeRecord } from '../lib/record.mjs';
import { Registry } from '../lib/registry.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { FakeRegistry, TOKEN } from './fake-registry.mjs';
import { writeLayout } from './oci-layout-fixture.mjs';
import { recordItem } from './record-item.mjs';

const java = parseToolDefinition('java', {
  source: { datasource: 'java-version' },
  verify: { sha256: true },
  publish: { lines: { 21: { versions: ['21.0.12+8'], revisions: { '21.0.12+8': 2 } } } },
  install: { cacheFolder: 'Java_Temurin-Hotspot_jdk', archFolders: { amd64: 'x64', arm64: 'aarch64' } },
});
const maven = parseToolDefinition('maven', {
  source: { datasource: 'maven' },
  verify: { sha256: true },
  publish: { lines: { 3.9: { versions: ['3.9.16'] }, '*': { from: '3.10.0' } } },
  install: { addToPath: 'bin' },
  test: { packages: ['openjdk-21-jre-headless', 'libatomic1'] },
  removed: { versions: ['3.9.15', '3.10.1'], reason: '3.9.15 fails; 3.10.1 withdrawn' },
});

test('a build target names the tool image tag and the build arguments of one tool version', () => {
  assert.deepEqual(buildTarget(maven, '3.9.16'), {
    tool: 'maven',
    version: '3.9.16',
    line: '3.9',
    revision: 1,
    tag: 'maven-3.9.16-r1',
    args: {
      TOOL: 'maven',
      VERSION: '3.9.16',
      FOLDER_VERSION: '3.9.16',
      CACHE_FOLDER: 'maven',
      ARCH_FOLDERS: 'amd64=x64 arm64=arm64',
      TEST_PACKAGES: 'openjdk-21-jre-headless libatomic1',
      VERIFY: 'sha256',
      ATTESTATION_IDENTITY: '',
      ATTESTATION_FROM: '',
    },
  });
});

test('a build target writes build metadata as - and carries the revision of its line', () => {
  const target = buildTarget(java, '21.0.12+8');
  assert.equal(target.tag, 'java-21.0.12-8-r2');
  assert.deepEqual(target.args, {
    TOOL: 'java',
    VERSION: '21.0.12+8',
    FOLDER_VERSION: '21.0.12-8',
    CACHE_FOLDER: 'Java_Temurin-Hotspot_jdk',
    ARCH_FOLDERS: 'amd64=x64 arm64=aarch64',
    TEST_PACKAGES: '',
    VERIFY: 'sha256',
    ATTESTATION_IDENTITY: '',
    ATTESTATION_FROM: '',
  });
});

test('a build target passes the checks of its version, attestation from its from on with the signer of that version', () => {
  const jq = parseToolDefinition('jq', {
    source: { datasource: 'github-releases', packageName: 'jqlang/jq' },
    publish: { lines: { 1: { from: '1.8.1' } } },
    verify: { sha256: true, gpg: true, attestation: { from: '1.8.2', identity: 'https://github.com/jqlang/jq/.github/workflows/ci.yml@refs/tags/jq-{version}' } },
    install: { addToPath: 'bin' },
  });
  const checks = (version) => (({ VERIFY, ATTESTATION_IDENTITY, ATTESTATION_FROM }) => ({ VERIFY, ATTESTATION_IDENTITY, ATTESTATION_FROM }))(buildTarget(jq, version).args);
  assert.deepEqual(checks('1.8.1'), { VERIFY: 'sha256 gpg', ATTESTATION_IDENTITY: '', ATTESTATION_FROM: '1.8.2' });
  assert.deepEqual(checks('1.8.2'), {
    VERIFY: 'sha256 gpg attestation',
    ATTESTATION_IDENTITY: 'https://github.com/jqlang/jq/.github/workflows/ci.yml@refs/tags/jq-1.8.2',
    ATTESTATION_FROM: '1.8.2',
  });
  const unchecked = parseToolDefinition('gcloud', { source: { datasource: 'custom' }, publish: { lines: { '*': { from: '1.0.0' } } }, verify: { none: 'no checksum published' } });
  assert.equal(buildTarget(unchecked, '1.0.0').args.VERIFY, '');
});

test('a build target takes the plan\'s revision, above its line\'s once a platform was added', () => {
  const target = buildTarget(java, '21.0.12+8', { revision: 3 });
  assert.deepEqual([target.revision, target.tag], [3, 'java-21.0.12-8-r3']);
});

test('only versions the tool definition publishes have a build target', () => {
  assert.throws(() => buildTarget(maven, '3.8.9'), { message: 'tools/maven/tool.json: maven 3.8.9 is in no version line' });
  assert.throws(() => buildTarget(maven, '3.9.15'), { message: 'tools/maven/tool.json: maven 3.9.15 is removed: 3.9.15 fails; 3.10.1 withdrawn' });
  assert.throws(() => buildTarget(maven, '3.10.1'), { message: 'tools/maven/tool.json: maven 3.10.1 is removed: 3.9.15 fails; 3.10.1 withdrawn' });
});

test('a line publishes its pinned versions and its versions from its from on, nothing else', () => {
  assert.throws(() => buildTarget(maven, '3.9.14'), { message: 'tools/maven/tool.json: maven 3.9.14 is not published by line 3.9' });
  assert.throws(() => buildTarget(maven, '3.9.17'), { message: 'tools/maven/tool.json: maven 3.9.17 is not published by line 3.9' });
  assert.equal(buildTarget(maven, '3.11.0').tag, 'maven-3.11.0-r1');
  assert.equal(buildTarget(java, '21.0.12+8').line, '21');
});

test('a dry run also builds a recorded version the tool definition no longer publishes, with its recorded line and revision', () => {
  const recorded = recordItem(maven, '3.8.9', 2, '3.8');
  const target = buildTarget(maven, '3.8.9', { recorded });
  assert.deepEqual([target.line, target.revision, target.tag], ['3.8', 2, 'maven-3.8.9-r2']);
  assert.equal(buildTarget(maven, '3.9.16', { recorded: recordItem(maven, '3.9.16', 1, '3.9') }).tag, 'maven-3.9.16-r1');
  // Removed versions are never built, recorded or not.
  assert.throws(() => buildTarget(maven, '3.10.1', { recorded: recordItem(maven, '3.10.1', 1, '*') }), { message: 'tools/maven/tool.json: maven 3.10.1 is removed: 3.9.15 fails; 3.10.1 withdrawn' });
});

let work;
before(async () => {
  work = await mkdtemp(join(tmpdir(), 'infra-tools-build-'));
});
after(() => rm(work, { recursive: true, force: true }));

test('the upstream digests come from the platform-split export of the upstream stage, null without a checksum', async () => {
  const dir = join(work, 'node-26.14.0-r1.upstream');
  const digest = sha256(Buffer.from('node-v26.14.0-linux-x64.tar.xz'));
  await mkdir(join(dir, 'linux_amd64'), { recursive: true });
  await mkdir(join(dir, 'linux_arm64'), { recursive: true });
  await writeFile(join(dir, 'linux_amd64', 'upstream'), `${digest}\n`);
  await writeFile(join(dir, 'linux_arm64', 'upstream'), '');
  assert.deepEqual(await upstreamDigests(dir, ['linux/amd64', 'linux/arm64']), { 'linux/amd64': digest, 'linux/arm64': null });
  // No export at all (no upstream stage): null for every platform.
  assert.deepEqual(await upstreamDigests(join(work, 'none'), ['linux/amd64']), { 'linux/amd64': null });
  await writeFile(join(dir, 'linux_arm64', 'upstream'), 'md5:abc');
  await assert.rejects(upstreamDigests(dir, ['linux/arm64']), { message: `${dir}: linux/arm64 upstream digest "md5:abc" is not sha256:<hex>` });
});

let fake;
let registry;
beforeEach(async () => {
  await fake?.stop();
  fake = new FakeRegistry();
  await fake.start();
  registry = new Registry(fake.repository, { token: TOKEN, scheme: 'http' });
});
after(() => fake.stop());

const node = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.14.0' } } } });
const publishedAt = '2026-12-02T00:00:00.000Z';
const target = (revision = 1) => buildTarget(node, '26.14.0', { revision });

// A build of node 26.14.0: its OCI layout (as Bake writes it) and upstream digests.
async function built(name, { platforms, content = name } = {}) {
  const dir = join(work, name);
  await rm(dir, { recursive: true, force: true });
  const layout = await writeLayout(dir, { tool: 'node 26.14.0', platforms, content });
  return { dir, layout, upstream: Object.fromEntries(Object.keys(layout.platforms).map((a) => [`linux/${a}`, sha256(Buffer.from(`node ${a}`))])) };
}

test('a push records what the build pushed: per platform its manifest, layer and upstream digests, from the layout', async () => {
  const { dir, layout, upstream } = await built('push');
  const lines = [];
  const pushed = await pushBuild({ registry, tool: node, target: target(), dir, record: [], upstream, publishedAt, log: (l) => lines.push(l) });
  assert.equal(pushed.index, layout.index);
  assert.equal(await registry.digest('node-26.14.0-r1'), layout.index);
  assert.deepEqual(pushed.item.platforms['linux/arm64'], {
    archFolder: 'arm64',
    manifest: layout.platforms.arm64.manifest.digest,
    digest: layout.platforms.arm64.layer,
    size: layout.platforms.arm64.size,
    mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
    upstream: upstream['linux/arm64'],
  });
  assert.deepEqual(parseRecord('node', recordJson([pushed.item])), [pushed.item]);
  assert.deepEqual(lines, [], 'a new tag replaces nothing');
});

test('a tag without a record is overwritten, its replaced digest logged; a recorded one is never pushed again', async () => {
  fake.addToolImage('node-26.14.0-r1', { 'linux/amd64': Buffer.from('earlier run'), 'linux/arm64': Buffer.from('earlier run') });
  const replaced = await registry.digest('node-26.14.0-r1');
  const { dir, layout, upstream } = await built('overwrite');
  const lines = [];
  const pushed = await pushBuild({ registry, tool: node, target: target(), dir, record: [], upstream, publishedAt, log: (l) => lines.push(l) });
  assert.deepEqual(lines, [`${fake.repository}:node-26.14.0-r1 exists without a record: overwritten, it was ${replaced}`]);
  assert.equal(await registry.digest('node-26.14.0-r1'), layout.index);

  const requests = fake.requests.length;
  await assert.rejects(pushBuild({ registry, tool: node, target: target(1), dir, record: [pushed.item], upstream, publishedAt }), {
    message: 'node 26.14.0 is recorded at r1 (node-26.14.0-r1); published tool images never change: bump the revision above it',
  });
  // Nor an older revision of a version recorded at a higher one.
  await assert.rejects(pushBuild({ registry, tool: node, target: target(1), dir, record: [recordItem(node, '26.14.0', 2, '26')], upstream, publishedAt }), {
    message: 'node 26.14.0 is recorded at r2 (node-26.14.0-r2); published tool images never change: bump the revision above it',
  });
  assert.equal(fake.requests.length, requests, 'refused before any registry request');
  assert.equal(await registry.digest('node-26.14.0-r1'), layout.index);
});

test('a revision that adds a platform pushes it and reuses the recorded platforms by their manifest digests', async () => {
  const r1 = await built('r1', { platforms: ['amd64'] });
  const first = await pushBuild({ registry, tool: node, target: target(1), dir: r1.dir, record: [], upstream: r1.upstream, publishedAt });
  const r2 = await built('r2', { platforms: ['arm64'] });
  const second = await pushBuild({ registry, tool: node, target: target(2), dir: r2.dir, record: [first.item], reuse: 'node-26.14.0-r1', upstream: r2.upstream, publishedAt });
  const index = fake.manifest('node-26.14.0-r2');
  assert.deepEqual(index.manifests.map((d) => [d.platform.architecture, d.digest]), [['amd64', first.item.platforms['linux/amd64'].manifest], ['arm64', r2.layout.platforms.arm64.manifest.digest]]);
  assert.equal(index.manifests[0].size, r1.layout.platforms.amd64.manifest.size);
  assert.equal(second.index, await registry.digest('node-26.14.0-r2'));
  assert.deepEqual(second.item.platforms, { 'linux/amd64': first.item.platforms['linux/amd64'], 'linux/arm64': { ...second.item.platforms['linux/arm64'], manifest: r2.layout.platforms.arm64.manifest.digest } });
  // Only by the recorded tag of the version, with its layout.
  await assert.rejects(pushBuild({ registry, tool: node, target: target(2), dir: r2.dir, record: [first.item], reuse: 'node-26.13.1-r1', upstream: r2.upstream, publishedAt }), {
    message: 'node-26.13.1-r1: not the record item of node 26.14.0, nothing to reuse',
  });
  const relocated = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.14.0' } } }, install: { cacheFolder: 'Node' } });
  await assert.rejects(pushBuild({ registry, tool: relocated, target: target(2), dir: r2.dir, record: [first.item], reuse: 'node-26.14.0-r1', upstream: r2.upstream, publishedAt }), {
    message: 'node-26.14.0-r1: built with another install block, its platforms cannot be reused: build every platform',
  });
});

test('a reused manifest the registry serves with other bytes than its recorded digest fails the push', async () => {
  const r1 = await built('swap-r1', { platforms: ['amd64'] });
  const first = await pushBuild({ registry, tool: node, target: target(1), dir: r1.dir, record: [], upstream: r1.upstream, publishedAt });
  const swapped = structuredClone(first.item);
  swapped.platforms['linux/amd64'].manifest = sha256(Buffer.from('another manifest'));
  fake.manifests.set(swapped.platforms['linux/amd64'].manifest, fake.manifests.get(first.item.platforms['linux/amd64'].manifest));
  const r2 = await built('swap-r2', { platforms: ['arm64'] });
  await assert.rejects(pushBuild({ registry, tool: node, target: target(2), dir: r2.dir, record: [swapped], reuse: 'node-26.14.0-r1', upstream: r2.upstream, publishedAt }), {
    message: `${fake.repository}@${swapped.platforms['linux/amd64'].manifest}: manifest does not match its digest`,
  });
  assert.equal(fake.manifests.has('node-26.14.0-r2'), false);
});

// A run pushes node 26.14.0 r1, then its record commit fails: the record stays empty, so the next run plans the version again,
// builds it (other bytes) and pushes it over the unrecorded tag; once recorded, nothing is pushed again (PLAN.md, reconciler).
test('a failed record commit is repaired by the next run, which overwrites the unrecorded tag', async () => {
  const first = await built('run-1', { content: 'first build' });
  await pushBuild({ registry, tool: node, target: target(), dir: first.dir, record: [], upstream: first.upstream, publishedAt });
  const record = []; // the commit failed
  const second = await built('run-2', { content: 'second build' });
  const lines = [];
  const pushed = await pushBuild({ registry, tool: node, target: target(), dir: second.dir, record, upstream: second.upstream, publishedAt, log: (l) => lines.push(l) });
  assert.match(lines[0], new RegExp(`node-26.14.0-r1 exists without a record: overwritten, it was ${first.layout.index}$`));
  assert.equal(await registry.digest('node-26.14.0-r1'), second.layout.index);
  const { items } = mergeRecord(record, [pushed.item]);
  assert.equal(items[0].platforms['linux/amd64'].digest, second.layout.platforms.amd64.layer, 'the record holds what the tag now serves');
  await assert.rejects(pushBuild({ registry, tool: node, target: target(), dir: second.dir, record: items, upstream: second.upstream, publishedAt }), /is recorded at r1/);
});

test('a rebuild must start from the upstream artifact its version was recorded with', () => {
  const recorded = { version: '26.14.0', tag: 'node-26.14.0-r1', platforms: { 'linux/amd64': { upstream: `sha256:${'a'.repeat(64)}` }, 'linux/arm64': { upstream: null } } };
  const record = [{ version: '26.13.1', tag: 'node-26.13.1-r1', platforms: { 'linux/amd64': { upstream: `sha256:${'d'.repeat(64)}` } } }, recorded];
  assert.equal(upstreamChange(record, '26.14.0', { 'linux/amd64': `sha256:${'a'.repeat(64)}`, 'linux/arm64': `sha256:${'b'.repeat(64)}` }), null);
  assert.deepEqual(upstreamChange(record, '26.14.0', { 'linux/amd64': `sha256:${'c'.repeat(64)}` }), { tag: 'node-26.14.0-r1', platforms: ['linux/amd64'] });
  assert.equal(upstreamChange(record, '26.15.0', { 'linux/amd64': `sha256:${'c'.repeat(64)}` }), null, 'not recorded: nothing to compare');
});

// build.mjs pushes a new revision of a recorded version (a manual revision, a platform added): its upstream digests are checked
// against the record all the same, which the dry run's build target (recorded: for dry runs only) must not decide.
test('a new revision built for a push is checked against the upstream artifact of the recorded revision', () => {
  const record = [{ version: '1.8.2', tag: 'jq-1.8.2-r2', revision: 2, platforms: { 'linux/arm64': { upstream: `sha256:${'a'.repeat(64)}` } } }];
  const target = buildTarget(parseToolDefinition('jq', { source: { datasource: 'github-releases' }, verify: { sha256: true }, publish: { lines: { 1: { from: '1.8.2', revisions: { '1.8.2': 3 } } } } }), '1.8.2');
  assert.equal(target.revision, 3);
  assert.deepEqual(upstreamChange(record, target.version, { 'linux/arm64': `sha256:${'0'.repeat(64)}` }), { tag: 'jq-1.8.2-r2', platforms: ['linux/arm64'] });
});
