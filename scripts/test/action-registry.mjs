// Serves the action tests' signed index (action-index.mjs) on 127.0.0.1 for the action jobs of ci.yml, which run the action on
// real runners with no secret and no registry of ours: a source registry, which plays ghcr.io behind an http proxy, and three
// mirrors behind the same proxy, serving the same content, a wrong maven layer, and a forged (unsigned) `latest`. The key that signs the
// index is generated here and written into the keyring of a copy of the action, the only keyring that trusts it.
//
// Usage: node scripts/test/action-registry.mjs <dir>
// Copies the action into <dir>, keeps serving in the background, and appends to $GITHUB_ENV (prints without it):
//   INFRA_TOOLS_REGISTRY_SCHEME=http
//   TEST_INDEX, TEST_INDEX_DIGEST, TEST_INDEX_BY_DIGEST  the signed index (`latest`), its digest, and its digest reference
//   TEST_UNSIGNED_INDEX                                   an index without signature
//   TEST_TOKEN                                            the token the fake registries take
//   TEST_PROXY                                            the http_proxy that reaches ghcr.io and the mirrors
//   TEST_MIRROR, TEST_BAD_MIRROR, TEST_FORGED_MIRROR      INFRA_TOOLS_MIRROR values
// Built-in modules only: the jobs install no dependencies.
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { appendFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { copyAction, publishIndex, startProxy, testKey, testTools } from './action-index.mjs';
import { FakeRegistry, REPOSITORY, TOKEN } from './fake-registry.mjs';

const MIRRORS = { good: 'mirror.infra-tools.test', bad: 'bad-mirror.infra-tools.test', forged: 'forged-mirror.infra-tools.test' };

// Starts the registries, prints the test environment as one JSON line, and serves until the job ends.
async function serve(dir) {
  const work = await mkdtemp(join(tmpdir(), 'infra-tools-registry-'));
  const source = new FakeRegistry();
  await source.start();
  const key = testKey();
  const tools = await testTools(source, work);
  const digest = await publishIndex(source, tools, { tags: ['latest'], signers: [key.signer] });
  await publishIndex(source, { maven: tools.maven }, { tags: ['unsigned'] });
  await copyAction(dir, { keys: [key.publicKeyPem] });
  // Each mirror holds the source's content under <host>/infra-tools.
  const mirrors = {};
  for (const name of Object.keys(MIRRORS)) {
    mirrors[name] = new FakeRegistry({ name: `infra-tools/${REPOSITORY}` });
    await mirrors[name].start();
    mirrors[name].blobs = source.blobs;
    mirrors[name].manifests = new Map(source.manifests);
  }
  for (const item of tools.maven) for (const { digest: layer } of Object.values(item.platforms)) mirrors.bad.corrupt.add(layer);
  await publishIndex(mirrors.forged, { node: tools.node }, { tags: ['latest'] });
  const routes = { 'ghcr.io': source.host };
  for (const [name, host] of Object.entries(MIRRORS)) routes[host] = mirrors[name].host;
  const proxy = await startProxy(routes);
  const env = {
    INFRA_TOOLS_REGISTRY_SCHEME: 'http',
    TEST_INDEX: `${source.host}/${REPOSITORY}:latest`,
    TEST_INDEX_DIGEST: digest,
    TEST_INDEX_BY_DIGEST: `${source.host}/${REPOSITORY}@${digest}`,
    TEST_UNSIGNED_INDEX: `${source.host}/${REPOSITORY}:unsigned`,
    TEST_TOKEN: TOKEN,
    TEST_PROXY: `http://127.0.0.1:${proxy.address().port}`,
    TEST_MIRROR: `${MIRRORS.good}/infra-tools`,
    TEST_BAD_MIRROR: `${MIRRORS.bad}/infra-tools`,
    TEST_FORGED_MIRROR: `${MIRRORS.forged}/infra-tools`,
  };
  process.stdout.write(`${JSON.stringify(env)}\n`);
}

// Runs serve in a detached process that outlives the step, its log in a file (an inherited output would keep the step open),
// and waits for its environment.
async function start(dir) {
  const log = openSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'infra-tools-registry.log'), 'a');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve', resolve(dir)], { detached: true, stdio: ['ignore', 'pipe', log] });
  const line = await new Promise((ok, ko) => {
    createInterface({ input: child.stdout }).once('line', ok);
    child.once('exit', (code) => ko(new Error(`the registries exited with ${code}, see infra-tools-registry.log`)));
  });
  child.stdout.destroy();
  child.unref();
  const env = Object.entries(JSON.parse(line))
    .map(([name, value]) => `${name}=${value}\n`)
    .join('');
  if (process.env.GITHUB_ENV) await appendFile(process.env.GITHUB_ENV, env);
  process.stdout.write(env);
}

if (process.argv[2] === '--serve') await serve(process.argv[3]);
else if (process.argv[2]) await start(process.argv[2]);
else {
  console.error('usage: node scripts/test/action-registry.mjs <dir>');
  process.exit(2);
}
