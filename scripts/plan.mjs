// Usage: node plan.mjs [--out <dir>]
// Reconciler plan: plans every tool against upstream and its record, published/<tool>.json (lib/plan.mjs); reads no registry
// (PLAN.md D3) and no GitHub state (ADR 0012). Writes <out>/builds.json (default build/out/reconcile), the tool versions to
// build, test and push ([{ tool, version, revision, tag, line, platforms, reuse, reason, upstream }], reuse empty unless it adds
// platforms, upstream the upstream project link for the tool release), versions that failed in earlier runs included. An
// upstream outage fails it, never reads as "nothing to publish". It also warns, in the job summary, of versions upstream still
// lacks a platform for 7 days or more after their release.
// The completeness check of the run, once its builds are recorded, is completeness.mjs.
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planTool } from './lib/plan.mjs';
import { latePlatforms } from './lib/reconcile.mjs';
import { reconcilerOptions } from './lib/reconcile-scripts.mjs';
import { readRecord, readToolDefinition, readToolNames } from './lib/repository.mjs';

const values = reconcilerOptions('plan.mjs');

// Every tool definition and its plan, against upstream and the records of the repository: no registry read (PLAN.md D3).
const tools = await Promise.all((await readToolNames()).map(readToolDefinition));
const plans = {};
for (const tool of tools) plans[tool.name] = await planTool(tool, { record: await readRecord(tool.name), now: Date.now() });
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
