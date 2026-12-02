// Usage: node sign.mjs --repository <owner>/<name> --release <X.Y.Z> --target <commit> --branch <ref> --out <dir>
//          [--expect <index digest>] [--root <dir>] (--kms-key <key version>[=<keyId>])... (--private-key <PEM file>)...
// The sign job (PLAN.md M1, M4, D13; lib/sign.mjs): checks on its own that commit --target may release X.Y.Z, in the history of
// --branch (origin/<the run's branch>, fetched by the job's checkout) among others (lib/release.mjs checkReleaseTarget); rebuilds
// its tools.json and index from git and the previous published release's assets, verified with its signature (D7), and signs the
// statement naming them with every key given: Cloud KMS key versions, with the OAuth access token in KMS_ACCESS_TOKEN (=<keyId>:
// its public key from the keyring at --target, else from KMS), or local P-256 private keys (PEM), for local runs and tests. Signs
// nothing when the index is not --expect, the digest pushed. Writes tools.json and index.envelope.json to --out, and the index digest to
// $GITHUB_OUTPUT (index). Built-in modules only, run without npm ci: no npm package runs next to the signing identity. Reads the
// releases with GITHUB_TOKEN (contents: read) at GITHUB_API_URL, and the git repository at --root (default: the one it belongs
// to), a full clone.
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { envelopeBytes } from './lib/contract.mjs';
import { gitRepository } from './lib/git.mjs';
import { GitHub } from './lib/github.mjs';
import { ENVELOPE_ASSET, RELEASE_VERSION, TOOLS_ASSET } from './lib/release.mjs';
import { kmsSigners, localSigners, signRelease } from './lib/sign.mjs';

const USAGE =
  'usage: node sign.mjs --repository <owner>/<name> --release <X.Y.Z> --target <commit> --branch <ref> --out <dir> [--expect <index digest>] [--root <dir>] (--kms-key <key version>[=<keyId>])... (--private-key <PEM file>)...';
const { values } = parseArgs({
  options: {
    repository: { type: 'string' },
    release: { type: 'string' },
    target: { type: 'string' },
    branch: { type: 'string' },
    out: { type: 'string' },
    expect: { type: 'string' },
    root: { type: 'string', default: fileURLToPath(new URL('..', import.meta.url)) },
    'kms-key': { type: 'string', multiple: true, default: [] },
    'private-key': { type: 'string', multiple: true, default: [] },
  },
});
if (!values.repository || !RELEASE_VERSION.test(values.release ?? '') || !values.target || !values.branch || !values.out) throw new Error(USAGE);

const git = gitRepository(values.root);
const github = new GitHub(values.repository, { token: process.env.GITHUB_TOKEN, api: process.env.GITHUB_API_URL });
const signers = [
  ...(await kmsSigners(values['kms-key'], { git, target: values.target, accessToken: process.env.KMS_ACCESS_TOKEN })),
  ...localSigners(await Promise.all(values['private-key'].map((path) => readFile(path, 'utf8')))),
];
const { toolsBytes, envelope, digest, previous, keyIds } = await signRelease({ github, git, version: values.release, target: values.target, branch: values.branch, expect: values.expect, signers });

await mkdir(values.out, { recursive: true });
await writeFile(join(values.out, TOOLS_ASSET), toolsBytes);
await writeFile(join(values.out, ENVELOPE_ASSET), envelopeBytes(envelope));
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `index=${digest}\n`);
console.log(`release ${values.release}: index ${digest}, on ${previous ? `release ${previous.version}` : 'every record (first signed release)'}`);
console.log(`signed with ${envelope.signatures.map((s) => s.keyId).join(', ')}; the keyring at ${values.target} verifies ${keyIds.join(', ')}`);
