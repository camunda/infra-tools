// The signed index the action is tested against, in action.test.mjs and, through action-registry.mjs, on real runners in
// ci.yml: fake tools laid out as tool images hold them, published to fake registries and signed with a key made for the run,
// and a copy of the action whose keyring trusts that key.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmod, cp, mkdir, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyIdOf, localSigner, signStatement, statementBytes, toolsJson, toolsJsonBytes } from '../lib/contract.mjs';
import { sha256 } from '../lib/oci.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ARCH_FOLDERS = { 'linux/amd64': 'x64', 'linux/arm64': 'arm64' };

// The tools of the test index: a plain tool, and tool-cache tools, one with several builds of a version and its own arch folders.
export const TOOLS = {
  maven: { versions: ['3.9.16', '3.10.1'], cacheFolder: 'maven', archFolders: ARCH_FOLDERS, addToPath: 'bin', command: 'mvn', banner: 'Apache Maven' },
  java: {
    versions: ['21.0.12+8.0.LTS', '21.0.12+101.0.LTS', '25.0.3+9.0.LTS'],
    cacheFolder: 'Java_Temurin-Hotspot_jdk',
    archFolders: { 'linux/amd64': 'x64', 'linux/arm64': 'aarch64' },
    addToPath: null,
    command: 'java',
    banner: 'openjdk',
  },
  node: { versions: ['24.22.0', '26.13.1'], cacheFolder: 'node', archFolders: ARCH_FOLDERS, addToPath: null, command: 'node', banner: 'node' },
};

// A tool image layer: opt/hostedtoolcache/<cache folder>/<folder version>/<arch>, marked complete, as build/tool.Dockerfile
// makes it, holding bin/<command> printing `<banner> <version>`, and a file outside that folder the action must not extract.
export async function toolLayer(dir, { cacheFolder, folderVersion, archFolder, command, banner }) {
  const root = join(dir, `${cacheFolder}-${folderVersion}-${archFolder}`);
  const home = join(root, 'opt/hostedtoolcache', cacheFolder, folderVersion, archFolder);
  await mkdir(join(home, 'bin'), { recursive: true });
  // node answers --version and -v as v<version>, which setup-node runs on a cached version before using it.
  const version = command === 'node' ? `case "$1" in --version | -v) echo "v${folderVersion}"; exit ;; esac\n` : '';
  await writeFile(join(home, 'bin', command), `#!/bin/sh\n${version}echo "${banner} ${folderVersion}"\n`);
  await chmod(join(home, 'bin', command), 0o755);
  await writeFile(`${home}.complete`, '');
  await writeFile(join(root, 'opt/hostedtoolcache/stray'), '');
  return execFileSync('tar', ['czf', '-', '-C', root, 'opt']);
}

// The version items of TOOLS, as tools.json lists them (contract.mjs), with their layers added to the registry.
export async function testTools(registry, work) {
  const tools = {};
  for (const [tool, { versions, cacheFolder, archFolders, addToPath, command, banner }] of Object.entries(TOOLS)) {
    tools[tool] = [];
    for (const version of versions) {
      const folderVersion = version.replaceAll('+', '-');
      const platforms = {};
      for (const [platform, archFolder] of Object.entries(archFolders)) {
        const bytes = await toolLayer(work, { cacheFolder, folderVersion, archFolder, command, banner });
        const manifest = sha256(Buffer.from(`${tool} ${version} ${platform}`));
        platforms[platform] = { archFolder, manifest, digest: registry.addBlob(bytes), size: bytes.length, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', upstream: null };
      }
      tools[tool].push({ version, line: version.split('.')[0], folderVersion, revision: 1, tag: `${tool}-${folderVersion}-r1`, cacheFolder, addToPath, platforms });
    }
  }
  return tools;
}

// A P-256 key pair, as the release's Cloud KMS key, and its signer.
export function testKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  return { publicKeyPem, keyId: keyIdOf(publicKeyPem), signer: localSigner(privateKey, publicKeyPem) };
}

// Publishes tools as the index of a release under each tag, signed by the signers (none: unsigned); returns its digest.
// statement replaces fields of the signed statement, to sign a wrong one.
export async function publishIndex(registry, tools, { tags = [], release = '1.2.3', signers = [], statement = {} } = {}) {
  const json = toolsJson(release, tools);
  const digest = registry.addIndexOf(json, tags);
  if (signers.length) {
    const bytes = statementBytes({ index: digest, tools: sha256(toolsJsonBytes(json)), release, issued: '2026-12-02T05:00:00Z', ...statement });
    registry.addSignature(digest, await signStatement(bytes, signers));
  }
  return digest;
}

// A copy of the action (action.yml, action/) in dir, with these public keys in its keyring and this min-release, 0.0.0 unless
// given rather than the action's own, so that the test indexes' releases pass it; returns the path of its setup.sh.
export async function copyAction(dir, { keys = [], minRelease = '0.0.0' } = {}) {
  await mkdir(dir, { recursive: true });
  await cp(join(ROOT, 'action.yml'), join(dir, 'action.yml'));
  await cp(join(ROOT, 'action'), join(dir, 'action'), { recursive: true });
  await mkdir(join(dir, 'action/keys'), { recursive: true });
  for (const pem of keys) await writeFile(join(dir, 'action/keys', `${keyIdOf(pem)}.pem`), pem);
  await writeFile(join(dir, 'action/min-release'), `${minRelease}\n`);
  return join(dir, 'action/setup.sh');
}

// An http proxy (curl's http_proxy) sending each host of routes ({ host: '127.0.0.1:<port>' }) to its fake, others as they are;
// routes can change while it runs. onRequest: called with each request, as `<method> <host><path>` (e.g. GET ghcr.io/v2/…).
export async function startProxy(routes, { onRequest = () => {} } = {}) {
  const proxy = createServer((req, res) => {
    const url = new URL(req.url);
    onRequest(`${req.method} ${url.host}${url.pathname}`);
    const [hostname, port] = (routes[url.host] ?? url.host).split(':');
    const forward = request({ hostname, port, path: url.pathname + url.search, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    forward.on('error', () => res.writeHead(502).end());
    req.pipe(forward);
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return proxy;
}
