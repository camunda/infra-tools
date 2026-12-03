import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseToolDefinition } from '../lib/tool-definition.mjs';

const verify = { sha256: true };

test('a tool definition keeps its blocks and fills the defaults', () => {
  const maven = parseToolDefinition('maven', {
    source: { datasource: 'maven', packageName: 'org.apache.maven:apache-maven', versioning: 'semver' },
    publish: { lines: { 3.9: { from: '3.9.16' } } },
    verify,
    install: { addToPath: 'bin' },
  });
  assert.deepEqual(maven, {
    name: 'maven',
    source: { datasource: 'maven', packageName: 'org.apache.maven:apache-maven', versioning: 'semver' },
    publish: { minAge: '1 day', lines: { 3.9: { from: '3.9.16' } } },
    verify: { sha256: true },
    install: { cacheFolder: 'maven', archFolders: { amd64: 'x64', arm64: 'arm64' }, addToPath: 'bin' },
    test: { packages: [] },
    removed: { versions: [], reason: null },
  });
});

test('a tool-cache tool has no addToPath and the package name defaults to the tool name', () => {
  const node = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify, publish: { lines: { '*': { from: '26.0.0' } } } });
  assert.equal(node.source.packageName, 'node');
  assert.equal(node.install.addToPath, null);
});

const rejects = (json, message) => assert.throws(() => parseToolDefinition('jq', json), { message });
const lines = { '*': { from: '1.8.2' } };

test('unknown blocks and options are rejected, required options are checked', () => {
  rejects({ source: { datasource: 'github-releases' }, verify, publish: { lines }, build: {} }, 'tools/jq/tool.json: unknown block build');
  rejects({ source: { datasource: 'github-releases', from: '1.8.2' }, verify, publish: { lines } }, 'tools/jq/tool.json: unknown option source.from');
  rejects({ source: { datasource: 'github-releases' }, verify, publish: { lines, startVersion: '1.8.2' } }, 'tools/jq/tool.json: unknown option publish.startVersion');
  rejects({ publish: { lines } }, 'tools/jq/tool.json: missing source.datasource');
  rejects({ source: { datasource: 'github-releases' } }, 'tools/jq/tool.json: missing publish.lines');
  rejects({ source: { datasource: 'github-releases' }, verify, publish: { lines: {} } }, 'tools/jq/tool.json: missing publish.lines');
});

test('verify states the checks of what install.sh downloads, the checksum always, or none with the reason', () => {
  const source = { datasource: 'github-releases' };
  const identity = 'https://github.com/jqlang/jq/.github/workflows/ci.yml@refs/tags/jq-{version}';
  const jq = (checks) => parseToolDefinition('jq', { source, publish: { lines }, verify: checks }).verify;
  const bad = (checks, message) => rejects({ source, publish: { lines }, verify: checks }, `tools/jq/tool.json: ${message}`);
  assert.deepEqual(jq({ sha256: true, gpg: true, attestation: { from: '1.8.2', identity } }), { sha256: true, gpg: true, attestation: { from: '1.8.2', identity } });
  assert.deepEqual(jq({ none: 'upstream publishes no checksum or signature' }), { none: 'upstream publishes no checksum or signature' });
  rejects({ source, publish: { lines } }, 'tools/jq/tool.json: missing verify: the checks install.sh runs on what it downloads (sha256, gpg, attestation), or none with the reason');
  const checksum = "verify.sha256 is true: upstream's checksum is always checked; without one, verify.none with the reason";
  bad({}, checksum);
  bad({ gpg: true }, checksum);
  bad({ attestation: { identity } }, checksum);
  bad({ sha256: 'sha256sum.txt' }, checksum);
  bad({ sha512: true }, 'unknown option verify.sha512');
  bad({ none: '' }, 'verify.none is the reason upstream offers nothing to check');
  bad({ none: 'no checksum', sha256: true }, 'verify.none goes alone: it says no check is possible');
  bad({ sha256: true, gpg: { keys: '../keys' } }, "verify.gpg is true: the keys are the armored keys in the tool's keys/ folder (*.asc)");
  bad({ sha256: true, attestation: 'jq-attestation.json' }, 'verify.attestation is an object');
  const signer = 'verify.attestation.identity is the workflow that signs, https://github.com/<owner>/<repo>/<workflow path>@<ref>, its ref holding {version} (e.g. @refs/tags/v{version})';
  bad({ sha256: true, attestation: { from: '1.8.2' } }, signer);
  bad({ sha256: true, attestation: { identity: 'https://github.com/jqlang/' } }, signer);
  bad({ sha256: true, attestation: { identity: 'https://gitlab.com/jqlang/jq/ci.yml@refs/tags/jq-{version}' } }, signer);
  // A signature from a branch is not tied to a version: an older attested binary would pass for a newer one.
  bad({ sha256: true, attestation: { identity: 'https://github.com/jqlang/jq/.github/workflows/ci.yml@refs/heads/main' } }, signer);
  bad({ sha256: true, attestation: { identity: 'https://github.com/jqlang/{version}/.github/workflows/ci.yml@refs/heads/main' } }, signer);
  bad({ sha256: true, attestation: { identity, from: 1.8 } }, 'verify.attestation.from is a version string');
  bad({ sha256: true, attestation: { identity, issuer: 'x' } }, 'unknown option verify.attestation.issuer');
});

test('a definition read without validation, a pull request\'s base, only gets its defaults', () => {
  const base = parseToolDefinition('jq', { source: { datasource: 'github-releases' }, publish: { lines }, install: { addToPath: 'bin' }, retired: [] }, { validate: false });
  assert.deepEqual(base.install, { cacheFolder: 'jq', archFolders: { amd64: 'x64', arm64: 'arm64' }, addToPath: 'bin' });
  assert.deepEqual(base.verify, {});
});

test('install options are checked', () => {
  const source = { datasource: 'github-releases' };
  rejects({ source, verify, publish: { lines }, install: { archFolders: { amd64: 'x64' } } }, 'tools/jq/tool.json: install.archFolders needs a folder for amd64 and arm64');
  rejects({ source, verify, publish: { lines }, install: { addToPath: true } }, 'tools/jq/tool.json: install.addToPath is a folder name');
  rejects({ source, verify, publish: { lines, minAge: 'soon' } }, 'tools/jq/tool.json: publish.minAge: invalid duration soon (e.g. "1 day", "6 hours")');
  rejects({ source, verify, publish: { lines, minAge: 1 } }, 'tools/jq/tool.json: publish.minAge is a duration string (e.g. "1 day")');
});

test('a tool-cache tool names its setup-* action and version input for the usage snippet; a plain tool has none', () => {
  const setup = { action: 'actions/setup-java', versionInput: 'java-version', with: { distribution: 'temurin' } };
  const java = parseToolDefinition('java', { source: { datasource: 'java-version' }, verify, publish: { lines: { 21: { from: '21.0.12' } } }, setup });
  assert.deepEqual(java.setup, setup);
  assert.deepEqual(parseToolDefinition('node', { source: { datasource: 'node-version' }, verify, publish: { lines }, setup: { action: 'actions/setup-node', versionInput: 'node-version' } }).setup, {
    action: 'actions/setup-node',
    versionInput: 'node-version',
    with: {},
  });
  const source = { datasource: 'github-releases' };
  rejects({ source, verify, publish: { lines }, setup: { action: 'actions/setup-jq' } }, 'tools/jq/tool.json: setup needs action and versionInput');
  rejects({ source, verify, publish: { lines }, setup: { action: 'actions/setup-jq', versionInput: 'version', with: { cache: true } } }, 'tools/jq/tool.json: setup.with maps inputs to strings');
  rejects({ source, verify, publish: { lines }, setup: { action: 'actions/setup-jq', versionInput: 'version', with: 'cache' } }, 'tools/jq/tool.json: setup.with maps inputs to strings');
  rejects({ source, verify, publish: { lines }, setup: { action: 'actions/setup-jq', versionInput: 'version', with: null } }, 'tools/jq/tool.json: setup.with maps inputs to strings');
  rejects({ source, verify, publish: { lines }, setup: { action: 'actions/setup-jq', versionInput: 'version', uses: 'x' } }, 'tools/jq/tool.json: unknown option setup.uses');
  rejects({ source, verify, publish: { lines }, install: { addToPath: 'bin' }, setup: { action: 'actions/setup-jq', versionInput: 'version' } }, 'tools/jq/tool.json: setup is for tool-cache tools; a plain tool (install.addToPath) is ready to use');
});

test('a tool lists the apt packages its test needs on top of the Ubuntu image', () => {
  const maven = parseToolDefinition('maven', { source: { datasource: 'maven' }, verify, publish: { lines }, install: { addToPath: 'bin' }, test: { packages: ['openjdk-21-jre-headless'] } });
  assert.deepEqual(maven.test, { packages: ['openjdk-21-jre-headless'] });
  const source = { datasource: 'github-releases' };
  rejects({ source, verify, publish: { lines }, test: { packages: 'libatomic1' } }, 'tools/jq/tool.json: test.packages is a list of apt package names');
  rejects({ source, verify, publish: { lines }, test: { packages: ['libatomic1 curl'] } }, 'tools/jq/tool.json: test.packages is a list of apt package names');
  rejects({ source, verify, publish: { lines }, test: { packages: ['$(curl x)'] } }, 'tools/jq/tool.json: test.packages is a list of apt package names');
  rejects({ source, verify, publish: { lines }, test: { script: 'test.sh' } }, 'tools/jq/tool.json: unknown option test.script');
});

test('version lines are validated', () => {
  const java = (lines) => parseToolDefinition('java', { source: { datasource: 'java-version' }, verify, publish: { lines } });
  const bad = (lines, message) => assert.throws(() => java(lines), { message: `tools/java/tool.json: ${message}` });
  bad({ '21.x': { from: '21.0.1' } }, 'publish.lines.21.x: a line is a major ("21"), a minor ("1.25") or "*"');
  bad({ 21: {} }, 'publish.lines.21: empty line; delete it, or set from, versions or revisions');
  bad({ 21: { reason: 'stopped' } }, 'publish.lines.21: empty line; delete it, or set from, versions or revisions');
  bad({ 21: { from: '21.0.12', start: '21.0.1' } }, 'publish.lines.21: unknown option start');
  // Replaced by the tool's removed list (D5).
  bad({ 21: { from: '21.0.12', ignoredVersions: ['21.0.13+5'], reason: 'fails' } }, 'publish.lines.21: unknown option ignoredVersions');
  bad({ 21: { from: '21.0.12', retired: ['21.0.12+8'] } }, 'publish.lines.21: unknown option retired');
  bad({ 17: { retired: 'all' } }, 'publish.lines.17: unknown option retired');
  bad({ 21: { from: '22.0.0' } }, 'publish.lines.21: from 22.0.0 is not in line 21');
  bad({ 21: { versions: ['22.0.1'] } }, 'publish.lines.21: versions 22.0.1 is not in line 21');
  bad({ 21: { revisions: { '25.0.1': 2 } } }, 'publish.lines.21: revisions 25.0.1 is not in line 21');
  bad({ 21: { from: '21.0.12', versions: ['21.0.12+8'] } }, 'publish.lines.21: versions 21.0.12+8 is at or above from 21.0.12; from already publishes it');
  bad({ 21: { versions: '21.0.1' } }, 'publish.lines.21: versions is a list of versions');
  bad({ 1.1: { from: 1.10 } }, 'publish.lines.1.1: from is a version string');
  bad({ 21: { from: '21.0.12', minAge: 6 } }, 'publish.lines.21: minAge is a duration string (e.g. "1 day")');
  bad({ 21: { from: '21.0.12', reason: ['a', 'b'] } }, 'publish.lines.21: reason is a string');
  bad({ 21: { revisions: { '21.0.1': 0 } } }, 'publish.lines.21: revisions maps a version to a revision number from 1');
  bad({ 21: { from: '21.0.12', minAge: 'soon' } }, 'publish.lines.21: minAge: invalid duration soon (e.g. "1 day", "6 hours")');
  bad({ '*': { minAge: '1 day' } }, 'publish.lines.*: "*" needs from');
  bad({ '*': { from: '27.0.0', versions: ['27.0.1'] } }, 'publish.lines.*: "*" cannot have versions; pin them in their own line');
  bad({ 26: { from: '26.0.0' }, 26.11: { from: '26.11.1' } }, 'publish.lines.26 and publish.lines.26.11 overlap; keep the major or its minors');
  bad({ 28: { from: '28.0.0' }, '*': { from: '27.0.0' } }, 'publish.lines.28 is at or above publish.lines.* (from 27.0.0); move "*".from past 28');
  bad({ 27: { from: '27.0.1' }, '*': { from: '27.0.0' } }, 'publish.lines.27 is at or above publish.lines.* (from 27.0.0); move "*".from past 27');

  const ok = java({
    21: { from: '21.0.12', versions: ['21.0.11+9'], revisions: { '21.0.12+101.0.LTS': 2 }, minAge: '6 hours', reason: 'camunda/camunda uses 21' },
    25: { reason: 'stopped', versions: ['25.0.1+8'] },
    '*': { from: '27.0.0' },
  });
  assert.equal(ok.publish.lines['21'].reason, 'camunda/camunda uses 21');
});

test('removed lists the versions never built, in a line or not, with the reason', () => {
  const java = (removed) => parseToolDefinition('java', { source: { datasource: 'java-version' }, verify, publish: { lines: { 21: { from: '21.0.12' } } }, removed });
  const bad = (removed, message) => assert.throws(() => java(removed), { message: `tools/java/tool.json: ${message}` });
  assert.deepEqual(java({ versions: ['21.0.13+5', '17.0.18+8'], reason: '21.0.13+5: withdrawn upstream; 17: end of life' }).removed, {
    versions: ['21.0.13+5', '17.0.18+8'],
    reason: '21.0.13+5: withdrawn upstream; 17: end of life',
  });
  assert.deepEqual(java(undefined).removed, { versions: [], reason: null });
  bad({ versions: ['21.0.13+5'] }, 'removed.versions needs removed.reason, why they are never published (ADR 0012)');
  bad({ versions: '21.0.13+5', reason: 'withdrawn' }, 'removed.versions is a list of distinct versions');
  bad({ versions: ['21.0.13+5', '21.0.13+5'], reason: 'withdrawn' }, 'removed.versions is a list of distinct versions');
  bad({ versions: [], reason: ['withdrawn'] }, 'removed.reason is a string');
  bad({ versions: [], reason: 'x', since: '1.2.0' }, 'unknown option removed.since');
});
