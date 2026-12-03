// What the install scripts of tools/jq and tools/node check before they install an upstream artifact (ADR 0014): a valid artifact
// installs, its sha256 is recorded for the build and each check run is recorded for install-tool; a tampered artifact, a tampered
// or missing signature, a signature of a key that is not pinned or that expired, a missing checksum and an attestation that is
// missing or does not verify fail the build. The scripts run as in the builder image (build/ on PATH), against a local stand-in
// for upstream with throwaway signing keys and a stand-in for cosign: no network. Needs gpg, gpgv, jq and xz.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// Stands in for the builder image's `download`: https://<host>/<path> is the file <FAKE_UPSTREAM>/<host>/<path>, and any other URL
// fails as curl -f does.
const FAKE_DOWNLOAD = `#!/usr/bin/env bash
set -euo pipefail
src="\${FAKE_UPSTREAM}/\${1#https://}"
[[ -f "\${src}" ]] || { echo "download: \${1}: not found" >&2; exit 22; }
if [[ -n "\${2-}" ]]; then cp "\${src}" "\$2"; else cat "\${src}"; fi
`;

// Stands in for cosign: writes its arguments, one per line, to COSIGN_CALLS, then fails with FAKE_COSIGN_ERROR when it is set.
const FAKE_COSIGN = `#!/usr/bin/env bash
printf '%s\\n' "\$@" >"\${COSIGN_CALLS}"
if [[ -n "\${FAKE_COSIGN_ERROR-}" ]]; then echo "Error: \${FAKE_COSIGN_ERROR}" >&2; exit 1; fi
echo 'Verified OK'
`;

let work;
let bin;
let gpgHome;
// Throwaway signing keys: `pinned` is the one a tool pins, `stranger` one it does not, `expired` a pinned one that has expired.
const signers = {};

const gpg = (...args) =>
  execFileSync('gpg', ['--homedir', gpgHome, '--batch', '--pinentry-mode', 'loopback', '--passphrase', '', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

// A key with its fingerprint and armored public key. An expired key was created thirty days ago and valid for a day.
function newSigner(name, { expired = false } = {}) {
  const created = new Date(Date.now() - 30 * 86_400_000).toISOString().replace(/[-:]/g, '').slice(0, 15);
  const faked = expired ? ['--faked-system-time', created] : [];
  gpg(...faked, '--quick-generate-key', `${name} <${name}@example.com>`, 'ed25519', 'sign', expired ? '1d' : 'never');
  const fingerprint = gpg('--list-keys', '--with-colons', name).toString().split('\n').find((l) => l.startsWith('fpr:')).split(':')[9];
  return { fingerprint, faked, armored: gpg('--armor', '--export', fingerprint).toString() };
}

// A detached binary signature of the text, as nodejs.org's SHASUMS256.txt.sig; with `clear`, a signed message instead.
async function sign(signer, text, { clear = false } = {}) {
  const file = join(work, 'to-sign');
  const output = join(work, 'signed');
  await writeFile(file, text);
  await rm(output, { force: true });
  gpg(...signer.faked, '--local-user', signer.fingerprint, clear ? '--clearsign' : '--detach-sign', '--output', output, file);
  return readFile(output);
}

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'infra-tools-install-'));
  gpgHome = await mkdtemp(join(tmpdir(), 'gpg-'));
  bin = join(work, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'download'), FAKE_DOWNLOAD, { mode: 0o755 });
  await writeFile(join(bin, 'cosign'), FAKE_COSIGN, { mode: 0o755 });
  signers.pinned = newSigner('pinned');
  signers.stranger = newSigner('stranger');
  signers.expired = newSigner('expired', { expired: true });
  release.tarball = await nodeTarball('v26.13.1');
  release.shasums = listing(release.tarball);
  release.signature = await sign(signers.pinned, release.shasums);
});

after(async () => {
  spawnSync('gpgconf', ['--homedir', gpgHome, '--kill', 'gpg-agent']);
  await rm(gpgHome, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

// The files upstream serves, by URL, as a directory the fake `download` reads.
async function upstreamServing(files) {
  const dir = await mkdtemp(join(work, 'upstream-'));
  for (const [url, content] of Object.entries(files)) {
    if (content === null) continue;
    const file = join(dir, url.replace('https://', ''));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return dir;
}

// Runs an install script as install-tool does in the builder image: its status, error output, the upstream digest it recorded
// (empty: none), the checks it recorded, in order, the arguments cosign was called with (null: not called) and the folder it
// installed into.
async function install(script, env, upstream) {
  const dest = await mkdtemp(join(work, 'dest-'));
  const out = await mkdtemp(join(work, 'out-'));
  const [recorded, verified, cosignCalls] = ['upstream', 'verified', 'cosign'].map((f) => join(out, f));
  await writeFile(recorded, '');
  await writeFile(verified, '');
  const result = spawnSync(script, {
    env: {
      PATH: `${bin}:${join(ROOT, 'build')}:${process.env.PATH}`,
      HOME: work,
      DEST: dest,
      UPSTREAM: recorded,
      VERIFIED: verified,
      FAKE_UPSTREAM: upstream,
      COSIGN_CALLS: cosignCalls,
      ...env,
    },
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stderr: result.stderr,
    upstream: await readFile(recorded, 'utf8'),
    verified: (await readFile(verified, 'utf8')).split('\n').filter(Boolean),
    cosign: existsSync(cosignCalls) ? (await readFile(cosignCalls, 'utf8')).split('\n').filter(Boolean) : null,
    dest,
  };
}

// jq

const JQ = 'https://github.com/jqlang/jq/releases/download/jq-1.8.2';
const jqBinary = '#!/bin/sh\necho jq-1.8.2\n';
const jqSums = (binary) => `${sha256('other')}  jq-linux-arm64\n${sha256(binary)}  jq-linux-amd64\n${sha256(binary)}  jq-linux64\n`;
// jq-attestation.json as upstream attaches it: a Sigstore bundle whose DSSE payload lists each release asset by name and sha256
// (the stand-in for cosign does not check its signature).
const jqBundle = (subjects) =>
  JSON.stringify({
    mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
    dsseEnvelope: {
      payloadType: 'application/vnd.in-toto+json',
      payload: Buffer.from(JSON.stringify({ _type: 'https://in-toto.io/Statement/v1', subject: subjects, predicateType: 'https://slsa.dev/provenance/v1' })).toString('base64'),
      signatures: [{ sig: 'c2ln' }],
    },
  });
const jqRelease = {
  [`${JQ}/jq-linux-amd64`]: jqBinary,
  [`${JQ}/sha256sum.txt`]: jqSums(jqBinary),
  [`${JQ}/jq-attestation.json`]: jqBundle([{ name: 'jq-linux-arm64', digest: { sha256: sha256('other') } }, { name: 'jq-linux-amd64', digest: { sha256: sha256(jqBinary) } }]),
};
// The signer and from tool.json gives jq 1.8.2 (install-tool sets them from the build arguments).
const SIGNER = 'https://github.com/jqlang/jq/.github/workflows/ci.yml@refs/tags/jq-1.8.2';
const jq = async (files, env = {}) =>
  install(join(ROOT, 'tools/jq/install.sh'), { VERSION: '1.8.2', TARGETARCH: 'amd64', ATTESTATION_IDENTITY: SIGNER, ATTESTATION_FROM: '1.8.2', ...env }, await upstreamServing(files));

test('jq: a binary matching sha256sum.txt and its attestation is installed, executable, and its sha256 recorded', async () => {
  const result = await jq(jqRelease);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(execFileSync(join(result.dest, 'bin/jq'), { encoding: 'utf8' }), 'jq-1.8.2\n');
  assert.equal(result.upstream, `sha256:${sha256(jqBinary)}\n`);
  assert.deepEqual(result.verified, ['sha256', 'attestation']);
});

test('jq: the attestation is a SLSA provenance signed in GitHub Actions by the release workflow of its tag', async () => {
  const [command, ...args] = (await jq(jqRelease)).cosign;
  assert.equal(command, 'verify-blob-attestation');
  const option = (name) => args[args.indexOf(name) + 1];
  assert.equal(option('--type'), 'https://slsa.dev/provenance/v1');
  assert.equal(option('--certificate-identity'), SIGNER);
  assert.equal(option('--certificate-oidc-issuer'), 'https://token.actions.githubusercontent.com');
  assert.match(option('--bundle'), /bundle\.json$/);
  assert.match(args.at(-1), /\/bin\/jq$/);
});

test('jq: an attestation that does not verify fails the build', async () => {
  const result = await jq(jqRelease, { FAKE_COSIGN_ERROR: 'expected SAN value "x", got "y"' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /verify-attestation: .*bin\/jq: Error: expected SAN value/);
  assert.deepEqual(result.verified, ['sha256']);
});

// cosign matches the digest among every asset of the release: the binary of another platform would pass without the name.
test('jq: an attestation listing the binary under another asset name fails the build', async () => {
  const bundle = jqBundle([{ name: 'jq-linux-armhf', digest: { sha256: sha256(jqBinary) } }]);
  const result = await jq({ ...jqRelease, [`${JQ}/jq-attestation.json`]: bundle });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /verify-attestation: .*the attestation does not list jq-linux-amd64 with sha256 /);
  assert.deepEqual(result.verified, ['sha256']);
});

test('jq: a missing jq-attestation.json fails the build', async () => {
  const result = await jq({ ...jqRelease, [`${JQ}/jq-attestation.json`]: null });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /jq-attestation\.json: not found/);
  assert.equal(result.cosign, null);
});

test('jq: a version before verify.attestation.from downloads and checks no attestation', async () => {
  const result = await jq({ ...jqRelease, [`${JQ}/jq-attestation.json`]: null }, { ATTESTATION_IDENTITY: '', ATTESTATION_FROM: '1.8.3' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.verified, ['sha256']);
  assert.equal(result.cosign, null);
  assert.match(result.stderr, /verify-attestation: .*not checked, 1\.8\.2 is before verify\.attestation\.from 1\.8\.3/);
});

test('jq: without verify.attestation in tool.json, the attestation check fails the build instead of passing unchecked', async () => {
  const result = await jq(jqRelease, { ATTESTATION_IDENTITY: '', ATTESTATION_FROM: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /verify-attestation: no signer: tool\.json has no verify\.attestation/);
  assert.equal(result.cosign, null);
});

test('jq: a binary that differs from sha256sum.txt fails the build and records nothing', async () => {
  const result = await jq({ [`${JQ}/jq-linux-amd64`]: '#!/bin/sh\necho tampered\n', [`${JQ}/sha256sum.txt`]: jqSums(jqBinary) });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /verify-sha256: .*upstream published/);
  assert.equal(result.upstream, '');
});

test('jq: a binary that sha256sum.txt does not list fails the build', async () => {
  const result = await jq({ [`${JQ}/jq-linux-amd64`]: jqBinary, [`${JQ}/sha256sum.txt`]: `${sha256(jqBinary)}  jq-linux-s390x\n` });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /verify-sha256: no valid sha256 published/);
  assert.equal(result.upstream, '');
});

test('jq: a malformed checksum fails the build', async () => {
  const result = await jq({ [`${JQ}/jq-linux-amd64`]: jqBinary, [`${JQ}/sha256sum.txt`]: 'not-a-sha  jq-linux-amd64\n' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /verify-sha256: no valid sha256 published/);
});

test('jq: a missing sha256sum.txt fails the build', async () => {
  const result = await jq({ [`${JQ}/jq-linux-amd64`]: jqBinary });
  assert.notEqual(result.status, 0);
  assert.equal(result.upstream, '');
});

// node

const NODE = 'https://nodejs.org/dist/v26.13.1';
const TARBALL = 'node-v26.13.1-linux-x64.tar.xz';

// The Node.js release the tests serve: a tarball, the SHASUMS256.txt listing it, and its signature by the pinned key.
const release = {};

// A tarball as Node.js ships it, bin/node under one top-level folder: no two calls give the same bytes.
async function nodeTarball(banner) {
  const dir = await mkdtemp(join(work, 'tarball-'));
  await mkdir(join(dir, 'node-v26.13.1-linux-x64/bin'), { recursive: true });
  await writeFile(join(dir, 'node-v26.13.1-linux-x64/bin/node'), `#!/bin/sh\necho ${banner}\n`, { mode: 0o755 });
  const file = join(dir, TARBALL);
  execFileSync('tar', ['cJf', file, '-C', dir, 'node-v26.13.1-linux-x64'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return readFile(file);
}

const listing = (tarball) => `${sha256('other')}  node-v26.13.1-linux-arm64.tar.xz\n${sha256(tarball)}  ${TARBALL}\n`;

// The tool folder the build copies into the image: the install script with the keys it pins.
async function nodeTool(keys) {
  const dir = await mkdtemp(join(work, 'node-tool-'));
  await mkdir(join(dir, 'keys'));
  await cp(join(ROOT, 'tools/node/install.sh'), join(dir, 'install.sh'));
  for (const [i, key] of keys.entries()) await writeFile(join(dir, 'keys', `key-${i}.asc`), key.armored);
  return join(dir, 'install.sh');
}

// Runs the node install script against the release, with any file replaced (null: not served), and the keys the tool pins in
// the tool's keys/ folder (gpgKeys false: no verify.gpg).
async function node({ keys = [signers.pinned], tarball = release.tarball, shasums = release.shasums, signature = release.signature, gpgKeys = true } = {}) {
  const files = { [`${NODE}/${TARBALL}`]: tarball, [`${NODE}/SHASUMS256.txt`]: shasums, [`${NODE}/SHASUMS256.txt.sig`]: signature };
  const script = await nodeTool(keys);
  return install(script, { VERSION: '26.13.1', ARCH: 'x64', GPG_KEYS: gpgKeys ? join(dirname(script), 'keys') : '' }, await upstreamServing(files));
}

const failsWithoutInstalling = async (result, message) => {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
  assert.deepEqual(await readdir(result.dest), []);
  assert.equal(result.upstream, '');
};

test('node: a tarball listed in the signed SHASUMS256.txt is unpacked and its sha256 recorded', async () => {
  const result = await node();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(execFileSync(join(result.dest, 'bin/node'), { encoding: 'utf8' }), 'v26.13.1\n');
  assert.equal(result.upstream, `sha256:${sha256(release.tarball)}\n`);
  assert.deepEqual(result.verified, ['gpg', 'sha256']);
});

test('node: without verify.gpg, the signature check fails the build: it has no keys', async () => {
  await failsWithoutInstalling(await node({ gpgKeys: false }), /verify-gpg: no keys: tool\.json has no verify\.gpg/);
});

test('node: a tarball other than the one the signed SHASUMS256.txt lists fails the build', async () => {
  await failsWithoutInstalling(await node({ tarball: await nodeTarball('tampered') }), /verify-sha256: .*upstream published/);
});

test('node: a SHASUMS256.txt changed after it was signed fails the build, even when it lists the tampered tarball', async () => {
  const tarball = await nodeTarball('tampered');
  await failsWithoutInstalling(await node({ tarball, shasums: listing(tarball) }), /verify-gpg: .*BAD signature/);
});

test('node: a corrupted signature fails the build', async () => {
  const signature = Buffer.from(release.signature);
  signature[signature.length - 3] ^= 0xff;
  await failsWithoutInstalling(await node({ signature }), /verify-gpg: /);
});

test('node: a missing signature fails the build', async () => {
  await failsWithoutInstalling(await node({ signature: null }), /SHASUMS256\.txt\.sig: not found/);
});

test('node: a signature by a key that is not pinned fails the build', async () => {
  await failsWithoutInstalling(await node({ signature: await sign(signers.stranger, release.shasums) }), /verify-gpg: .*No public key/);
});

test('node: a signature by a pinned key that has expired fails the build', async () => {
  const signature = await sign(signers.expired, release.shasums);
  await failsWithoutInstalling(await node({ keys: [signers.expired], signature }), /verify-gpg: .*expired or revoked key/);
});

// The signed SHASUMS256.txt.asc of a release is public. gpgv with only that file would warn that SHASUMS256.txt is not verified
// and exit 0.
test('node: a signed message in place of the detached signature fails the build', async () => {
  const tarball = await nodeTarball('tampered');
  const signature = await sign(signers.pinned, release.shasums, { clear: true });
  await failsWithoutInstalling(await node({ tarball, shasums: listing(tarball), signature }), /verify-gpg: .*(not a detached signature|not allowed in detached signature)/); // gpgv 2.2 and 2.4 word it differently
});

test('node: a tarball that the signed SHASUMS256.txt does not list fails the build', async () => {
  const shasums = `${sha256('other')}  node-v26.13.1-linux-arm64.tar.xz\n`;
  await failsWithoutInstalling(await node({ shasums, signature: await sign(signers.pinned, shasums) }), /verify-sha256: no valid sha256 published/);
});

// The pinned keys

const PINNED = join(ROOT, 'tools/node/keys');
const pinnedKeys = async () => (await readdir(PINNED)).filter((f) => f.endsWith('.asc')).map((f) => join(PINNED, f));
// verify-gpg with only these keys in GPG_KEYS.
async function verifyGpg(signature, file, keys) {
  const dir = await mkdtemp(join(work, 'keys-'));
  for (const key of keys) await cp(key, join(dir, basename(key)));
  return spawnSync(join(ROOT, 'build/verify-gpg'), [signature, file], { env: { ...process.env, HOME: work, GPG_KEYS: dir, VERIFIED: join(work, 'verified') }, encoding: 'utf8' });
}

test('the pinned Node.js release keys are public keys, each in a file named by its primary key fingerprint', async () => {
  const keys = await pinnedKeys();
  assert.ok(keys.length > 0);
  for (const key of keys) {
    const lines = gpg('--show-keys', '--with-colons', key).toString().split('\n');
    assert.equal(lines.filter((l) => l.startsWith('sec:')).length, 0, `${key} holds a secret key`);
    assert.equal(`${lines.find((l) => l.startsWith('fpr:')).split(':')[9]}.asc`, key.split('/').at(-1));
  }
});

// 5BE8A3F6C8A5C01D106C0AD820B1A390B168D356 signed it.
test('the real signature of Node.js 26.13.1 verifies with the pinned keys, and only for the text it signs', async () => {
  const shasums = join(FIXTURES, 'node-v26.13.1/SHASUMS256.txt');
  const signature = join(FIXTURES, 'node-v26.13.1/SHASUMS256.txt.sig');
  const keys = await pinnedKeys();
  assert.equal((await verifyGpg(signature, shasums, keys)).status, 0);
  const changed = join(work, 'SHASUMS256.txt');
  await writeFile(changed, (await readFile(shasums, 'utf8')).replace(/^./, (c) => (c === '0' ? '1' : '0')));
  assert.notEqual((await verifyGpg(signature, changed, keys)).status, 0);
  assert.notEqual((await verifyGpg(signature, shasums, keys.filter((k) => !k.includes('5BE8A3F6C8A5C01D')))).status, 0);
});
