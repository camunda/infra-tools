// The release's tools.json, built on the previous signed release (PLAN.md D7), its checks, notes and Renovate files.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { indexOf, parseToolsJson, toolsJson } from '../lib/contract.mjs';
import {
  buildReleaseTools,
  checkDraftAuthor,
  checkReleaseTarget,
  draftRelease,
  keyringAt,
  newEntries,
  pagesFiles,
  previousRelease,
  releaseBody,
  releaseInProgress,
  releaseNotes,
  releaseTools,
  verifyReleaseAssets,
} from '../lib/release.mjs';
import { keyPair, keyringFiles, record, releaseManifest, RELEASES_APP, signedAssets, tempRepo, toolDefinition, versionItem } from './release-fixtures.mjs';

const repos = [];
after(() => Promise.all(repos.map((r) => r.remove())));
const repo = async () => {
  const r = await tempRepo();
  repos.push(r);
  return r;
};
const versions = (tools) => Object.entries(tools.tools).flatMap(([tool, items]) => items.map((i) => `${tool} ${i.version} r${i.revision}`));
const published = (tag, extra = {}) => ({ id: tag.length, name: tag, tag_name: tag, target_commitish: 'main', draft: false, prerelease: false, ...extra });

test('the draft release is the only draft; tool releases and published releases are not drafts', () => {
  assert.equal(draftRelease([published('1.1.0'), published('maven-3.9.16-r1')], 'camunda/infra-tools'), null);
  const draft = published('1.2.0', { id: 7, draft: true });
  assert.equal(draftRelease([published('1.1.0'), draft, published('maven-3.9.16-r1')], 'camunda/infra-tools'), draft);
});

test('a second draft fails, naming every draft, instead of being published later', () => {
  const releases = [published('1.2.0', { id: 5, draft: true }), published('1.3.0', { id: 6, draft: true })];
  assert.throws(() => draftRelease(releases, 'camunda/infra-tools'), { message: '2 draft releases, 1 at most: 1.2.0 (id 5, tag name 1.2.0), 1.3.0 (id 6, tag name 1.3.0)' });
});

test('a draft that lost its tag name fails, with the command that restores it, instead of being skipped', () => {
  // An update of a draft without its tag name resets it to untagged-<hash>.
  const draft = { id: 7, name: 'v1.2.0', tag_name: 'untagged-4f1cdd3a73e23735f2b7', target_commitish: '1279cdf', draft: true };
  assert.throws(() => draftRelease([draft], 'camunda/infra-tools'), {
    message:
      'draft release v1.2.0 (id 7) has tag name untagged-4f1cdd3a73e23735f2b7, not X.Y.Z: restore it with ' +
      'gh api -X PATCH repos/camunda/infra-tools/releases/7 -f tag_name=<X.Y.Z> -f target_commitish=1279cdf, then run the workflow',
  });
});

test('the previous release is the highest published X.Y.Z below the release, by number: never a draft, a prerelease or a tool release', () => {
  const releases = [published('0.2.0'), published('0.10.0'), published('0.9.0'), published('0.11.0', { draft: true }), published('0.12.0', { prerelease: true }), published('maven-3.9.16-r1')];
  assert.equal(previousRelease(releases, '0.11.0').tag_name, '0.10.0');
  assert.equal(previousRelease(releases, '0.10.0').tag_name, '0.9.0');
  assert.equal(previousRelease(releases, '0.2.0'), null);
  assert.equal(previousRelease(releases).tag_name, '0.10.0');
});

test('the release in progress is the draft, else the latest published release, at its tag; none before the first release', () => {
  const draft = published('1.2.0', { draft: true, target_commitish: 'abc' });
  assert.deepEqual(releaseInProgress([published('1.1.0'), draft], 'o/r'), { version: '1.2.0', release: draft, draft: true, ref: 'abc' });
  assert.deepEqual(releaseInProgress([published('1.0.0'), published('1.1.0')], 'o/r'), { version: '1.1.0', release: published('1.1.0'), draft: false, ref: 'refs/tags/1.1.0' });
  assert.equal(releaseInProgress([published('jq-1.8.1-r1')], 'o/r'), null);
});

test('a release is built and signed only at a commit of its branch whose manifest names it, above every published release', async () => {
  const r = await repo();
  const earlier = await r.commit(releaseManifest('2.0.0'));
  const target = await r.commit(releaseManifest('2.1.0'));
  const releases = [published('2.0.0'), published('2.1.0', { draft: true }), published('jq-1.8.2-r1')];
  checkReleaseTarget(r.git, releases, { version: '2.1.0', target, branch: 'main' });
  // A draft aimed at a commit the branch does not hold, as one of another branch.
  assert.throws(() => checkReleaseTarget(r.git, releases, { version: '2.1.0', target, branch: earlier }), {
    message: `release 2.1.0 at ${target}: not in the history of ${earlier}: a release is built from reviewed commits only`,
  });
  assert.throws(() => checkReleaseTarget(r.git, releases, { version: '2.2.0', target, branch: 'main' }), {
    message: `release 2.2.0 at ${target}: .github/config/.release-please-manifest.json names 2.1.0, not 2.2.0: not the merge of its release PR`,
  });
  const without = await r.commit({ '.github/config/.release-please-manifest.json': null });
  assert.throws(() => checkReleaseTarget(r.git, releases, { version: '2.1.0', target: without, branch: 'main' }), /names no version, not 2\.1\.0/);
  assert.throws(() => checkReleaseTarget(r.git, [published('2.1.0'), published('2.0.0')], { version: '2.1.0', target, branch: 'main' }), {
    message: `release 2.1.0 at ${target}: not above 2.1.0, the highest published release: a release number is never reused`,
  });
  // By number, not as text.
  const nine = await r.commit(releaseManifest('2.9.0'));
  assert.throws(() => checkReleaseTarget(r.git, [published('2.10.0')], { version: '2.9.0', target: nine, branch: 'main' }), /not above 2\.10\.0/);
});

test("a draft is release-please's only when the Releases App created it", () => {
  const draft = published('2.1.0', { id: 7, draft: true, author: { login: RELEASES_APP } });
  checkDraftAuthor(draft, RELEASES_APP);
  assert.throws(() => checkDraftAuthor({ ...draft, author: { login: 'mallory' } }, RELEASES_APP), {
    message: 'draft release 2.1.0 (id 7) was created by mallory, not infra-releases[bot]: delete it unless release-please created it',
  });
  assert.throws(() => checkDraftAuthor({ ...draft, author: undefined }, RELEASES_APP), /created by nobody known/);
  assert.throws(() => checkDraftAuthor(draft, ''), { message: 'no Releases App login to check the draft against' });
});

test('the first signed release is built from every record, minus the removed versions (bootstrap)', async () => {
  const r = await repo();
  const target = await r.commit({
    'tools/jq/tool.json': toolDefinition(),
    'tools/node/tool.json': toolDefinition(['26.12.0']),
    'published/jq.json': record(versionItem('jq', '1.8.1')),
    'published/node.json': record(versionItem('node', '26.12.0'), versionItem('node', '26.13.1', { revision: 2 })),
    'published/README.md': 'not a record',
  });
  const tools = releaseTools(r.git, { version: '2.0.0', target, previous: null });
  assert.deepEqual(versions(tools), ['jq 1.8.1 r1', 'node 26.13.1 r2']);
  assert.equal(tools.release, '2.0.0');
  assert.deepEqual(parseToolsJson(Buffer.from(JSON.stringify(tools))), tools);
  assert.equal('publishedAt' in tools.tools.jq[0], false);
});

test('a release is the previous tools.json + the records changed since its tag − the removed versions at the target', async () => {
  const r = await repo();
  const jq = record(versionItem('jq', '1.8.1'), versionItem('jq', '1.8.0'));
  await r.commit({ 'tools/jq/tool.json': toolDefinition(), 'tools/node/tool.json': toolDefinition(), 'published/jq.json': jq, 'published/node.json': record(versionItem('node', '26.12.0'), versionItem('node', '26.13.1')) });
  r.tag('2.0.0');
  // The previous release carries what it signed: jq 1.8.0 was not in it, and its record did not change since.
  const previous = { version: '2.0.0', tools: toolsJson('2.0.0', { jq: [versionItem('jq', '1.8.1')], node: [versionItem('node', '26.12.0'), versionItem('node', '26.13.1')] }) };
  const target = await r.commit({
    'tools/node/tool.json': toolDefinition(['26.12.0']),
    'published/node.json': record(versionItem('node', '26.12.0'), versionItem('node', '26.13.1', { revision: 2 }), versionItem('node', '26.14.0')),
  });
  const tools = releaseTools(r.git, { version: '2.1.0', target, previous });
  assert.deepEqual(versions(tools), ['jq 1.8.1 r1', 'node 26.13.1 r2', 'node 26.14.0 r1']);
  assert.deepEqual(newEntries(previous.tools, tools).map(({ tool, item }) => `${tool} ${item.tag}`), ['node node-26.13.1-r2', 'node node-26.14.0-r1']);
  assert.deepEqual(newEntries(null, tools).length, 3);
});

test('a released version changed without a higher revision fails the release; a deleted record removes nothing', async () => {
  const r = await repo();
  await r.commit({ 'tools/jq/tool.json': toolDefinition(), 'published/jq.json': record(versionItem('jq', '1.8.1')) });
  r.tag('2.0.0');
  const previous = { version: '2.0.0', tools: toolsJson('2.0.0', { jq: [versionItem('jq', '1.8.1')] }) };
  const changed = await r.commit({ 'published/jq.json': record(versionItem('jq', '1.8.1', { seed: 'rebuilt' })) });
  assert.throws(() => releaseTools(r.git, { version: '2.1.0', target: changed, previous }), /jq 1\.8\.1: r1 changed without a higher revision/);
  const deleted = await r.commit({ 'published/jq.json': null });
  assert.deepEqual(versions(releaseTools(r.git, { version: '2.1.0', target: deleted, previous })), ['jq 1.8.1 r1']);
});

test('a version taken off removed stays out of the index when another version of its tool is recorded, until its next revision', async () => {
  const r = await repo();
  const node = (version, options) => versionItem('node', version, options);
  await r.commit({ 'tools/node/tool.json': toolDefinition(['26.12.0']), 'published/node.json': record(node('26.12.0'), node('26.13.1')) });
  r.tag('2.0.0');
  const previous = { version: '2.0.0', tools: toolsJson('2.0.0', { node: [node('26.13.1')] }) };
  const unremoved = await r.commit({ 'tools/node/tool.json': toolDefinition(), 'published/node.json': record(node('26.12.0'), node('26.13.1'), node('26.14.0')) });
  assert.deepEqual(versions(releaseTools(r.git, { version: '2.1.0', target: unremoved, previous })), ['node 26.13.1 r1', 'node 26.14.0 r1']);
  const rebuilt = await r.commit({ 'published/node.json': record(node('26.12.0', { revision: 2 }), node('26.13.1'), node('26.14.0')) });
  assert.deepEqual(versions(releaseTools(r.git, { version: '2.1.0', target: rebuilt, previous })), ['node 26.12.0 r2', 'node 26.13.1 r1', 'node 26.14.0 r1']);
});

test('a previous tools.json is trusted only once its envelope verifies with the keyring and names this release and these bytes', async () => {
  const [key, other] = [keyPair(), keyPair()];
  const keyring = { [key.keyId]: key.publicKeyPem };
  const tools = toolsJson('2.0.0', { jq: [versionItem('jq', '1.8.1')] });
  const assets = await signedAssets(tools, [key]);
  assert.deepEqual(verifyReleaseAssets('2.0.0', assets, keyring).tools, tools);
  assert.deepEqual(verifyReleaseAssets('2.0.0', assets, keyring).keyIds, [key.keyId]);
  // Forged: signed by a key outside the keyring, or a statement changed after signing.
  const unknown = await signedAssets(tools, [other]);
  assert.throws(() => verifyReleaseAssets('2.0.0', unknown, keyring), /release 2\.0\.0: index\.envelope\.json: envelope: no valid signature from a known key/);
  const forged = JSON.parse(assets.envelope);
  forged.statement = Buffer.from(Buffer.from(forged.statement, 'base64').toString().replace('2.0.0', '2.0.1')).toString('base64');
  assert.throws(() => verifyReleaseAssets('2.0.0', { ...assets, envelope: Buffer.from(JSON.stringify(forged)) }, keyring), /no valid signature/);
  // Rolled back: an older release's assets, validly signed, served as this release's.
  assert.throws(() => verifyReleaseAssets('2.1.0', assets, keyring), { message: 'release 2.1.0: index.envelope.json is signed for release 2.0.0' });
  // Another tools.json under a valid envelope.
  const swapped = { ...assets, tools: Buffer.from(assets.tools.toString().replace('"1.8.1"', '"1.8.1" ')) };
  assert.throws(() => verifyReleaseAssets('2.0.0', swapped, keyring), /release 2\.0\.0: tools\.json is not the one signed/);
  // A statement signed for tools.json bytes that name another release, or make another index.
  const misnamed = await signedAssets(toolsJson('1.0.0', tools.tools), [key], { release: '2.0.0' });
  assert.throws(() => verifyReleaseAssets('2.0.0', misnamed, keyring), { message: 'release 2.0.0: tools.json is of release 1.0.0' });
  assert.throws(() => verifyReleaseAssets('2.0.0', { tools: assets.tools, envelope: null }, keyring), { message: 'release 2.0.0: no index.envelope.json asset' });
});

test('the previous release is verified with the keyring at the target, not the one at its tag', async () => {
  const [key, later, stranger] = [keyPair(), keyPair(), keyPair()];
  const r = await repo();
  await r.commit({ 'tools/jq/tool.json': toolDefinition(), 'published/jq.json': record(versionItem('jq', '1.8.1')), ...keyringFiles(key, stranger) });
  r.tag('2.0.0');
  // A rotation finished since the tag: later added, and stranger removed, say because it leaked.
  const target = await r.commit({ 'published/jq.json': record(versionItem('jq', '1.8.1'), versionItem('jq', '1.8.2')), ...keyringFiles(later), [`action/keys/${stranger.keyId}.pem`]: null });
  assert.deepEqual(Object.keys(keyringAt(r.git, target)).sort(), [key.keyId, later.keyId].sort());
  const previousTools = toolsJson('2.0.0', { jq: [versionItem('jq', '1.8.1')] });
  const releases = [published('2.0.0', { id: 1 })];
  const github = (assets) => ({ asset: async (release, name) => (release.tag_name === '2.0.0' ? (assets[{ 'tools.json': 'tools', 'index.envelope.json': 'envelope' }[name]] ?? null) : null) });
  for (const signer of [key, later]) {
    const built = await buildReleaseTools(github(await signedAssets(previousTools, [signer])), r.git, releases, { version: '2.1.0', ref: target });
    assert.deepEqual(versions(built.tools), ['jq 1.8.1 r1', 'jq 1.8.2 r1']);
    assert.equal(built.previous.version, '2.0.0');
  }
  await assert.rejects(buildReleaseTools(github(await signedAssets(previousTools, [stranger])), r.git, releases, { version: '2.1.0', ref: target }), /no valid signature from a known key/);
  await assert.rejects(buildReleaseTools(github({}), r.git, releases, { version: '2.1.0', ref: target }), { message: 'release 2.0.0: no tools.json asset' });
  // Without the previous release's tag, as in a shallow clone, the release fails.
  await assert.rejects(buildReleaseTools(github({}), r.git, [published('1.9.0')], { version: '2.1.0', ref: target }), /refs\/tags\/1\.9\.0: no such commit/);
});

test('the index digest is a pure function of tools.json (golden)', async () => {
  const bytes = await readFile(new URL('fixtures/release/tools.json', import.meta.url));
  const tools = parseToolsJson(bytes);
  assert.equal(indexOf(tools).digest, 'sha256:be84311d9adb71bbf04ce62598df9ff7e4470b24f730415eb79864822a3a54a1');
});

test('the Renovate files list every released version with the time its record says it was published', async () => {
  const r = await repo();
  const target = await r.commit({ 'published/node.json': record(versionItem('node', '26.13.1', { publishedAt: '2026-11-19T05:00:00.000Z' }), versionItem('node', '26.14.0')) });
  const tools = toolsJson('2.1.0', { node: [versionItem('node', '26.13.1'), versionItem('node', '26.14.0')], jq: [versionItem('jq', '1.8.1')] });
  assert.deepEqual(pagesFiles(r.git, target, tools), {
    'jq.json': `${JSON.stringify({ releases: [{ version: '1.8.1' }] }, null, 2)}\n`,
    'node.json': `${JSON.stringify({ releases: [{ version: '26.13.1', releaseTimestamp: '2026-11-19T05:00:00.000Z' }, { version: '26.14.0', releaseTimestamp: '2026-12-01T00:00:00.000Z' }] }, null, 2)}\n`,
    'release.json': '{"release":"2.1.0"}\n',
  });
});

const indexEntry = (tool, version, revision, platform, digest, line = '*') => ({
  platform, tool, version, line, revision, tag: `${tool}-${version.replaceAll('+', '-')}-r${revision}`, digest,
});
const both = (tool, version, revision, digest, line) => ['linux/amd64', 'linux/arm64'].map((p) => indexEntry(tool, version, revision, p, `${digest}-${p}`, line));

test('release notes list added, replaced and removed versions once per version, with tool release links', () => {
  const before = [...both('node', '24.19.0', 1, 'a', '24'), ...both('node', '26.11.1', 1, 'b', '26'), ...both('maven', '3.9.16', 1, 'm')];
  const after = [...both('node', '26.11.1', 2, 'c', '26'), ...both('node', '26.11.2', 1, 'd', '26'), ...both('maven', '3.9.16', 1, 'm')];
  assert.equal(releaseNotes({ version: '0.2.0', previousVersion: '0.1.0', repository: 'camunda/infra-tools', before, after }), [
    'Index: `0.2.0-tools`, previous: `0.1.0-tools`',
    '',
    '### ➕ Added',
    '',
    '| Tool | Version | Line | Platforms | Tool release |',
    '| --- | --- | --- | --- | --- |',
    '| node | 26.11.2 | 26 | amd64, arm64 | [node-26.11.2-r1](https://github.com/camunda/infra-tools/releases/tag/node-26.11.2-r1) |',
    '',
    '### 🔁 Replaced',
    '',
    '| Tool | Version | Line | Revision | Tool release |',
    '| --- | --- | --- | --- | --- |',
    '| node | 26.11.1 | 26 | r1 → r2 | [node-26.11.1-r2](https://github.com/camunda/infra-tools/releases/tag/node-26.11.1-r2) |',
    '',
    '### ➖ Removed',
    '',
    '| Tool | Version | Line | Tool release |',
    '| --- | --- | --- | --- |',
    '| node | 24.19.0 | 24 | [node-24.19.0-r1](https://github.com/camunda/infra-tools/releases/tag/node-24.19.0-r1) |',
    '',
  ].join('\n'));
});

// A new revision built from the build cache, or reproducibly, has the layers of the revision it replaces: the index still points to
// its tag.
test('release notes list a new revision with the same layers as replaced', () => {
  const notes = releaseNotes({ version: '0.2.0', previousVersion: '0.1.0', repository: 'camunda/infra-tools', before: both('jq', '1.8.2', 1, 'j', '1'), after: both('jq', '1.8.2', 2, 'j', '1') });
  assert.match(notes, /### 🔁 Replaced\n\n.*\n.*\n\| jq \| 1\.8\.2 \| 1 \| r1 → r2 \| \[jq-1\.8\.2-r2\]/);
});

test('the first release has no previous index, and a release without tool changes says so', () => {
  const after = both('maven', '3.9.16', 1, 'm');
  assert.match(releaseNotes({ version: '0.1.0', repository: 'camunda/infra-tools', before: [], after }), /^Index: `0\.1\.0-tools`\n\n### ➕ Added\n/);
  assert.equal(
    releaseNotes({ version: '0.1.1', previousVersion: '0.1.0', repository: 'camunda/infra-tools', before: after, after }),
    'Index: `0.1.1-tools`, previous: `0.1.0-tools`\n\nNo tool changes.\n',
  );
});

test('the release notes get the tool tables after the changelog of release-please, once', () => {
  const changelog = '## [0.3.0](https://example.com/compare/0.2.0...0.3.0) (2026-11-19)\n\n### Features\n\n* **maven:** publish 3.9.16\n';
  const notes = 'Index: `0.3.0-tools`, previous: `0.2.0-tools`\n\nNo tool changes.\n';
  const body = releaseBody(changelog, notes);
  assert.equal(body, `${changelog}\n<!-- infra-tools: tools -->\n## Tools\n\n${notes}`);
  // A rerun replaces the tables.
  assert.equal(releaseBody(body, 'other\n'), `${changelog}\n<!-- infra-tools: tools -->\n## Tools\n\nother\n`);
  assert.equal(releaseBody(null, notes), `<!-- infra-tools: tools -->\n## Tools\n\n${notes}`);
});
