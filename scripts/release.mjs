// Usage: node release.mjs <job> --image <registry>/<repository> --repository <owner>/<name>
//          [--mirror <name>=<user>@<registry>/<repository>]... [--out <dir>] [job options]
//        node release.mjs report <step> --out <file> [--release <X.Y.Z>] [--error <text>]
// The release jobs of release.yml that run with npm (lib/publish-release.mjs), each resumable (PLAN.md D8):
// - prepare --branch <ref> --releases-app <login>: checks the draft release-please created (created by the Releases App, <login>,
//   at a target in the history of <ref>, origin/<the run's branch>, that may release it), builds its index, checks its new tool
//   images on --image, pushes the index to --image, copies them and the index to each --mirror; writes tools.json to --out;
// - attach --release <X.Y.Z> --signed <dir>: pushes the signature artifact of the sign job's output (dir: tools.json and
//   index.envelope.json, from scripts/sign.mjs) to every registry, attaches both to the draft and writes its notes;
// - publish [--release <X.Y.Z> [--draft]] --pages-url <url>: publishes the release in progress the prepare job found (a draft with
//   --draft), moves latest, and writes the Renovate files of the Pages site to --out/pages unless <url> serves them already.
// Each mirror is logged in as <user> with the token in MIRROR_TOKEN_<NAME> (MIRROR_TOKEN_GAR for gar; a registry that asks for
// Basic auth, such as ECR, gets <user>:<token> on every request). Writes to --out (default build/out/release), for
// failure-issues.mjs, the failure report of each step that failed in reports/ (one JSON file per step; a step that never finished,
// its timeout, leaves one without its error) and the failure issue scopes the steps that passed resolve in resolve.txt, one per
// line; the job's outputs to $GITHUB_OUTPUT (prepare: release, draft, target, index; publish: pages) and its outcome to the job
// summary ($GITHUB_STEP_SUMMARY). Exits 1 when a step failed. FAIL_AT names the step that fails once its work is done (release.yml
// fail-at, the resume test). Uses GH_TOKEN, else GITHUB_TOKEN, for GitHub (GITHUB_API_URL), and GITHUB_TOKEN for --image.
// report writes the failure report of a release step to --out, for a job that failed without one of its own (release.yml).
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { toolsJsonBytes } from './lib/contract.mjs';
import { gitRepository } from './lib/git.mjs';
import { GitHub } from './lib/github.mjs';
import { attachRelease, prepareRelease, publishRelease } from './lib/publish-release.mjs';
import { releaseFailureReport } from './lib/release-failures.mjs';
import { Registry } from './lib/registry.mjs';
import { ENVELOPE_ASSET, TOOLS_ASSET } from './lib/release.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const USAGE = `usage: node release.mjs prepare|attach|publish --image <registry>/<repository> --repository <owner>/<name> [--mirror <name>=<user>@<registry>/<repository>]... [--out <dir>]
         prepare --branch <ref> --releases-app <login>
         attach --release <X.Y.Z> --signed <dir>
         publish [--release <X.Y.Z> [--draft]] --pages-url <url>
       node release.mjs report <step> --out <file> [--release <X.Y.Z>] [--error <text>]`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    image: { type: 'string' },
    repository: { type: 'string' },
    mirror: { type: 'string', multiple: true, default: [] },
    out: { type: 'string' },
    release: { type: 'string' },
    draft: { type: 'boolean', default: false },
    signed: { type: 'string' },
    branch: { type: 'string' },
    'releases-app': { type: 'string' },
    'pages-url': { type: 'string' },
    error: { type: 'string' },
  },
});
const [job, reportStep] = positionals;

if (job === 'report') {
  if (!reportStep || !values.out) throw new Error(USAGE);
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, `${JSON.stringify(releaseFailureReport({ step: reportStep, release: values.release, error: values.error }), null, 2)}\n`);
  process.exit(0);
}
const JOBS = ['prepare', 'attach', 'publish'];
if (!JOBS.includes(job) || !values.image || !values.repository) throw new Error(USAGE);
if (job === 'prepare' && (!values.branch || !values['releases-app'])) throw new Error(USAGE);
if (job === 'attach' && (!values.release || !values.signed)) throw new Error(USAGE);
if (job === 'publish' && !values['pages-url']) throw new Error(USAGE);
const out = values.out ?? join(ROOT, 'build/out/release');

// A mirror without its token, its login step having failed, fails its own step without any request: the registry client would
// otherwise send GITHUB_TOKEN to the mirror.
const mirrors = values.mirror.map((option) => {
  const match = option.match(/^([a-z0-9-]+)=([^@]+)@(.+)$/);
  if (!match) throw new Error(`--mirror ${option}: expected <name>=<user>@<registry>/<repository>\n${USAGE}`);
  const [, name, user, repository] = match;
  const variable = `MIRROR_TOKEN_${name.toUpperCase().replaceAll('-', '_')}`;
  const token = process.env[variable];
  if (!token) return { name, error: `${variable} is not set: the login step of mirror ${name} failed, see its log` };
  return { name, registry: new Registry(repository, { token, user }) };
});

// The failure reports, replacing those written before.
const reports = join(out, 'reports');
async function writeReports(list) {
  await rm(reports, { recursive: true, force: true });
  await mkdir(reports, { recursive: true });
  for (const report of list) await writeFile(join(reports, `release-${report.key.step}.json`), `${JSON.stringify(report, null, 2)}\n`);
}
await writeReports([]);

const common = {
  registry: new Registry(values.image),
  mirrors,
  repository: values.repository,
  github: new GitHub(values.repository, { token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN, api: process.env.GITHUB_API_URL }),
  git: gitRepository(ROOT),
  // The failures so far and the step in progress: one cut by the step's timeout is reported too.
  onStep: (step, version, failed) => writeReports([...failed, releaseFailureReport({ step, release: version })]),
  // Each step in a collapsed group, with its outcome and duration; a registry's retries go to stderr.
  log: (line) => console.log(line),
  failAt: process.env.FAIL_AT || undefined,
};

const outputs = {};
const summary = [];
let outcome;
if (job === 'prepare') {
  const { release, draft, target, tools, index, failures, resolve } = await prepareRelease({ ...common, branch: values.branch, app: values['releases-app'] });
  Object.assign(outputs, { release: release ?? '', draft: String(draft), target: target ?? '', index: index ?? '' });
  if (tools) await writeFile(join(out, TOOLS_ASSET), toolsJsonBytes(tools));
  outcome = { failures, resolve, text: !release ? 'No release yet.' : draft ? `Release ${release}: index ${index} pushed to every registry.` : `No draft: release ${release} is published.` };
} else if (job === 'attach') {
  const signed = { tools: await readFile(join(values.signed, TOOLS_ASSET)), envelope: await readFile(join(values.signed, ENVELOPE_ASSET)) };
  const { failures, resolve } = await attachRelease({ ...common, version: values.release, signed });
  outcome = { failures, resolve, text: `Release ${values.release}: signature pushed to every registry, assets and notes attached.` };
} else {
  const pagesUrl = values['pages-url'].replace(/\/?$/, '/');
  const deployed = async (name) => {
    try {
      const res = await fetch(new URL(name, pagesUrl), { cache: 'no-store' });
      return res.ok ? await res.text() : null;
    } catch {
      return null; // deployed again
    }
  };
  const expected = { version: values.release || null, draft: values.draft };
  const { release, pages, failures, resolve } = await publishRelease({ ...common, expected, deployed });
  const site = join(out, 'pages');
  await rm(site, { recursive: true, force: true });
  if (pages) {
    await mkdir(site, { recursive: true });
    for (const [name, content] of Object.entries(pages)) await writeFile(join(site, name), content);
  }
  outputs.pages = String(Boolean(pages));
  const url = `https://github.com/${values.repository}/releases/tag/${release}`;
  outcome = { failures, resolve, text: release ? `Release ${release} published: ${url}${pages ? `; Renovate files to deploy to ${pagesUrl}` : ''}` : 'No release yet.' };
}

const { failures, resolve, text } = outcome;
await writeReports(failures);
await writeFile(join(out, 'resolve.txt'), resolve.map((scope) => `${scope}\n`).join(''));
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
for (const [k, v] of Object.entries(outputs)) console.log(`${k}: ${v}`);
if (!failures.length) {
  console.log(text);
  summary.push(`## Release: ${job}`, '', text, '');
}
for (const { key, context, state, errors } of failures) {
  const title = `Run failure: release ${[key.release, key.step].filter(Boolean).join(' ')}`;
  console.error(`${title}\n${Object.values(errors).join('\n')}`);
  summary.push(
    `## ${title}`,
    '',
    `${context} ${state} The **Failure issues** job tracks it in its failure issue (\`run-failure\` label), with its procedure from \`docs/runbooks/release/${key.step.split('.')[0]}.md\`.`,
    '',
  );
}
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
if (failures.length) process.exitCode = 1;
