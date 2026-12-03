import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { pushedToolRelease, toolRelease } from '../lib/tool-release.mjs';
import { recordItem } from './record-item.mjs';

const java = parseToolDefinition('java', {
  source: { datasource: 'java-version' },
  verify: { sha256: true },
  publish: { lines: { 21: { from: '21.0.13' } } },
  install: { cacheFolder: 'Java_Temurin-Hotspot_jdk', archFolders: { amd64: 'x64', arm64: 'aarch64' } },
  setup: { action: 'actions/setup-java', versionInput: 'java-version', with: { distribution: 'temurin' } },
});
const maven = parseToolDefinition('maven', { source: { datasource: 'maven' }, verify: { sha256: true }, publish: { lines: { 3.9: { from: '3.9.16' } } }, install: { addToPath: 'bin' } });
const node = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.13.1' } } } });

const layers = {
  'linux/arm64': { digest: 'sha256:bbb', size: 196083302, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip' },
  'linux/amd64': { digest: 'sha256:aaa', size: 197132288, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip' },
};
const release = (tool, recorded) => toolRelease({
  tool,
  recorded: { tool: tool.name, line: '*', revision: 1, upstream: null, ...recorded },
  layers,
  digest: 'sha256:index',
  image: 'ghcr.io/camunda/infra-tools',
  repository: 'camunda/infra-tools',
  commit: '0123456789abcdef0123456789abcdef01234567',
});

test('a tool release documents one tool image: usage, tool cache path, layers, image, line, revision and build commit', () => {
  const r = release(java, { version: '21.0.13+9.0.LTS', line: '21', revision: 2, tag: 'java-21.0.13-9.0.LTS-r2', upstream: 'https://adoptium.net' });
  assert.deepEqual({ ...r, body: undefined }, {
    tag_name: 'java-21.0.13-9.0.LTS-r2',
    target_commitish: '0123456789abcdef0123456789abcdef01234567',
    name: 'java 21.0.13+9.0.LTS (r2)',
    make_latest: 'false',
    body: undefined,
  });
  assert.equal(r.body, [
    'java 21.0.13+9.0.LTS in the runner tool cache, for its setup-* action. Upstream: https://adoptium.net',
    '',
    '## Usage',
    '',
    'In jobs pinning an infra-tools release that lists it. The setup-* step takes the version the infra-tools step installed, so it finds it in the tool cache instead of downloading it:',
    '',
    '```yaml',
    '- id: tools',
    '  uses: camunda/infra-tools@<sha> # X.Y.Z',
    '  with:',
    '    tool-cache: java@21.0.13+9.0.LTS',
    '- uses: actions/setup-java@<sha> # vX.Y.Z',
    '  with:',
    '    distribution: temurin',
    '    java-version: ${{ fromJSON(steps.tools.outputs.versions).java }}',
    '```',
    '',
    '## Tool image',
    '',
    '| Platform | Tool cache path | Layer digest | Size |',
    '| --- | --- | --- | --- |',
    '| linux/amd64 | `Java_Temurin-Hotspot_jdk/21.0.13-9.0.LTS/x64` | `sha256:aaa` | 188.0 MB |',
    '| linux/arm64 | `Java_Temurin-Hotspot_jdk/21.0.13-9.0.LTS/aarch64` | `sha256:bbb` | 187.0 MB |',
    '',
    'Image `ghcr.io/camunda/infra-tools:java-21.0.13-9.0.LTS-r2@sha256:index`, line `21`, revision 2, built from camunda/infra-tools@0123456.',
  ].join('\n'));
});

test('a plain tool is used through tools, ready to use; a tool-cache tool without setup block names the expression to pass', () => {
  const plain = release(maven, { version: '3.9.16', line: '3.9', tag: 'maven-3.9.16-r1' }).body;
  assert.match(plain, /^maven 3\.9\.16, ready to use\.\n/);
  assert.match(plain, /\n```yaml\n- uses: camunda\/infra-tools@<sha> # X\.Y\.Z\n {2}with:\n {4}tools: maven@3\.9\.16\n```\n/);
  assert.match(plain, /\| linux\/amd64 \| `maven\/3\.9\.16\/x64` \|/);

  const cached = release(node, { version: '26.13.1', line: '26', tag: 'node-26.13.1-r1' }).body;
  assert.match(cached, /\n {4}tool-cache: node@26\.13\.1\n# Then the setup-\* action of node, with its version input set to \$\{\{ fromJSON\(steps\.tools\.outputs\.versions\)\.node \}\}\n```\n/);
});

test('the tool release of a pushed tool image comes from what its build wrote: record item, image digest and build commit', () => {
  const commit = 'fedcba9876543210fedcba9876543210fedcba98';
  const item = recordItem(maven, '3.9.16', 2, '3.9');
  const r = pushedToolRelease({ tool: maven, pushed: { item, index: 'sha256:index', commit }, upstream: 'https://maven.apache.org', image: 'ghcr.io/camunda/infra-tools', repository: 'camunda/infra-tools' });
  assert.deepEqual([r.tag_name, r.target_commitish, r.name], ['maven-3.9.16-r2', commit, 'maven 3.9.16 (r2)']);
  assert.match(r.body, /^maven 3\.9\.16, ready to use\. Upstream: https:\/\/maven\.apache\.org\n/);
  assert.match(r.body, new RegExp(`\\| linux/arm64 \\| \`maven/3\\.9\\.16/arm64\` \\| \`${item.platforms['linux/arm64'].digest}\` \\| 0\\.0 MB \\|`));
  assert.equal(r.body.split('\n').at(-1), 'Image `ghcr.io/camunda/infra-tools:maven-3.9.16-r2@sha256:index`, line `3.9`, revision 2, built from camunda/infra-tools@fedcba9.');
});

test('a tool release lists the platforms its tool image holds', () => {
  const { body } = toolRelease({
    tool: maven,
    recorded: { tool: 'maven', version: '3.9.16', line: '3.9', revision: 1, tag: 'maven-3.9.16-r1', upstream: null },
    layers: { 'linux/amd64': layers['linux/amd64'] },
    digest: 'sha256:index',
    image: 'ghcr.io/camunda/infra-tools',
    repository: 'camunda/infra-tools',
    commit: '0123456789abcdef0123456789abcdef01234567',
  });
  assert.match(body, /\| linux\/amd64 \|/);
  assert.doesNotMatch(body, /linux\/arm64/);
});
