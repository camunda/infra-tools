// Usage: BUILDX_BUILDER=<docker-container builder> npm run e2e (in scripts/)
// Local end-to-end run of the reconciler, the release and the action (PLAN.md "Implementation › Tests › Local end-to-end"). Opt-in,
// never part of npm test: it builds real tool images and downloads their upstream artifacts (github.com, nodejs.org).
//
// It drives the real code paths on a throwaway copy of this repository, its own git repository, records starting empty:
// - reconciler: the plan (lib/plan.mjs planTool, as plan.mjs calls it, with a stub upstream lookup), scripts/build.mjs (Bake build
//   and test, push, record item), scripts/record.mjs, scripts/check-records.sh and scripts/record-message.sh, then the record
//   commit, as reconcile.yml runs them;
// - release: lib/publish-release.mjs (prepare, attach, publish) and lib/sign.mjs (the sign job), called directly where release.yml's
//   scripts call the GitHub API, with the smoke test in between;
// - action: action/setup.sh of the copy, run as a runner runs it.
// Stand-ins:
// - ghcr.io (the source) and a mirror: two local registry:2 containers, over http. build.mjs reaches them through
//   http-registries.mjs, the action through an http proxy (scripts/test/action-index.mjs startProxy), as the action tests do: the
//   proxy sends ghcr.io to the source and mirror.infra-tools.test to the mirror;
// - GitHub: LocalGitHub below, releases and their assets kept in a local folder; publishing a draft tags its commit;
// - upstream: a stub of Renovate's lookup (no GitHub token), offering each version for linux/arm64 only, so only linux/arm64 is
//   built and tested: native on Apple silicon, and fast;
// - signing: localSigner with a P-256 key made for the run, in the copy's action/keys, the only keyring that trusts it.
//
// Scenarios, in order, each on the state the one before left:
// E1 bootstrap, E2 first release and install, E3 idempotent reconcile, E4 unrecorded tag, E5 new revision, E6 removed version,
// E7 tampering, E8 upstream changed.
//
// Needs Docker with a docker-container Buildx builder (BUILDX_BUILDER), and bash 5, curl, jq, openssl and sha256sum, as the action
// tests. The containers are removed at the end, pass or fail. The work folder is removed once every scenario passed, kept
// otherwise, or always with E2E_KEEP=1.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envelopeBytes, parseRecord, parseToolsJson, recordPath, signStatement, statementBytes, toolsJson, toolsJsonBytes, verifyEnvelope } from '../lib/contract.mjs';
import { gitRepository } from '../lib/git.mjs';
import { duration } from '../lib/log.mjs';
import { sha256 } from '../lib/oci.mjs';
import { planTool } from '../lib/plan.mjs';
import { moveTag, pushIndex, pushSignature, readIndex, readSignature } from '../lib/publish-index.mjs';
import { attachRelease, prepareRelease, publishRelease } from '../lib/publish-release.mjs';
import { Registry } from '../lib/registry.mjs';
import { ENVELOPE_ASSET, RELEASE_MANIFEST, TOOLS_ASSET, verifyReleaseAssets } from '../lib/release.mjs';
import { readRecord } from '../lib/repository.mjs';
import { signRelease } from '../lib/sign.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { startProxy, testKey } from '../test/action-index.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PRELOAD = fileURLToPath(new URL('./http-registries.mjs', import.meta.url));
const REPOSITORY = 'camunda/infra-tools';
// The index as the action names it, and the mirror it is given (INFRA_TOOLS_MIRROR).
const SOURCE = `ghcr.io/${REPOSITORY}`;
const MIRROR_HOST = 'mirror.infra-tools.test';
const MIRROR = `${MIRROR_HOST}/infra-tools`;
const MIRROR_REPOSITORY = `${MIRROR}/${REPOSITORY}`;
// The login of the Releases App, whose token release-please creates the drafts with.
const RELEASES_APP = 'infra-releases[bot]';
// Past the tools' minAge (1 day), within the 7 days before a missing platform is reported.
const RELEASED = new Date(Date.now() - 2 * 86_400_000).toISOString();
// The Ubuntu image the tests run on, to run an installed tool on Linux.
const UBUNTU = (await readFile(join(ROOT, 'build/test.Dockerfile'), 'utf8')).match(/^FROM (\S+) AS ubuntu-24\.04$/m)[1];

// No token leaves this run: the registries take none, and GitHub is a stub.
for (const name of ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'GITHUB_ENV', 'GITHUB_PATH']) delete process.env[name];
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'infra-tools-e2e', GIT_AUTHOR_EMAIL: 'e2e@example.com', GIT_COMMITTER_NAME: 'infra-tools-e2e', GIT_COMMITTER_EMAIL: 'e2e@example.com' };
const env = { ...process.env, ...GIT_ENV };

const begin = Date.now();
const say = (line) => console.log(`[${duration(Date.now() - begin).padStart(7)}] ${line}`);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tail = (text, lines = 40) => text.trimEnd().split('\n').slice(-lines).join('\n');

let work; // the work folder
let repo; // the copy of the repository
let git; // git in the copy
let gitRepo; // lib/git.mjs on the copy
let github; // LocalGitHub
let source; // { container, host, registry }: ghcr.io
let mirror; // { container, host, registry }: the mirror
let proxy;
let key; // the release's signing key, in the copy's keyring
const containers = [];
const requests = []; // the action's requests through the proxy, `<method> <host><path>`

// Runs a command, its output kept in logs/<name>.log; resolves with its exit status and output.
function sh(command, args, { cwd = repo, environment = env, name } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let output = '';
    child.stdout.on('data', (d) => {
      stdout += d;
      output += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
      output += d;
    });
    child.on('error', reject);
    child.on('close', async (status) => {
      if (name) await writeFile(join(work, 'logs', `${name}.log`), output);
      resolve({ status, stdout, stderr, output });
    });
  });
}

function must(result, what) {
  if (result.status !== 0) throw new Error(`${what} failed (exit ${result.status}):\n${tail(result.output)}`);
  return result;
}

// GitHub releases and their assets in a folder (releases.json, assets/<release id>/<name>), with the methods of lib/github.mjs the
// release uses. Lists releases newest first, as GitHub does; publishing a draft calls onPublish, which tags its commit.
class LocalGitHub {
  constructor(dir, { onPublish }) {
    this.dir = dir;
    this.onPublish = onPublish;
  }

  get file() {
    return join(this.dir, 'releases.json');
  }

  async load() {
    return existsSync(this.file) ? JSON.parse(await readFile(this.file, 'utf8')) : [];
  }

  async save(releases) {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.file, `${JSON.stringify(releases, null, 2)}\n`);
  }

  // release-please's draft.
  async addRelease(fields) {
    const releases = await this.load();
    const release = { id: releases.length + 1, name: fields.tag_name, draft: false, prerelease: false, body: '', ...fields };
    await this.save([...releases, release]);
    return release;
  }

  async releases() {
    return (await this.load()).reverse();
  }

  async release(tag) {
    return (await this.load()).find((r) => r.tag_name === tag);
  }

  path(release, name) {
    return join(this.dir, 'assets', String(release.id), name);
  }

  async assets(release) {
    const dir = join(this.dir, 'assets', String(release.id));
    return existsSync(dir) ? (await readdir(dir)).map((name) => ({ name, state: 'uploaded' })) : [];
  }

  async asset(release, name) {
    return existsSync(this.path(release, name)) ? readFile(this.path(release, name)) : null;
  }

  async attach(release, name, bytes) {
    if ((await this.asset(release, name))?.equals(bytes)) return false;
    await mkdir(dirname(this.path(release, name)), { recursive: true });
    await writeFile(this.path(release, name), bytes);
    return true;
  }

  async updateRelease(release, fields) {
    const releases = await this.load();
    const found = releases.find((r) => r.id === release.id);
    const publishing = found.draft && fields.draft === false;
    Object.assign(found, fields);
    if (publishing) await this.onPublish(found);
    await this.save(releases);
    return found;
  }
}

// A registry:2 container on a free local port, holding the repository name; ready once /v2/ answers.
async function startRegistry(role, name) {
  const container = `infra-tools-e2e-${role}-${process.pid}`;
  containers.push(container);
  execFileSync('docker', ['run', '-d', '--name', container, '--label', 'infra-tools-e2e', '-p', '127.0.0.1::5000', 'registry:2'], { stdio: 'pipe' });
  const host = execFileSync('docker', ['port', container, '5000/tcp'], { encoding: 'utf8' }).trim().split('\n')[0];
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await fetch(`http://${host}/v2/`)).ok) break;
    } catch {
      // not listening yet
    }
    if (attempt === 100) throw new Error(`${container}: registry not ready on ${host}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return { container, host, registry: new Registry(`${host}/${name}`, { scheme: 'http', token: '' }) };
}

// Serves other bytes of the same size for a blob, in the registry's storage (registry:2 never checks a blob it serves); restoreBlob
// puts its bytes back.
const blobFile = (digest) => `/var/lib/registry/docker/registry/v2/blobs/sha256/${digest.slice(7, 9)}/${digest.slice(7)}/data`;
const corruptBlob = (container, digest) =>
  execFileSync('docker', ['exec', container, 'sh', '-c', 'cp "$1" "$1.orig" && printf tampered | dd of="$1" bs=1 seek=64 conv=notrunc 2>/dev/null', 'sh', blobFile(digest)]);
const restoreBlob = (container, digest) => execFileSync('docker', ['exec', container, 'sh', '-c', 'mv "$1.orig" "$1"', 'sh', blobFile(digest)]);

// Every tag of a registry with its digest.
async function tagsOf(registry) {
  const tags = (await registry.tags()).sort();
  return Object.fromEntries(await Promise.all(tags.map(async (tag) => [tag, await registry.digest(tag)])));
}

// The copy: the files of this repository git tracks or would (published/ left out: records start empty), the run's public key
// in action/keys, committed on main of a new git repository.
async function copyRepository() {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const file of files) {
    if (file.startsWith('published/') || !existsSync(join(ROOT, file))) continue;
    await mkdir(dirname(join(repo, file)), { recursive: true });
    await cp(join(ROOT, file), join(repo, file));
  }
  await writeFile(join(repo, 'action/keys', `${key.keyId}.pem`), key.publicKeyPem);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: e2e base');
}

async function commit(message) {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

async function editToolDefinition(tool, change) {
  const path = join(repo, 'tools', tool, 'tool.json');
  const json = JSON.parse(await readFile(path, 'utf8'));
  change(json);
  await writeFile(path, `${JSON.stringify(json, null, 2)}\n`);
}

// The stub upstream of a tool: its versions, on linux/arm64 only. The plan reads which platforms have a version from one lookup per
// platform ({arch} in the package name, ADR 0011), so the tool is planned with one, in memory; the linux/amd64 lookup answers a
// version in no line, since an empty answer reads as an outage.
function arm64Only(tool, versions) {
  return {
    tool: { ...tool, source: { ...tool.source, packageName: `${tool.source.packageName}@{arch}` } },
    lookup: async ({ packageName }) => ({
      releases: (packageName.endsWith('@arm64') ? versions : ['0.0.1']).map((version) => ({ version, releaseTimestamp: RELEASED })),
      sourceUrl: `https://example.com/${tool.name}`,
    }),
  };
}

// The plan of every tool of the copy against upstream ({ tool: [versions] }) and the copy's records, as plan.mjs makes it: its
// builds ([{ tool, version, revision, tag, platforms, reuse, reason }]) and the plan of each tool.
async function plan(upstream) {
  const builds = [];
  const plans = {};
  const names = (await readdir(join(repo, 'tools'), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const name of names) {
    const stub = arm64Only(parseToolDefinition(name, JSON.parse(await readFile(join(repo, 'tools', name, 'tool.json'), 'utf8'))), upstream[name] ?? []);
    plans[name] = await planTool(stub.tool, { lookup: stub.lookup, record: await readRecord(name, repo), now: Date.now(), retryDelays: [] });
    const publish = plans[name].versions.filter((v) => v.decision === 'publish');
    builds.push(...publish.map((v) => ({ tool: name, version: v.version, revision: v.revision, tag: v.tag, platforms: v.platforms.join(','), reuse: v.reuse ?? '', reason: v.reason })));
  }
  return { builds, plans };
}

// A reconciler run, as reconcile.yml runs it: plan, then for each build build.mjs (build, test, push to the source, record item or
// tool failure), then record.mjs, check-records.sh and the record commit, unless record is false (a failed record job or commit).
// Returns its builds and plans, what each build pushed (by tag: { item, index, commit }) or its tool failure, each build's log, and
// the record files and commit ({ sha, message }; null when nothing was recorded).
async function reconcile(run, upstream, { record = true } = {}) {
  const out = join(work, 'runs', run);
  const { builds, plans } = await plan(upstream);
  say(`${run}: plan: ${builds.length ? builds.map((b) => `${b.tag} on ${b.platforms} (${b.reason})`).join(', ') : 'nothing to publish'}`);
  const pushed = {};
  const failures = {};
  const logs = {};
  for (const b of builds) {
    const started = Date.now();
    const files = { pushed: join(out, 'pushed', `${b.tag}.json`), failure: join(out, 'failures', `${b.tag}.json`) };
    const args = [b.tool, b.version, '--revision', String(b.revision), '--platforms', b.platforms, ...(b.reuse ? ['--reuse', b.reuse] : [])];
    const result = await sh('node', ['--import', PRELOAD, 'scripts/build.mjs', ...args, '--push', source.registry.repository, '--record', files.pushed, '--failure', files.failure], {
      environment: { ...env, E2E_HTTP_REGISTRIES: source.host },
      name: `${run}-build-${b.tag}`,
    });
    must(result, `build.mjs ${b.tool} ${b.version}`);
    logs[b.tag] = result.output;
    if (existsSync(files.pushed)) pushed[b.tag] = JSON.parse(await readFile(files.pushed, 'utf8'));
    if (existsSync(files.failure)) failures[b.tag] = JSON.parse(await readFile(files.failure, 'utf8'));
    const outcome = pushed[b.tag] ? `built, tested and pushed (${pushed[b.tag].index})` : failures[b.tag] ? `tool failure at ${failures[b.tag].step}` : 'nothing pushed';
    say(`${run}: ${b.tag} ${outcome} in ${duration(Date.now() - started)}`);
  }
  const result = { builds, plans, pushed, failures, logs, files: [], commit: null };
  if (!record) return result;
  must(await sh('node', ['scripts/record.mjs', '--out', out, '--records', join(out, 'records')], { name: `${run}-record` }), 'record.mjs');
  if (!existsSync(join(out, 'records/published'))) {
    say(`${run}: nothing to record`);
    return result;
  }
  // The commit job: the records checked, copied into the repository and committed with their conventional message.
  result.files = must(await sh('scripts/check-records.sh', [join(out, 'records')], { name: `${run}-check-records` }), 'check-records.sh').stdout.split('\n').filter(Boolean);
  await mkdir(join(repo, 'published'), { recursive: true });
  for (const file of result.files) await cp(join(out, 'records', file), join(repo, file));
  const message = must(await sh('scripts/record-message.sh', result.files), 'record-message.sh').stdout;
  if (message.trim()) {
    await writeFile(join(out, 'commit-message'), message);
    git('add', '--', ...result.files);
    git('commit', '-q', '-F', join(out, 'commit-message'));
    result.commit = { sha: git('rev-parse', 'HEAD'), message };
    say(`${run}: committed ${result.files.join(', ')}: ${message.split('\n')[0]}`);
  }
  return result;
}

// The action of the copy (action/setup.sh), as the composite step of action.yml runs it on a linux/arm64 runner, from ghcr.io (the
// source, by default its latest index) through the proxy, with the mirror unless mirror is false. Returns its exit status, log,
// outputs, PATH additions, job summary, install figures (tool-installs.jsonl), tool cache and the requests it sent.
async function action(label, { tools = '', toolCache = '', index = '', mirror: useMirror = true } = {}) {
  const runner = join(work, 'runners', label);
  for (const dir of ['tool-cache', 'temp', 'workspace']) await mkdir(join(runner, dir), { recursive: true });
  const files = { output: join(runner, 'output'), path: join(runner, 'path'), summary: join(runner, 'summary') };
  const environment = {
    PATH: process.env.PATH,
    HOME: runner,
    RUNNER_OS: 'Linux',
    RUNNER_ARCH: 'ARM64',
    RUNNER_TOOL_CACHE: join(runner, 'tool-cache'),
    RUNNER_TEMP: join(runner, 'temp'),
    GITHUB_OUTPUT: files.output,
    GITHUB_PATH: files.path,
    GITHUB_STEP_SUMMARY: files.summary,
    GITHUB_WORKSPACE: join(runner, 'workspace'),
    TOOLS: tools,
    TOOL_CACHE_TOOLS: toolCache,
    TOKEN: '',
    INDEX: index,
    SUMMARY: 'true',
    INFRA_TOOLS_REGISTRY_SCHEME: 'http',
    http_proxy: `http://127.0.0.1:${proxy.address().port}`,
    ...(useMirror && { INFRA_TOOLS_MIRROR: MIRROR }),
  };
  requests.length = 0;
  const result = await sh('bash', [join(repo, 'action/setup.sh')], { cwd: runner, environment, name: `action-${label}` });
  const read = async (file) => (existsSync(file) ? readFile(file, 'utf8') : '');
  const lines = async (file) => (await read(file)).split('\n').filter(Boolean);
  const outputs = Object.fromEntries((await lines(files.output)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const figures = (await lines(join(runner, 'temp/ci-analytics/tool-installs.jsonl'))).map((l) => JSON.parse(l));
  say(`action ${label}: exit ${result.status}${outputs.versions ? `, versions ${outputs.versions}` : ''}`);
  return { status: result.status, log: result.output, outputs, path: await lines(files.path), summary: await read(files.summary), figures, toolCache: join(runner, 'tool-cache'), requests: [...requests] };
}

const toSource = (list) => list.filter((r) => r.split(' ')[1].startsWith('ghcr.io/'));
// Reads of a manifest by tag, signature artifacts left out: the action reads its index tag once, and nothing else by tag.
const tagReads = (list) => list.filter((r) => /\/manifests\/(?!sha256:[0-9a-f]{64}$)/.test(r) && !r.endsWith('.sig'));
const mirrorFailed = (why) => `::warning::infra-tools: mirror ${MIRROR_REPOSITORY} failed (${why}), using ${SOURCE}`;

// Runs a command in a linux/arm64 Ubuntu container with a tool cache mounted at /opt/hostedtoolcache.
const inLinux = (toolCache, command) =>
  execFileSync('docker', ['run', '--rm', '--platform', 'linux/arm64', '-v', `${toolCache}:/opt/hostedtoolcache:ro`, UBUNTU, ...command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function noFailures(job, { failures }, lines) {
  if (failures.length) throw new Error(`release ${job}: ${failures.map((f) => Object.values(f.errors).join('\n')).join('\n')}\n${tail(lines.join('\n'))}`);
}

// A release, as release.yml runs it: its release PR merged (the release-please manifest set to version), release-please's draft at
// that commit of main, prepare, sign, attach, the smoke test, publish. Returns what prepare returned (release, target, tools,
// index), the sign job's result and the publish job's, and the log lines.
async function release(version, changelog) {
  await writeFile(join(repo, RELEASE_MANIFEST), `${JSON.stringify({ '.': version }, null, 2)}\n`);
  const target = await commit(`chore(main): release ${version}`);
  await github.addRelease({ tag_name: version, draft: true, target_commitish: target, body: changelog, author: { login: RELEASES_APP } });
  const lines = [];
  const common = { registry: source.registry, mirrors: [{ name: 'local', registry: mirror.registry }], repository: REPOSITORY, github, git: gitRepo, log: (line) => lines.push(line) };
  try {
    const prepared = await prepareRelease({ ...common, branch: 'main', app: RELEASES_APP });
    noFailures('prepare', prepared, lines);
    assert.deepEqual([prepared.release, prepared.draft, prepared.target], [version, true, target]);
    const signed = await signRelease({ github, git: gitRepo, version, target, branch: 'main', expect: prepared.index, signers: [{ signer: key.signer, publicKeyPem: key.publicKeyPem }] });
    noFailures('attach', await attachRelease({ ...common, version, signed: { tools: signed.toolsBytes, envelope: envelopeBytes(signed.envelope) } }), lines);
    const smoke = await action(`${version}-smoke`, { tools: 'jq', toolCache: 'node', index: `${SOURCE}:${version}-tools`, mirror: false });
    assert.equal(smoke.status, 0, smoke.log);
    const published = await publishRelease({ ...common, expected: { version, draft: true } });
    noFailures('publish', published, lines);
    say(`release ${version}: ${lines.filter((l) => !l.startsWith('::')).join('; ')}`);
    return { ...prepared, signed, published, lines };
  } finally {
    await writeFile(join(work, 'logs', `release-${version}.log`), `${lines.join('\n')}\n`);
  }
}

const results = [];
async function scenario(id, title, fn) {
  const started = Date.now();
  say(`${id} ${title}`);
  try {
    await fn();
  } catch (err) {
    results.push({ id, title, ok: false, ms: Date.now() - started });
    throw err;
  }
  results.push({ id, title, ok: true, ms: Date.now() - started });
  say(`${id} passed in ${duration(Date.now() - started)}`);
}

async function main() {
  const builder = execFileSync('docker', ['buildx', 'inspect'], { encoding: 'utf8' });
  if (!/^Driver:\s+docker-container$/m.test(builder)) throw new Error('Bake exports OCI layouts with a docker-container builder only: set BUILDX_BUILDER to one');
  work = await mkdtemp(join(tmpdir(), 'infra-tools-e2e-'));
  repo = join(work, 'repo');
  await mkdir(join(work, 'logs'), { recursive: true });
  say(`work folder ${work}`);
  git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  gitRepo = gitRepository(repo);
  key = testKey();
  await mkdir(repo);
  await copyRepository();
  github = new LocalGitHub(join(work, 'github'), { onPublish: (r) => git('tag', r.tag_name, r.target_commitish) });
  [source, mirror] = await Promise.all([startRegistry('source', REPOSITORY), startRegistry('mirror', `infra-tools/${REPOSITORY}`)]);
  proxy = await startProxy({ 'ghcr.io': source.host, [MIRROR_HOST]: mirror.host }, { onRequest: (r) => requests.push(r) });
  say(`source ${source.registry.repository} (as ${SOURCE}), mirror ${mirror.registry.repository} (as ${MIRROR_REPOSITORY}), signing key ${key.keyId}`);

  const upstream = { jq: ['1.8.2'], node: ['26.13.1'] };
  const keyring = { [key.keyId]: key.publicKeyPem };
  let first; // release 1.0.0
  let third; // release 1.2.0

  await scenario('E1', 'bootstrap: plan from empty records, build, test, push, record', async () => {
    const run = await reconcile('e1', upstream);
    assert.deepEqual(run.builds.map((b) => [b.tag, b.platforms]), [['jq-1.8.2-r1', 'linux/arm64'], ['node-26.13.1-r1', 'linux/arm64']]);
    assert.deepEqual(run.failures, {});
    assert.deepEqual(run.files, ['published/jq.json', 'published/node.json'], 'check-records.sh accepts both records');
    for (const [tool, tag] of [['jq', 'jq-1.8.2-r1'], ['node', 'node-26.13.1-r1']]) {
      const items = parseRecord(tool, await readFile(join(repo, recordPath(tool)), 'utf8'));
      assert.deepEqual(items, [run.pushed[tag].item]);
      assert.equal(items[0].tag, tag);
      assert.deepEqual(Object.keys(items[0].platforms), ['linux/arm64']);
      assert.match(items[0].platforms['linux/arm64'].upstream ?? 'null', /^sha256:[0-9a-f]{64}$/, `${tag}: the upstream digest is recorded`);
      assert.equal(await source.registry.digest(tag), run.pushed[tag].index);
    }
    assert.equal(run.commit.message, 'feat(jq): publish 1.8.2 for arm64\n\nBEGIN_NESTED_COMMIT\nfeat(node): publish 26.13.1 for arm64\nEND_NESTED_COMMIT\n');
  });

  await scenario('E2', 'first release, signed, mirrored, latest moved; the action installs from the mirror', async () => {
    first = await release('1.0.0', '## Features\n\n* **jq:** publish 1.8.2 for arm64\n* **node:** publish 26.13.1 for arm64');
    const records = { jq: await readRecord('jq', repo), node: await readRecord('node', repo) };
    assert.deepEqual(first.tools, toolsJson('1.0.0', records), 'tools.json of every record');
    assert.equal(first.signed.previous, null, 'the first signed release is built from every record');
    assert.equal(first.signed.digest, first.index);
    assert.ok(first.lines.includes(`2 new tool images verified on ${source.registry.repository}`), first.lines.join('\n'));
    for (const { registry } of [source, mirror]) {
      assert.equal(await registry.digest('1.0.0-tools'), first.index, registry.repository);
      assert.equal(await registry.digest('latest'), first.index, registry.repository);
      const { statement, keyIds } = verifyEnvelope(JSON.parse(await readSignature(registry, first.index)), keyring);
      assert.deepEqual([statement.index, statement.release, keyIds], [first.index, '1.0.0', [key.keyId]]);
    }
    for (const tag of ['jq-1.8.2-r1', 'node-26.13.1-r1']) assert.equal(await mirror.registry.digest(tag), await source.registry.digest(tag), tag);
    const published = await github.release('1.0.0');
    assert.equal(published.draft, false);
    const assets = { tools: await github.asset(published, TOOLS_ASSET), envelope: await github.asset(published, ENVELOPE_ASSET) };
    assert.equal(verifyReleaseAssets('1.0.0', assets, keyring).statement.index, first.index);
    assert.match(published.body, /### ➕ Added/);
    assert.equal(gitRepo.commit('refs/tags/1.0.0'), first.target, 'publishing the draft created its tag');
    assert.deepEqual(Object.keys(first.published.pages).sort(), ['jq.json', 'node.json', 'release.json']);

    const installed = await action('e2', { tools: 'jq', toolCache: 'node@26' });
    assert.equal(installed.status, 0, installed.log);
    assert.equal(installed.outputs.versions, '{"jq":"1.8.2","node":"26.13.1"}');
    assert.ok(installed.log.includes(`infra-tools: ${SOURCE}:latest is ${first.index}, release 1.0.0, signed by key ${key.keyId} (linux/arm64)`), installed.log);
    assert.match(installed.log, /^jq: 1\.8\.2 installed .* from mirror\.infra-tools\.test -> /m);
    assert.match(installed.log, /^node@26: 26\.13\.1 installed .* from mirror\.infra-tools\.test -> /m);
    assert.doesNotMatch(installed.log, /::warning::/);
    assert.deepEqual(toSource(installed.requests), [], 'ghcr.io is not read');
    assert.deepEqual(installed.path, [join(installed.toolCache, 'jq/1.8.2/arm64/bin')]);
    assert.ok(existsSync(join(installed.toolCache, 'node/26.13.1/arm64.complete')));
    assert.deepEqual(
      installed.figures.map((f) => [f.tool, f.version, f.outcome, f.index, f.release, f.registry]),
      [
        ['jq', '1.8.2', 'installed', first.index, '1.0.0', MIRROR_HOST],
        ['node', '26.13.1', 'installed', first.index, '1.0.0', MIRROR_HOST],
      ],
    );
    assert.ok(installed.summary.includes(`\`${first.index}\`, release 1.0.0`), installed.summary);
    assert.equal(inLinux(installed.toolCache, ['/opt/hostedtoolcache/jq/1.8.2/arm64/bin/jq', '--version']).trim(), 'jq-1.8.2');
  });

  await scenario('E3', 'idempotent reconcile: same records and upstream, nothing to build, no push', async () => {
    const before = await tagsOf(source.registry);
    const head = git('rev-parse', 'HEAD');
    const run = await reconcile('e3', upstream);
    assert.deepEqual(run.builds, []);
    for (const [tool, version] of [['jq', '1.8.2'], ['node', '26.13.1']]) assert.equal(run.plans[tool].versions.find((v) => v.version === version).reason, 'published');
    assert.equal(run.commit, null);
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.deepEqual(await tagsOf(source.registry), before);
  });

  await scenario('E4', 'unrecorded tag: rebuilt and overwritten by the next run, its replaced digest logged, then recorded', async () => {
    upstream.node.push('26.14.0');
    const tag = 'node-26.14.0-r1';
    const failed = await reconcile('e4-run1', upstream, { record: false });
    assert.deepEqual(failed.builds.map((b) => b.tag), [tag]);
    const replaced = failed.pushed[tag].index;
    assert.equal(await source.registry.digest(tag), replaced);
    assert.equal((await readRecord('node', repo)).some((i) => i.version === '26.14.0'), false, 'not recorded');
    // The next run builds at a later commit, annotated on its tool image.
    git('commit', '-q', '--allow-empty', '-m', 'chore: an unrelated change');
    const run = await reconcile('e4-run2', upstream);
    assert.deepEqual(run.builds.map((b) => b.tag), [tag]);
    assert.match(run.logs[tag], new RegExp(`${escape(source.registry.repository)}:${escape(tag)} exists without a record: overwritten, it was ${replaced}$`, 'm'));
    assert.notEqual(run.pushed[tag].index, replaced);
    assert.equal(await source.registry.digest(tag), run.pushed[tag].index);
    assert.deepEqual((await readRecord('node', repo)).find((i) => i.version === '26.14.0'), run.pushed[tag].item);
    assert.equal(run.commit.message, 'feat(node): publish 26.14.0 for arm64\n');
  });

  await scenario('E5', "new revision: the next index points to jq-1.8.2-r2 only, built on the previous release's verified assets", async () => {
    await editToolDefinition('jq', (json) => {
      json.publish.lines['1'].revisions = { '1.8.2': 2 };
    });
    await commit('fix(jq): build 1.8.2 again');
    const run = await reconcile('e5', upstream);
    assert.deepEqual(run.builds.map((b) => [b.tag, b.reason]), [['jq-1.8.2-r2', 'revision 2']]);
    assert.equal(run.commit.message, 'fix(jq): republish 1.8.2 (r2)\n');
    const second = await release('1.1.0', '## Bug Fixes\n\n* **jq:** republish 1.8.2 (r2)');
    assert.deepEqual(second.tools.tools.jq.map((i) => i.tag), ['jq-1.8.2-r2']);
    const entries = await readIndex(source.registry, '1.1.0-tools');
    assert.deepEqual(entries.map((e) => e.tag).sort(), ['jq-1.8.2-r2', 'node-26.13.1-r1', 'node-26.14.0-r1']);
    assert.equal(second.signed.previous.version, '1.0.0');
    const previous = await github.release('1.0.0');
    assert.deepEqual(second.signed.previous.tools, parseToolsJson(await github.asset(previous, TOOLS_ASSET)), "the first release's tools.json");
    assert.ok(second.lines.includes('3 tool versions, 2 new since 1.0.0'), second.lines.join('\n'));
    assert.match((await github.release('1.1.0')).body, /\| jq \| 1\.8\.2 \| 1 \| r1 → r2 \|/);
  });

  await scenario('E6', 'removed: the version leaves the next index; the action can no longer install it', async () => {
    await editToolDefinition('node', (json) => {
      json.removed = { versions: ['26.13.1'], reason: 'end-to-end test: a removed version' };
    });
    await commit('fix(node): remove 26.13.1');
    const run = await reconcile('e6', upstream);
    assert.deepEqual(run.builds, []);
    assert.equal(run.plans.node.versions.find((v) => v.version === '26.13.1').reason, 'removed');
    third = await release('1.2.0', '## Bug Fixes\n\n* **node:** remove 26.13.1');
    assert.deepEqual(Object.fromEntries(Object.entries(third.tools.tools).map(([t, items]) => [t, items.map((i) => i.tag)])), { jq: ['jq-1.8.2-r2'], node: ['node-26.14.0-r1'] });
    assert.match((await github.release('1.2.0')).body, /### ➖ Removed\n\n.*\n.*\n\| node \| 26\.13\.1 \|/);
    const gone = await action('e6-removed', { toolCache: 'node@26.13.1' });
    assert.notEqual(gone.status, 0, gone.log);
    assert.ok(gone.log.includes(`::error::infra-tools: node@26.13.1 matches no version in ${SOURCE}:latest`), gone.log);
    const kept = await action('e6-kept', { toolCache: 'node@26' });
    assert.equal(kept.status, 0, kept.log);
    assert.equal(kept.outputs.versions, '{"node":"26.14.0"}');
  });

  await scenario('E7', 'tampering: a mirror index failing a check falls back to the source by tag, a bad blob by digest; a tampered source fails', async () => {
    const index = third.index;
    const signature = await readSignature(mirror.registry, index);
    const unknown = testKey();
    const signedByUnknown = async (tools, digest) =>
      envelopeBytes(await signStatement(statementBytes({ index: digest, tools: sha256(toolsJsonBytes(tools)), release: tools.release, issued: new Date().toISOString() }), [unknown.signer]));
    const selectors = { tools: 'jq', toolCache: 'node@26' };
    const noSignature = (digest) => mirrorFailed(`the index ${digest} has no valid signature from a key of this action`);

    // An index that fails a check on the mirror sends the action to ghcr.io for the tag it asked for, latest, read once; then by
    // digest.
    const fromSource = (result, label) => {
      assert.equal(result.status, 0, result.log);
      assert.match(result.log, /^jq: 1\.8\.2 installed .* from ghcr\.io -> /m);
      assert.deepEqual(tagReads(toSource(result.requests)), [`GET ghcr.io/v2/${REPOSITORY}/manifests/latest`], label);
      assert.equal(result.figures[0].index, index);
      assert.equal(inLinux(result.toolCache, ['/opt/hostedtoolcache/jq/1.8.2/arm64/bin/jq', '--version']).trim(), 'jq-1.8.2');
    };

    // latest's index signed with an unknown key on the mirror: ghcr.io serves the same index, signed.
    await pushSignature(mirror.registry, index, await signedByUnknown(third.tools, index));
    let result = await action('e7-unknown-key', selectors);
    assert.ok(result.log.includes(noSignature(index)), result.log);
    fromSource(result, 'unknown key');
    await pushSignature(mirror.registry, index, signature);

    // Only the mirror's latest forged, moved to another index signed with an unknown key: the action installs ghcr.io's latest,
    // never looking the forged digest up.
    const forged = toolsJson('6.6.6', { ...third.tools.tools, jq: third.tools.tools.jq.map((i) => ({ ...i, line: 'forged' })) });
    const { digest: forgedIndex } = await pushIndex(mirror.registry, forged);
    await pushSignature(mirror.registry, forgedIndex, await signedByUnknown(forged, forgedIndex));
    await moveTag(mirror.registry, 'latest', forgedIndex);
    result = await action('e7-forged-latest', selectors);
    assert.ok(result.log.includes(noSignature(forgedIndex)), result.log);
    fromSource(result, 'forged latest');
    assert.deepEqual(toSource(result.requests).filter((r) => r.includes(forgedIndex.slice(7))), [], 'ghcr.io is never asked for the forged index');
    await moveTag(mirror.registry, 'latest', index);

    // A wrong jq layer on the mirror: from ghcr.io by digest; on ghcr.io too: the action fails.
    const layer = third.tools.tools.jq[0].platforms['linux/arm64'].digest;
    corruptBlob(mirror.container, layer);
    try {
      result = await action('e7-wrong-blob', selectors);
      assert.equal(result.status, 0, result.log);
      assert.ok(result.log.includes(mirrorFailed(`jq layer: could not download ${layer}`)), result.log);
      assert.match(result.log, /^jq: 1\.8\.2 installed .* from ghcr\.io -> /m);
      assert.ok(toSource(result.requests).includes(`GET ghcr.io/v2/${REPOSITORY}/blobs/${layer}`), result.requests.join('\n'));
      assert.deepEqual(tagReads(toSource(result.requests)), []);
      assert.equal(inLinux(result.toolCache, ['/opt/hostedtoolcache/jq/1.8.2/arm64/bin/jq', '--version']).trim(), 'jq-1.8.2');

      corruptBlob(source.container, layer);
      try {
        result = await action('e7-source-tampered', selectors);
        assert.notEqual(result.status, 0, result.log);
        assert.ok(result.log.includes(`::error::infra-tools: jq layer: could not download ${layer}`), result.log);
        assert.equal(existsSync(join(result.toolCache, 'jq/1.8.2/arm64.complete')), false);
      } finally {
        restoreBlob(source.container, layer);
      }
    } finally {
      restoreBlob(mirror.container, layer);
    }
  });

  await scenario('E8', 'upstream changed: a rebuild of a recorded version from another upstream artifact is a tool failure', async () => {
    const tag = 'jq-1.8.2-r3';
    await editToolDefinition('jq', (json) => {
      json.publish.lines['1'].revisions = { '1.8.2': 3 };
    });
    // The stub: upstream now serves another jq 1.8.2, whose checksum it publishes too.
    await appendFile(join(repo, 'tools/jq/install.sh'), `# end-to-end stub: upstream replaced its artifact\necho "sha256:${'0'.repeat(64)}" >"\${UPSTREAM}"\n`);
    let run;
    try {
      run = await reconcile('e8', upstream, { record: false });
    } finally {
      git('checkout', '--', 'tools/jq');
    }
    assert.deepEqual(run.builds.map((b) => b.tag), [tag]);
    assert.equal(run.pushed[tag], undefined, 'nothing pushed');
    assert.equal(await source.registry.exists(tag), false);
    assert.ok(run.failures[tag], `a tool failure:\n${tail(run.logs[tag])}`);
    assert.equal(run.failures[tag].step, 'build');
    assert.match(run.failures[tag].excerpt, /the upstream artifact changed since jq-1\.8\.2-r2: linux\/arm64/);
  });
}

let failed = false;
const cleanup = () => {
  if (containers.length) execFileSync('docker', ['rm', '-f', ...containers], { stdio: 'ignore' });
  containers.length = 0;
};
process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});
try {
  await main();
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  proxy?.close();
  cleanup();
  for (const { id, title, ok, ms } of results) console.log(`${ok ? 'pass' : 'FAIL'} ${id} ${title} (${duration(ms)})`);
  if (work && !failed && !process.env.E2E_KEEP) await rm(work, { recursive: true, force: true });
  else if (work) console.log(`work folder kept: ${work}`);
  console.log(`${failed ? 'e2e failed' : 'e2e passed'} in ${duration(Date.now() - begin)}`);
  process.exitCode = failed ? 1 : 0;
}
