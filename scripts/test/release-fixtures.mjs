// Fixtures of the release tests: a git repository in a temporary folder, version items (with the tool images they describe on a
// fake registry), keys, and signed release assets.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { envelopeBytes, indexOf, keyIdOf, localSigner, recordJson, signStatement, statementBytes, toolsJsonBytes } from '../lib/contract.mjs';
import { gitRepository } from '../lib/git.mjs';
import { sha256 } from '../lib/oci.mjs';

export const PLATFORMS = ['linux/amd64', 'linux/arm64'];
const archFolder = (platform) => (platform.endsWith('amd64') ? 'x64' : 'arm64');
const tagOf = (tool, version, revision) => `${tool}-${version.replaceAll('+', '-')}-r${revision}`;

// A git repository in a temporary folder, on its own config: commit(files) writes files ({ path: content }, null deletes one) and
// commits them, returning the commit; tag(name, ref) tags a commit.
export async function tempRepo() {
  const dir = await mkdtemp(join(tmpdir(), 'release-repo-'));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  return {
    dir,
    git: gitRepository(dir),
    async commit(files, message = 'change') {
      for (const [path, content] of Object.entries(files)) {
        if (content === null) await rm(join(dir, path), { force: true });
        else {
          await mkdir(dirname(join(dir, path)), { recursive: true });
          await writeFile(join(dir, path), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
        }
      }
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', message);
      return git('rev-parse', 'HEAD');
    },
    tag: (name, ref = 'HEAD') => git('tag', name, ref),
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}

// A version item of a record, with made-up digests (seed tells two builds apart).
export function versionItem(tool, version, { revision = 1, platforms = PLATFORMS, seed = '', publishedAt = '2026-12-01T00:00:00.000Z', addToPath = 'bin' } = {}) {
  const digest = (kind, p) => sha256(Buffer.from(`${kind} ${tool} ${version} r${revision} ${p} ${seed}`));
  return {
    version,
    line: version.split('.')[0],
    folderVersion: version.replaceAll('+', '-'),
    revision,
    tag: tagOf(tool, version, revision),
    cacheFolder: tool,
    addToPath,
    platforms: Object.fromEntries(
      platforms.map((p) => [p, { archFolder: archFolder(p), manifest: digest('manifest', p), digest: digest('layer', p), size: 1000, mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', upstream: digest('upstream', p) }]),
    ),
    publishedAt,
  };
}

// Pushes the tool image of a version to fake (test/fake-registry.mjs), as Buildx does, and returns its version item, as its record
// holds it.
export function toolImage(fake, tool, version, { revision = 1, platforms = PLATFORMS, publishedAt = '2026-12-01T00:00:00.000Z', addToPath = 'bin' } = {}) {
  const tag = tagOf(tool, version, revision);
  fake.addToolImage(tag, Object.fromEntries(platforms.map((p) => [p, Buffer.from(`${tag} ${p}`)])));
  const descriptors = fake.manifest(tag).manifests;
  const layerOf = (p) => {
    const descriptor = descriptors.find((d) => `${d.platform.os}/${d.platform.architecture}` === p);
    const { digest, size, mediaType } = fake.manifest(descriptor.digest).layers[0];
    return { archFolder: archFolder(p), manifest: descriptor.digest, digest, size, mediaType, upstream: null };
  };
  return { ...versionItem(tool, version, { revision, platforms, publishedAt, addToPath }), platforms: Object.fromEntries(platforms.map((p) => [p, layerOf(p)])) };
}

// A record file's content.
export const record = (...items) => recordJson(items);

// A tool definition, removing versions.
export const toolDefinition = (removed = []) => ({
  source: { datasource: 'github-releases', packageName: 'example/tool' },
  verify: { sha256: true },
  publish: { lines: { '*': { from: '1.0.0' } } },
  ...(removed.length && { removed: { versions: removed, reason: 'test' } }),
});

// An ECDSA P-256 key pair: its private key (KeyObject and PEM), public key (PEM) and keyId.
export function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  return { privateKey, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }), publicKeyPem, keyId: keyIdOf(publicKeyPem) };
}

// The release-please manifest file naming version, as the merge of its release PR holds it.
export const releaseManifest = (version) => ({ '.github/config/.release-please-manifest.json': { '.': version } });

// The login of the Releases App, whose token release-please creates the drafts with.
export const RELEASES_APP = 'infra-releases[bot]';

// The keyring files of keys (action/keys/<keyId>.pem).
export const keyringFiles = (...keys) => Object.fromEntries(keys.map((k) => [`action/keys/${k.keyId}.pem`, k.publicKeyPem]));

// The release assets of tools.json ({ tools, envelope }, bytes), signed by keys; release: the release the statement names.
export async function signedAssets(tools, keys, { release = tools.release, issued = '2026-12-02T05:00:00.000Z' } = {}) {
  const bytes = toolsJsonBytes(tools);
  const statement = statementBytes({ index: indexOf(tools).digest, tools: sha256(bytes), release, issued });
  const env = await signStatement(statement, keys.map((k) => localSigner(k.privateKey, k.publicKeyPem)));
  return { tools: bytes, envelope: envelopeBytes(env) };
}
