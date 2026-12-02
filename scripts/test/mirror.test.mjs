// Copying the tool images new to a release to a mirror (release.mjs prepare, mirror step), against two fake registries.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { duration, size } from '../lib/log.mjs';
import { copyToolImage } from '../lib/mirror.mjs';
import { Registry } from '../lib/registry.mjs';
import { FakeRegistry, TOKEN } from './fake-registry.mjs';
import { toolImage } from './release-fixtures.mjs';

// The lines copyToolImage logs, timings masked.
function logged() {
  const lines = [];
  const log = (line) => lines.push(line.replace(/in \d+\.\d s \(\d+\.\d MB\/s\)/, 'in … (… MB/s)'));
  return { lines, log };
}

let source;
let mirror;
let fakes = [];
beforeEach(async () => {
  await Promise.all(fakes.map((f) => f.stop()));
  const ghcr = new FakeRegistry();
  const gar = new FakeRegistry({ name: 'ci-30-162810/infra-tools/camunda/infra-tools', user: 'oauth2accesstoken' });
  fakes = [ghcr, gar];
  await Promise.all(fakes.map((f) => f.start()));
  source = { fake: ghcr, registry: new Registry(ghcr.repository, { token: TOKEN, scheme: 'http' }) };
  // No wait between retries: a rejected push answers 500 every time.
  mirror = { fake: gar, registry: new Registry(gar.repository, { token: TOKEN, user: 'oauth2accesstoken', scheme: 'http', retryDelays: [0, 0] }) };
});
after(() => Promise.all(fakes.map((f) => f.stop())));

// The tool image of a tag on a registry: its index, platform manifests and blobs, by digest.
function image(fake, tag) {
  const index = fake.manifest(tag);
  const manifests = index.manifests.map((d) => fake.manifest(d.digest));
  return { index, manifests, blobs: manifests.flatMap((m) => [m.config, ...m.layers]).map((b) => fake.blobs.get(b.digest)) };
}

test('a tool image is copied with its platform manifests, config and layers, same digests; a second copy does nothing', async () => {
  const item = toolImage(source.fake, 'jq', '1.8.1');
  const { lines, log } = logged();
  assert.equal(await copyToolImage(source.registry, mirror.registry, 'jq', item, { log }), true);
  assert.equal(await mirror.registry.digest(item.tag), await source.registry.digest(item.tag));
  assert.deepEqual(image(mirror.fake, item.tag), image(source.fake, item.tag));
  assert.deepEqual(lines, [
    'blob sha256:44136fa3… 0.0 MB copied in … (… MB/s)',
    `blob ${item.platforms['linux/amd64'].digest.slice(0, 15)}… 0.0 MB copied in … (… MB/s)`,
    'blob sha256:44136fa3… present, skipped',
    `blob ${item.platforms['linux/arm64'].digest.slice(0, 15)}… 0.0 MB copied in … (… MB/s)`,
    'jq-1.8.1-r1: 3 blobs copied (0.0 MB), 1 present',
  ]);
  mirror.fake.requests = [];
  const again = logged();
  assert.equal(await copyToolImage(source.registry, mirror.registry, 'jq', item, { log: again.log }), false);
  assert.deepEqual(mirror.fake.requests.filter((r) => !r.startsWith('GET') && !r.startsWith('HEAD')), []);
  assert.deepEqual(again.lines, [`${mirror.registry.repository}:jq-1.8.1-r1 already holds ${await source.registry.digest(item.tag)}, nothing to copy`]);
});

test('a mirror tag pointing to other content is replaced by the source tool image (no tag immutability on mirrors, D15)', async () => {
  const other = toolImage(mirror.fake, 'jq', '1.8.1');
  mirror.fake.addToolImage(other.tag, { 'linux/amd64': Buffer.from('tampered') });
  const earlier = await mirror.registry.digest(other.tag);
  const item = toolImage(source.fake, 'jq', '1.8.1');
  const { lines, log } = logged();
  assert.equal(await copyToolImage(source.registry, mirror.registry, 'jq', item, { log }), true);
  const digest = await source.registry.digest(item.tag);
  assert.equal(await mirror.registry.digest(item.tag), digest);
  assert.equal(lines.at(-1), `replaced ${mirror.registry.repository}:jq-1.8.1-r1 (${earlier} → ${digest})`);
});

test('a source tool image that is not the recorded one is not copied', async () => {
  const item = toolImage(source.fake, 'jq', '1.8.1');
  source.fake.addToolImage(item.tag, { 'linux/amd64': Buffer.from('rebuilt amd64'), 'linux/arm64': Buffer.from('rebuilt arm64') });
  await assert.rejects(copyToolImage(source.registry, mirror.registry, 'jq', item), /jq 1\.8\.1: jq-1\.8\.1-r1 linux\/amd64 manifest is sha256:[0-9a-f]{64}, recorded: sha256:/);
  assert.equal(mirror.fake.manifests.size, 0);
  assert.equal(mirror.fake.blobs.size, 0);
});

test('an interrupted copy leaves no tag on the mirror, and the next copy completes it; a corrupt blob is not copied', async () => {
  const item = toolImage(source.fake, 'jq', '1.8.1');
  mirror.fake.rejected.add(item.tag);
  await assert.rejects(copyToolImage(source.registry, mirror.registry, 'jq', item));
  assert.ok(!mirror.fake.manifests.has(item.tag));
  mirror.fake.rejected.clear();
  mirror.fake.requests = [];
  assert.equal(await copyToolImage(source.registry, mirror.registry, 'jq', item), true);
  assert.equal(mirror.fake.requests.filter((r) => r.startsWith('PUT') && r.includes('/blobs/uploads/')).length, 0, 'every blob was copied before');

  const node = toolImage(source.fake, 'node', '26.14.0');
  source.fake.corrupt.add(node.platforms['linux/arm64'].digest);
  await assert.rejects(copyToolImage(source.registry, mirror.registry, 'node', node), /does not match its digest/);
  assert.ok(!mirror.fake.manifests.has(node.tag));
});

test('a tool image is copied to an ECR mirror, logged in with Basic auth as AWS and its ECR password', async () => {
  const ecr = new FakeRegistry({ ecrPassword: 'ecr-password' });
  fakes.push(ecr);
  await ecr.start();
  const registry = new Registry(ecr.repository, { token: 'ecr-password', user: 'AWS', scheme: 'http' });
  const item = toolImage(source.fake, 'jq', '1.8.1');
  assert.equal(await copyToolImage(source.registry, registry, 'jq', item), true);
  assert.deepEqual(image(ecr, item.tag), image(source.fake, item.tag));
});

test('sizes and durations are logged as the action logs them, minutes past one minute', () => {
  assert.deepEqual([size(0), size(209_000_000), size(1_181_116_006)], ['0.0 MB', '199.3 MB', '1.1 GB']);
  assert.deepEqual([duration(0), duration(3_240), duration(59_900), duration(141_000)], ['0.0 s', '3.2 s', '59.9 s', '2m 21s']);
});
