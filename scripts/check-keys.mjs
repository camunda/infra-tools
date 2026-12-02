// Usage: node check-keys.mjs [--no-test-keys] [--dir <keyring>]
// Check of the action's keyring, action/keys by default (PLAN.md P7, D14): every file but README.md and test-keys.txt is
// <keyId>.pem, an ECDSA P-256 public key whose keyId (lib/contract.mjs keyIdOf) names it. test-keys.txt lists the keyIds of the
// test keys, one per line (# comments and blank lines aside): keys that sign the releases of a test branch only. With
// --no-test-keys, as CI runs it on main and the pull requests into it, a listed key in the keyring fails too: nothing a test
// branch signed may verify with the action released from main. Prints every error and exits 1 on any. Built-in modules only.
import { createPublicKey } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { keyIdOf, KEYS_DIR } from './lib/contract.mjs';

const { values } = parseArgs({
  options: { 'no-test-keys': { type: 'boolean', default: false }, dir: { type: 'string', default: fileURLToPath(new URL(`../${KEYS_DIR}`, import.meta.url)) } },
});
const TEST_KEYS = 'test-keys.txt';
const errors = [];

let testKeys = [];
try {
  testKeys = (await readFile(join(values.dir, TEST_KEYS), 'utf8'))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}
for (const line of testKeys) if (!/^[0-9a-f]{64}$/.test(line)) errors.push(`${TEST_KEYS}: ${JSON.stringify(line)} is not a keyId`);

const keys = [];
for (const file of (await readdir(values.dir)).sort()) {
  if (file === 'README.md' || file === TEST_KEYS) continue;
  if (!/^[0-9a-f]{64}\.pem$/.test(file)) {
    errors.push(`${file}: not <keyId>.pem`);
    continue;
  }
  let key;
  try {
    key = createPublicKey(await readFile(join(values.dir, file), 'utf8'));
  } catch (err) {
    errors.push(`${file}: not a public key (${err.message})`);
    continue;
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') errors.push(`${file}: not an ECDSA P-256 key`);
  else if (`${keyIdOf(key.export({ type: 'spki', format: 'pem' }))}.pem` !== file) errors.push(`${file}: its keyId is ${keyIdOf(key.export({ type: 'spki', format: 'pem' }))}`);
  else keys.push(file.slice(0, -'.pem'.length));
}
if (values['no-test-keys']) for (const keyId of keys.filter((k) => testKeys.includes(k))) errors.push(`${keyId}.pem: a test key (${TEST_KEYS}), which never belongs on main: remove it`);

for (const error of errors) console.error(error);
if (errors.length) process.exit(1);
console.log(`${values.dir}: ${keys.length} P-256 key(s) named by their keyId${values['no-test-keys'] ? ', no test key' : ''}`);
