// A release in the registries (lib/publish-index.mjs): new tool images checked against their records, the index and its signature
// artifact pushed, latest moved, each a no-op once done; against fake registries.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ENVELOPE_ARTIFACT_TYPE, ENVELOPE_MEDIA_TYPE, indexEntriesOf, indexOf, signatureTag, toolsJson } from '../lib/contract.mjs';
import { EMPTY_CONFIG, sha256 } from '../lib/oci.mjs';
import { moveTag, pushIndex, pushSignature, readSignature, verifyEntries } from '../lib/publish-index.mjs';
import { Registry } from '../lib/registry.mjs';
import { FakeRegistry, TOKEN } from './fake-registry.mjs';
import { toolImage } from './release-fixtures.mjs';

let ghcr;
let gar;
let registry;
let mirror;
beforeEach(async () => {
  await Promise.all([ghcr, gar].filter(Boolean).map((f) => f.stop()));
  ghcr = new FakeRegistry();
  gar = new FakeRegistry({ name: 'ci-30-162810/infra-tools/camunda/infra-tools', user: 'oauth2accesstoken' });
  await Promise.all([ghcr.start(), gar.start()]);
  registry = new Registry(ghcr.repository, { token: TOKEN, scheme: 'http' });
  mirror = new Registry(gar.repository, { token: TOKEN, user: 'oauth2accesstoken', scheme: 'http' });
});
after(() => Promise.all([ghcr.stop(), gar.stop()]));

const writes = (fake) => fake.requests.filter((r) => !r.startsWith('GET') && !r.startsWith('HEAD'));

test('new tool images are verified against their records: platform manifest digests, the layer, and every blob present', async () => {
  const jq = toolImage(ghcr, 'jq', '1.8.1');
  const node = toolImage(ghcr, 'node', '26.14.0', { platforms: ['linux/amd64'] });
  await verifyEntries(registry, [{ tool: 'jq', item: jq }, { tool: 'node', item: node }]);

  const moved = toolImage(ghcr, 'node', '26.13.1');
  ghcr.addToolImage(moved.tag, { 'linux/amd64': Buffer.from('rebuilt'), 'linux/arm64': Buffer.from('node-26.13.1-r1 linux/arm64') });
  const missing = { ...toolImage(ghcr, 'jq', '1.8.2'), tag: 'jq-1.8.2-r9' };
  const lost = toolImage(ghcr, 'jq', '1.8.3');
  ghcr.blobs.delete(lost.platforms['linux/arm64'].digest);
  const resized = toolImage(ghcr, 'jq', '1.8.4');
  resized.platforms['linux/amd64'].size += 1;
  const amd64 = (item) => item.platforms['linux/amd64'];
  await assert.rejects(verifyEntries(registry, [moved, missing, lost, resized].map((item) => ({ tool: item.tag.split('-')[0], item }))), {
    message: [
      `node 26.13.1: node-26.13.1-r1 linux/amd64 manifest is ${ghcr.manifest(moved.tag).manifests[0].digest}, recorded: ${amd64(moved).manifest}`,
      `jq 1.8.2: ${registry.repository}:jq-1.8.2-r9 not found`,
      `jq 1.8.3 linux/arm64: blob ${lost.platforms['linux/arm64'].digest} missing on ${registry.repository}`,
      `jq 1.8.4 linux/amd64: layer [["${amd64(resized).digest}",${amd64(resized).size - 1},"application/vnd.oci.image.layer.v1.tar+gzip"]], recorded: [["${amd64(resized).digest}",${amd64(resized).size},"application/vnd.oci.image.layer.v1.tar+gzip"]]`,
    ].join('\n'),
  });
});

test('the index of tools.json is pushed once as <release>-tools; a tag pointing elsewhere is replaced', async () => {
  const tools = toolsJson('2.0.0', { jq: [toolImage(ghcr, 'jq', '1.8.1')] });
  const { digest } = indexOf(tools);
  assert.deepEqual(await pushIndex(registry, tools), { digest, pushed: true });
  assert.equal(await registry.digest('2.0.0-tools'), digest);
  assert.deepEqual(ghcr.indexEntries('2.0.0-tools'), indexEntriesOf(tools));
  ghcr.requests = [];
  assert.deepEqual(await pushIndex(registry, tools), { digest, pushed: false });
  assert.deepEqual(writes(ghcr), []);

  const lines = [];
  const other = toolsJson('2.0.0', { jq: [toolImage(ghcr, 'jq', '1.8.2')] });
  await pushIndex(registry, other);
  assert.equal((await pushIndex(registry, tools, { log: (l) => lines.push(l) })).pushed, true);
  assert.deepEqual(lines, [`replaced ${registry.repository}:2.0.0-tools (${indexOf(other).digest} → ${digest})`]);
});

test("on a mirror, the index's layers the mirror lacks are copied from the source first", async () => {
  const tools = toolsJson('2.0.0', { jq: [toolImage(ghcr, 'jq', '1.8.1')] });
  const lines = [];
  await pushIndex(mirror, tools, { source: registry, log: (l) => lines.push(l) });
  assert.equal(await mirror.digest('2.0.0-tools'), indexOf(tools).digest);
  for (const e of indexEntriesOf(tools)) assert.deepEqual(gar.blobs.get(e.digest), ghcr.blobs.get(e.digest));
  assert.equal(lines.length, 2);
});

test('the signature artifact is an OCI manifest holding the envelope, tagged after the index digest; pushed once', async () => {
  const { digest } = indexOf(toolsJson('2.0.0', { jq: [toolImage(ghcr, 'jq', '1.8.1')] }));
  const envelope = Buffer.from('{"statement":"e30=","signatures":[]}\n');
  assert.equal(await readSignature(registry, digest), null);
  assert.equal(await pushSignature(registry, digest, envelope), true);
  assert.deepEqual(ghcr.manifest(signatureTag(digest)), {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    artifactType: ENVELOPE_ARTIFACT_TYPE,
    config: EMPTY_CONFIG,
    layers: [{ mediaType: ENVELOPE_MEDIA_TYPE, digest: sha256(envelope), size: envelope.length }],
  });
  assert.deepEqual(await readSignature(registry, digest), envelope);
  ghcr.requests = [];
  assert.equal(await pushSignature(registry, digest, envelope), false);
  assert.deepEqual(writes(ghcr), []);
  const other = Buffer.from('{"statement":"e30=","signatures":[{}]}\n');
  assert.equal(await pushSignature(registry, digest, other), true);
  assert.deepEqual(await readSignature(registry, digest), other);
});

test('latest moves to an index by digest, read from the same registry, once', async () => {
  const tools = toolsJson('2.0.0', { jq: [toolImage(ghcr, 'jq', '1.8.1')] });
  const { digest } = await pushIndex(registry, tools);
  assert.equal(await moveTag(registry, 'latest', digest), true);
  assert.equal(await registry.digest('latest'), digest);
  ghcr.requests = [];
  assert.equal(await moveTag(registry, 'latest', digest), false);
  assert.deepEqual(writes(ghcr), []);
  await assert.rejects(moveTag(mirror, 'latest', digest), /HTTP 404/);
});
