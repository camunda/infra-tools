// The check of the records artifact in the commit job (scripts/check-records.sh), against artifacts as a compromised record
// job could write them: run in a repository whose published/ holds the records of main.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordJson } from '../lib/contract.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { recordItem } from './record-item.mjs';

const CHECK = fileURLToPath(new URL('../check-records.sh', import.meta.url));

const definitions = {
  node: { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.13.1' } } } },
  jq: { source: { datasource: 'github-releases' }, verify: { sha256: true }, publish: { lines: { 1: { from: '1.8.2' } } }, install: { addToPath: 'bin' } },
};
const node = parseToolDefinition('node', definitions.node);
const jq = parseToolDefinition('jq', definitions.jq);
const recorded = recordItem(node, '26.13.1', 1, '26');

let work;
let repo;
let artifact;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'infra-tools-check-records-'));
  repo = join(work, 'repo');
  artifact = join(work, 'artifact');
  for (const [name, definition] of Object.entries(definitions)) {
    await mkdir(join(repo, 'tools', name), { recursive: true });
    await writeFile(join(repo, 'tools', name, 'tool.json'), `${JSON.stringify(definition)}\n`);
  }
  await mkdir(join(repo, 'published'), { recursive: true });
  await writeFile(join(repo, 'published/node.json'), recordJson([recorded]));
  await mkdir(artifact);
});

afterEach(() => rm(work, { recursive: true, force: true }));

// Writes files to the artifact: JSON values as record files, strings as they are.
async function files(entries) {
  for (const [path, content] of Object.entries(entries)) {
    await mkdir(dirname(join(artifact, path)), { recursive: true });
    await writeFile(join(artifact, path), typeof content === 'string' ? content : recordJson(content));
  }
}

// Runs the check: { status, stdout, errors (stderr lines) }.
function check(dir = artifact) {
  try {
    return { status: 0, stdout: execFileSync(CHECK, [dir], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), errors: [] };
  } catch (err) {
    return { status: err.status, stdout: err.stdout, errors: err.stderr.trimEnd().split('\n') };
  }
}

const rejected = (result, ...errors) => {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '', 'no record file accepted');
  for (const e of errors) assert.ok(result.errors.includes(e), `${e} not in:\n${result.errors.join('\n')}`);
};

test('valid records are accepted: new versions, new tools and higher revisions, every recorded version kept', async () => {
  await files({ 'published/node.json': [recorded, recordItem(node, '26.14.0', 1, '26')], 'published/jq.json': [recordItem(jq, '1.8.2', 1, '1', { platforms: ['linux/amd64'] })] });
  assert.deepEqual(check(), { status: 0, stdout: 'published/jq.json\npublished/node.json\n', errors: [] });
  await files({ 'published/node.json': [recordItem(node, '26.13.1', 2, '26')] });
  assert.equal(check().status, 0);
});

test('a path outside published/ is rejected, and nothing is committed', async () => {
  await files({ 'published/node.json': [recorded], '.github/workflows/evil.yml': 'on: push\n', 'published/sub/node.json': [recorded], 'published/node_v2.json': [recorded], 'published/node.json.bak': [recorded], 'tools.json': '{}' });
  rejected(
    check(),
    '.github: a directory other than published/',
    '.github/workflows: a directory other than published/',
    '.github/workflows/evil.yml: not a record file published/<tool>.json',
    'published/sub: a directory other than published/',
    'published/sub/node.json: not a record file published/<tool>.json',
    'published/node_v2.json: not a record file published/<tool>.json',
    'published/node.json.bak: not a record file published/<tool>.json',
    'tools.json: not a record file published/<tool>.json',
    '8 error(s): nothing is committed',
  );
});

test('a symbolic link is rejected, as a file or as the published folder', async () => {
  await writeFile(join(work, 'elsewhere.json'), recordJson([recorded]));
  await mkdir(join(artifact, 'published'));
  await symlink(join(work, 'elsewhere.json'), join(artifact, 'published/node.json'));
  rejected(check(), 'published/node.json: a symbolic link');
  await rm(join(artifact, 'published'), { recursive: true });
  await mkdir(join(work, 'records'));
  await symlink(join(work, 'records'), join(artifact, 'published'));
  rejected(check(), 'published: a symbolic link');
  rejected(check(join(work, 'nothing')), `${join(work, 'nothing')}: not a directory`);
});

test('invalid JSON and anything but an array of version items are rejected', async () => {
  await files({ 'published/node.json': '[{"version": "26.13.1",', 'published/jq.json': '{"version": "1.8.2"}' });
  rejected(check(), 'published/node.json: invalid JSON', 'published/jq.json: not a JSON array');
  await rm(join(artifact, 'published'), { recursive: true });
  await files({ 'published/jq.json': '[42]' });
  rejected(check(), 'published/jq.json: an item is not an object');
  await rm(join(artifact, 'published'), { recursive: true });
  rejected(check(), `${artifact}: no record file`);
});

test('a version that could reach a path or a command is rejected', async () => {
  const versions = ['../../etc', '26..1', '-rc.1', '26.14.0;id', '26.14.0/x', ' 26', ''];
  await files({ 'published/jq.json': versions.map((version) => ({ ...recordItem(jq, '1.8.2', 1, '1'), version })) });
  rejected(check(), ...versions.map((v) => `published/jq.json: invalid version ${JSON.stringify(v)}`));
});

// jq's $ also matches before a trailing newline: the patterns are anchored at the very end.
test('a version, folder or digest with a trailing newline is rejected', async () => {
  const item = recordItem(jq, '1.8.2', 1, '1');
  const amd64 = item.platforms['linux/amd64'];
  await files({
    'published/jq.json': [
      { ...item, version: '1.8.2\n', folderVersion: '1.8.2\n', tag: 'jq-1.8.2\n-r1' },
      { ...item, version: '1.8.3', folderVersion: '1.8.3', tag: 'jq-1.8.3-r1', cacheFolder: 'jq\n' },
      { ...item, version: '1.8.4', folderVersion: '1.8.4', tag: 'jq-1.8.4-r1', platforms: { 'linux/amd64': { ...amd64, archFolder: 'x64\n' } } },
      { ...item, version: '1.8.5', folderVersion: '1.8.5', tag: 'jq-1.8.5-r1', platforms: { 'linux/amd64': { ...amd64, digest: `${amd64.digest}\n` } } },
    ],
  });
  rejected(
    check(),
    'published/jq.json: invalid version "1.8.2\\n"',
    'published/jq.json: jq 1.8.3: invalid cacheFolder',
    'published/jq.json: jq 1.8.4 linux/amd64: invalid archFolder',
    'published/jq.json: jq 1.8.5 linux/amd64: invalid digest',
  );
});

test('unexpected keys, tags, folders and digests are rejected', async () => {
  const item = recordItem(jq, '1.8.2', 1, '1');
  const amd64 = item.platforms['linux/amd64'];
  await files({
    'published/jq.json': [
      { ...item, version: '1.8.3', folderVersion: '1.8.3', tag: 'jq-1.8.3-r1', script: 'curl x | sh' },
      { ...item, version: '1.8.4', folderVersion: '1.8.4', tag: 'node-1.8.4-r1' },
      { ...item, version: '1.8.5', folderVersion: '1.8.5', tag: 'jq-1.8.5-r1', addToPath: '../../bin' },
      { ...item, version: '1.8.6', folderVersion: '1.8.6', tag: 'jq-1.8.6-r1', cacheFolder: '/opt' },
      { ...item, version: '1.8.7', folderVersion: '1.8.7', tag: 'jq-1.8.7-r1', platforms: { 'linux/amd64': { ...amd64, digest: 'sha256:abc' } } },
      { ...item, version: '1.8.8', folderVersion: '1.8.8', tag: 'jq-1.8.8-r1', platforms: { 'windows/amd64': amd64 } },
      { ...item, version: '1.8.9', folderVersion: '1.8.9', tag: 'jq-1.8.9-r1', platforms: { 'linux/amd64': { ...amd64, archFolder: '..' } } },
      { ...item, version: '1.8.10', folderVersion: '1.8.10', tag: 'jq-1.8.10-r0', revision: 0 },
    ],
  });
  rejected(
    check(),
    'published/jq.json: jq 1.8.3: unexpected keys',
    'published/jq.json: jq 1.8.4: invalid tag',
    'published/jq.json: jq 1.8.5: invalid addToPath',
    'published/jq.json: jq 1.8.6: invalid cacheFolder',
    'published/jq.json: jq 1.8.7 linux/amd64: invalid digest',
    'published/jq.json: jq 1.8.8: invalid platforms',
    'published/jq.json: jq 1.8.9 linux/amd64: invalid archFolder',
    'published/jq.json: jq 1.8.10: invalid revision',
  );
});

test('a record that drops, lowers or changes a recorded version is rejected: records are never trimmed', async () => {
  await files({ 'published/node.json': [recordItem(node, '26.14.0', 1, '26')] });
  rejected(check(), 'published/node.json: node 26.13.1: recorded, missing from the new record; records are never trimmed');
  await writeFile(join(repo, 'published/node.json'), recordJson([recordItem(node, '26.13.1', 2, '26')]));
  await files({ 'published/node.json': [recorded] });
  rejected(check(), 'published/node.json: node 26.13.1: r1 is below the recorded r2');
  await writeFile(join(repo, 'published/node.json'), recordJson([recorded]));
  await files({ 'published/node.json': [{ ...recorded, platforms: { 'linux/amd64': recorded.platforms['linux/arm64'] } }] });
  rejected(check(), 'published/node.json: node 26.13.1: r1 changed without a higher revision');
  await files({ 'published/node.json': [{ ...recorded, publishedAt: '2026-12-02T00:00:00.000Z' }] });
  rejected(check(), 'published/node.json: node 26.13.1: r1 changed without a higher revision');
});

test('a record of a tool the repository does not have is rejected', async () => {
  await files({ 'published/gcloud.json': [recordItem({ ...jq, name: 'gcloud' }, '550.0.0', 1, '*')] });
  rejected(check(), 'published/gcloud.json: unknown tool gcloud');
});

// The plan and the build never write another layout: a forged record would install a tool elsewhere, or put a folder on PATH.
test('a new item laid out otherwise than its tool definition says is rejected; recorded items keep the layout they had', async () => {
  const item = recordItem(jq, '1.8.3', 1, '1');
  const amd64 = item.platforms['linux/amd64'];
  await files({
    'published/node.json': [
      { ...recorded },
      { ...recordItem(node, '26.14.0', 1, '26'), cacheFolder: 'jq' },
      { ...recordItem(node, '26.14.1', 1, '26'), addToPath: 'bin' },
    ],
    'published/jq.json': [{ ...item, addToPath: 'bin/../..' }, { ...recordItem(jq, '1.8.4', 1, '1'), addToPath: 'sbin' }, { ...recordItem(jq, '1.8.5', 1, '1'), platforms: { 'linux/amd64': { ...amd64, archFolder: 'arm64' } } }],
  });
  rejected(
    check(),
    'published/node.json: node 26.14.0: cacheFolder "jq" is not "node", as tools/node/tool.json says',
    'published/node.json: node 26.14.1: addToPath "bin" is not null, as tools/node/tool.json says',
    'published/jq.json: jq 1.8.3: invalid addToPath',
  );
  await rm(join(artifact, 'published/node.json'));
  await files({ 'published/jq.json': [{ ...recordItem(jq, '1.8.4', 1, '1'), addToPath: 'sbin' }, { ...recordItem(jq, '1.8.5', 1, '1'), platforms: { 'linux/amd64': { ...amd64, archFolder: 'arm64' } } }] });
  rejected(
    check(),
    'published/jq.json: jq 1.8.4: addToPath "sbin" is not "bin", as tools/jq/tool.json says',
    'published/jq.json: jq 1.8.5 linux/amd64: archFolder "arm64" is not "x64", as tools/jq/tool.json says',
  );
  // An install change since: items recorded before it keep their layout.
  await writeFile(join(repo, 'tools/node/tool.json'), `${JSON.stringify({ ...definitions.node, install: { cacheFolder: 'nodejs' } })}\n`);
  await rm(join(artifact, 'published'), { recursive: true });
  const moved = parseToolDefinition('node', { ...definitions.node, install: { cacheFolder: 'nodejs' } });
  await files({ 'published/node.json': [recorded, recordItem(moved, '26.14.0', 1, '26')] });
  assert.deepEqual(check(), { status: 0, stdout: 'published/node.json\n', errors: [] });
});
