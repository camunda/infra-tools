// Usage: node plan.mjs [--check] [--failures <dir>] [--records <dir>] [--out <dir>]
// Reconciler plan: plans every tool against upstream and its record, published/<tool>.json (lib/plan.mjs); reads no registry
// (PLAN.md D3) and no GitHub state (ADR 0012). Writes <out>/builds.json (default build/out/reconcile), the tool versions to
// build, test and push ([{ tool, version, revision, tag, line, platforms, reuse, reason, upstream }], reuse empty unless it adds
// platforms, upstream the upstream project link for the tool release), versions that failed in earlier runs included. An
// upstream outage fails it, never reads as "nothing to publish". It also warns, in the job summary, of versions upstream still
// lacks a platform for 7 days or more after their release.
// With --check, the completeness check instead, once the run's builds are recorded: compares the run's plan in
// <out>/builds.json with its records (the repository's, each overlaid by the one the run's record job wrote to
// --records <dir>/published/<tool>.json, if any) and its failures, never the registry. The tool failures build.mjs --failure
// wrote to --failures (one JSON file per failed tool version; the folder is missing when none failed) are written as failure
// issue reports to <out>/reports/ (one per tool and major), with a push report for each build job that failed without writing
// its own there (reconcile-push-<tag>.json; one an earlier attempt left before a rerun published the version is removed), and
// the failure issue keys the run checked to <out>/resolve.txt, one per line (lib/reconcile-failures.mjs), for
// failure-issues.mjs; then it fails when a version the run built is neither recorded nor failed.
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recordPath } from './lib/contract.mjs';
import { latePlatforms } from './lib/reconcile.mjs';
import { reconcileFailures } from './lib/reconcile-failures.mjs';
import { planEveryTool, reconcilerOptions } from './lib/reconcile-scripts.mjs';
import { readJsonFiles, readRecord, readToolNames } from './lib/repository.mjs';

const values = reconcilerOptions('plan.mjs', {}, ['check'], { failures: '<dir>', records: '<dir>' });

if (values.check) {
  const tools = await readToolNames();
  const records = {};
  for (const name of tools) records[name] = values.records && existsSync(join(values.records, recordPath(name))) ? await readRecord(name, values.records) : await readRecord(name);
  const builds = JSON.parse(await readFile(join(values.out, 'builds.json'), 'utf8'));
  const reportsDir = join(values.out, 'reports');
  const reported = (await readJsonFiles(reportsDir)).filter((r) => r.key.step === 'push').flatMap((r) => Object.keys(r.errors));
  const { reports, resolve, gaps, stale } = reconcileFailures({ tools, builds, records, failures: await readJsonFiles(values.failures), reported });
  for (const tag of stale) {
    await rm(join(reportsDir, `reconcile-push-${tag}.json`), { force: true });
    console.log(`run failure: push of ${tag} recovered by a rerun, its earlier report dropped`);
  }
  await mkdir(reportsDir, { recursive: true });
  for (const report of reports) {
    const { tool, major, step } = report.key;
    const [subject] = Object.keys(report.errors);
    await writeFile(join(reportsDir, tool ? `tool-${tool}-${major}.json` : `reconcile-${step}-${subject}.json`), `${JSON.stringify(report, null, 2)}\n`);
    console.log(tool ? `tool failure: ${tool} ${major}, ${Object.keys(report.errors).join(', ')}` : `run failure: ${step} of ${subject}, its build job failed without reporting`);
  }
  await writeFile(join(values.out, 'resolve.txt'), resolve.map((scope) => `${scope}\n`).join(''));
  if (gaps.length) throw new Error(`versions this run built neither recorded nor failed with their failure issue, see their build jobs in this run:\n${gaps.join('\n')}`);
  console.log('complete: every version this run built is recorded or failed');
} else {
  const { tools, plans } = await planEveryTool();
  for (const { name } of tools) {
    for (const v of plans[name].versions) if (v.decision === 'wait') console.log(`${name} ${v.version}: waits, ${v.reason}`);
  }
  const late = latePlatforms(plans, Date.now());
  for (const l of late) console.log(`::warning title=Platform missing upstream::${l}`);
  if (late.length && process.env.GITHUB_STEP_SUMMARY) {
    const summary = ['## Platforms missing upstream', '', 'Published on the other platforms; each platform is added as a new revision once upstream has it.', '', ...late.map((l) => `- ${l}`), ''];
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  }
  const builds = tools.flatMap(({ name }) =>
    plans[name].versions
      .filter((v) => v.decision === 'publish')
      .map((v) => ({ tool: name, version: v.version, revision: v.revision, tag: v.tag, line: v.line, platforms: v.platforms.join(','), reuse: v.reuse ?? '', reason: v.reason, upstream: plans[name].upstream })),
  );
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'builds.json'), `${JSON.stringify(builds, null, 2)}\n`);
  console.log(builds.length ? `to publish: ${builds.map((b) => `${b.tool} ${b.version} (${b.reason})`).join(', ')}` : 'nothing to publish');
}
