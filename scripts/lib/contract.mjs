// The contract shared by the reconciler, the release, the sign job and the action (PLAN.md D2, D7, D13, D14): the record of
// published versions, tools.json, the signed statement and its envelope, and the signer. Built-in modules only: the sign job
// runs without npm (M1).
import { createHash, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { ociIndex } from './oci-index.mjs';
import { manifestBytes, sha256 } from './oci.mjs';
import { PLATFORMS } from './tool-definition.mjs';
import { compareVersions, folderVersion, tagFor } from './versions.mjs';

export const STATEMENT_TYPE = 'infra-tools-index/v1';
export const TOOLS_TYPE = 'infra-tools-tools/v1';
// The signature artifact pushed next to each index, tagged signatureTag(index digest).
export const ENVELOPE_ARTIFACT_TYPE = 'application/vnd.camunda.infra-tools.signature.v1+json';
export const ENVELOPE_MEDIA_TYPE = 'application/vnd.camunda.infra-tools.envelope.v1+json';
// The action's keyring (one PEM public key per file, named by keyId) and its lowest accepted release.
export const KEYS_DIR = 'action/keys';
export const MIN_RELEASE_FILE = 'action/min-release';
// Record files: published/<tool>.json, the only paths the record commit may change (M2).
export const RECORD_PATH = /^published\/[a-z0-9][a-z0-9-]*\.json$/;
export const recordPath = (tool) => `published/${tool}.json`;
// Versions come from upstream: they name tags and folders, so only these characters pass.
export const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const RELEASE = /^\d+\.\d+\.\d+$/;

export const signatureTag = (indexDigest) => `${indexDigest.replace(':', '-')}.sig`;

// A version item, the same in a record (plus publishedAt) and in tools.json:
// { version, line, folderVersion, revision, tag, cacheFolder, addToPath,
//   platforms: { 'linux/amd64': { archFolder, manifest, digest, size, mediaType, upstream } } }
// manifest: the platform manifest of the tool image; digest, size, mediaType: its single layer; upstream: the sha256 of the
// upstream artifact it was built from, null when upstream publishes nothing to check it against.
export function versionItemErrors(tool, item, { record = false } = {}) {
  const errors = [];
  const at = `${tool} ${item?.version}`;
  if (typeof item?.version !== 'string' || !VERSION.test(item.version) || item.version.includes('..')) return [`${tool}: invalid version ${JSON.stringify(item?.version)}`];
  if (typeof item.line !== 'string' || !item.line) errors.push(`${at}: invalid line`);
  if (item.folderVersion !== folderVersion(item.version)) errors.push(`${at}: folderVersion must be ${folderVersion(item.version)}`);
  if (!Number.isInteger(item.revision) || item.revision < 1) errors.push(`${at}: invalid revision`);
  else if (item.tag !== tagFor(tool, item.version, item.revision)) errors.push(`${at}: tag must be ${tagFor(tool, item.version, item.revision)}`);
  if (typeof item.cacheFolder !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(item.cacheFolder)) errors.push(`${at}: invalid cacheFolder`);
  if (item.addToPath !== null && (typeof item.addToPath !== 'string' || item.addToPath.split('/').some((p) => !p || p === '..'))) errors.push(`${at}: invalid addToPath`);
  const platforms = Object.keys(item.platforms ?? {});
  if (!platforms.length || platforms.some((p) => !PLATFORMS.includes(p))) errors.push(`${at}: platforms must be some of ${PLATFORMS.join(', ')}`);
  for (const p of platforms) {
    const layer = item.platforms[p];
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(layer?.archFolder ?? '')) errors.push(`${at} ${p}: invalid archFolder`);
    if (!DIGEST.test(layer?.manifest ?? '') || !DIGEST.test(layer?.digest ?? '')) errors.push(`${at} ${p}: invalid digest`);
    if (!Number.isInteger(layer?.size) || layer.size < 1) errors.push(`${at} ${p}: invalid size`);
    if (typeof layer?.mediaType !== 'string') errors.push(`${at} ${p}: invalid mediaType`);
    if (layer?.upstream !== null && !DIGEST.test(layer?.upstream ?? '')) errors.push(`${at} ${p}: invalid upstream`);
  }
  if (record && Number.isNaN(Date.parse(item.publishedAt))) errors.push(`${at}: invalid publishedAt`);
  return errors;
}

// The record of a tool (published/<tool>.json): its version items, one per version, sorted. Throws on any invalid item.
export function parseRecord(tool, json) {
  const items = JSON.parse(json);
  if (!Array.isArray(items)) throw new Error(`${recordPath(tool)}: not an array`);
  const errors = items.flatMap((item) => versionItemErrors(tool, item, { record: true }));
  const versions = items.map((i) => i.version);
  if (new Set(versions).size !== versions.length) errors.push(`${recordPath(tool)}: duplicate versions`);
  if (versions.join() !== [...versions].sort(compareVersions).join()) errors.push(`${recordPath(tool)}: versions not sorted`);
  if (errors.length) throw new Error(errors.join('\n'));
  return items;
}

export const recordJson = (items) => `${JSON.stringify([...items].sort((a, b) => compareVersions(a.version, b.version)), null, 2)}\n`;

// tools.json of a release: every version item of the index, by tool. Its hash is in the statement, so the next release can
// trust it as its starting point (D7).
export function toolsJson(release, tools) {
  const sorted = Object.keys(tools)
    .sort()
    .filter((t) => tools[t].length)
    .map((t) => [t, [...tools[t]].map(({ publishedAt, ...item }) => item).sort((a, b) => compareVersions(a.version, b.version))]);
  return { type: TOOLS_TYPE, release, tools: Object.fromEntries(sorted) };
}

export const toolsJsonBytes = (tools) => Buffer.from(`${JSON.stringify(tools, null, 2)}\n`);

export function parseToolsJson(bytes) {
  const tools = JSON.parse(bytes);
  const errors = [];
  if (tools?.type !== TOOLS_TYPE) errors.push(`tools.json: type must be ${TOOLS_TYPE}`);
  if (!RELEASE.test(tools?.release ?? '')) errors.push('tools.json: invalid release');
  for (const [tool, items] of Object.entries(tools?.tools ?? {})) errors.push(...items.flatMap((item) => versionItemErrors(tool, item)));
  if (errors.length) throw new Error(errors.join('\n'));
  return tools;
}

// Next release's tools: the previous release's tools + the version items of the records changed since (a higher revision
// replaces a version; the same revision must be identical: published tool images never change) − removed versions by tool.
export function mergeTools({ previous, changed, removed = {} }) {
  const tools = Object.fromEntries(Object.entries(previous).map(([t, items]) => [t, new Map(items.map((i) => [i.version, i]))]));
  const errors = [];
  for (const [tool, items] of Object.entries(changed)) {
    const versions = (tools[tool] ??= new Map());
    for (const { publishedAt, ...item } of items) {
      const old = versions.get(item.version);
      if (old && item.revision < old.revision) errors.push(`${tool} ${item.version}: r${item.revision} is below the released r${old.revision}`);
      else if (old && item.revision === old.revision && JSON.stringify(old) !== JSON.stringify(item)) errors.push(`${tool} ${item.version}: r${item.revision} changed without a higher revision`);
      else versions.set(item.version, item);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  for (const [tool, versions] of Object.entries(removed)) for (const v of versions) tools[tool]?.delete(v);
  return Object.fromEntries(Object.entries(tools).map(([t, versions]) => [t, [...versions.values()]]));
}

// The index entries of tools.json (oci-index.mjs), one per tool version and platform.
export function indexEntriesOf(tools) {
  return Object.entries(tools.tools)
    .flatMap(([tool, items]) =>
      items.flatMap(({ platforms, ...item }) =>
        Object.entries(platforms).map(([platform, layer]) => ({
          platform,
          tool,
          version: item.version,
          line: item.line,
          folderVersion: item.folderVersion,
          revision: item.revision,
          tag: item.tag,
          cacheFolder: item.cacheFolder,
          archFolder: layer.archFolder,
          addToPath: item.addToPath,
          digest: layer.digest,
          size: layer.size,
          mediaType: layer.mediaType,
        })),
      ),
    )
    .sort((a, b) => a.tool.localeCompare(b.tool) || compareVersions(a.version, b.version) || a.platform.localeCompare(b.platform));
}

// The index of tools.json and its digest: a pure function of tools.json, so the sign job rebuilds it on its own.
export function indexOf(tools) {
  const { index, manifests } = ociIndex(indexEntriesOf(tools));
  return { index, manifests, digest: sha256(manifestBytes(index)) };
}

// The statement the release signs, as the exact bytes signed (key order fixed).
export function statementBytes({ index, tools, release, issued }) {
  if (!DIGEST.test(index) || !DIGEST.test(tools) || !RELEASE.test(release) || Number.isNaN(Date.parse(issued))) throw new Error('invalid statement');
  return Buffer.from(JSON.stringify({ type: STATEMENT_TYPE, index, tools, release, issued }));
}

export function parseStatement(bytes) {
  const s = JSON.parse(bytes);
  if (s?.type !== STATEMENT_TYPE) throw new Error(`statement: type must be ${STATEMENT_TYPE}`);
  if (!statementBytes(s).equals(Buffer.from(bytes))) throw new Error('statement: not in canonical form');
  return s;
}

// keyId: the sha256 of the DER public key, which names its file in the keyring.
export const keyIdOf = (publicKeyPem) => createHash('sha256').update(createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' })).digest('hex');

// The envelope: the statement bytes and one ECDSA P-256 SHA-256 signature (DER) per active key, all base64.
export function envelope(statement, signatures) {
  return { statement: Buffer.from(statement).toString('base64'), signatures: signatures.map(({ keyId, signature }) => ({ keyId, signature: Buffer.from(signature).toString('base64') })) };
}

export const envelopeBytes = (env) => Buffer.from(`${JSON.stringify(env)}\n`);

// Verifies an envelope against a keyring ({ keyId: PEM }): returns its statement and the keyIds that signed it. Throws when no
// signature verifies with a key of the keyring.
export function verifyEnvelope(env, keyring) {
  const statement = Buffer.from(env.statement, 'base64');
  const keyIds = (env.signatures ?? [])
    .filter(({ keyId, signature }) => keyring[keyId] && cryptoVerify('sha256', statement, { key: keyring[keyId], dsaEncoding: 'der' }, Buffer.from(signature, 'base64')))
    .map((s) => s.keyId);
  if (!keyIds.length) throw new Error('envelope: no valid signature from a known key');
  return { statement: parseStatement(statement), keyIds };
}

// Signers: { keyId, sign(bytes) → DER signature }. localSigner for tests and local runs; kmsSigner for the release, given the
// key version's resource name, its public key (PEM) and an OAuth access token of the signing identity.
export function localSigner(privateKey, publicKeyPem) {
  return { keyId: keyIdOf(publicKeyPem), sign: async (bytes) => cryptoSign('sha256', bytes, { key: privateKey, dsaEncoding: 'der' }) };
}

export function kmsSigner({ keyVersion, publicKeyPem, accessToken, fetch: fetchFn = fetch }) {
  return {
    keyId: keyIdOf(publicKeyPem),
    sign: async (bytes) => {
      const digest = createHash('sha256').update(bytes).digest('base64');
      const res = await fetchFn(`https://cloudkms.googleapis.com/v1/${keyVersion}:asymmetricSign`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ digest: { sha256: digest } }),
      });
      if (!res.ok) throw new Error(`KMS asymmetricSign: HTTP ${res.status} ${await res.text()}`);
      return Buffer.from((await res.json()).signature, 'base64');
    },
  };
}

// Signs a statement with every signer: the envelope pushed as signatureTag(index) and attached to the release.
export async function signStatement(statement, signers) {
  return envelope(statement, await Promise.all(signers.map(async (s) => ({ keyId: s.keyId, signature: await s.sign(statement) }))));
}
