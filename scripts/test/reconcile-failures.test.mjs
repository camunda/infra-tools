import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFailureSummary, logExcerpt, reconcileFailures, runFailureReport } from '../lib/reconcile-failures.mjs';
import { parseToolDefinition } from '../lib/tool-definition.mjs';
import { recordItem } from './record-item.mjs';

// The output of a failing Bake stage, as build.mjs hands it over (logExcerpt).
const downloadFailed = (version) => [`#12 0.512 + curl -fsSL https://api.adoptium.net/v3/binary/version/jdk-${version}/linux/x64`, '#12 3.201 curl: (22) The requested URL returned error: 404', '#12 ERROR: process "/bin/sh -c install-tool" did not complete successfully: exit code: 22'].join('\n');
const failure = (tool, version, step = 'build') => ({ tool, version, tag: `${tool}-${version.replace('+', '-')}-r1`, step, excerpt: downloadFailed(version) });

const java = parseToolDefinition('java', { source: { datasource: 'java-version' }, verify: { sha256: true }, publish: { lines: { 21: { from: '21.0.12' }, 25: { from: '25.0.1' } } } });
const node = parseToolDefinition('node', { source: { datasource: 'node-version' }, verify: { sha256: true }, publish: { lines: { 26: { from: '26.11.1' } } } });
// This run's builds (the plan's builds.json).
const build = (version, line) => ({ tool: 'java', version, revision: 1, tag: `java-${version.replace('+', '-')}-r1`, line, platforms: 'linux/amd64,linux/arm64', reuse: '', reason: 'new', upstream: null });
const builds = [build('21.0.13+5', '21'), build('21.0.14+7', '21'), build('25.0.2+4', '25')];
// The records once the run's builds are recorded: none of this run's builds by default.
const records = { java: [recordItem(java, '21.0.12+8', 1, '21'), recordItem(java, '25.0.1+8', 1, '25')], node: [recordItem(node, '26.11.1', 1, '26')] };
const check = (options) => reconcileFailures({ tools: ['java', 'node'], builds, records, failures: [], reported: [], ...options });

test('the tool failures of a run open one report per tool and major, with each version, its error and how to reproduce it', () => {
  const { reports } = check({ failures: [failure('java', '21.0.14+7', 'test'), failure('java', '21.0.13+5'), failure('java', '25.0.2+4')] });
  assert.deepEqual(reports.map((r) => r.key), [{ tool: 'java', major: '21' }, { tool: 'java', major: '25' }]);
  const [java21] = reports;
  assert.equal(java21.context, [
    'The reconciler could not build or test java 21.0.13+5, 21.0.14+7: they are not published, and every reconciler run builds them again.',
    'Reproduce one with `node scripts/build.mjs java 21.0.13+5`.',
    'Fix the build in a pull request that refers to this issue, or list the versions in `removed` of `tools/java/tool.json`: see the procedure below.',
  ].join(' '));
  assert.equal(java21.state, [
    '- java 21.0.13+5: the `build` step failed; line `21`, tag `java-21.0.13-5-r1`, linux/amd64, linux/arm64',
    '- java 21.0.14+7: the `test` step failed; line `21`, tag `java-21.0.14-7-r1`, linux/amd64, linux/arm64',
  ].join('\n'));
  assert.deepEqual(java21.errors, { '21.0.13+5 (build)': downloadFailed('21.0.13+5'), '21.0.14+7 (test)': downloadFailed('21.0.14+7') });
});

test('a failure whose tool image is recorded since, by a rerun of its build job, is none', () => {
  const recorded = { ...records, java: [...records.java, recordItem(java, '21.0.13+5', 1, '21')] };
  const { reports, gaps } = check({ records: recorded, failures: builds.map((b) => failure('java', b.version)) });
  assert.deepEqual(reports.map((r) => [r.key, Object.keys(r.errors)]), [[{ tool: 'java', major: '21' }, ['21.0.14+7 (build)']], [{ tool: 'java', major: '25' }, ['25.0.2+4 (build)']]]);
  assert.deepEqual(gaps, []);
});

test('the tool failure issues a run closes are those of every tool and major whose versions it built all failed or recorded', () => {
  // java 25.0.2+4 neither recorded nor failed: its build job failed for another reason, so java 25 is left as it is.
  const { resolve } = check({ failures: [failure('java', '21.0.13+5'), failure('java', '21.0.14+7')] });
  assert.deepEqual(resolve, ['tool/java/21', 'tool/node']);
  assert.deepEqual(check({ failures: builds.map((b) => failure('java', b.version)) }).resolve, ['tool/java', 'tool/node']);
  // A tool this run built nothing of is checked too: its failure issues close once its failing versions are removed.
  assert.deepEqual(check({ tools: ['gcloud', 'java', 'node'], failures: builds.map((b) => failure('java', b.version)) }).resolve, ['tool/gcloud', 'tool/java', 'tool/node']);
});

test('the completeness check compares the run\'s plan with its records and failures: what it built is recorded or failed', () => {
  const failures = [failure('java', '21.0.13+5'), failure('java', '21.0.14+7')];
  assert.deepEqual(check({ failures }).gaps, ['java 25.0.2+4 (new)']);
  assert.deepEqual(check({ failures: [...failures, failure('java', '25.0.2+4')] }).gaps, []);
  const recorded = { ...records, java: [...records.java, recordItem(java, '25.0.2+4', 1, '25')] };
  assert.deepEqual(check({ failures, records: recorded }).gaps, []);
  // Recorded at a lower revision than the run built is not recorded.
  const lower = { ...records, java: [...records.java, recordItem(java, '25.0.2+4', 1, '25')] };
  assert.deepEqual(check({ failures, records: lower, builds: [...builds.slice(0, 2), { ...builds[2], revision: 2, tag: 'java-25.0.2-4-r2' }] }).gaps, ['java 25.0.2+4 (new)']);
});

test('a push report of an earlier attempt whose version is published since, by a rerun, is stale', () => {
  const failures = [failure('java', '21.0.13+5'), failure('java', '21.0.14+7')];
  assert.deepEqual(check({ failures, reported: ['java-25.0.2-4-r1', 'node-26.11.1-r1'] }).stale, ['node-26.11.1-r1']);
});

test('a version whose build job failed without reporting, as on a timeout, gets a push report without a log', () => {
  const failures = [failure('java', '21.0.13+5')];
  const silent = check({ failures }).reports.filter((r) => r.key.step === 'push');
  assert.deepEqual(silent.map((r) => Object.keys(r.errors)), [['java-21.0.14-7-r1'], ['java-25.0.2-4-r1']]);
  assert.match(silent[0].errors['java-21.0.14-7-r1'], /^No log:/);
  // One that reported its push failure keeps its report.
  assert.deepEqual(check({ failures, reported: ['java-21.0.14-7-r1'] }).reports.filter((r) => r.key.step === 'push').map((r) => Object.keys(r.errors)), [['java-25.0.2-4-r1']]);
});

test('a run failure reports the end of its step log, with the context and state of its step', () => {
  const log = [...Array.from({ length: 80 }, (_, i) => `line ${i}`), 'Error: PUT https://ghcr.io/v2/camunda/infra-tools/manifests/node-26.1.0-r1: HTTP 503'].join('\n');
  const report = runFailureReport({ step: 'push', subject: 'node-26.1.0-r1', log });
  assert.deepEqual(report.key, { flow: 'reconcile', step: 'push' });
  assert.match(report.context, /could not push/);
  assert.equal(report.errors['node-26.1.0-r1'].split('\n').length, 50);
  assert.match(report.errors['node-26.1.0-r1'], /HTTP 503$/);
  // Without a log, the job failed before its step ran or logged: the report says so, the run link has the rest.
  assert.match(runFailureReport({ step: 'record' }).errors.record, /^No log:/);
  assert.match(runFailureReport({ step: 'commit' }).context, /could not check, commit or push/);
  assert.throws(() => runFailureReport({ step: 'deploy' }), { message: 'unknown reconciler step deploy: plan, push, record, commit or completeness' });
});

test('the log excerpt ends a few lines after the first BuildKit error, or is the end of the log without one', () => {
  const output = Array.from({ length: 40 }, (_, i) => `#12 ${i}.000 line ${i}`);
  const log = ['#1 [internal] load build definition', ...output, '#12 ERROR: process "/bin/sh -c install-tool" did not complete successfully: exit code: 22', '------', ' > [install 3/3] RUN install-tool:', '------', 'ERROR: failed to solve: exit code: 22', 'ERROR: target tool failed', 'trailing'].join('\n');
  assert.deepEqual(logExcerpt(log).split('\n'), [...output.slice(-25), '#12 ERROR: process "/bin/sh -c install-tool" did not complete successfully: exit code: 22', '------', ' > [install 3/3] RUN install-tool:', '------', 'ERROR: failed to solve: exit code: 22', 'ERROR: target tool failed']);
  assert.deepEqual(logExcerpt(`\u001b[31mred\u001b[0m\n${output.join('\n')}\n`).split('\n'), output.slice(-30));
});

test('the job summary of a failed build names the tool, version and step, with the log excerpt', () => {
  assert.equal(buildFailureSummary(failure('java', '21.0.13+5')), [
    '## java 21.0.13+5: the `build` step failed',
    '',
    'Nothing was pushed. The **Failure issues** job of this run tracks it in the failure issue of java 21 (`tool-failure` label), and every run builds it again until it builds or is removed. The end of the `build` step log:',
    '',
    '```text',
    downloadFailed('21.0.13+5'),
    '```',
    '',
  ].join('\n'));
});
