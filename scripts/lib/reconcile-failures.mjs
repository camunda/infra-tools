// Failures of a reconciler run (ADR 0012): the reports of its tool failures and run failures, as
// scripts/failure-issues.mjs takes them ({ key, context, state, errors }), the gaps of its completeness check and the job
// summary of a build that failed.
import { codeBlock, TOOL_FAILURE_LABEL } from './failure-issues.mjs';
import { majorOf } from './versions.mjs';

// Longest excerpt kept, well within the 65536 characters of an issue body.
const EXCERPT_LENGTH = 10000;

// The excerpt of a failed Bake stage's output (--progress=plain) for its failure issue: the 25 lines before its first error,
// BuildKit's `#<step> ERROR: ...` right after the failing command's output, and the 5 lines after it; the last 30 lines without
// one.
export function logExcerpt(log) {
  const lines = log.replace(/\u001b\[[0-9;]*m/g, '').trimEnd().split('\n');
  const error = lines.findIndex((l) => /\bERROR\b/.test(l));
  const excerpt = (error < 0 ? lines.slice(-30) : lines.slice(Math.max(0, error - 25), error + 6)).join('\n');
  return excerpt.length > EXCERPT_LENGTH ? excerpt.slice(-EXCERPT_LENGTH) : excerpt;
}

// The job summary of a build that failed (failure guidance): the tool version, its failing step and log excerpt.
export function buildFailureSummary({ tool, version, step, excerpt }) {
  return [
    `## ${tool} ${version}: the \`${step}\` step failed`,
    '',
    `Nothing was pushed. The **Failure issues** job of this run tracks it in the failure issue of ${tool} ${majorOf(version)} (\`${TOOL_FAILURE_LABEL}\` label), and every run builds it again until it builds or is removed. The end of the \`${step}\` step log:`,
    '',
    codeBlock(excerpt),
    '',
  ].join('\n');
}

// The tool images this run built (builds: the plan's builds.json, [{ tool, version, revision, tag, line, platforms, reason }],
// platforms comma-separated) that its records do not hold at their revision or above (records: the record items of every tool
// once the run's builds are recorded), each with its failure in this run (failures: build.mjs --failure's { tool, version, tag,
// step, excerpt }), or none: a gap. A failure whose tool image is recorded since, by a rerun of its build job, is no failure.
function builtVersions({ builds, records, failures }) {
  const recorded = (b) => (records[b.tool] ?? []).some((item) => item.version === b.version && item.revision >= b.revision);
  return builds.filter((b) => !recorded(b)).map((b) => ({ ...b, platforms: b.platforms.split(','), failure: failures.find((f) => f.tag === b.tag) }));
}

// The tool failure report of one tool and major: each failing version (built, as builtVersions gives them), its step and log
// excerpt, and how to reproduce and fix it.
function toolFailureReport(failed) {
  const { tool } = failed[0];
  const list = failed.map((v) => v.version).join(', ');
  return {
    key: { tool, major: String(majorOf(failed[0].version)) },
    context: [
      `The reconciler could not build or test ${tool} ${list}: ${failed.length > 1 ? 'they are' : 'it is'} not published, and every reconciler run builds ${failed.length > 1 ? 'them' : 'it'} again.`,
      `Reproduce one with \`node scripts/build.mjs ${tool} ${failed[0].version}\`.`,
      `Fix the build in a pull request that refers to this issue, or list the versions in \`removed\` of \`tools/${tool}/tool.json\`: see the procedure below.`,
    ].join(' '),
    state: failed.map((v) => `- ${tool} ${v.version}: the \`${v.failure.step}\` step failed; line \`${v.line}\`, tag \`${v.tag}\`, ${v.platforms.join(', ')}`).join('\n'),
    errors: Object.fromEntries(failed.map((v) => [`${v.version} (${v.failure.step})`, v.failure.excerpt])),
  };
}

// The failures of a run once its builds are recorded, from its plan, its records and its failures, never the registry (tools:
// the name of every tool; builds, records and failures as builtVersions takes them; reported: the subjects of the push failure
// reports its build jobs wrote, their tool image tags):
// - reports: one tool failure report per tool and major, and a push report without a log for each gap whose build job failed
//   without reporting (a timeout, a cancelled job);
// - resolve: the failure issue keys this run checked (tool/<tool>, or for a tool with a gap tool/<tool>/<major> of each other
//   major it built or recorded), whose open issue closes when no report has their key: every version of the key it built
//   failed or is recorded. A gap's major is left as it is: its version was neither published nor failed;
// - gaps: the versions this run built that are neither recorded nor failed, which fail the completeness check;
// - stale: the reported push subjects that are no gap, reports an earlier attempt of the run left before a rerun of its build
//   job published the version: they must not reach the failure issues.
export function reconcileFailures({ tools, builds, records, failures, reported }) {
  const versions = builtVersions({ builds, records, failures });
  const failed = Map.groupBy(
    versions.filter((v) => v.failure),
    (v) => `${v.tool}/${majorOf(v.version)}`,
  );
  const unfailed = versions.filter((v) => !v.failure);
  const silent = unfailed.filter((v) => !reported.includes(v.tag)).map((v) => runFailureReport({ step: 'push', subject: v.tag }));
  const resolve = tools.flatMap((tool) => {
    const gaps = new Set(unfailed.filter((v) => v.tool === tool).map((v) => majorOf(v.version)));
    if (!gaps.size) return [`tool/${tool}`];
    const majors = [...builds.filter((b) => b.tool === tool), ...(records[tool] ?? [])].map((v) => majorOf(v.version));
    return [...new Set(majors)].filter((m) => !gaps.has(m)).map((m) => `tool/${tool}/${m}`);
  });
  const stale = reported.filter((tag) => !unfailed.some((v) => v.tag === tag));
  return { reports: [...[...failed.values()].map(toolFailureReport), ...silent], resolve, gaps: unfailed.map((v) => `${v.tool} ${v.version} (${v.reason})`), stale };
}

// The context and observed state of each reconciler step's run failure; its runbook is docs/runbooks/reconcile/<step>.md.
const RUN_STEPS = {
  plan: {
    context: 'The reconciler could not plan the tool versions to publish, from upstream, the records (`published/<tool>.json`) and the tool definitions.',
    state: 'Nothing was built or published by this run; every run plans again.',
  },
  push: {
    context: 'The reconciler could not push a tool image it built and tested, or its build job failed for another reason than a tool failure.',
    state: 'The tool images below are not published; every run plans them again.',
  },
  record: {
    context: 'The reconciler could not write the records (`published/<tool>.json`) of the tool images it pushed in the Record job, or create their tool releases in the Tool releases job.',
    state: 'Tool images pushed by this run without a record commit are not published: the next run builds them again and pushes them over their unrecorded tags. Committed ones without their tool release get it from a rerun of the Tool releases job.',
  },
  commit: {
    context: 'The reconciler could not check, commit or push to `main` the records its Record job wrote (Commit job: git and jq only, with the records App).',
    state: 'Tool images pushed by this run are not recorded, so not published: the next run builds them again and pushes them over their unrecorded tags.',
  },
  completeness: {
    context: 'The completeness check found versions this run built neither recorded nor failed with their failure issue, or could not check.',
    state: 'The versions the error lists are not published; every run plans them again.',
  },
};

// Lines of a step log kept in a run failure report: its error is at the end.
const RUN_LOG_LINES = 50;

// The report of a reconciler step that failed (step: plan, push, record, commit or completeness): the end of its log, under subject
// (the step by default, the tool image tag for a push). Without a log, the job failed before the step ran or logged anything.
export function runFailureReport({ step, subject = step, log }) {
  if (!(step in RUN_STEPS)) throw new Error(`unknown reconciler step ${step}: ${Object.keys(RUN_STEPS).join(', ').replace(/, (\w+)$/, ' or $1')}`);
  const excerpt = log?.trim()
    ? log.replace(/\u001b\[[0-9;]*m/g, '').trimEnd().split('\n').slice(-RUN_LOG_LINES).join('\n')
    : `No log: the job failed before its ${step} step ran or logged anything (a setup step, a timeout); see the run's job logs.`;
  return { key: { flow: 'reconcile', step }, ...RUN_STEPS[step], errors: { [subject]: excerpt } };
}
