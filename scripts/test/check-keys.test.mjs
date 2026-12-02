// The check of the action's keyring (scripts/check-keys.mjs, PLAN.md P7): against keyrings in temporary folders, and the one
// checked in.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { keyIdOf } from '../lib/contract.mjs';

const CHECK = fileURLToPath(new URL('../check-keys.mjs', import.meta.url));

let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'infra-tools-keys-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

// A public key (PEM) of type and options, and its keyId.
function publicKey(type = 'ec', options = { namedCurve: 'P-256' }) {
  const pem = generateKeyPairSync(type, options).publicKey.export({ type: 'spki', format: 'pem' });
  return { pem, keyId: keyIdOf(pem) };
}

// Runs the check on dir: { status, stdout, errors (stderr lines) }.
function check(...args) {
  try {
    return { status: 0, stdout: execFileSync(process.execPath, [CHECK, '--dir', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), errors: [] };
  } catch (err) {
    return { status: err.status, stdout: err.stdout, errors: err.stderr.trimEnd().split('\n') };
  }
}

test('a keyring of P-256 keys named by their keyId passes, its README and test key list aside', async () => {
  const [a, b] = [publicKey(), publicKey()];
  await writeFile(join(dir, `${a.keyId}.pem`), a.pem);
  await writeFile(join(dir, `${b.keyId}.pem`), b.pem);
  await writeFile(join(dir, 'README.md'), '# Keys\n');
  await writeFile(join(dir, 'test-keys.txt'), '# none\n\n');
  const result = check('--no-test-keys');
  assert.equal(result.status, 0, result.errors.join('\n'));
  assert.match(result.stdout, /: 2 P-256 key\(s\) named by their keyId, no test key\n$/);
});

test('a key misnamed, of another type or curve, or not a key at all fails, every error reported', async () => {
  const misnamed = publicKey();
  const p384 = publicKey('ec', { namedCurve: 'P-384' });
  const rsa = publicKey('rsa', { modulusLength: 2048 });
  const other = '0'.repeat(64);
  await writeFile(join(dir, `${other}.pem`), misnamed.pem);
  await writeFile(join(dir, `${p384.keyId}.pem`), p384.pem);
  await writeFile(join(dir, `${rsa.keyId}.pem`), rsa.pem);
  await writeFile(join(dir, `${'1'.repeat(64)}.pem`), 'not a key\n');
  await writeFile(join(dir, 'key.pem'), misnamed.pem);
  const result = check();
  assert.equal(result.status, 1);
  assert.deepEqual(
    result.errors.map((e) => e.replace(/ \(.*\)$/, ' (…)')).sort(),
    [
      `${other}.pem: its keyId is ${misnamed.keyId}`,
      `${'1'.repeat(64)}.pem: not a public key (…)`,
      `${p384.keyId}.pem: not an ECDSA P-256 key`,
      `${rsa.keyId}.pem: not an ECDSA P-256 key`,
      'key.pem: not <keyId>.pem',
    ].sort(),
  );
});

test('a test key passes on a test branch, and fails for main', async () => {
  const [key, test] = [publicKey(), publicKey()];
  await writeFile(join(dir, `${key.keyId}.pem`), key.pem);
  await writeFile(join(dir, `${test.keyId}.pem`), test.pem);
  await writeFile(join(dir, 'test-keys.txt'), `# test keys\n${test.keyId}\n`);
  assert.equal(check().status, 0);
  assert.deepEqual(check('--no-test-keys'), { status: 1, stdout: '', errors: [`${test.keyId}.pem: a test key (test-keys.txt), which never belongs on main: remove it`] });
  await writeFile(join(dir, 'test-keys.txt'), 'not-a-key-id\n');
  assert.deepEqual(check().errors, ['test-keys.txt: "not-a-key-id" is not a keyId']);
});

test('the keyring checked in passes', () => {
  const result = execFileSync(process.execPath, [CHECK], { encoding: 'utf8' });
  assert.match(result, /P-256 key\(s\) named by their keyId/);
});
