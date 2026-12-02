// Reconciler run: what a run records once its builds are pushed, and the warnings around it.
import { versionItemErrors } from './contract.mjs';
import { mergeRecord } from './record.mjs';

// A platform upstream has not published a version for after this long is reported.
const LATE_AFTER = 7 * 24 * 60 * 60 * 1000;

// Versions published or planned without some platform upstream lacks for 7 days or more after their release, or with no release
// date: tracked by the completeness check, they need no failure issue, but someone should know. plans: planTool's result per tool.
export function latePlatforms(plans, now) {
  return Object.values(plans).flatMap((plan) =>
    plan.versions
      .filter((v) => v.missing && (v.released === null || now - Date.parse(v.released) >= LATE_AFTER))
      .map((v) => `${plan.tool} ${v.version}: not on ${v.missing.join(', ')} upstream, ${v.released === null ? 'no release date' : `released ${v.released.slice(0, 10)}`}`),
  );
}

// The records of a run once its builds are pushed. records: the record items of every tool, by name. pushed: what this run's
// build jobs pushed (scripts/build.mjs --record: { tool, item, index, commit }), recorded only from this run: a tool image an
// earlier run pushed without recording it is built and pushed again (PLAN.md D3). Returns the record items of every tool whose
// record changed, by name, and the pushed tool images it recorded. Throws on a pushed item of an unknown tool or one that
// breaks the contract: nothing is recorded.
export function recordRun({ records, pushed }) {
  const errors = pushed.flatMap(({ tool, item }) => (tool in records ? versionItemErrors(tool, item, { record: true }) : [`${item?.tag}: unknown tool ${tool}`]));
  if (errors.length) throw new Error(errors.join('\n'));
  const changed = {};
  const recorded = [];
  for (const [tool, results] of Map.groupBy(pushed, (p) => p.tool)) {
    const merged = mergeRecord(records[tool], results.map((r) => r.item));
    if (!merged.recorded.length) continue;
    changed[tool] = merged.items;
    recorded.push(...merged.recorded.map((item) => results.find((r) => r.item === item)));
  }
  return { records: changed, recorded };
}
