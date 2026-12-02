// Usage: node build.mjs <tool> <version> [--revision <n>] [--platforms <os/arch>,...] [--reuse <tag>]
//          [--push <registry>/<repository>] [--record <file>] [--failure <file>]
// Builds the tool image of one tool version into build/out/<tag> (an OCI layout) and runs its test.sh against it on each
// platform of --platforms, every platform by default (build/docker-bake.hcl); writes the sha256 of the upstream artifact of
// each platform built to build/out/<tag>.upstream.json ({ "linux/amd64": "sha256:<hex>" or null }). --revision: the plan's,
// the tool definition's by default. With --push, pushes that tested layout as <tag> (lib/build.mjs pushBuild): over a tag
// without a record, logging its replaced digest, never over a recorded one; with --reuse, its image index also lists the other
// platforms of that recorded tag, by their recorded manifest digests. --record writes what the record job records to that
// file: { tool, item (its record item), index (its image index digest), commit (its build commit) }. Without --push (dry
// run), a recorded version the tool definition no longer publishes is built too, from its record item (lib/build.mjs). A build
// of a recorded version, with --push or not, from another upstream artifact than the one recorded fails its build step.
// With --failure, a build or test that fails is a tool failure, handed over to its failure issue instead of failing (ADR 0012):
// its tool, version, tag, failing step (build or test) and log excerpt are written to that file as JSON, and
// to the job summary ($GITHUB_STEP_SUMMARY), and it exits successfully. A failed push still fails: it is a run failure.
import { execFileSync, spawn } from 'node:child_process';
import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildTarget, pushBuild, upstreamChange, upstreamDigests } from './lib/build.mjs';
import { buildFailureSummary, logExcerpt } from './lib/reconcile-failures.mjs';
import { Registry } from './lib/registry.mjs';
import { readRecord, readToolDefinition, ROOT } from './lib/repository.mjs';
import { PLATFORMS } from './lib/tool-definition.mjs';

const options = {
  revision: { type: 'string' },
  platforms: { type: 'string' },
  reuse: { type: 'string' },
  push: { type: 'string' },
  record: { type: 'string' },
  failure: { type: 'string' },
};
const { values, positionals } = parseArgs({ options, allowPositionals: true });
const [name, version] = positionals;
if (!name || !version) {
  throw new Error('usage: node build.mjs <tool> <version> [--revision <n>] [--platforms <os/arch>,...] [--reuse <tag>] [--push <registry>/<repository>] [--record <file>] [--failure <file>]');
}
const tool = await readToolDefinition(name);
const record = await readRecord(name);
// A dry run only builds a recorded version the tool definition no longer publishes, from its record item.
const recorded = values.push ? undefined : record.find((item) => item.version === version);
const revision = values.revision ? Number(values.revision) : undefined;
const target = buildTarget(tool, version, { recorded, revision });
const platforms = values.platforms || PLATFORMS.join(',');
const layout = join('build/out', target.tag);
const upstreamDir = `${layout}.upstream`;
// The build commit, annotated on the tool image (build/docker-bake.hcl).
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();

// The upstream stage (build/tool.Dockerfile, exported by the Bake target `upstream`) holds the sha256 of the upstream artifact
// each platform was built from, as its install.sh checked it.
const upstreamTargets = ['upstream', '--set', `upstream.output=type=local,dest=${upstreamDir},platform-split=true`];

// Keeps the end of a Bake output only, where its error is.
const LOG_LENGTH = 1_000_000;

// Runs a Bake target, its output streamed as it comes; returns the end of that output when it fails, null otherwise.
async function bake(...args) {
  const env = { ...process.env, ...target.args, PLATFORMS: platforms, LAYOUT: layout, REVISION: commit };
  const child = spawn('docker', ['buildx', 'bake', '-f', 'build/docker-bake.hcl', '--progress=plain', ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    from.on('data', (chunk) => {
      to.write(chunk);
      log = (log + chunk).slice(-LOG_LENGTH);
    });
  }
  const status = await new Promise((resolve, reject) => child.on('error', reject).on('close', resolve));
  return status === 0 ? null : log;
}

// Hands a tool failure over to its failure issue (--failure) and exits successfully.
async function toolFailure(step, excerpt) {
  const failure = { tool: target.tool, version: target.version, tag: target.tag, step, excerpt };
  await mkdir(dirname(values.failure), { recursive: true });
  await writeFile(values.failure, `${JSON.stringify(failure, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, buildFailureSummary(failure));
  console.log(`::warning title=${target.tool} ${target.version} failed::the ${step} step failed: handed over to its failure issue, see the job summary`);
  process.exit(0);
}

console.log(`${target.tool} ${target.version}: build and test on ${platforms} (${target.tag}${values.reuse ? `, other platforms from ${values.reuse}` : ''})`);
await rm(join(ROOT, layout), { recursive: true, force: true });
await rm(join(ROOT, upstreamDir), { recursive: true, force: true });
for (const [step, args] of [['build', ['--provenance=false', 'tool', ...upstreamTargets]], ['test', ['test']]]) {
  const log = await bake(...args);
  if (log === null) continue;
  if (!values.failure) throw new Error(`docker buildx bake ${args.at(-1)} failed for ${target.tool} ${target.version}`);
  await toolFailure(step, logExcerpt(log));
}
const upstream = await upstreamDigests(join(ROOT, upstreamDir), platforms.split(','));
// A rebuild of a recorded version, pushed as a new revision or not, must start from the same upstream artifact (PLAN.md A7):
// upstream replaced it, or someone did.
const change = upstreamChange(record, version, upstream);
if (change) {
  const message = `the upstream artifact changed since ${change.tag}: ${change.platforms.join(', ')}`;
  if (!values.failure) throw new Error(`${target.tool} ${target.version}: ${message}`);
  await toolFailure('build', message);
}
await writeFile(join(ROOT, `${layout}.upstream.json`), `${JSON.stringify(upstream, null, 2)}\n`);
if (values.push) {
  const registry = new Registry(values.push);
  const publishedAt = new Date().toISOString();
  const pushed = await pushBuild({ registry, tool, target, dir: join(ROOT, layout), record, reuse: values.reuse, upstream, publishedAt });
  console.log(`${target.tool} ${target.version}: pushed ${values.push}:${target.tag}@${pushed.index}`);
  if (values.record) {
    await mkdir(dirname(values.record), { recursive: true });
    await writeFile(values.record, `${JSON.stringify({ tool: tool.name, ...pushed, commit }, null, 2)}\n`);
  }
}
