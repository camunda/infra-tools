// The sign job (scripts/sign.mjs, PLAN.md M1): run end to end against a git repository and a fake GitHub, with local keys.
import assert from 'node:assert/strict';
import { execFile as execFileCallback, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { indexOf, kmsSigner, localSigner, parseStatement, parseToolsJson, toolsJson, verifyEnvelope } from '../lib/contract.mjs';
import { sha256 } from '../lib/oci.mjs';
import { kmsSigners, signRelease } from '../lib/sign.mjs';
import { FakeGitHub, READ_TOKEN } from './fake-github.mjs';
import { keyPair, keyringFiles, record, releaseManifest, signedAssets, tempRepo, toolDefinition, versionItem } from './release-fixtures.mjs';

const execFile = promisify(execFileCallback);
const SIGN = new URL('../sign.mjs', import.meta.url).pathname;
const REPOSITORY = 'camunda/infra-tools';

let github;
let dir;
const repos = [];
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sign-'));
});
after(async () => {
  await github?.stop();
  await Promise.all([rm(dir, { recursive: true, force: true }), ...repos.map((r) => r.remove())]);
});
async function setup() {
  await github?.stop();
  github = new FakeGitHub(REPOSITORY);
  await github.start();
  const repo = await tempRepo();
  repos.push(repo);
  return repo;
}

// Runs sign.mjs with the job's token (contents: read: it lists no draft), the private keys given, from branch (main, the branch of
// the temporary repository, by default); returns its outputs, or its error.
async function sign(repo, { release, target, expect, keys, branch = 'main' }) {
  const out = await mkdtemp(join(dir, 'out-'));
  const keyFiles = await Promise.all(
    keys.map(async (k, i) => {
      const path = join(out, `key-${i}.pem`);
      await writeFile(path, k.privateKeyPem);
      return path;
    }),
  );
  const args = [SIGN, '--repository', REPOSITORY, '--release', release, '--target', target, '--branch', branch, '--out', join(out, 'signed'), '--root', repo.dir, ...(expect ? ['--expect', expect] : []), ...keyFiles.flatMap((f) => ['--private-key', f])];
  const env = { PATH: process.env.PATH, GITHUB_TOKEN: READ_TOKEN, GITHUB_API_URL: github.url };
  try {
    const { stdout } = await execFile(process.execPath, args, { env });
    return { stdout, tools: await readFile(join(out, 'signed/tools.json')), envelope: JSON.parse(await readFile(join(out, 'signed/index.envelope.json'))) };
  } catch (err) {
    return { error: err.stderr, written: existsSync(join(out, 'signed')) };
  }
}

test('the first signed release is built from every record and signed: its statement names the index and tools.json', async () => {
  const repo = await setup();
  const key = keyPair();
  const target = await repo.commit({
    'tools/jq/tool.json': toolDefinition(),
    'published/jq.json': record(versionItem('jq', '1.8.1')),
    ...keyringFiles(key),
    ...releaseManifest('2.0.0'),
  });
  const { tools, envelope, stdout } = await sign(repo, { release: '2.0.0', target, keys: [key] });
  const parsed = parseToolsJson(tools);
  assert.deepEqual(parsed, toolsJson('2.0.0', { jq: [versionItem('jq', '1.8.1')] }));
  const { statement, keyIds } = verifyEnvelope(envelope, { [key.keyId]: key.publicKeyPem });
  assert.deepEqual(keyIds, [key.keyId]);
  assert.deepEqual({ ...statement, issued: undefined }, { type: 'infra-tools-index/v1', index: indexOf(parsed).digest, tools: sha256(tools), release: '2.0.0', issued: undefined });
  assert.match(stdout, /release 2\.0\.0: index sha256:[0-9a-f]{64}, on every record \(first signed release\)/);
});

test('a release is signed on the previous release verified with the keyring at the target, the records changed since, only at the pushed digest', async (t) => {
  const repo = await setup();
  const [key, next] = [keyPair(), keyPair()];
  await repo.commit({ 'tools/node/tool.json': toolDefinition(), 'published/node.json': record(versionItem('node', '26.13.1')), ...keyringFiles(key) });
  repo.tag('2.0.0');
  const previous = github.addRelease({ tag_name: '2.0.0' });
  const assets = await signedAssets(toolsJson('2.0.0', { node: [versionItem('node', '26.13.1')] }), [key]);
  github.addAsset(previous, 'tools.json', assets.tools);
  github.addAsset(previous, 'index.envelope.json', assets.envelope);
  // A draft the sign job's token does not list, and dual signing with the next key during a rotation.
  github.addRelease({ tag_name: '2.1.0', draft: true });
  const target = await repo.commit({
    'tools/node/tool.json': toolDefinition(['26.13.1']),
    'published/node.json': record(versionItem('node', '26.13.1'), versionItem('node', '26.14.0')),
    ...keyringFiles(next),
    ...releaseManifest('2.1.0'),
  });
  const expected = toolsJson('2.1.0', { node: [versionItem('node', '26.14.0')] });

  const wrong = await sign(repo, { release: '2.1.0', target, expect: sha256(Buffer.from('other')), keys: [key, next] });
  assert.match(wrong.error, /the index of release 2\.1\.0 is sha256:[0-9a-f]{64}, not sha256:[0-9a-f]{64}, the one pushed: nothing signed/);
  assert.equal(wrong.written, false);

  const { tools, envelope } = await sign(repo, { release: '2.1.0', target, expect: indexOf(expected).digest, keys: [key, next] });
  assert.deepEqual(parseToolsJson(tools), expected);
  assert.deepEqual(verifyEnvelope(envelope, { [next.keyId]: next.publicKeyPem }).keyIds, [next.keyId]);
  assert.deepEqual(verifyEnvelope(envelope, { [key.keyId]: key.publicKeyPem }).keyIds, [key.keyId]);

  // The action verifies with openssl dgst.
  try {
    execFileSync('openssl', ['version']);
  } catch {
    return t.skip('openssl not installed');
  }
  const files = await mkdtemp(join(dir, 'openssl-'));
  await writeFile(join(files, 'key.pem'), next.publicKeyPem);
  await writeFile(join(files, 'statement'), Buffer.from(envelope.statement, 'base64'));
  await writeFile(join(files, 'sig'), Buffer.from(envelope.signatures.find((s) => s.keyId === next.keyId).signature, 'base64'));
  assert.match(execFileSync('openssl', ['dgst', '-sha256', '-verify', join(files, 'key.pem'), '-signature', join(files, 'sig'), join(files, 'statement')], { encoding: 'utf8' }), /Verified OK/);
});

test('a previous release whose assets do not verify, or a key outside the keyring at the target, signs nothing', async () => {
  const repo = await setup();
  const [key, stranger] = [keyPair(), keyPair()];
  await repo.commit({ 'tools/jq/tool.json': toolDefinition(), 'published/jq.json': record(versionItem('jq', '1.8.1')), ...keyringFiles(key) });
  repo.tag('2.0.0');
  const target = await repo.commit({ 'published/jq.json': record(versionItem('jq', '1.8.1'), versionItem('jq', '1.8.2')), ...releaseManifest('2.1.0') });
  const previous = github.addRelease({ tag_name: '2.0.0' });
  // Rolled back: release 1.9.0's assets attached to 2.0.0.
  const old = await signedAssets(toolsJson('1.9.0', { jq: [versionItem('jq', '1.8.1')] }), [key]);
  github.addAsset(previous, 'tools.json', old.tools);
  github.addAsset(previous, 'index.envelope.json', old.envelope);
  assert.match((await sign(repo, { release: '2.1.0', target, keys: [key] })).error, /release 2\.0\.0: index\.envelope\.json is signed for release 1\.9\.0/);

  const repo2 = await setup();
  const target2 = await repo2.commit({ 'tools/jq/tool.json': toolDefinition(), 'published/jq.json': record(versionItem('jq', '1.8.1')), ...keyringFiles(key), ...releaseManifest('2.0.0') });
  assert.match((await sign(repo2, { release: '2.0.0', target: target2, keys: [stranger] })).error, /no signature verifies with the action's keyring at [0-9a-f]{40} \(action\/keys\)/);
});

// The prepare job's outputs name the release and its target: the sign job trusts neither.
test('a target outside the branch, one whose manifest names another release, or a number already published signs nothing', async () => {
  const repo = await setup();
  const key = keyPair();
  const earlier = await repo.commit({ 'tools/jq/tool.json': toolDefinition(), 'published/jq.json': record(versionItem('jq', '1.8.1')), ...keyringFiles(key), ...releaseManifest('2.0.0') });
  repo.tag('2.0.0');
  const target = await repo.commit({ 'published/jq.json': record(versionItem('jq', '1.8.1'), versionItem('jq', '1.8.2')), ...releaseManifest('2.1.0') });
  const outside = await sign(repo, { release: '2.1.0', target, keys: [key], branch: earlier });
  assert.match(outside.error, /release 2\.1\.0 at [0-9a-f]{40}: not in the history of [0-9a-f]{40}: a release is built from reviewed commits only/);
  assert.equal(outside.written, false);
  assert.match((await sign(repo, { release: '2.2.0', target, keys: [key] })).error, /\.github\/config\/\.release-please-manifest\.json names 2\.1\.0, not 2\.2\.0/);
  github.addRelease({ tag_name: '2.1.0' });
  assert.match((await sign(repo, { release: '2.1.0', target, keys: [key] })).error, /not above 2\.1\.0, the highest published release: a release number is never reused/);
});

test('Cloud KMS signers take their public key from the keyring when its keyId is given, else from KMS; a mismatched pair signs nothing', async () => {
  const repo = await setup();
  const [key, other] = [keyPair(), keyPair()];
  const target = await repo.commit({ 'tools/jq/tool.json': toolDefinition(), 'published/jq.json': record(versionItem('jq', '1.8.1')), ...keyringFiles(key), ...releaseManifest('2.0.0') });
  const version = 'projects/p/locations/europe-west1/keyRings/infra-tools/cryptoKeys/infra-tools-index/cryptoKeyVersions/1';
  const requests = [];
  // KMS signing with key, whatever public key it is paired with.
  const fetch = async (url, init) => {
    requests.push(url);
    assert.equal(init.headers.authorization, 'Bearer kms-token');
    if (url.endsWith('/publicKey')) return { ok: true, json: async () => ({ pem: key.publicKeyPem, algorithm: 'EC_SIGN_P256_SHA256' }) };
    const signature = await localSigner(key.privateKey, key.publicKeyPem).sign(Buffer.from('ignored'));
    return { ok: true, json: async () => ({ signature: signature.toString('base64') }) };
  };
  const git = repo.git;
  const fromKeyring = await kmsSigners([`${version}=${key.keyId}`], { git, target, accessToken: 'kms-token', fetch });
  assert.deepEqual(requests, []);
  const fromKms = await kmsSigners([version], { git, target, accessToken: 'kms-token', fetch });
  assert.deepEqual(requests, [`https://cloudkms.googleapis.com/v1/${version}/publicKey`]);
  assert.equal(fromKms[0].signer.keyId, key.keyId);
  assert.equal(fromKeyring[0].publicKeyPem, key.publicKeyPem);
  await assert.rejects(kmsSigners([`${version}=${other.keyId}`], { git, target, accessToken: 'kms-token', fetch }), /no key [0-9a-f]{64} in the keyring at/);
  await assert.rejects(kmsSigners(['projects/p/keys/k'], { git, target, accessToken: 'kms-token', fetch }), /not a Cloud KMS key version/);
  await assert.rejects(kmsSigners([version], { git, target, accessToken: undefined, fetch }), /no access token/);

  const gh = { releases: async () => [], asset: async () => null };
  // The real KMS signs the digest it is sent: here, a valid signature over other bytes, as from a key version paired wrongly.
  const signers = [{ signer: kmsSigner({ keyVersion: version, publicKeyPem: key.publicKeyPem, accessToken: 'kms-token', fetch }), publicKeyPem: key.publicKeyPem }];
  await assert.rejects(signRelease({ github: gh, git, version: '2.0.0', target, branch: 'main', signers }), /the signature of key [0-9a-f]{64} does not verify with its public key/);
  const good = [{ signer: localSigner(key.privateKey, key.publicKeyPem), publicKeyPem: key.publicKeyPem }];
  const { envelope } = await signRelease({ github: gh, git, version: '2.0.0', target, branch: 'main', signers: good, issued: new Date('2026-12-02T05:00:00Z') });
  assert.equal(parseStatement(Buffer.from(envelope.statement, 'base64')).issued, '2026-12-02T05:00:00.000Z');
});

// The import graph of a module: every module it imports, statically or not, followed through relative paths.
async function imports(path, seen = new Map()) {
  if (seen.has(path)) return seen;
  const source = await readFile(path, 'utf8');
  const specifiers = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  seen.set(path, specifiers);
  for (const s of specifiers.filter((s) => s.startsWith('.'))) await imports(join(dirname(path), s), seen);
  return seen;
}

test('sign.mjs imports built-in modules only: the sign job runs without npm ci (M1)', async () => {
  const graph = await imports(SIGN);
  const outside = [...graph].flatMap(([path, specifiers]) => specifiers.filter((s) => !s.startsWith('node:') && !s.startsWith('.')).map((s) => `${path}: ${s}`));
  assert.deepEqual(outside, []);
  assert.ok(graph.size > 5, `only ${graph.size} modules found: the import parser misses some`);
  assert.ok([...graph.keys()].some((p) => p.endsWith('lib/contract.mjs')));
  // No dynamic import of a computed name either.
  for (const path of graph.keys()) assert.doesNotMatch(await readFile(path, 'utf8'), /import\(\s*[^'"\s]/, path);
});
