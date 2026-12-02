// Usage: node publish.mjs --image <registry>/<repository> --repository <owner>/<name> [--pushed <dir>] [--out <dir>]
// Reconciler tool releases, once the record commit is pushed: creates the tool release of every tool image this run pushed
// (the files build.mjs --record wrote to --pushed, default <out>/pushed) that the records of the repository hold as pushed,
// tagged on its build commit (lib/tool-release.mjs), with the upstream project link of the run's plan (<out>/builds.json;
// default build/out/reconcile). Reads no registry. A tool release that exists is left as it is. Uses gh and its token (GH_TOKEN
// or GITHUB_TOKEN).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { reconcilerOptions } from './lib/reconcile-scripts.mjs';
import { ghJson, readJsonFiles, readRecord, readToolDefinition } from './lib/repository.mjs';
import { pushedToolRelease } from './lib/tool-release.mjs';

const values = reconcilerOptions('publish.mjs', { image: '<registry>/<repository>', repository: '<owner>/<name>' }, [], { pushed: '<dir>' });

const builds = JSON.parse(await readFile(join(values.out, 'builds.json'), 'utf8'));
for (const pushed of await readJsonFiles(values.pushed ?? join(values.out, 'pushed'))) {
  const { tag, version } = pushed.item;
  // Only a recorded tool image is published: one whose record commit failed is built and pushed again by the next run.
  if (!(await readRecord(pushed.tool)).some((item) => isDeepStrictEqual(item, pushed.item))) {
    console.log(`${tag}: not recorded, no tool release`);
    continue;
  }
  // null when the tool release does not exist yet.
  const existing = ghJson(`repos/${values.repository}/releases/tags/${encodeURIComponent(tag)}`);
  if (existing) {
    console.log(`${tag}: tool release exists, ${existing.html_url}`);
    continue;
  }
  const upstream = builds.find((b) => b.tag === tag)?.upstream ?? null;
  const tool = await readToolDefinition(pushed.tool);
  const release = pushedToolRelease({ tool, pushed, upstream, image: values.image, repository: values.repository });
  let created;
  try {
    created = ghJson(`repos/${values.repository}/releases`, { method: 'POST', body: release });
  } catch (err) {
    // A retried create GitHub had applied (a 502 after creating it) answers already_exists: the tool release exists.
    created = /already_exists/.test(err.stderr ?? '') && ghJson(`repos/${values.repository}/releases/tags/${encodeURIComponent(tag)}`);
    if (!created) throw err;
  }
  console.log(`${tag}: tool release of ${pushed.tool} ${version} created, ${created.html_url}`);
}
