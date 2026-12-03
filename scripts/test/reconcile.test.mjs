import assert from 'node:assert/strict';
import { test } from 'node:test';
import { latePlatforms, recordRun } from '../lib/reconcile.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { recordItem } from './record-item.mjs';

const node = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.11.1' } } } });
const maven = parseToolDefinition('maven', { source: { datasource: 'maven' }, verify: { sha256: true }, publish: { lines: { 3.9: { from: '3.9.16' } } }, install: { addToPath: 'bin' } });
const now = '2026-10-14T00:00:00.000Z';

// What a build job of the run pushed (scripts/build.mjs --record).
const pushed = (tool, version, revision, line, options) => ({ tool: tool.name, item: recordItem(tool, version, revision, line, { publishedAt: now, ...options }), index: 'sha256:index', commit: 'abc123' });

test('a run records what its builds pushed: new versions and higher revisions, in the records of their tools only', () => {
  const records = { node: [recordItem(node, '26.11.1', 1, '26'), recordItem(node, '26.11.2', 1, '26', { platforms: ['linux/amd64'] })], maven: [recordItem(maven, '3.9.16', 1, '3.9')] };
  const run = recordRun({ records, pushed: [pushed(node, '26.11.3', 1, '26'), pushed(node, '26.11.2', 2, '26')] });
  assert.deepEqual(Object.keys(run.records), ['node'], 'an unchanged record is not written');
  assert.deepEqual(run.records.node.map((i) => i.tag), ['node-26.11.1-r1', 'node-26.11.2-r2', 'node-26.11.3-r1']);
  assert.deepEqual(run.recorded.map((r) => r.item.tag), ['node-26.11.2-r2', 'node-26.11.3-r1']);

  const again = recordRun({ records: { ...records, ...run.records }, pushed: [pushed(node, '26.11.3', 1, '26'), pushed(node, '26.11.2', 2, '26')] });
  assert.deepEqual([again.records, again.recorded], [{}, []], 'recording again changes nothing');
});

test('a pushed item of an unknown tool or breaking the contract records nothing', () => {
  const records = { node: [] };
  assert.throws(() => recordRun({ records, pushed: [pushed(node, '26.11.3', 1, '26'), pushed(maven, '3.9.16', 1, '3.9')] }), { message: 'maven-3.9.16-r1: unknown tool maven' });
  const bad = pushed(node, '26.11.3', 1, '26');
  bad.item.platforms['linux/amd64'].digest = 'sha256:short';
  assert.throws(() => recordRun({ records, pushed: [bad] }), { message: 'node 26.11.3 linux/amd64: invalid digest' });
});

test('a platform upstream lacks for 7 days or more after the release, or with no release date, is reported', () => {
  const day = 24 * 60 * 60 * 1000;
  const at = Date.parse(now);
  const plans = {
    java: {
      tool: 'java',
      versions: [
        { version: '21.0.12+8', decision: 'skip', reason: 'published', missing: ['linux/arm64'], released: new Date(at - 8 * day).toISOString() },
        { version: '21.0.13+5', decision: 'publish', reason: 'new', missing: ['linux/arm64'], released: new Date(at - 6 * day).toISOString() },
        { version: '21.0.14+2', decision: 'publish', reason: 'new', missing: ['linux/arm64'], released: null },
        { version: '21.0.15+1', decision: 'skip', reason: 'published' },
      ],
    },
  };
  assert.deepEqual(latePlatforms(plans, at), [
    'java 21.0.12+8: not on linux/arm64 upstream, released 2026-10-06',
    'java 21.0.14+2: not on linux/arm64 upstream, no release date',
  ]);
});
