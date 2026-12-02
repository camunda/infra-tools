// Files of this repository read by the scripts, and the GitHub API.
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRecord, recordJson, recordPath } from './contract.mjs';
import { parseToolDefinition } from './tool-definition.mjs';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

// Waits before each retry of a transient GitHub API error (ADR 0012): a step fails only when its error persists.
const GH_RETRY_DELAYS = [2000, 4000, 8000];
// gh api errors worth retrying, from its stderr: a rate limit (secondary ones answer 403), a server or gateway error, a network
// error.
const GH_TRANSIENT = /\(HTTP (429|5\d\d)\)|rate limit|connection reset|connection refused|timeout|deadline exceeded|\bEOF\b/i;

// Blocks for ms: gh api runs synchronously.
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Runs a gh api call, retrying it after each of delays while it fails with a transient error; any other error, or the last
// one, throws. A retried write GitHub had applied (a 502 after the change) can be applied twice: failure issues tolerate a
// duplicate comment or issue, and the other writes check what exists first.
export function retryTransient(call, { delays = GH_RETRY_DELAYS, sleep = sleepSync } = {}) {
  for (let retry = 0; ; retry++) {
    try {
      return call();
    } catch (err) {
      if (retry >= delays.length || !GH_TRANSIENT.test(err.stderr ?? '')) throw err;
      console.log(`gh api: ${String(err.stderr).trim().split('\n').at(-1)}, retried in ${delays[retry] / 1000} s`);
      sleep(delays[retry]);
    }
  }
}

// gh api with its arguments and input (the request body, '' for none), with gh's token (GH_TOKEN or GITHUB_TOKEN), transient
// errors retried. Returns the response body; an error status throws, with gh's message (e.g. "(HTTP 404)") in its stderr.
export const ghApi = (input, ...args) => retryTransient(() => execFileSync('gh', ['api', ...args], { input, encoding: 'utf8' }));

// gh api on a path (e.g. repos/<owner>/<name>/releases), returning the parsed response (null when empty). method: GET by
// default; body: the request body, sent as JSON; accept: the Accept header (e.g. application/vnd.github.raw+json for the
// content of a file). A GET of a missing resource (404) returns null; any other error throws, as ghApi.
export function ghJson(path, { method = 'GET', body, accept } = {}) {
  const args = ['--method', method, ...(accept ? ['-H', `Accept: ${accept}`] : []), path, ...(body ? ['--input', '-'] : [])];
  try {
    return JSON.parse(ghApi(body ? JSON.stringify(body) : '', ...args) || 'null');
  } catch (err) {
    if (method === 'GET' && /\(HTTP 404\)/.test(err.stderr)) return null;
    throw err;
  }
}

export async function readToolDefinition(name) {
  return parseToolDefinition(name, JSON.parse(await readFile(join(ROOT, 'tools', name, 'tool.json'), 'utf8')));
}

// Every tool of tools/, by folder name.
export async function readToolNames() {
  return (await readdir(join(ROOT, 'tools'), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

// The record items of a tool (published/<tool>.json under root, the repository by default), [] before its first publication.
// Throws when the record breaks the contract.
export async function readRecord(name, root = ROOT) {
  const json = await readOptional(join(root, recordPath(name)));
  return json === undefined ? [] : parseRecord(name, json);
}

// Writes the record items of a tool to published/<tool>.json under root (the repository by default).
export async function writeRecord(name, items, root = ROOT) {
  await mkdir(join(root, 'published'), { recursive: true });
  await writeFile(join(root, recordPath(name)), recordJson(items));
}

// The JSON files of a folder, by file name, such as the failures of a run: [] when the folder is missing (nothing failed).
export async function readJsonFiles(dir) {
  if (!dir) return [];
  let files;
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(dir, f), 'utf8'))));
}

async function readOptional(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  }
}
