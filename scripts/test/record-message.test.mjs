// The record commit message of the commit job (scripts/record-message.sh): what release-please reads from each record commit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordJson } from '../lib/contract.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { recordItem } from './record-item.mjs';

const MESSAGE = fileURLToPath(new URL('../record-message.sh', import.meta.url));

const node = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.13.1' } } } });
const jq = parseToolDefinition('jq', { source: { datasource: 'github-releases' }, verify: { sha256: true }, publish: { lines: { 1: { from: '1.8.2' } } }, install: { addToPath: 'bin' } });
const amd64 = { platforms: ['linux/amd64'] };

let repo;
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const write = (tool, items) => writeFile(join(repo, `published/${tool}.json`), recordJson(items));
const message = (...paths) => execFileSync(MESSAGE, paths, { cwd: repo, encoding: 'utf8' });

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'infra-tools-record-message-'));
  git('init', '--quiet');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  await mkdir(join(repo, 'published'));
  await write('node', [recordItem(node, '26.13.1', 1, '26', amd64), recordItem(node, '26.13.2', 1, '26')]);
  git('add', '--all');
  git('commit', '--quiet', '--message', 'records');
});

afterEach(() => rm(repo, { recursive: true, force: true }));

test('the record commit has one changelog entry per version: the first as subject, the others as nested commits', async () => {
  await write('jq', [recordItem(jq, '1.8.2', 1, '1', amd64)]);
  await write('node', [recordItem(node, '26.13.1', 2, '26'), recordItem(node, '26.13.2', 2, '26'), recordItem(node, '26.14.0', 1, '26')]);
  assert.equal(message('published/jq.json', 'published/node.json'), [
    'feat(jq): publish 1.8.2 for amd64',
    '',
    'BEGIN_NESTED_COMMIT',
    'feat(node): publish 26.13.1 for arm64 (r2)',
    'END_NESTED_COMMIT',
    'BEGIN_NESTED_COMMIT',
    'fix(node): republish 26.13.2 (r2)',
    'END_NESTED_COMMIT',
    'BEGIN_NESTED_COMMIT',
    'feat(node): publish 26.14.0',
    'END_NESTED_COMMIT',
    '',
  ].join('\n'));
});

test('one new version is the subject alone; a record without a new version or revision gives no message, so no commit', async () => {
  await write('node', [recordItem(node, '26.13.1', 1, '26', amd64), recordItem(node, '26.13.2', 1, '26'), recordItem(node, '26.14.0', 1, '26')]);
  assert.equal(message('published/node.json'), 'feat(node): publish 26.14.0\n');
  git('checkout', '--quiet', 'published/node.json');
  assert.equal(message('published/node.json'), '');
  assert.equal(message(), '');
});
