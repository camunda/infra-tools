import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  envelope,
  indexEntriesOf,
  indexOf,
  keyIdOf,
  kmsSigner,
  localSigner,
  mergeTools,
  parseRecord,
  parseStatement,
  parseToolsJson,
  recordJson,
  signatureTag,
  signStatement,
  statementBytes,
  toolsJson,
  toolsJsonBytes,
  verifyEnvelope,
} from '../lib/contract.mjs';
import { ociIndex } from '../lib/oci-index.mjs';
import { manifestBytes, sha256 } from '../lib/oci.mjs';

const digest = (s) => sha256(Buffer.from(s));
const item = (version, extra = {}) => ({
  version,
  line: version.split('.')[0],
  folderVersion: version.replaceAll('+', '-'),
  revision: 1,
  tag: `node-${version.replaceAll('+', '-')}-r${extra.revision ?? 1}`,
  cacheFolder: 'node',
  addToPath: null,
  platforms: Object.fromEntries(
    ['linux/amd64', 'linux/arm64'].map((p) => [
      p,
      { archFolder: p.endsWith('amd64') ? 'x64' : 'arm64', manifest: digest(`m${version}${p}`), digest: digest(`l${version}${p}${extra.revision ?? 1}`), size: 42, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', upstream: digest(`u${version}${p}`) },
    ]),
  ),
  ...extra,
});
const keyPair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { privateKey, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }) };
};

test('a record round-trips and rejects invalid items', () => {
  const items = [item('26.14.0', { publishedAt: '2026-12-02T00:00:00Z' }), item('26.13.1', { publishedAt: '2026-11-19T00:00:00Z' })];
  assert.deepEqual(parseRecord('node', recordJson(items)).map((i) => i.version), ['26.13.1', '26.14.0']);
  for (const bad of [{ version: '../x' }, { version: '26.14.0', tag: 'node-26.14.0-r2' }, { publishedAt: 'never' }]) {
    assert.throws(() => parseRecord('node', JSON.stringify([{ ...items[0], ...bad }])));
  }
  assert.throws(() => parseRecord('node', JSON.stringify([items[1], items[1]])), /duplicate/);
});

test('the index is a pure function of tools.json', () => {
  const tools = toolsJson('1.8.0', { node: [item('26.14.0'), item('26.13.1')] });
  assert.deepEqual(parseToolsJson(toolsJsonBytes(tools)), tools);
  const { index, digest: d } = indexOf(tools);
  assert.equal(d, sha256(manifestBytes(ociIndex(indexEntriesOf(tools)).index)));
  assert.equal(d, indexOf(JSON.parse(toolsJsonBytes(tools))).digest);
  assert.equal(index.manifests.length, 2);
  assert.deepEqual(indexEntriesOf(tools).map((e) => `${e.version} ${e.archFolder}`), ['26.13.1 x64', '26.13.1 arm64', '26.14.0 x64', '26.14.0 arm64']);
});

test('merging adds versions and revisions, rejects changed revisions, drops removed versions', () => {
  const previous = { node: [item('26.13.1'), item('26.14.0')] };
  const merged = mergeTools({ previous, changed: { node: [item('26.14.0', { revision: 2, publishedAt: 'x' }), item('26.15.0')], jq: [] }, removed: { node: ['26.13.1'] } });
  assert.deepEqual(merged.node.map((i) => `${i.version} r${i.revision}`), ['26.14.0 r2', '26.15.0 r1']);
  assert.equal('publishedAt' in merged.node[0], false);
  assert.throws(() => mergeTools({ previous, changed: { node: [{ ...item('26.14.0'), line: 'other' }] } }), /without a higher revision/);
  assert.throws(() => mergeTools({ previous: { node: [item('26.14.0', { revision: 2 })] }, changed: { node: [item('26.14.0')] } }), /below the released/);
});

test('statements are canonical', () => {
  const s = { index: digest('i'), tools: digest('t'), release: '1.8.0', issued: '2026-12-02T05:00:00Z' };
  assert.deepEqual(parseStatement(statementBytes(s)), { type: 'infra-tools-index/v1', ...s });
  assert.throws(() => parseStatement(Buffer.from(JSON.stringify({ release: '1.8.0', type: 'infra-tools-index/v1', index: s.index, tools: s.tools, issued: s.issued }))), /canonical/);
  assert.throws(() => statementBytes({ ...s, release: 'v1' }));
  assert.equal(signatureTag(s.index), `${s.index.replace(':', '-')}.sig`);
});

test('an envelope verifies with a key of the keyring only', async () => {
  const [a, b, c] = [keyPair(), keyPair(), keyPair()];
  const statement = statementBytes({ index: digest('i'), tools: digest('t'), release: '1.8.0', issued: '2026-12-02T05:00:00Z' });
  const env = await signStatement(statement, [localSigner(a.privateKey, a.publicKeyPem), localSigner(b.privateKey, b.publicKeyPem)]);
  const keyring = { [keyIdOf(b.publicKeyPem)]: b.publicKeyPem, [keyIdOf(c.publicKeyPem)]: c.publicKeyPem };
  assert.deepEqual(verifyEnvelope(env, keyring).keyIds, [keyIdOf(b.publicKeyPem)]);
  assert.throws(() => verifyEnvelope(env, { [keyIdOf(c.publicKeyPem)]: c.publicKeyPem }), /no valid signature/);
  const forged = { ...env, statement: Buffer.from(statementBytes({ index: digest('x'), tools: digest('t'), release: '1.8.0', issued: '2026-12-02T05:00:00Z' })).toString('base64') };
  assert.throws(() => verifyEnvelope(forged, keyring), /no valid signature/);
});

test('openssl verifies the signatures (the action verifies with openssl dgst)', async (t) => {
  try {
    execFileSync('openssl', ['version']);
  } catch {
    return t.skip('openssl not installed');
  }
  const { privateKey, publicKeyPem } = keyPair();
  const statement = statementBytes({ index: digest('i'), tools: digest('t'), release: '1.8.0', issued: '2026-12-02T05:00:00Z' });
  const env = await signStatement(statement, [localSigner(privateKey, publicKeyPem)]);
  const dir = await mkdtemp(join(tmpdir(), 'contract-'));
  await writeFile(join(dir, 'key.pem'), publicKeyPem);
  await writeFile(join(dir, 'statement'), statement);
  await writeFile(join(dir, 'sig'), Buffer.from(env.signatures[0].signature, 'base64'));
  const out = execFileSync('openssl', ['dgst', '-sha256', '-verify', join(dir, 'key.pem'), '-signature', join(dir, 'sig'), join(dir, 'statement')], { encoding: 'utf8' });
  assert.match(out, /Verified OK/);
});

test('the KMS signer signs the sha256 of the bytes', async () => {
  const { privateKey, publicKeyPem } = keyPair();
  let body;
  const fetch = async (url, init) => {
    assert.match(url, /^https:\/\/cloudkms\.googleapis\.com\/v1\/projects\/p\/.+:asymmetricSign$/);
    body = JSON.parse(init.body);
    return { ok: true, json: async () => ({ signature: (await localSigner(privateKey, publicKeyPem).sign(Buffer.from('payload'))).toString('base64') }) };
  };
  const signer = kmsSigner({ keyVersion: 'projects/p/locations/global/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1', publicKeyPem, accessToken: 't', fetch });
  const env = envelope(Buffer.from('payload'), [{ keyId: signer.keyId, signature: await signer.sign(Buffer.from('payload')) }]);
  assert.equal(body.digest.sha256, Buffer.from(sha256(Buffer.from('payload')).slice('sha256:'.length), 'hex').toString('base64'));
  assert.equal(env.signatures[0].keyId, keyIdOf(publicKeyPem));
});
