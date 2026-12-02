// The release jobs of release.yml (release.mjs prepare, attach and publish, with the sign job's lib/sign.mjs between), against fake
// registries, a fake GitHub and a git repository: a release from its draft to latest and Pages, reruns that change nothing, and
// failures resumed by a rerun (D8).
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { envelopeBytes, indexOf, signatureTag, toolsJson, verifyEnvelope } from '../lib/contract.mjs';
import { GitHub } from '../lib/github.mjs';
import { readSignature } from '../lib/publish-index.mjs';
import { attachRelease, prepareRelease, publishRelease } from '../lib/publish-release.mjs';
import { Registry } from '../lib/registry.mjs';
import { verifyReleaseAssets } from '../lib/release.mjs';
import { localSigners, signRelease } from '../lib/sign.mjs';
import { FakeGitHub, PUSH_TOKEN, READ_TOKEN } from './fake-github.mjs';
import { FakeRegistry, TOKEN } from './fake-registry.mjs';
import { keyPair, keyringFiles, record, releaseManifest, RELEASES_APP, tempRepo, toolDefinition, toolImage } from './release-fixtures.mjs';

const REPOSITORY = 'camunda/infra-tools';
const CHANGELOG = '## Features\n\n* **jq:** publish 1.8.1';

let ghcr;
let gar;
let github;
let repo;
let key;
let registry;
let mirrors;
let site; // the deployed Pages site
const repos = [];
beforeEach(async () => {
  await Promise.all([ghcr, gar, github].filter(Boolean).map((f) => f.stop()));
  ghcr = new FakeRegistry();
  gar = new FakeRegistry({ name: 'ci-30-162810/infra-tools/camunda/infra-tools', user: 'oauth2accesstoken' });
  github = new FakeGitHub(REPOSITORY);
  await Promise.all([ghcr.start(), gar.start(), github.start()]);
  registry = new Registry(ghcr.repository, { token: TOKEN, scheme: 'http' });
  mirrors = [{ name: 'gar', registry: new Registry(gar.repository, { token: TOKEN, user: 'oauth2accesstoken', scheme: 'http', retryDelays: [0] }) }];
  repo = await tempRepo();
  repos.push(repo);
  key = keyPair();
  site = {};
  // Publishing a draft creates its tag.
  github.onPublish = (release) => repo.tag(release.tag_name, release.target_commitish);
});
after(() => Promise.all([ghcr.stop(), gar.stop(), github.stop(), ...repos.map((r) => r.remove())]));

// The prepare job runs from main, the branch of the temporary repository.
const common = () => ({ registry, mirrors, repository: REPOSITORY, github: new GitHub(REPOSITORY, { token: PUSH_TOKEN, api: github.url, retryDelays: [0] }), git: repo.git, branch: 'main', app: RELEASES_APP });

// Release X.Y.Z of files committed (records, tool definitions) by its release PR, drafted by release-please at that commit.
async function draft(version, files) {
  const target = await repo.commit({ ...files, ...releaseManifest(version) });
  github.addRelease({ tag_name: version, draft: true, target_commitish: target, body: CHANGELOG, author: { login: RELEASES_APP } });
  return target;
}

// The first release: jq 1.8.1 and node 26.13.1 published by the reconciler, the action's keyring holding the signing key.
async function firstRelease() {
  const jq = toolImage(ghcr, 'jq', '1.8.1');
  const node = toolImage(ghcr, 'node', '26.13.1', { addToPath: null });
  const target = await draft('2.0.0', { 'tools/jq/tool.json': toolDefinition(), 'tools/node/tool.json': toolDefinition(), 'published/jq.json': record(jq), 'published/node.json': record(node), ...keyringFiles(key) });
  return { jq, node, target };
}

// The release as release.yml runs it: prepare; for a draft, sign (sign job: its own read-only token, the digest pushed) and
// attach, the smoke test passing; then publish, and the Pages deploy. failAt: the release.yml fail-at input. Returns what each
// job returned.
async function release({ failAt } = {}) {
  const prepared = await prepareRelease({ ...common(), failAt });
  if (prepared.failures.length) return { prepared };
  let attached;
  if (prepared.draft) {
    const readOnly = new GitHub(REPOSITORY, { token: READ_TOKEN, api: github.url, retryDelays: [0] });
    const signed = await signRelease({ github: readOnly, git: repo.git, version: prepared.release, target: prepared.target, branch: 'main', expect: prepared.index, signers: localSigners([key.privateKeyPem]) });
    attached = await attachRelease({ ...common(), version: prepared.release, signed: { tools: signed.toolsBytes, envelope: envelopeBytes(signed.envelope) }, failAt });
    if (attached.failures.length) return { prepared, attached };
  }
  const published = await publishRelease({ ...common(), expected: { version: prepared.release, draft: prepared.draft }, deployed: async (name) => site[name] ?? null, failAt });
  if (published.pages) site = published.pages;
  return { prepared, attached, published };
}

const writes = () => [...ghcr.requests, ...gar.requests].filter((r) => !r.startsWith('GET') && !r.startsWith('HEAD'));
const resetRequests = () => {
  ghcr.requests = [];
  gar.requests = [];
  github.writes = [];
};
const failed = (result) => Object.values(result).flatMap((job) => job?.failures ?? []).map((f) => f.key.step);

test('without any release, there is nothing to do', async () => {
  const { prepared, published } = await release();
  assert.deepEqual({ ...prepared, resolve: undefined }, { release: null, draft: false, failures: [], resolve: undefined });
  assert.deepEqual(published, { release: null, pages: null, failures: [], resolve: ['release/drafts'] });
  assert.deepEqual([...writes(), ...github.writes], []);
});

test('the first release goes from its draft to the registries, signed, attached, published, latest and Pages; a rerun changes nothing', async () => {
  const { jq, node, target } = await firstRelease();
  const result = await release();
  assert.deepEqual(failed(result), []);
  const tools = toolsJson('2.0.0', { jq: [jq], node: [node] });
  const { digest } = indexOf(tools);
  assert.equal(result.prepared.index, digest);
  assert.deepEqual(result.prepared.resolve, ['release/drafts', 'release/index', 'release/mirror.gar']);
  assert.deepEqual(result.attached.resolve, ['release/drafts', 'release/sign', 'release/notes']);
  assert.deepEqual(result.published.resolve, ['release/drafts', 'release/undraft', 'release/latest', 'release/pages']);

  // Same digests everywhere: the index, the tool images, latest; the signature artifact is the attached envelope.
  for (const r of [registry, mirrors[0].registry]) {
    assert.equal(await r.digest('2.0.0-tools'), digest);
    assert.equal(await r.digest('latest'), digest);
    for (const { tag } of [jq, node]) assert.equal(await r.digest(tag), await registry.digest(tag));
    assert.deepEqual(await readSignature(r, digest), github.asset('2.0.0', 'index.envelope.json'));
  }
  // The draft is published at its target, with its tag name, its changelog and the tool tables, and its verified assets.
  const published = github.release('2.0.0');
  assert.deepEqual({ draft: published.draft, tag: published.tag_name, target: published.target_commitish, latest: published.make_latest }, { draft: false, tag: '2.0.0', target, latest: 'true' });
  assert.ok(published.body.startsWith(`${CHANGELOG}\n\n<!-- infra-tools: tools -->\n## Tools\n\nIndex: \`2.0.0-tools\`\n\n### ➕ Added`));
  const assets = { tools: github.asset('2.0.0', 'tools.json'), envelope: github.asset('2.0.0', 'index.envelope.json') };
  assert.deepEqual(verifyReleaseAssets('2.0.0', assets, { [key.keyId]: key.publicKeyPem }).tools, tools);
  assert.deepEqual(Object.keys(site).sort(), ['jq.json', 'node.json', 'release.json']);
  assert.deepEqual(JSON.parse(site['node.json']), { releases: [{ version: '26.13.1', releaseTimestamp: '2026-12-01T00:00:00.000Z' }] });

  resetRequests();
  const rerun = await release();
  assert.deepEqual(failed(rerun), []);
  assert.deepEqual({ release: rerun.prepared.release, draft: rerun.prepared.draft, attached: rerun.attached }, { release: '2.0.0', draft: false, attached: undefined });
  assert.equal(rerun.published.pages, null);
  assert.deepEqual([...writes(), ...github.writes], []);
});

test('a release builds on the previous one: only its new tool images are verified and copied, removed versions leave it', async () => {
  const { jq } = await firstRelease();
  await release();
  const node = toolImage(ghcr, 'node', '26.14.0', { addToPath: null });
  const jq2 = toolImage(ghcr, 'jq', '1.8.2');
  await draft('2.1.0', {
    'tools/node/tool.json': toolDefinition(['26.13.1']),
    'published/node.json': record(toolImage(ghcr, 'node', '26.13.1', { addToPath: null }), node),
    'published/jq.json': record(jq, jq2),
  });
  resetRequests();
  const result = await release();
  assert.deepEqual(failed(result), []);
  const tools = toolsJson('2.1.0', { jq: [jq, jq2], node: [node] });
  assert.equal(result.prepared.index, indexOf(tools).digest);
  // On the mirror, only the new tool images, the index, its signature and latest.
  const tagged = gar.requests.filter((r) => r.startsWith('PUT') && r.includes('/manifests/') && !r.includes('/manifests/sha256:')).map((r) => r.split('/manifests/')[1]);
  assert.deepEqual(tagged, ['jq-1.8.2-r1', 'node-26.14.0-r1', '2.1.0-tools', signatureTag(indexOf(tools).digest), 'latest']);
  const body = github.release('2.1.0').body;
  assert.match(body, /Index: `2\.1\.0-tools`, previous: `2\.0\.0-tools`/);
  assert.match(body, /### ➕ Added\n\n.*\n.*\n\| jq \| 1\.8\.2 .*\n\| node \| 26\.14\.0 /);
  assert.match(body, /### ➖ Removed\n\n.*\n.*\n\| node \| 26\.13\.1 /);
  assert.deepEqual(JSON.parse(site['node.json']).releases.map((r) => r.version), ['26.14.0']);
  assert.equal(await registry.digest('latest'), indexOf(tools).digest);
});

// Each step, failed once its work is done (release.yml fail-at): the rerun completes the release, writing nothing twice.
for (const step of ['drafts', 'index', 'mirror.gar', 'sign', 'notes', 'undraft', 'latest', 'pages']) {
  test(`a failure at the ${step} step is reported, and a rerun completes the release from its end state`, async () => {
    await firstRelease();
    const first = await release({ failAt: step });
    assert.deepEqual(failed(first), [step]);
    const [report] = Object.values(first).flatMap((job) => job?.failures ?? []);
    assert.deepEqual(report.key, { flow: 'release', step, ...(step !== 'drafts' && { release: '2.0.0' }) });
    assert.match(report.errors[step], /failure injected once its work is done \(fail-at\)/);
    const done = await release();
    assert.deepEqual(failed(done), []);
    const { digest } = indexOf(toolsJson('2.0.0', { jq: [toolImage(ghcr, 'jq', '1.8.1')], node: [toolImage(ghcr, 'node', '26.13.1', { addToPath: null })] }));
    for (const r of [registry, mirrors[0].registry]) assert.equal(await r.digest('latest'), digest);
    assert.equal(github.release('2.0.0').draft, false);
    assert.deepEqual([...github.assets.values()].map((a) => a.name).sort(), ['index.envelope.json', 'tools.json']);
    assert.deepEqual(Object.keys(site).sort(), ['jq.json', 'node.json', 'release.json']);
    resetRequests();
    assert.deepEqual(failed(await release()), []);
    assert.deepEqual([...writes(), ...github.writes], []);
  });
}

test('a mirror that cannot be reached fails its step only: the release stays a draft until a rerun reaches it', async () => {
  await firstRelease();
  const reachable = mirrors;
  mirrors = [{ name: 'gar', error: 'MIRROR_TOKEN_GAR is not set: the login step of mirror gar failed, see its log' }];
  const result = await release();
  assert.deepEqual(failed(result), ['mirror.gar']);
  assert.equal(result.prepared.failures[0].errors['mirror.gar'], 'MIRROR_TOKEN_GAR is not set: the login step of mirror gar failed, see its log');
  assert.equal(github.release('2.0.0').draft, true);
  assert.deepEqual(gar.requests, []);
  mirrors = reachable;
  assert.deepEqual(failed(await release()), []);
  assert.equal(github.release('2.0.0').draft, false);
});

test('a tool image not as its record says fails the index step, pushing no index', async () => {
  const { jq } = await firstRelease();
  ghcr.addToolImage(jq.tag, { 'linux/amd64': Buffer.from('overwritten'), 'linux/arm64': Buffer.from('overwritten') });
  const result = await release();
  assert.deepEqual(failed(result), ['index']);
  assert.match(result.prepared.failures[0].errors.index, /jq 1\.8\.1: jq-1\.8\.1-r1 linux\/amd64 manifest is sha256:[0-9a-f]{64}, recorded: /);
  assert.equal(await registry.exists('2.0.0-tools'), false);
});

test('without a draft, a rerun completes the latest published release: latest moved back, Pages deployed again', async () => {
  await firstRelease();
  await release();
  const digest = await registry.digest('latest');
  // A mirror's latest moved (no tag immutability, D15), and a Pages site lost.
  const other = await mirrors[0].registry.digest(toolImage(ghcr, 'jq', '1.8.1').tag);
  await mirrors[0].registry.putManifestBytes((await mirrors[0].registry.manifestAt(other)).bytes, 'application/vnd.oci.image.index.v1+json', 'latest');
  site = {};
  resetRequests();
  const result = await release();
  assert.deepEqual(failed(result), []);
  assert.equal(await mirrors[0].registry.digest('latest'), digest);
  assert.deepEqual(Object.keys(site).sort(), ['jq.json', 'node.json', 'release.json']);
  assert.deepEqual(github.writes, []);
  assert.deepEqual(writes(), [`PUT /v2/${gar.name}/manifests/latest`]);
});

test('a rerun keeps the signature artifact already pushed: the sign job signs again, with another issued time', async () => {
  await firstRelease();
  const first = await release({ failAt: 'notes' });
  assert.deepEqual(failed(first), ['notes']);
  const digest = first.prepared.index;
  const pushed = await readSignature(registry, digest);
  await release();
  assert.deepEqual(await readSignature(registry, digest), pushed);
  assert.deepEqual(await readSignature(mirrors[0].registry, digest), pushed);
  assert.deepEqual(github.asset('2.0.0', 'index.envelope.json'), pushed);
  assert.ok(verifyEnvelope(JSON.parse(pushed), { [key.keyId]: key.publicKeyPem }));
});

test('the prepare job refuses a draft another account created, or one at a commit outside the branch it runs from', async () => {
  const earlier = await repo.commit({}, 'chore: before the release PR');
  await firstRelease();
  github.release('2.0.0').author = { login: 'mallory' };
  const forged = await prepareRelease(common());
  assert.deepEqual(failed({ forged }), ['drafts']);
  assert.match(forged.failures[0].errors.drafts, /^draft release 2\.0\.0 \(id \d+\) was created by mallory, not infra-releases\[bot\]/);
  github.release('2.0.0').author = { login: RELEASES_APP };
  const elsewhere = await prepareRelease({ ...common(), branch: earlier });
  assert.deepEqual(failed({ elsewhere }), ['drafts']);
  assert.match(elsewhere.failures[0].errors.drafts, /^release 2\.0\.0 at [0-9a-f]{40}: not in the history of [0-9a-f]{40}/);
  assert.deepEqual([...writes(), ...github.writes], []);
  assert.equal(github.release('2.0.0').draft, true);
});

// "Re-run failed jobs" reruns the publish job with the prepare job's outputs: the draft it expects is published already.
test('a rerun of the publish job after the undraft step resumes the release it published', async () => {
  await firstRelease();
  const first = await release({ failAt: 'undraft' });
  assert.deepEqual(failed(first), ['undraft']);
  assert.equal(github.release('2.0.0').draft, false);
  const expected = { version: first.prepared.release, draft: true };
  const rerun = await publishRelease({ ...common(), expected, deployed: async (name) => site[name] ?? null });
  assert.deepEqual(rerun.failures, []);
  assert.deepEqual(rerun.resolve, ['release/drafts', 'release/undraft', 'release/latest', 'release/pages']);
  for (const r of [registry, mirrors[0].registry]) assert.equal(await r.digest('latest'), first.prepared.index);
  assert.deepEqual(Object.keys(rerun.pages).sort(), ['jq.json', 'node.json', 'release.json']);
});

test('the publish job publishes only the release in progress the prepare job found', async () => {
  await firstRelease();
  const prepared = await prepareRelease(common());
  // A draft the prepare job did not see, signed nor smoke tested.
  const result = await publishRelease({ ...common(), expected: { version: null, draft: false } });
  assert.deepEqual(result.failures.map((f) => f.errors.drafts), ['the release in progress changed since the prepare job: draft 2.0.0, expected none']);
  const unsigned = await publishRelease({ ...common(), expected: { version: prepared.release, draft: true } });
  assert.match(unsigned.failures[0].errors.undraft, /release 2\.0\.0: no tools\.json asset/);
  assert.equal(github.release('2.0.0').draft, true);
});
