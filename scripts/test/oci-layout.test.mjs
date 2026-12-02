// Pushing the tested tool image (an OCI layout written by Bake) to the registry, against the fake registry, and reading what
// its record item holds from the layout.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { sha256 } from '../lib/oci.mjs';
import { layoutPlatforms, pushOciLayout, reusedManifests } from '../lib/oci-layout.mjs';
import { Registry } from '../lib/registry.mjs';
import { FakeRegistry, TOKEN } from './fake-registry.mjs';
import { writeLayout } from './oci-layout-fixture.mjs';

let work;
let layout;
before(async () => {
  work = await mkdtemp(join(tmpdir(), 'infra-tools-layout-'));
  layout = await writeLayout(join(work, 'both'));
});
after(() => rm(work, { recursive: true, force: true }));

let fake;
let registry;
beforeEach(async () => {
  await fake?.stop();
  fake = new FakeRegistry();
  await fake.start();
  registry = new Registry(fake.repository, { token: TOKEN, scheme: 'http' });
});
after(() => fake.stop());

test('the tool image is pushed byte for byte under its tag', async () => {
  assert.equal(await pushOciLayout(registry, join(work, 'both'), 'maven-3.9.16-r2'), layout.index);
  assert.equal(sha256(fake.manifests.get('maven-3.9.16-r2').bytes), layout.index);
  assert.equal(await registry.digest('maven-3.9.16-r2'), layout.index);
  assert.deepEqual(await registry.toolImageLayers('maven-3.9.16-r2'), {
    'linux/amd64': { digest: layout.platforms.amd64.layer, size: 24, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip' },
    'linux/arm64': { digest: layout.platforms.arm64.layer, size: 24, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip' },
  });
  const layer = await readFile(join(work, 'both', 'blobs/sha256', layout.platforms.arm64.layer.slice(7)));
  assert.deepEqual(fake.blobs.get(layout.platforms.arm64.layer), layer);
});

test('the record item of a layout holds each platform\'s manifest digest and single layer', async () => {
  assert.deepEqual(await layoutPlatforms(join(work, 'both')), {
    'linux/amd64': { manifest: layout.platforms.amd64.manifest.digest, digest: layout.platforms.amd64.layer, size: 24, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip' },
    'linux/arm64': { manifest: layout.platforms.arm64.manifest.digest, digest: layout.platforms.arm64.layer, size: 24, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip' },
  });
  const one = await writeLayout(join(work, 'one'), { platforms: ['arm64'] });
  assert.deepEqual(Object.keys(await layoutPlatforms(join(work, 'one'))), ['linux/arm64']);
  assert.equal((await layoutPlatforms(join(work, 'one')))['linux/arm64'].manifest, one.platforms.arm64.manifest.digest);
});

test('the push overwrites an existing tag: whether it may is the record\'s to say (lib/build.mjs pushBuild)', async () => {
  fake.addToolImage('maven-3.9.16-r2', { 'linux/amd64': Buffer.from('unrecorded'), 'linux/arm64': Buffer.from('unrecorded') });
  await pushOciLayout(registry, join(work, 'both'), 'maven-3.9.16-r2');
  assert.equal(await registry.digest('maven-3.9.16-r2'), layout.index);
});

test('a platform added to a recorded tool image is pushed with the other platforms reused by their manifest digests', async () => {
  const dir = join(work, 'added');
  const built = await writeLayout(dir, { platforms: ['arm64'] });
  fake.addToolImage('maven-3.9.16-r1', { 'linux/amd64': Buffer.from('published amd64 layer') }, { 'org.opencontainers.image.revision': 'old' });
  const published = fake.manifest('maven-3.9.16-r1').manifests[0];
  const item = { tag: 'maven-3.9.16-r1', platforms: { 'linux/amd64': { manifest: published.digest } } };
  const reuse = await reusedManifests(registry, item, ['linux/amd64']);
  assert.deepEqual(reuse, [{ mediaType: published.mediaType, digest: published.digest, size: published.size, platform: { os: 'linux', architecture: 'amd64' } }]);
  assert.ok(fake.requests.every((r) => !r.includes('maven-3.9.16-r1')), 'read by digest, never by tag');
  await pushOciLayout(registry, dir, 'maven-3.9.16-r2', { reuse });
  const index = fake.manifest('maven-3.9.16-r2');
  assert.deepEqual(index.manifests.map((d) => [d.platform.architecture, d.digest]), [['amd64', published.digest], ['arm64', built.platforms.arm64.manifest.digest]]);
  assert.deepEqual(index.annotations, { 'org.opencontainers.image.revision': 'abc123' }, 'the build commit of the platform built');
  assert.equal((await registry.toolImageLayers('maven-3.9.16-r2'))['linux/arm64'].digest, built.platforms.arm64.layer);
  assert.deepEqual(await registry.toolImagePlatforms('maven-3.9.16-r2'), ['linux/amd64', 'linux/arm64']);
  await assert.rejects(reusedManifests(registry, item, ['linux/arm64']), { message: 'maven-3.9.16-r1: no linux/arm64 manifest recorded to reuse' });
});
