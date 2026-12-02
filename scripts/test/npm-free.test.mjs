// The scripts of the jobs that install no npm package (PLAN.md A18, M1): only the plan jobs run npm ci, since Renovate, loaded by
// lib/renovate.mjs alone, is the only dependency of scripts/.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS = fileURLToPath(new URL('..', import.meta.url));

// The import graph of a module: every module it imports, statically or not, followed through relative paths.
async function imports(path, seen = new Map()) {
  if (seen.has(path)) return seen;
  const source = await readFile(path, 'utf8');
  const specifiers = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  seen.set(path, specifiers);
  for (const s of specifiers.filter((s) => s.startsWith('.'))) await imports(join(dirname(path), s), seen);
  return seen;
}

// What a script needs from npm: lib/renovate.mjs in its graph, and any bare specifier.
async function npmOf(script) {
  const graph = await imports(join(SCRIPTS, script));
  return [
    ...[...graph.keys()].filter((p) => p.endsWith('/lib/renovate.mjs')).map((p) => p.slice(SCRIPTS.length)),
    ...[...graph].flatMap(([path, specifiers]) => specifiers.filter((s) => !s.startsWith('node:') && !s.startsWith('.')).map((s) => `${path.slice(SCRIPTS.length)}: ${s}`)),
  ];
}

// The scripts of reconcile.yml, release.yml and ci.yml jobs without npm ci.
const WITHOUT_NPM = ['build.mjs', 'check-keys.mjs', 'completeness.mjs', 'record.mjs', 'publish.mjs', 'run-failure.mjs', 'release.mjs', 'sign.mjs', 'failure-issues.mjs', 'test/action-registry.mjs'];

for (const script of WITHOUT_NPM) {
  test(`${script} loads no npm package: its jobs run without npm ci`, async () => {
    assert.deepEqual(await npmOf(script), []);
  });
}

test('the plan scripts load Renovate: the check above sees it', async () => {
  for (const script of ['plan.mjs', 'pull-request.mjs']) assert.deepEqual(await npmOf(script), ['lib/renovate.mjs'], script);
});
