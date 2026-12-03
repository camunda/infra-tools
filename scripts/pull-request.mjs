// Usage: node pull-request.mjs --repository <owner>/<name> [--base <git ref>] [--tools-json <file>] [--out <dir>]
//          [--comment <PR number>]
// Checks of a pull request (lib/pull-request.mjs) against the PR's merge commit, whose first parent is the base (--base,
// default HEAD^1). Plans from the records (published/<tool>.json), never the registry. Reads only: upstream versions, and the
// tools.json asset of the latest published release of --repository, the starting point of the release notes preview, or the
// file --tools-json instead (none without a usable one); never builds or pushes. Writes to --out (default
// build/out/pull-request):
// - builds.json: the tool versions to build and test in dry run (scripts/build.mjs without --push);
// - comment.md: the PR comment, with the revision errors and warnings and the release notes preview; not written when no tool
//   changed.
// Prints each error and warning as a workflow annotation, and fails once the comment is posted when there is an error. With --comment, also brings the release notes preview comment of that
// PR up to date (lib/pull-request.mjs previewCommentUpdate). Plans as the reconciler does, reading no pull request or issue.
// Uses gh and its token (GH_TOKEN or GITHUB_TOKEN).
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseToolsJson } from './lib/contract.mjs';
import { checkPullRequest, latestToolsJson, previewComment, previewCommentUpdate } from './lib/pull-request.mjs';
import { ghApi, ghJson, readRecord, readToolDefinition, readToolNames, ROOT } from './lib/repository.mjs';
import { parseToolDefinition } from './lib/tool-definition.mjs';

const { values } = parseArgs({
  options: {
    repository: { type: 'string' },
    base: { type: 'string', default: 'HEAD^1' },
    'tools-json': { type: 'string' },
    out: { type: 'string', default: join(ROOT, 'build/out/pull-request') },
    comment: { type: 'string' },
  },
});
if (!values.repository) throw new Error('usage: node pull-request.mjs --repository <owner>/<name> [--base <git ref>] [--tools-json <file>] [--out <dir>] [--comment <PR number>]');

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
const changedFiles = git('diff', '--name-only', values.base, 'HEAD').split('\n').filter(Boolean);

const names = await readToolNames();
const tools = await Promise.all(names.map(readToolDefinition));
const baseTools = {};
const records = {};
for (const name of names) {
  records[name] = await readRecord(name);
  let json;
  try {
    json = git('show', `${values.base}:tools/${name}/tool.json`);
  } catch {
    continue; // a tool new in this PR
  }
  // Checked when it merged: the PR's rules can be stricter (a new required option), and only its install block and revisions
  // are compared.
  baseTools[name] = parseToolDefinition(name, JSON.parse(json), { validate: false });
}

// The latest published release's tools.json. A rerun of an older run keeps its base, which can predate that release: its
// records can then hold a lower revision than the release, so the checks run again on the current base instead.
let previousTools;
if (values['tools-json']) previousTools = parseToolsJson(await readFile(values['tools-json']));
else {
  const latestRelease = ghJson(`repos/${values.repository}/releases/latest`);
  const download = (asset) => ghApi('', '-H', 'Accept: application/octet-stream', `repos/${values.repository}/releases/assets/${asset.id}`);
  const { tools: found, reason } = await latestToolsJson({ latestRelease, download });
  if (reason) console.log(`release notes preview: ${reason}, every recorded version is new`);
  previousTools = found;
  if (found) {
    const base = git('rev-parse', values.base).trim();
    const { status } = ghJson(`repos/${values.repository}/compare/${latestRelease.tag_name}...${base}?per_page=1`);
    if (!['ahead', 'identical'].includes(status)) throw new Error(`release ${latestRelease.tag_name} is newer than the base ${base}: push again or update the branch to check the PR on the current base`);
  }
}

const { builds, errors, warnings, notes } = await checkPullRequest({
  tools,
  baseTools,
  changedFiles,
  plan: { now: Date.now() },
  records,
  previousTools,
  repository: values.repository,
});

await mkdir(values.out, { recursive: true });
await writeFile(join(values.out, 'builds.json'), `${JSON.stringify(builds, null, 2)}\n`);
for (const e of errors) console.log(`::error title=Revision not above the recorded one::${e}`);
for (const w of warnings) console.log(`::warning title=Revision not bumped::${w}`);
console.log(builds.length ? `dry run: ${builds.map((b) => `${b.tool} ${b.version} (${b.reason})`).join(', ')}` : 'dry run: nothing to build');
const preview = previewComment({ builds, errors, warnings, notes });
if (preview !== null) await writeFile(join(values.out, 'comment.md'), preview);

if (values.comment) {
  const comments = JSON.parse(ghApi('', '--paginate', '--slurp', `repos/${values.repository}/issues/${values.comment}/comments`)).flat();
  const update = previewCommentUpdate(comments, preview);
  if (update) {
    const path = update.id ? `issues/comments/${update.id}` : `issues/${values.comment}/comments`;
    ghJson(`repos/${values.repository}/${path}`, { method: update.id ? 'PATCH' : 'POST', body: { body: update.body } });
  }
  console.log(update ? `release notes preview comment ${update.id ? 'updated' : 'created'}` : 'release notes preview comment: none to post');
}

if (errors.length) process.exit(1);
