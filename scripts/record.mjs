// Usage: node record.mjs [--pushed <dir>] [--records <dir>] [--out <dir>]
// Reconciler record, once the run's builds are pushed: records what this run pushed, the files build.mjs --record wrote to
// --pushed (one per tool image; default <out>/pushed, missing when nothing was pushed), in the records of the repository
// (lib/reconcile.mjs recordRun). Reads no registry and holds no token: the commit job validates the record files, commits and
// pushes them (PLAN.md M2). Run on the latest main once superseded.sh found its tool definitions unchanged since the run's
// commit: those its builds used. Writes each changed record as <records>/published/<tool>.json (default: the repository), and
// <out>/recorded.json, the tool images it recorded ([{ tool, item, index, commit }]), for the tool releases (publish.mjs).
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recordRun } from './lib/reconcile.mjs';
import { reconcilerOptions } from './lib/reconcile-scripts.mjs';
import { readJsonFiles, readRecord, readToolNames, ROOT, writeRecord } from './lib/repository.mjs';

const values = reconcilerOptions('record.mjs', {}, [], { pushed: '<dir>', records: '<dir>' });

const records = {};
for (const name of await readToolNames()) records[name] = await readRecord(name);
const pushed = await readJsonFiles(values.pushed ?? join(values.out, 'pushed'));
const run = recordRun({ records, pushed });
for (const [name, items] of Object.entries(run.records)) await writeRecord(name, items, values.records ?? ROOT);
await mkdir(values.out, { recursive: true });
await writeFile(join(values.out, 'recorded.json'), `${JSON.stringify(run.recorded, null, 2)}\n`);
console.log(run.recorded.length ? `recorded: ${run.recorded.map((r) => `${r.tool} ${r.item.version} (${r.item.tag})`).join(', ')}` : 'nothing to record');
