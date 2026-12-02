// The action as consumers call it (seam 1), run against a fake registry serving a signed index: tool cache contents, PATH,
// outputs, logs and exit status. The CI workflow (ci.yml) runs the same action on real runners against the same index
// (action-registry.mjs).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { keyIdOf, signatureTag, signStatement, statementBytes } from '../lib/contract.mjs';
import { MEDIA_TYPES, sha256 } from '../lib/oci.mjs';
import { copyAction, publishIndex, startProxy, testKey, testTools } from './action-index.mjs';
import { FakeRegistry, REPOSITORY, TOKEN } from './fake-registry.mjs';

// The action as checked in, for the runs that stop before reading the index.
const SETUP = fileURLToPath(new URL('../../action/setup.sh', import.meta.url));

let work;
let registry;
let key; // the key the test index is signed with
let tools; // tools.json items of the test index
let digest; // the digest of the test index
let setup; // a copy of the action whose keyring holds key
let layers; // the tool layer digests

// A distinct index per case: the test tools with maven's line renamed, changed by change.
const variant = (name, change = (t) => t) => change({ ...tools, maven: tools.maven.map((i) => ({ ...i, line: name })) });

// The test index (every version of the test tools on both platforms), signed as release 1.2.3, under the tags the tests use.
before(async () => {
  work = await mkdtemp(join(tmpdir(), 'infra-tools-action-'));
  registry = new FakeRegistry();
  await registry.start();
  key = testKey();
  tools = await testTools(registry, work);
  layers = Object.values(tools).flatMap((items) => items.flatMap((i) => Object.values(i.platforms).map((p) => p.digest)));
  digest = await publishIndex(registry, tools, { tags: ['test-tools', 'latest', '1.2.3-tools'], signers: [key.signer] });
  // An index whose maven 3.9.16 is on linux/amd64 only.
  const amd64Only = { ...tools, maven: tools.maven.map((i) => (i.version === '3.9.16' ? { ...i, platforms: { 'linux/amd64': i.platforms['linux/amd64'] } } : i)) };
  await publishIndex(registry, amd64Only, { tags: ['amd64-only-tools'], signers: [key.signer] });
  setup = await copyAction(join(work, 'action'), { keys: [key.publicKeyPem] });
  await startMirror();
});

after(async () => {
  await stopMirror();
  await registry.stop();
  await rm(work, { recursive: true, force: true });
});

const digestOf = (version, platform) => tools.maven.find((i) => i.version === version).platforms[platform].digest;
// Requests for tool layers, which the action downloads only to install them.
const layerRequests = (fake = registry) => fake.requests.filter((r) => layers.some((d) => r.endsWith(`/blobs/${d}`)));
// Requests for manifests by tag, other than signature artifacts: the action reads its index tag once, and nothing else by tag.
const tagRequests = (fake = registry) => fake.requests.filter((r) => /\/manifests\/(?!sha256:[0-9a-f]{64}$)/.test(r) && !r.endsWith('.sig'));

let runner;
beforeEach(async () => {
  runner = await mkdtemp(join(work, 'runner-'));
  await mkdir(join(runner, 'tool-cache'));
  await mkdir(join(runner, 'temp'));
  await mkdir(join(runner, 'workspace'));
  registry.requests = [];
});

// Runs the action like the composite step of action.yml does, with the runner's environment.
function action({ tools = '', toolCacheTools = '', env = {}, bash = 'bash', setup: script = setup, cwd } = {}) {
  const files = { output: join(runner, 'output'), path: join(runner, 'path'), summary: join(runner, 'summary') };
  const child = spawn(bash, [script], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: runner,
      RUNNER_OS: 'Linux',
      RUNNER_ARCH: 'X64',
      RUNNER_TOOL_CACHE: join(runner, 'tool-cache'),
      RUNNER_TEMP: join(runner, 'temp'),
      GITHUB_OUTPUT: files.output,
      GITHUB_PATH: files.path,
      GITHUB_STEP_SUMMARY: files.summary,
      GITHUB_WORKSPACE: join(runner, 'workspace'),
      TOOLS: tools,
      TOOL_CACHE_TOOLS: toolCacheTools,
      TOKEN,
      INDEX: `${registry.host}/${REPOSITORY}:test-tools`,
      INFRA_TOOLS_REGISTRY_SCHEME: 'http',
      ...env,
    },
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  return new Promise((resolve) => {
    child.on('close', async (status) => {
      const read = async (file) => (existsSync(file) ? readFile(file, 'utf8') : '');
      const outputs = Object.fromEntries((await read(files.output)).split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
      resolve({ status, log, outputs, path: (await read(files.path)).split('\n').filter(Boolean), summary: await read(files.summary) });
    });
  });
}

const toolCache = (...parts) => join(runner, 'tool-cache', ...parts);
const errors = (log) => log.split('\n').filter((l) => l.startsWith('::error'));

test('a plain tool is installed into the tool cache, marked complete and put on PATH', async () => {
  const result = await action({ tools: 'maven@3.9' });
  assert.equal(result.status, 0, result.log);
  assert.equal(execFileSync(toolCache('maven/3.9.16/x64/bin/mvn'), { encoding: 'utf8' }), 'Apache Maven 3.9.16\n');
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
  assert.deepEqual(result.path, [toolCache('maven/3.9.16/x64/bin')]);
  assert.equal(result.outputs.versions, '{"maven":"3.9.16"}');
});

test('only the expected folder of a layer is extracted', async () => {
  const result = await action({ tools: 'maven@3.9' });
  assert.equal(result.status, 0, result.log);
  assert.deepEqual(await readdir(toolCache()), ['maven']);
  assert.deepEqual(await readdir(toolCache('maven/3.9.16')), ['x64', 'x64.complete']);
});

test('a tool-cache tool is installed into the tool cache and marked complete, not put on PATH', async () => {
  const result = await action({ toolCacheTools: 'java@21' });
  assert.equal(result.status, 0, result.log);
  assert.equal(execFileSync(toolCache('Java_Temurin-Hotspot_jdk/21.0.12-101.0.LTS/x64/bin/java'), { encoding: 'utf8' }), 'openjdk 21.0.12-101.0.LTS\n');
  assert.ok(existsSync(toolCache('Java_Temurin-Hotspot_jdk/21.0.12-101.0.LTS/x64.complete')));
  assert.deepEqual(result.path, []);
  assert.equal(result.outputs.versions, '{"java":"21.0.12+101.0.LTS"}');
});

test('with several builds of one version, an exact build pin takes its build and a version selector the highest present', async () => {
  const pinned = await action({ toolCacheTools: 'java@21.0.12+8.0.LTS' });
  assert.equal(pinned.status, 0, pinned.log);
  assert.equal(pinned.outputs.versions, '{"java":"21.0.12+8.0.LTS"}');
  const other = await action({ toolCacheTools: 'java@21.0.12-101.0.LTS' });
  assert.equal(other.status, 0, other.log);
  assert.equal(other.outputs.versions, '{"java":"21.0.12+101.0.LTS"}');
  assert.ok(existsSync(toolCache('Java_Temurin-Hotspot_jdk/21.0.12-8.0.LTS/x64.complete')));
  assert.ok(existsSync(toolCache('Java_Temurin-Hotspot_jdk/21.0.12-101.0.LTS/x64.complete')));
  registry.requests = [];
  const present = await action({ toolCacheTools: 'java@21.0.12' });
  assert.equal(present.outputs.versions, '{"java":"21.0.12+101.0.LTS"}');
  assert.deepEqual(layerRequests(), []);
});

test('plain and tool-cache tools are installed in one step, with their versions in one output', async () => {
  const result = await action({ tools: 'maven@3.9', toolCacheTools: 'java@25\nnode@26', env: { RUNNER_ARCH: 'ARM64' } });
  assert.equal(result.status, 0, result.log);
  assert.deepEqual(JSON.parse(result.outputs.versions), { maven: '3.9.16', java: '25.0.3+9.0.LTS', node: '26.13.1' });
  assert.ok(existsSync(toolCache('Java_Temurin-Hotspot_jdk/25.0.3-9.0.LTS/aarch64.complete')));
  assert.ok(existsSync(toolCache('node/26.13.1/arm64.complete')));
  assert.deepEqual(result.path, [toolCache('maven/3.9.16/arm64/bin')]);
});

// A repository using the Maven wrapper (only-script, as camunda/camunda): ./mvnw runs
// $MAVEN_USER_HOME/wrapper/dists/<distribution>/<Java String.hashCode of distributionUrl, hex>/bin/mvn when it exists.
async function wrapperWorkspace(version) {
  const workspace = join(runner, 'workspace');
  await mkdir(join(workspace, '.mvn/wrapper'), { recursive: true });
  const url = `https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/${version}/apache-maven-${version}-bin.zip`;
  await writeFile(join(workspace, '.mvn/wrapper/maven-wrapper.properties'), `wrapperVersion=3.3.4\r\ndistributionType=only-script\r\ndistributionUrl=${url}\r\n`);
  return workspace;
}

test('./mvnw uses the installed maven when the wrapper asks for the same version', async () => {
  const result = await action({ tools: 'maven@3.9', env: { GITHUB_WORKSPACE: await wrapperWorkspace('3.9.16') } });
  assert.equal(result.status, 0, result.log);
  assert.equal(execFileSync(join(runner, '.m2/wrapper/dists/apache-maven-3.9.16/56ba1f9f/bin/mvn'), { encoding: 'utf8' }), 'Apache Maven 3.9.16\n');
});

test('./mvnw finds the installed maven under MAVEN_USER_HOME, also when maven was already present', async () => {
  const workspace = await wrapperWorkspace('3.9.16');
  await action({ tools: 'maven@3.9' });
  const result = await action({ tools: 'maven@3.9', env: { GITHUB_WORKSPACE: workspace, MAVEN_USER_HOME: join(runner, 'm2') } });
  assert.equal(result.status, 0, result.log);
  assert.match(result.log, /^maven@3\.9: 3\.9\.16 cached/m);
  assert.equal(execFileSync(join(runner, 'm2/wrapper/dists/apache-maven-3.9.16/56ba1f9f/bin/mvn'), { encoding: 'utf8' }), 'Apache Maven 3.9.16\n');
});

test('a wrapper asking for another maven version is left to download it', async () => {
  const result = await action({ tools: 'maven@3.9', env: { GITHUB_WORKSPACE: await wrapperWorkspace('3.9.11') } });
  assert.equal(result.status, 0, result.log);
  assert.ok(!existsSync(join(runner, '.m2/wrapper')));
  assert.match(result.log, /::notice::infra-tools: \.mvn\/wrapper asks for maven 3\.9\.11, not the installed 3\.9\.16: \.\/mvnw downloads it/);
});

test('a tool-cache tool listed under tools fails and names the tool-cache input, installing nothing', async () => {
  const result = await action({ tools: 'maven@3.9\njava@21' });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: java is a tool-cache tool: list it under tool-cache, not tools, and keep its setup-\* step/);
  assert.deepEqual(layerRequests(), []);
  assert.deepEqual(result.path, []);
});

test('a plain tool listed under tool-cache fails and names the tools input, installing nothing', async () => {
  const result = await action({ toolCacheTools: 'maven@3.9' });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: maven is a plain tool: list it under tools, not tool-cache/);
  assert.deepEqual(layerRequests(), []);
});

test('each tool gets one log line with its version, size, duration, speed and source registry', async () => {
  const result = await action({ tools: 'maven@3.9' });
  assert.match(result.log, new RegExp(`^maven@3\\.9: 3\\.9\\.16 installed \\d+\\.\\d MB in \\d+\\.\\d s \\(\\d+\\.\\d MB/s\\) from ${registry.host} -> ${toolCache('maven/3.9.16/x64')}$`, 'm'));
});

test('a present tool is not downloaded again', async () => {
  await mkdir(toolCache('maven/3.9.16/x64/bin'), { recursive: true });
  await writeFile(toolCache('maven/3.9.16/x64.complete'), '');
  const result = await action({ tools: 'maven@3' });
  assert.equal(result.status, 0, result.log);
  assert.deepEqual(layerRequests(), []);
  assert.equal(result.outputs.versions, '{"maven":"3.9.16"}');
  assert.deepEqual(result.path, [toolCache('maven/3.9.16/x64/bin')]);
  assert.match(result.log, /^maven@3: 3\.9\.16 cached -> /m);
});

// The tool cache layout comes from the index (D12): the action holds no tool definitions.
test('a present tool still needs the index, for its layout', async () => {
  await mkdir(toolCache('maven/3.9.16/x64/bin'), { recursive: true });
  await writeFile(toolCache('maven/3.9.16/x64.complete'), '');
  const result = await action({ tools: 'maven@3', env: { INDEX: '127.0.0.1:1/camunda/infra-tools:none' } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: cannot reach 127\.0\.0\.1:1/);
});

test('a present version with build metadata is output with its +', async () => {
  await mkdir(toolCache('maven/3.9.16-1/x64/bin'), { recursive: true });
  await writeFile(toolCache('maven/3.9.16-1/x64.complete'), '');
  const result = await action({ tools: 'maven@3.9.16+1' });
  assert.equal(result.status, 0, result.log);
  assert.equal(result.outputs.versions, '{"maven":"3.9.16+1"}');
  assert.deepEqual(layerRequests(), []);
});

test('a version without its complete marker is not present and is installed again', async () => {
  await mkdir(toolCache('maven/3.9.16/x64/bin'), { recursive: true });
  const result = await action({ tools: 'maven@3.9.16' });
  assert.equal(result.status, 0, result.log);
  assert.equal(execFileSync(toolCache('maven/3.9.16/x64/bin/mvn'), { encoding: 'utf8' }), 'Apache Maven 3.9.16\n');
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
});

test('a selector resolves to the highest matching version by number, not text', async () => {
  const result = await action({ tools: 'maven@3' });
  assert.equal(result.outputs.versions, '{"maven":"3.10.1"}');
  assert.ok(existsSync(toolCache('maven/3.10.1/x64.complete')));
});

test('a selector without a version takes the highest version', async () => {
  const result = await action({ tools: 'maven' });
  assert.equal(result.outputs.versions, '{"maven":"3.10.1"}');
});

test('a selector matches whole version parts: maven@3.1 is not 3.10.1', async () => {
  const result = await action({ tools: 'maven@3.1' });
  assert.notEqual(result.status, 0);
  assert.match(result.log, new RegExp(`::error::infra-tools: maven@3\\.1 matches no version in ${registry.host}/${REPOSITORY}:test-tools`));
  assert.equal(result.outputs.versions, undefined);
});

test('an unknown tool fails and names the tools of the index', async () => {
  const result = await action({ tools: 'mavne@3' });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: unknown tool 'mavne'; tools: java maven node$/m);
  assert.deepEqual(layerRequests(), []);
});

test('a failed download is retried', async () => {
  registry.failures[digestOf('3.9.16', 'linux/amd64')] = 2;
  const result = await action({ tools: 'maven@3.9' });
  assert.equal(result.status, 0, result.log);
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
});

test('a layer that does not match its digest is never marked complete', async () => {
  const layer = digestOf('3.9.16', 'linux/amd64');
  registry.corrupt.add(layer);
  try {
    const result = await action({ tools: 'maven@3.9' });
    assert.notEqual(result.status, 0);
    assert.equal(registry.requests.filter((r) => r.endsWith(`/blobs/${layer}`)).length, 3);
    assert.match(result.log, new RegExp(`::error::infra-tools: maven layer: could not download ${layer}`));
    assert.ok(!existsSync(toolCache('maven/3.9.16/x64.complete')));
  } finally {
    registry.corrupt.clear();
  }
});

test('an arm64 runner installs the arm64 layer into its arch folder', async () => {
  const result = await action({ tools: 'maven@3.9', env: { RUNNER_ARCH: 'ARM64' } });
  assert.equal(result.status, 0, result.log);
  assert.ok(existsSync(toolCache('maven/3.9.16/arm64.complete')));
  assert.deepEqual(result.path, [toolCache('maven/3.9.16/arm64/bin')]);
});

test("a selector published for another platform only says it is not published for the runner's platform yet", async () => {
  const index = `${registry.host}/${REPOSITORY}:amd64-only-tools`;
  const result = await action({ tools: 'maven@3.9', env: { RUNNER_ARCH: 'ARM64', INDEX: index } });
  assert.notEqual(result.status, 0);
  const expected = `::error::infra-tools: maven@3.9 is not published for linux/arm64 yet in ${index} (only 3.9.16 on linux/amd64): upstream has not released it for this platform; pin a version published for it`;
  assert.ok(result.log.includes(expected), result.log);
  assert.equal(result.outputs.versions, undefined);
});

// macOS runners run the action with their bash 3.2 (/bin/bash on macOS; bash 5 elsewhere).
test('a non-Linux runner installs nothing and succeeds', async () => {
  const result = await action({ tools: 'maven@3', env: { RUNNER_OS: 'macOS' }, bash: '/bin/bash', setup: SETUP });
  assert.equal(result.status, 0, result.log);
  assert.equal(result.outputs.versions, '{}');
  assert.match(result.log, /::notice::infra-tools: macOS runners are not supported, nothing installed/);
  assert.deepEqual(registry.requests, []);
});

test('no selected tool gives an empty versions output without a network call', async () => {
  const result = await action({ tools: '\n' });
  assert.equal(result.status, 0, result.log);
  assert.equal(result.outputs.versions, '{}');
  assert.deepEqual(registry.requests, []);
});

test('an unreachable registry fails with a clear message', async () => {
  const result = await action({ tools: 'maven@3', env: { INDEX: '127.0.0.1:1/camunda/infra-tools:none' } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: cannot reach 127\.0\.0\.1:1/);
});

test('an index that is neither a tag nor a digest reference fails', async () => {
  for (const index of ['ghcr.io/camunda/infra-tools', 'ghcr.io/camunda/infra-tools@sha256:1234', 'ghcr.io/Camunda/infra-tools:latest']) {
    const result = await action({ tools: 'maven@3', env: { INDEX: index } });
    assert.notEqual(result.status, 0, index);
    assert.ok(result.log.includes(`::error::infra-tools: invalid index '${index}': use <registry>/<repository>:<tag> or <registry>/<repository>@sha256:<hex>`), result.log);
  }
});

test('missing commands are reported before anything else', async () => {
  // A PATH with everything the action needs but openssl.
  const bin = join(runner, 'bin');
  await mkdir(bin);
  for (const command of ['curl', 'jq', 'tar', 'sha256sum', 'dirname']) {
    await symlink(execFileSync('bash', ['-c', `command -v ${command}`], { encoding: 'utf8' }).trim(), join(bin, command));
  }
  const bash = execFileSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
  const result = await action({ tools: 'maven@3', bash, env: { PATH: bin } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /^::error::infra-tools: missing commands: openssl; install them in the job's image or before this step$/m);
  assert.deepEqual(registry.requests, []);
});

test('a missing tool cache folder is created', async () => {
  await rm(toolCache(), { recursive: true });
  const result = await action({ tools: 'maven@3.9' });
  assert.equal(result.status, 0, result.log);
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
});

// The index (PLAN.md D10, D11): latest by default, the tag read once, everything else by digest.

// ghcr.io is reached through the fake registry as an http proxy: no network.
test('without the index input, the action installs from ghcr.io/camunda/infra-tools:latest', async () => {
  const result = await action({ tools: 'maven@3.9', env: { INDEX: '', http_proxy: `http://${registry.host}` } });
  assert.equal(result.status, 0, result.log);
  assert.ok(registry.requests.includes('GET http://ghcr.io/v2/camunda/infra-tools/manifests/latest'), registry.requests.join('\n'));
  assert.match(result.log, new RegExp(`^infra-tools: ghcr\\.io/camunda/infra-tools:latest is ${digest}, release 1\\.2\\.3, signed by key ${key.keyId} \\(linux/amd64\\)$`, 'm'));
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
});

test('the index tag is read once, then the index, its manifests and layers by digest', async () => {
  const result = await action({ tools: 'maven@3.9', toolCacheTools: 'node@26' });
  assert.equal(result.status, 0, result.log);
  assert.deepEqual(tagRequests(), [`GET /v2/${REPOSITORY}/manifests/test-tools`]);
  assert.ok(registry.requests.includes(`GET /v2/${REPOSITORY}/manifests/${signatureTag(digest)}`), registry.requests.join('\n'));
});

test('an index digest installs that index, read by digest only', async () => {
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}@${digest}` } });
  assert.equal(result.status, 0, result.log);
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
  assert.deepEqual(tagRequests(), []);
  assert.ok(registry.requests.includes(`GET /v2/${REPOSITORY}/manifests/${digest}`), registry.requests.join('\n'));
});

test('index bytes that do not match the digest asked for fail', async () => {
  const forged = sha256(Buffer.from('forged'));
  registry.manifests.set(forged, registry.manifests.get(digest));
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}@${forged}` } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, new RegExp(`::error::infra-tools: the index ${registry.host}/${REPOSITORY}@${forged} does not match its digest`));
  assert.deepEqual(layerRequests(), []);
});

test('a tampered platform manifest fails, installing nothing', async () => {
  const index = await publishIndex(registry, variant('tampered-manifest'), { tags: ['tampered-manifest'], signers: [key.signer] });
  const manifest = registry.manifest(index).manifests.find((m) => m.platform.architecture === 'amd64').digest;
  const json = registry.manifest(manifest);
  registry.manifests.set(manifest, { mediaType: MEDIA_TYPES.manifest, bytes: Buffer.from(JSON.stringify({ ...json, layers: json.layers.reverse() })) });
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:tampered-manifest` } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, new RegExp(`::error::infra-tools: the linux/amd64 manifest: could not download ${manifest}`));
  assert.deepEqual(await readdir(toolCache()), []);
});

// Signature (PLAN.md D13, D14): fail closed, there is no warning mode.

test('an index without its signature artifact fails', async () => {
  const index = await publishIndex(registry, variant('unsigned'), { tags: ['unsigned'] });
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:unsigned` } });
  assert.notEqual(result.status, 0);
  assert.ok(errors(result.log).includes(`::error::infra-tools: no signature ${registry.host}/${REPOSITORY}:${signatureTag(index)}`), result.log);
  assert.deepEqual(layerRequests(), []);
});

test('a signature that does not verify fails', async () => {
  const index = await publishIndex(registry, variant('bad-signature'), { tags: ['bad-signature'] });
  const signed = await signStatement(statementBytes({ index, tools: digest, release: '1.2.3', issued: '2026-12-02T05:00:00Z' }), [key.signer]);
  // The signature of release 1.2.3 under a statement claiming release 9.9.9.
  const statement = statementBytes({ index, tools: digest, release: '9.9.9', issued: '2026-12-02T05:00:00Z' });
  registry.addSignature(index, { ...signed, statement: statement.toString('base64') });
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:bad-signature` } });
  assert.notEqual(result.status, 0);
  assert.ok(errors(result.log).includes(`::error::infra-tools: the index ${index} has no valid signature from a key of this action`), result.log);
  assert.deepEqual(layerRequests(), []);
});

test('a signature by a key outside the keyring fails', async () => {
  const other = testKey();
  await publishIndex(registry, variant('unknown-key'), { tags: ['unknown-key'], signers: [other.signer] });
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:unknown-key` } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: the index sha256:[0-9a-f]{64} has no valid signature from a key of this action/);
});

test('an index signed by several keys verifies with the one in the keyring', async () => {
  const other = testKey();
  await publishIndex(registry, variant('two-keys'), { tags: ['two-keys'], signers: [other.signer, key.signer] });
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:two-keys` } });
  assert.equal(result.status, 0, result.log);
  assert.match(result.log, new RegExp(`, signed by key ${key.keyId} `));
});

test('a signed statement about another index fails', async () => {
  await publishIndex(registry, variant('other-index'), { tags: ['other-index'], signers: [key.signer], statement: { index: digest } });
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:other-index` } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, new RegExp(`::error::infra-tools: the signed statement is about another index \\(${digest}\\), not sha256:`));
});

test('the keyring is read from the action folder only, never from the workspace, HOME or the environment', async () => {
  const bare = await copyAction(join(runner, 'bare-action'));
  for (const dir of [join(runner, 'workspace/keys'), join(runner, 'workspace/action/keys'), join(runner, 'keys'), join(runner, 'action/keys')]) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${key.keyId}.pem`), key.publicKeyPem);
  }
  const env = { KEYS: join(runner, 'keys'), INFRA_TOOLS_KEYS: join(runner, 'keys'), GITHUB_ACTION_PATH: runner };
  const result = await action({ tools: 'maven@3.9', setup: bare, cwd: join(runner, 'workspace'), env });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: the index sha256:[0-9a-f]{64} has no valid signature from a key of this action/);
});

test('a release below the min-release of the action fails', async () => {
  const strict = await copyAction(join(runner, 'strict-action'), { keys: [key.publicKeyPem], minRelease: '1.10.0' });
  const result = await action({ tools: 'maven@3.9', setup: strict });
  assert.notEqual(result.status, 0);
  assert.ok(errors(result.log).includes(`::error::infra-tools: the index ${digest} is release 1.2.3, below this action's minimum 1.10.0`), result.log);
  const equal = await action({ tools: 'maven@3.9', setup: await copyAction(join(runner, 'equal-action'), { keys: [key.publicKeyPem], minRelease: '1.2.3' }) });
  assert.equal(equal.status, 0, equal.log);
});

test('a release index X.Y.Z-tools must be signed as release X.Y.Z', async () => {
  const good = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:1.2.3-tools` } });
  assert.equal(good.status, 0, good.log);
  const index = await publishIndex(registry, variant('other-release'), { tags: ['1.2.4-tools'], release: '1.2.5', signers: [key.signer] });
  const result = await action({ tools: 'maven@3.9', env: { INDEX: `${registry.host}/${REPOSITORY}:1.2.4-tools` } });
  assert.notEqual(result.status, 0);
  assert.ok(errors(result.log).includes(`::error::infra-tools: the index ${index} is signed as release 1.2.5, not 1.2.4`), result.log);
});

test('an invalid min-release file fails', async () => {
  const broken = await copyAction(join(runner, 'broken-action'), { keys: [key.publicKeyPem], minRelease: 'v1' });
  const result = await action({ tools: 'maven@3.9', setup: broken });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /::error::infra-tools: invalid .*\/min-release 'v1': X\.Y\.Z expected/);
});

// Strings from the index reach paths, rm -rf, tar and GITHUB_PATH (A10): unsafe ones fail the step, even when signed.
test('an index with an unsafe folder, version or add-to-path fails, writing nothing', async () => {
  const cases = [
    ['cache-folder', (i) => ({ ...i, cacheFolder: '../evil' }), '"../evil"'],
    ['folder-version', (i) => ({ ...i, folderVersion: '..' }), '".."'],
    ['add-to-path', (i) => ({ ...i, addToPath: '../../bin' }), '"../../bin"'],
    ['version', (i) => ({ ...i, version: '3..10' }), '"3..10"'],
    ['arch-folder', (i) => ({ ...i, platforms: { ...i.platforms, 'linux/amd64': { ...i.platforms['linux/amd64'], archFolder: 'x64/../../..' } } }), '"x64/../../.."'],
    // jq's $ alone would let a trailing newline through, into paths and GITHUB_PATH.
    ['cache-folder', (i) => ({ ...i, cacheFolder: 'maven\n' }), '"maven\\n"'],
    ['version', (i) => ({ ...i, version: '3.10.1\n' }), '"3.10.1\\n"'],
  ];
  for (const [field, change, value] of cases) {
    const unsafe = variant(`unsafe-${field}`, (t) => ({ ...t, maven: t.maven.map((i) => (i.version === '3.10.1' ? change(i) : i)) }));
    await publishIndex(registry, unsafe, { tags: [`unsafe-${field}`], signers: [key.signer] });
    const result = await action({ tools: 'maven@3', env: { INDEX: `${registry.host}/${REPOSITORY}:unsafe-${field}` } });
    assert.notEqual(result.status, 0, field);
    assert.ok(errors(result.log).includes(`::error::infra-tools: the linux/amd64 manifest of ${registry.host}/${REPOSITORY}:unsafe-${field} has an invalid ${field} ${value}`), result.log);
    assert.deepEqual(await readdir(toolCache()), [], field);
    assert.deepEqual(result.path, [], field);
  }
});

// GKE runner set: the fake registry plays ghcr.io, the mirror fake Artifact Registry and the GKE metadata server, via a proxy.
const MIRROR = 'europe-west1-docker.pkg.dev/ci-30-162810/infra-tools';
const SOURCE = `ghcr.io/${REPOSITORY}`;
const SOURCE_INDEX = `${SOURCE}:test-tools`;
const METADATA_TOKEN = 'workload-identity-token';

// EKS runner set: the ECR fake also plays STS, the ECR API and S3, with the runner's IRSA role.
const ECR_MIRROR = '463214588456.dkr.ecr.eu-central-1.amazonaws.com';
const AWS = {
  roleArn: 'arn:aws:iam::463214588456:role/camunda-ci-eks-irsa-test',
  webIdentityToken: 'irsa-web-identity-token',
  keyId: 'ASIATESTKEYID',
  secret: 'sts-secret',
  session: 'sts-session-token',
  region: 'eu-central-1',
  s3Host: 'prod-eu-central-1-starport-layer-bucket.s3.eu-central-1.amazonaws.com',
};

let mirror;
let ecr;
let proxy;
let routes; // host → fake registry host the proxy sends it to
// Called once the test index is filled: the mirrors share its content.
async function startMirror() {
  mirror = new FakeRegistry({ name: `ci-30-162810/infra-tools/${REPOSITORY}`, metadataToken: METADATA_TOKEN });
  ecr = new FakeRegistry({ ecrPassword: 'ecr-password', aws: AWS });
  await Promise.all([mirror.start(), ecr.start()]);
  // Same content, same digests.
  for (const fake of [mirror, ecr]) {
    fake.blobs = registry.blobs;
    fake.manifests = registry.manifests;
  }
  routes = {
    'ghcr.io': registry.host,
    'europe-west1-docker.pkg.dev': mirror.host,
    'metadata.google.internal': mirror.host,
    [ECR_MIRROR]: ecr.host,
    'sts.eu-central-1.amazonaws.com': ecr.host,
    'api.ecr.eu-central-1.amazonaws.com': ecr.host,
    [AWS.s3Host]: ecr.host,
  };
  proxy = await startProxy(routes);
}

async function stopMirror() {
  await Promise.all([mirror.stop(), ecr.stop()]);
  await new Promise((resolve) => proxy.close(resolve));
}

beforeEach(() => {
  mirror.requests = [];
  mirror.failures = {};
  mirror.corrupt = new Set();
  mirror.manifests = registry.manifests;
  ecr.requests = [];
  ecr.s3Authorizations = [];
});

const onGke = (env = {}) => ({ INDEX: SOURCE_INDEX, INFRA_TOOLS_MIRROR: MIRROR, http_proxy: `http://127.0.0.1:${proxy.address().port}`, ...env });
const mirrorFailed = (why, mirrorRepo = `${MIRROR}/${REPOSITORY}`) => `::warning::infra-tools: mirror ${mirrorRepo} failed (${why}), using ${SOURCE}`;

test('with a mirror on Artifact Registry, tools come from the mirror with the Workload Identity token, not from ghcr.io', async () => {
  const result = await action({ tools: 'maven@3.9', env: onGke() });
  assert.equal(result.status, 0, result.log);
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
  assert.match(result.log, /^maven@3\.9: 3\.9\.16 installed .* from europe-west1-docker\.pkg\.dev -> /m);
  assert.deepEqual(tagRequests(mirror), [`GET /v2/ci-30-162810/infra-tools/${REPOSITORY}/manifests/test-tools`]);
  assert.ok(!mirror.requests.some((r) => r.startsWith('GET /token')), 'no token exchange on Artifact Registry');
  assert.deepEqual(registry.requests, []);
  assert.doesNotMatch(result.log, /::warning::/);
});

test('when the mirror fails, the action falls back to ghcr.io with a warning and succeeds', async () => {
  for (const [down, why] of [
    ['europe-west1-docker.pkg.dev', `cannot read the index ${MIRROR}/${REPOSITORY}:test-tools (HTTP 502)`],
    ['metadata.google.internal', 'no Workload Identity token for europe-west1-docker.pkg.dev'],
  ]) {
    const route = routes[down];
    routes[down] = '127.0.0.1:1';
    try {
      await rm(toolCache(), { recursive: true, force: true });
      registry.requests = [];
      const result = await action({ tools: 'maven@3.9', env: onGke() });
      assert.equal(result.status, 0, result.log);
      assert.ok(result.log.includes(mirrorFailed(why)), result.log);
      assert.match(result.log, /^maven@3\.9: 3\.9\.16 installed .* from ghcr\.io -> /m);
      assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
    } finally {
      routes[down] = route;
    }
  }
});

test('a mirror without the index, not copied yet, falls back to ghcr.io at once, without retries', async () => {
  mirror.manifests = new Map();
  const result = await action({ tools: 'maven@3.9', env: onGke() });
  assert.equal(result.status, 0, result.log);
  assert.ok(result.log.includes(mirrorFailed(`no index ${MIRROR}/${REPOSITORY}:test-tools`)), result.log);
  assert.equal(mirror.requests.filter((r) => r.includes('/manifests/')).length, 1, mirror.requests.join('\n'));
});

test('a layer the mirror fails to serve comes from ghcr.io by digest, with a warning', async () => {
  const layer = digestOf('3.9.16', 'linux/amd64');
  mirror.failures[layer] = Infinity;
  const result = await action({ tools: 'maven@3.9', env: onGke() });
  assert.equal(result.status, 0, result.log);
  assert.ok(result.log.includes(mirrorFailed(`maven layer: could not download ${layer}`)), result.log);
  assert.ok(registry.requests.includes(`GET /v2/${REPOSITORY}/blobs/${layer}`), registry.requests.join('\n'));
  assert.ok(registry.requests.includes(`GET /v2/${REPOSITORY}/manifests/${digest}`), registry.requests.join('\n'));
  assert.deepEqual(tagRequests(), [], 'ghcr.io is never asked for the tag');
  assert.match(result.log, /^maven@3\.9: 3\.9\.16 installed .* from ghcr\.io -> /m);
});

test('a wrong layer or platform manifest on the mirror comes from ghcr.io by digest', async () => {
  const layer = digestOf('3.9.16', 'linux/amd64');
  mirror.corrupt.add(layer);
  const wrongLayer = await action({ tools: 'maven@3.9', env: onGke() });
  assert.equal(wrongLayer.status, 0, wrongLayer.log);
  assert.ok(wrongLayer.log.includes(mirrorFailed(`maven layer: could not download ${layer}`)), wrongLayer.log);
  assert.match(wrongLayer.log, /^maven@3\.9: 3\.9\.16 installed .* from ghcr\.io -> /m);

  await rm(toolCache(), { recursive: true, force: true });
  mirror.corrupt.clear();
  const manifest = registry.manifest(digest).manifests.find((m) => m.platform.architecture === 'amd64').digest;
  mirror.manifests = new Map(registry.manifests);
  mirror.manifests.set(manifest, { mediaType: MEDIA_TYPES.manifest, bytes: Buffer.from('{"layers":[]}') });
  const wrongManifest = await action({ tools: 'maven@3.9', env: onGke() });
  assert.equal(wrongManifest.status, 0, wrongManifest.log);
  assert.ok(wrongManifest.log.includes(mirrorFailed(`the linux/amd64 manifest: could not download ${manifest}`)), wrongManifest.log);
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
});

// A forged index on the mirror is never looked up by its digest: ghcr.io is asked for the reference of the input, once.
test('a mirror serving a forged index falls back to ghcr.io by the tag asked for, whose index installs', async () => {
  mirror.manifests = new Map(registry.manifests);
  const stranger = testKey();
  const unsigned = await publishIndex(mirror, variant('forged'), { tags: ['test-tools'] });
  const signed = await publishIndex(mirror, variant('forged-signed'), { tags: ['test-tools'], signers: [stranger.signer] });
  for (const [forged, why] of [
    [signed, `the index ${signed} has no valid signature from a key of this action`],
    [unsigned, `no signature ${MIRROR}/${REPOSITORY}:${signatureTag(unsigned)}`],
  ]) {
    mirror.manifests.set('test-tools', mirror.manifests.get(forged));
    await rm(toolCache(), { recursive: true, force: true });
    registry.requests = [];
    const result = await action({ tools: 'maven@3.9', env: onGke() });
    assert.equal(result.status, 0, result.log);
    assert.ok(result.log.includes(mirrorFailed(why)), result.log);
    assert.match(result.log, new RegExp(`^infra-tools: ${SOURCE_INDEX} is ${digest}, release 1\\.2\\.3`, 'm'));
    assert.match(result.log, /^maven@3\.9: 3\.9\.16 installed .* from ghcr\.io -> /m);
    assert.deepEqual(tagRequests(), [`GET /v2/${REPOSITORY}/manifests/test-tools`]);
    assert.ok(!registry.requests.some((r) => r.includes(forged)), registry.requests.join('\n'));
  }
});

test('a mirror serving a forged index, and ghcr.io one that fails the same checks, fails closed', async () => {
  const unsigned = await publishIndex(registry, variant('unsigned-source'), { tags: ['forged-everywhere'] });
  mirror.manifests = new Map(registry.manifests);
  const forged = await publishIndex(mirror, variant('forged-mirror'), { tags: ['forged-everywhere'], signers: [testKey().signer] });
  const result = await action({ tools: 'maven@3.9', env: onGke({ INDEX: `${SOURCE}:forged-everywhere` }) });
  assert.notEqual(result.status, 0);
  assert.ok(result.log.includes(mirrorFailed(`the index ${forged} has no valid signature from a key of this action`)), result.log);
  assert.ok(errors(result.log).includes(`::error::infra-tools: no signature ${SOURCE}:${signatureTag(unsigned)}`), result.log);
  assert.deepEqual(await readdir(toolCache()), []);
});

test('a mirror serving another signed index than ghcr.io, without its signature, falls back to the index ghcr.io serves for the tag', async () => {
  const other = await publishIndex(registry, variant('other-latest'), { signers: [key.signer] });
  mirror.manifests = new Map(registry.manifests);
  mirror.manifests.set('test-tools', registry.manifests.get(other));
  mirror.manifests.delete(signatureTag(other));
  const result = await action({ tools: 'maven@3.9', env: onGke() });
  assert.equal(result.status, 0, result.log);
  assert.ok(result.log.includes(mirrorFailed(`no signature ${MIRROR}/${REPOSITORY}:${signatureTag(other)}`)), result.log);
  assert.match(result.log, new RegExp(`^infra-tools: ${SOURCE_INDEX} is ${digest}, release 1\\.2\\.3`, 'm'));
  assert.deepEqual(tagRequests(), [`GET /v2/${REPOSITORY}/manifests/test-tools`]);
});

test('an index on another registry than ghcr.io ignores the mirror', async () => {
  const result = await action({ tools: 'maven@3.9', env: onGke({ INDEX: `${registry.host}/${REPOSITORY}:test-tools` }) });
  assert.equal(result.status, 0, result.log);
  assert.deepEqual(mirror.requests, []);
  assert.match(result.log, new RegExp(`^maven@3\\.9: 3\\.9\\.16 installed .* from ${registry.host} -> `, 'm'));
});

// The IRSA environment of an EKS runner pod: its role and the file of its web identity token.
async function onEks(env = {}) {
  const tokenFile = join(runner, 'irsa-token');
  await writeFile(tokenFile, AWS.webIdentityToken);
  return { ...onGke(), INFRA_TOOLS_MIRROR: ECR_MIRROR, AWS_ROLE_ARN: AWS.roleArn, AWS_WEB_IDENTITY_TOKEN_FILE: tokenFile, ...env };
}

test("with a mirror on ECR, tools come from the mirror with the IRSA role's ECR token, and S3 downloads get no Authorization", async () => {
  const result = await action({ tools: 'maven@3.9', env: await onEks() });
  assert.equal(result.status, 0, result.log);
  assert.ok(existsSync(toolCache('maven/3.9.16/x64.complete')));
  assert.match(result.log, /^maven@3\.9: 3\.9\.16 installed .* from 463214588456\.dkr\.ecr\.eu-central-1\.amazonaws\.com -> /m);
  assert.ok(ecr.requests.includes(`GET /v2/${REPOSITORY}/manifests/test-tools`), ecr.requests.join('\n'));
  assert.deepEqual(ecr.s3Authorizations, ['', ''], 'the signature envelope and one layer, downloaded from S3 without the ECR token');
  assert.deepEqual(registry.requests, []);
  assert.doesNotMatch(result.log, /::warning::/);
});

test('when the ECR login or the ECR mirror fails, the action falls back to ghcr.io with a warning and succeeds', async () => {
  const noToken = `no ECR token for ${ECR_MIRROR}`;
  for (const [what, env, down, why = noToken] of [
    ['no IRSA role', { AWS_ROLE_ARN: '' }],
    ['STS down', {}, 'sts.eu-central-1.amazonaws.com'],
    ['ECR API down', {}, 'api.ecr.eu-central-1.amazonaws.com'],
    ['ECR down', {}, ECR_MIRROR, `cannot read the index ${ECR_MIRROR}/${REPOSITORY}:test-tools (HTTP 502)`],
  ]) {
    const route = routes[down];
    if (down) routes[down] = '127.0.0.1:1';
    try {
      await rm(toolCache(), { recursive: true, force: true });
      const result = await action({ tools: 'maven@3.9', env: await onEks(env) });
      assert.equal(result.status, 0, `${what}: ${result.log}`);
      assert.ok(result.log.includes(mirrorFailed(why, `${ECR_MIRROR}/${REPOSITORY}`)), `${what}: ${result.log}`);
      assert.match(result.log, /^maven@3\.9: 3\.9\.16 installed .* from ghcr\.io -> /m, what);
    } finally {
      if (down) routes[down] = route;
    }
  }
});

// The job summary and the install figures (ADR 0010) record the index each job installed from.

test('summary: true adds a table of the selected tools to the job summary', async () => {
  await mkdir(toolCache('maven/3.9.16/x64/bin'), { recursive: true });
  await writeFile(toolCache('maven/3.9.16/x64.complete'), '');
  const result = await action({ tools: 'maven@3.9\nmaven@3.10', env: { SUMMARY: 'true' } });
  assert.equal(result.status, 0, result.log);
  const rows = result.summary.split('\n').filter((l) => l.startsWith('|'));
  assert.deepEqual(rows.slice(0, 2), ['| Selector | Version | Result | Tool cache path |', '| --- | --- | --- | --- |']);
  assert.equal(rows[2], `| maven@3.9 | 3.9.16 | cached | ${toolCache('maven/3.9.16/x64')} |`);
  assert.match(rows[3], new RegExp(`^\\| maven@3\\.10 \\| 3\\.10\\.1 \\| installed \\d+\\.\\d MB .*from ${registry.host} \\| ${toolCache('maven/3.10.1/x64')} \\|$`));
  assert.equal(rows.length, 4);
});

test('the job summary always names the index digest and release, and has no table by default', async () => {
  const result = await action({ tools: 'maven@3.9' });
  assert.equal(result.status, 0, result.log);
  assert.equal(result.summary, `### infra-tools (linux/amd64)\n\nIndex \`${registry.host}/${REPOSITORY}:test-tools\`: \`${digest}\`, release 1.2.3.\n\n`);
});

// The install figures the action appended for submit-build-status, one object per line.
const figures = async () => {
  const file = join(runner, 'temp/ci-analytics/tool-installs.jsonl');
  return existsSync(file) ? (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

test('install figures: one line per selected tool, present or installed, with the index digest and release', async () => {
  await mkdir(toolCache('maven/3.9.16/x64/bin'), { recursive: true });
  await writeFile(toolCache('maven/3.9.16/x64.complete'), '');
  const result = await action({ tools: 'maven@3.9', toolCacheTools: 'node@26' });
  assert.equal(result.status, 0, result.log);
  const [maven, node, ...rest] = await figures();
  const index = { index: digest, release: '1.2.3', platform: 'linux/amd64' };
  assert.deepEqual(maven, { tool: 'maven', selector: 'maven@3.9', version: '3.9.16', outcome: 'present', ...index });
  const { size_bytes: size, duration_ms: took, ...installed } = node;
  assert.deepEqual(installed, { tool: 'node', selector: 'node@26', version: '26.13.1', outcome: 'installed', registry: registry.host, ...index });
  assert.ok(Number.isInteger(size) && Number.isInteger(took));
  assert.deepEqual(rest, []);
});

test('install figures: a failed step writes a failed line for each selected tool without one yet', async () => {
  await mkdir(toolCache('maven/3.9.16/x64/bin'), { recursive: true });
  await writeFile(toolCache('maven/3.9.16/x64.complete'), '');
  const result = await action({ tools: 'maven@3.9\nmaven@99' });
  assert.notEqual(result.status, 0);
  const index = { index: digest, release: '1.2.3', platform: 'linux/amd64' };
  assert.deepEqual(await figures(), [
    { tool: 'maven', selector: 'maven@3.9', version: '3.9.16', outcome: 'present', ...index },
    { tool: 'maven', selector: 'maven@99', outcome: 'failed', ...index },
  ]);
  const unreachable = await action({ tools: 'node@26', env: { INDEX: '127.0.0.1:1/camunda/infra-tools:none' } });
  assert.notEqual(unreachable.status, 0);
  assert.deepEqual((await figures()).at(-1), { tool: 'node', selector: 'node@26', outcome: 'failed', platform: 'linux/amd64' });
});

// A file of the repository the action runs in (GITHUB_WORKSPACE).
async function repositoryFile(path, content) {
  const file = join(runner, 'workspace', path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

// An infra-tools step with the given inputs, as consumers pin it.
const step = (inputs) =>
  `jobs:
  build:
    steps:
    - uses: camunda/infra-tools@0123456789abcdef # 1.0.0
      with:
${Object.entries(inputs)
  .map(([input, selectors]) => `        ${input}: |\n${selectors.map((s) => `          ${s}\n`).join('')}`)
  .join('')}`;

// The real HOME, for a yq installed by a version manager (asdf shims read ~/.tool-versions).
const validate = (env = {}, options = {}) => action({ ...options, env: { MODE: 'validate', HOME: process.env.HOME, ...env } });

test('mode: validate passes the selectors of every workflow and local action, and installs nothing', async () => {
  await repositoryFile(
    '.github/workflows/ci.yml',
    `jobs:
  build:
    steps:
    - uses: actions/checkout@v6
      with:
        tools: nothing@1
    - uses: camunda/infra-tools@0123456789abcdef # 1.0.0
      with:
        tools: |
          maven@3.9
          maven@3.10.1
`,
  );
  await repositoryFile(
    '.github/actions/build/action.yaml',
    `runs:
  using: composite
  steps:
  - uses: camunda/infra-global-github-actions/infra-tools@0123456789abcdef # infra-tools-1.0.0
    with:
      tools: maven
`,
  );
  const result = await validate();
  assert.equal(result.status, 0, result.log);
  assert.match(result.log, /^\.github\/workflows\/ci\.yml: maven@3\.9: 3\.9\.16 on linux\/amd64, 3\.9\.16 on linux\/arm64$/m);
  assert.match(result.log, /^\.github\/workflows\/ci\.yml: maven@3\.10\.1: /m);
  assert.match(result.log, /^\.github\/actions\/build\/action\.yaml: maven: 3\.10\.1 on linux\/amd64, 3\.10\.1 on linux\/arm64$/m);
  assert.doesNotMatch(result.log, /nothing@1/);
  assert.deepEqual(result.path, []);
  assert.deepEqual(await readdir(toolCache()), []);
  assert.deepEqual(layerRequests(), []);
  assert.equal(result.outputs.versions, '{}');
});

test('mode: validate reads an index digest by digest only, the signature artifact aside', async () => {
  await repositoryFile('.github/workflows/ci.yml', step({ tools: ['maven@3.9'], 'tool-cache': ['java@21', 'node'] }));
  const result = await validate({ INDEX: `${registry.host}/${REPOSITORY}@${digest}` });
  assert.equal(result.status, 0, result.log);
  assert.match(result.log, new RegExp(`^infra-tools: ${registry.host}/${REPOSITORY}@${digest} is ${digest}, release 1\\.2\\.3$`, 'm'));
  assert.deepEqual(tagRequests(), []);
  assert.equal(registry.requests.filter((r) => r.includes(`/manifests/${digest}`)).length, 1);
});

test('mode: validate fails on an index that does not verify', async () => {
  await repositoryFile('.github/workflows/ci.yml', step({ tools: ['maven@3.9'] }));
  await publishIndex(registry, variant('validate-unsigned'), { tags: ['validate-unsigned'] });
  const result = await validate({ INDEX: `${registry.host}/${REPOSITORY}:validate-unsigned` });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /^::error::infra-tools: no signature /m);
});

test('mode: validate fails with an annotation on the file for each selector that matches no version on a platform, saying when another platform has it', async () => {
  await repositoryFile('.github/workflows/ci.yml', step({ tools: ['maven@3.9', 'maven@3.10', 'maven@99'] }));
  await repositoryFile('.github/actions/build/action.yml', `runs:\n  using: composite\n  steps:\n  - uses: camunda/infra-tools@v1\n    with:\n      tools: maven@3.9.16\n`);
  const result = await validate({ INDEX: `${registry.host}/${REPOSITORY}:amd64-only-tools` });
  assert.notEqual(result.status, 0);
  const index = `${registry.host}/${REPOSITORY}:amd64-only-tools`.replaceAll('.', '\\.');
  const found = errors(result.log);
  assert.equal(found.length, 3, result.log);
  assert.match(found[0], new RegExp(`^::error file=\\.github/workflows/ci\\.yml::infra-tools: maven@3\\.9 is not published for linux/arm64 yet in ${index} \\(only 3\\.9\\.16 on linux/amd64\\): upstream has not released it for that platform$`));
  assert.match(found[1], new RegExp(`^::error file=\\.github/workflows/ci\\.yml::infra-tools: maven@99 matches no version in ${index} on linux/amd64, linux/arm64$`));
  assert.match(found[2], new RegExp(`^::error file=\\.github/actions/build/action\\.yml::infra-tools: maven@3\\.9\\.16 is not published for linux/arm64 yet in ${index} \\(only 3\\.9\\.16 on linux/amd64\\)`));
  assert.match(result.log, /^\.github\/workflows\/ci\.yml: maven@3\.10: 3\.10\.1 on linux\/amd64, 3\.10\.1 on linux\/arm64$/m);
  assert.deepEqual(await readdir(toolCache()), []);
});

test('mode: validate fails on a plain tool listed under tool-cache, naming the right input', async () => {
  await repositoryFile('.github/workflows/ci.yml', step({ 'tool-cache': ['maven@3'] }));
  const result = await validate();
  assert.notEqual(result.status, 0);
  assert.match(result.log, /^::error file=\.github\/workflows\/ci\.yml::infra-tools: maven is a plain tool: list it under tools, not tool-cache$/m);
});

test('mode: validate fails on a tool-cache tool listed under tools, naming the right input and its setup-* step', async () => {
  await repositoryFile('.github/workflows/ci.yml', step({ tools: ['java@21'] }));
  const result = await validate();
  assert.notEqual(result.status, 0);
  assert.match(result.log, /^::error file=\.github\/workflows\/ci\.yml::infra-tools: java is a tool-cache tool: list it under tool-cache, not tools, and keep its setup-\* step$/m);
});

test('mode: validate fails on an unknown tool', async () => {
  await repositoryFile('.github/workflows/ci.yml', step({ tools: ['mavne@3'] }));
  const result = await validate();
  assert.notEqual(result.status, 0);
  assert.match(result.log, /^::error file=\.github\/workflows\/ci\.yml::infra-tools: unknown tool 'mavne'; tools: java maven node$/m);
});

// The consumer workflows ci.yml validates on a real runner.
test('mode: validate passes the valid fixture of ci.yml and fails its invalid one', async () => {
  const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
  await repositoryFile('.github/workflows/valid-selectors.yml', await fixture('valid-selectors.yml'));
  const valid = await validate();
  assert.equal(valid.status, 0, valid.log);
  await repositoryFile('.github/workflows/invalid-selectors.yml', await fixture('invalid-selectors.yml'));
  const invalid = await validate();
  assert.notEqual(invalid.status, 0);
  const found = errors(invalid.log);
  assert.equal(found.length, 2, invalid.log);
  assert.match(found[0], /maven@99 matches no version/);
  assert.match(found[1], /maven is a plain tool: list it under tools, not tool-cache/);
});

test('an unknown mode fails rather than installing', async () => {
  const result = await action({ tools: 'maven@3.9', env: { MODE: 'valdiate' } });
  assert.notEqual(result.status, 0);
  assert.match(result.log, /^::error::infra-tools: unknown mode 'valdiate': use extract or validate$/m);
  assert.deepEqual(registry.requests, []);
});

test('mode: validate fails on a workflow it cannot read', async () => {
  await repositoryFile('.github/workflows/ci.yml', 'jobs: [\n');
  const result = await validate();
  assert.notEqual(result.status, 0);
  assert.match(result.log, /^::error file=\.github\/workflows\/ci\.yml::infra-tools: cannot read \.github\/workflows\/ci\.yml/m);
});

// The keyring as checked in (P7): each key a P-256 public key in a file named by its keyId.
test('every key of the action keyring is a P-256 public key named by its keyId', async () => {
  const dir = fileURLToPath(new URL('../../action/keys', import.meta.url));
  for (const file of (await readdir(dir)).filter((f) => f !== 'README.md' && f !== 'test-keys.txt')) {
    assert.match(file, /^[0-9a-f]{64}\.pem$/);
    const pem = await readFile(join(dir, file), 'utf8');
    assert.equal(createPublicKey(pem).asymmetricKeyDetails.namedCurve, 'prime256v1', file);
    assert.equal(`${keyIdOf(pem)}.pem`, basename(file));
  }
  assert.match(await readFile(fileURLToPath(new URL('../../action/min-release', import.meta.url)), 'utf8'), /^\d+\.\d+\.\d+\n$/);
});
