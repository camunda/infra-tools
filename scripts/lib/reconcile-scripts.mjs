// Shared by the reconciler scripts (plan.mjs, record.mjs, publish.mjs): their options and the plan of every tool.
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { planTool } from './plan.mjs';
import { readRecord, readToolDefinition, readToolNames, ROOT } from './repository.mjs';

// Options of a reconciler script: its own required options (e.g. { repository: '<owner>/<name>' }, name to value in its
// usage), --out <dir> (default build/out/reconcile), its own flags (e.g. ['check'], false unless given) and its own optional
// options (e.g. { failures: '<dir>' }). Throws its usage when a required one is missing.
export function reconcilerOptions(script, required = {}, flags = [], optional = {}) {
  const names = Object.keys(required);
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries([...names, ...Object.keys(optional)].map((name) => [name, { type: 'string' }])),
      ...Object.fromEntries(flags.map((name) => [name, { type: 'boolean', default: false }])),
      out: { type: 'string', default: join(ROOT, 'build/out/reconcile') },
    },
  });
  if (names.some((name) => !values[name])) {
    const usage = [
      ...Object.entries(required).map(([name, value]) => `--${name} ${value}`),
      ...flags.map((name) => `[--${name}]`),
      ...Object.entries(optional).map(([name, value]) => `[--${name} ${value}]`),
      '[--out <dir>]',
    ];
    throw new Error(`usage: node ${script} ${usage.join(' ')}`);
  }
  return values;
}

// Every tool definition, and its record items and its plan by tool name, against upstream and the records of the repository:
// no registry read (PLAN.md D3).
export async function planEveryTool() {
  const tools = await Promise.all((await readToolNames()).map(readToolDefinition));
  const records = {};
  const plans = {};
  for (const tool of tools) {
    records[tool.name] = await readRecord(tool.name);
    plans[tool.name] = await planTool(tool, { record: records[tool.name], now: Date.now() });
  }
  return { tools, records, plans };
}
