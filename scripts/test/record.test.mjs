import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRecord, recordJson } from '../lib/contract.mjs';
import { sha256 } from '../lib/oci.mjs';
import { mergeRecord, recordItem, sameLayout } from '../lib/record.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { recordItem as recorded } from './record-item.mjs';

const node = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.11.1' } } } });
const java = parseToolDefinition('java', {
  source: { datasource: 'java-version' },
  verify: { sha256: true },
  publish: { lines: { 21: { from: '21.0.12' } } },
  install: { cacheFolder: 'Java_Temurin-Hotspot_jdk', archFolders: { amd64: 'x64', arm64: 'aarch64' } },
});
const now = '2026-10-14T00:00:00.000Z';
const digest = (text) => sha256(Buffer.from(text));
const layer = (name) => ({ manifest: digest(`${name} manifest`), digest: digest(`${name} layer`), size: 42, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip' });

test('a record item holds the plan, the layout of the tool definition, and per platform what the build pushed', () => {
  const target = { version: '21.0.12+8', line: '21', revision: 1, tag: 'java-21.0.12-8-r1' };
  const built = { 'linux/arm64': layer('arm64'), 'linux/amd64': layer('amd64') };
  const item = recordItem(java, target, { built, upstream: { 'linux/amd64': digest('jdk x64'), 'linux/arm64': null }, publishedAt: now });
  assert.deepEqual(item, {
    version: '21.0.12+8',
    line: '21',
    folderVersion: '21.0.12-8',
    revision: 1,
    tag: 'java-21.0.12-8-r1',
    cacheFolder: 'Java_Temurin-Hotspot_jdk',
    addToPath: null,
    platforms: {
      'linux/amd64': { archFolder: 'x64', ...layer('amd64'), upstream: digest('jdk x64') },
      'linux/arm64': { archFolder: 'aarch64', ...layer('arm64'), upstream: null },
    },
    publishedAt: now,
  });
  assert.deepEqual(parseRecord('java', recordJson([item])), [item], 'a valid record');
});

test('a new revision lists the platforms it reuses as recorded', () => {
  const r1 = recorded(node, '26.11.2', 1, '26', { platforms: ['linux/amd64'] });
  const target = { version: '26.11.2', line: '26', revision: 2, tag: 'node-26.11.2-r2' };
  const item = recordItem(node, target, { built: { 'linux/arm64': layer('arm64') }, reused: r1.platforms, publishedAt: now });
  assert.deepEqual(Object.keys(item.platforms), ['linux/amd64', 'linux/arm64']);
  assert.equal(item.platforms['linux/amd64'], r1.platforms['linux/amd64']);
  assert.equal(item.platforms['linux/arm64'].upstream, null, 'no upstream digest given');
});

test('a record item that breaks the contract is never written', () => {
  const target = { version: '26.11.2', line: '26', revision: 1, tag: 'node-26.11.2-r2' };
  assert.throws(() => recordItem(node, target, { built: { 'linux/amd64': layer('amd64') }, publishedAt: now }), { message: 'node 26.11.2: tag must be node-26.11.2-r1' });
  assert.throws(() => recordItem(node, { ...target, tag: 'node-26.11.2-r1' }, { built: {}, publishedAt: now }), /platforms must be some of/);
  assert.throws(() => recordItem(node, { ...target, tag: 'node-26.11.2-r1' }, { built: { 'linux/amd64': layer('amd64') }, upstream: { 'linux/amd64': 'md5:x' }, publishedAt: now }), /invalid upstream/);
});

test('merging adds new versions and higher revisions, and leaves recorded revisions as they are', () => {
  const items = [recorded(node, '26.11.1', 1, '26'), recorded(node, '26.11.2', 2, '26')];
  const pushed = [recorded(node, '26.11.3', 1, '26', { publishedAt: now }), recorded(node, '26.11.1', 2, '26', { publishedAt: now }), recorded(node, '26.11.2', 2, '26', { publishedAt: now })];
  const merged = mergeRecord(items, pushed);
  assert.deepEqual(merged.items.map((i) => `${i.version} r${i.revision}`), ['26.11.1 r2', '26.11.2 r2', '26.11.3 r1']);
  assert.equal(merged.items[1], items[1], 'a recorded revision is never replaced');
  assert.deepEqual(merged.recorded.map((i) => i.tag), ['node-26.11.1-r2', 'node-26.11.3-r1']);
  assert.deepEqual(mergeRecord(merged.items, pushed).recorded, [], 'merging again records nothing');
});

test('a record item has the layout of the tool definition until its install block changes', () => {
  const item = recorded(java, '21.0.12+8', 1, '21');
  assert.equal(sameLayout(java, item), true);
  const relocated = parseToolDefinition('java', { source: { datasource: 'java-version' }, verify: { sha256: true }, publish: { lines: { 21: { from: '21.0.12' } } }, install: { cacheFolder: 'Java_Temurin-Hotspot_jdk' } });
  assert.equal(sameLayout(relocated, item), false, 'arm64 folder aarch64 → arm64');
});
