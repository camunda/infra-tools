// The sign job (PLAN.md M1, M4, D13): the index of a release rebuilt on its own from git and the previous release, and its
// statement signed. Built-in modules only: the sign job runs without npm.
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { indexOf, keyIdOf, kmsSigner, localSigner, signStatement, statementBytes, toolsJsonBytes, verifyEnvelope } from './contract.mjs';
import { sha256 } from './oci.mjs';
import { buildReleaseTools, checkReleaseTarget, keyringAt } from './release.mjs';

// The algorithm of the signing keys: the action verifies with openssl dgst -sha256 (D14).
const KMS_ALGORITHM = 'EC_SIGN_P256_SHA256';

// Signers of Cloud KMS key versions ({ signer, publicKeyPem }). keys: key version resource names
// (projects/…/locations/…/keyRings/…/cryptoKeys/…/cryptoKeyVersions/N), each optionally followed by =<keyId>: its public key is then
// read from the keyring at target (action/keys/<keyId>.pem), else from KMS (getPublicKey, which needs
// cloudkms.cryptoKeyVersions.viewPublicKey). accessToken: an OAuth access token of the signing identity.
export async function kmsSigners(keys, { git, target, accessToken, fetch: fetchFn = fetch }) {
  if (keys.length && !accessToken) throw new Error('no access token of the signing identity for Cloud KMS');
  const keyring = keyringAt(git, target);
  const signers = [];
  for (const key of keys) {
    const [keyVersion, keyId] = key.split('=');
    if (!/^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+\/cryptoKeyVersions\/\d+$/.test(keyVersion)) throw new Error(`${key}: not a Cloud KMS key version`);
    let publicKeyPem;
    if (keyId) {
      publicKeyPem = keyring[keyId];
      if (!publicKeyPem) throw new Error(`${key}: no key ${keyId} in the keyring at ${target}`);
    } else {
      const res = await fetchFn(`https://cloudkms.googleapis.com/v1/${keyVersion}/publicKey`, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw new Error(`KMS getPublicKey ${keyVersion}: HTTP ${res.status} ${await res.text()}`);
      const { pem, algorithm } = await res.json();
      if (algorithm !== KMS_ALGORITHM) throw new Error(`${keyVersion}: ${algorithm}, expected ${KMS_ALGORITHM}`);
      publicKeyPem = pem;
    }
    signers.push({ signer: kmsSigner({ keyVersion, publicKeyPem, accessToken, fetch: fetchFn }), publicKeyPem });
  }
  return signers;
}

// Signers of local P-256 private keys (PEM), for local runs and tests.
export function localSigners(privateKeyPems) {
  return privateKeyPems.map((pem) => {
    const privateKey = createPrivateKey(pem);
    const publicKeyPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
    return { signer: localSigner(privateKey, publicKeyPem), publicKeyPem };
  });
}

// Signs release version at commit target: checks on its own that target may release it from branch (origin/<the run's branch>,
// lib/release.mjs checkReleaseTarget), whatever the prepare job found; rebuilds its tools.json and index (lib/release.mjs
// buildReleaseTools, D7), then, only when the index is expect (the digest pushed, when given), signs the statement naming them
// with every signer ([{ signer, publicKeyPem }]). Each signature must verify with its own public key (a key version paired with
// another key's signs uselessly), and one at least with the keyring at target, the action's that the release ships. Returns
// tools.json's bytes, the envelope, the index digest, the previous release (null for the first) and the keyIds of the keyring
// that verify it.
export async function signRelease({ github, git, version, target, branch, expect, signers, issued = new Date() }) {
  if (!signers.length) throw new Error('no signing key');
  if (!branch) throw new Error('no branch to check the target against');
  const commit = git.commit(target);
  const releases = await github.releases();
  checkReleaseTarget(git, releases, { version, target: commit, branch });
  const { tools, previous } = await buildReleaseTools(github, git, releases, { version, ref: commit });
  const toolsBytes = toolsJsonBytes(tools);
  const { digest } = indexOf(tools);
  if (expect && expect !== digest) throw new Error(`the index of release ${version} is ${digest}, not ${expect}, the one pushed: nothing signed`);
  const statement = statementBytes({ index: digest, tools: sha256(toolsBytes), release: version, issued: issued.toISOString() });
  const envelope = await signStatement(statement, signers.map((s) => s.signer));
  for (const { signer, publicKeyPem } of signers) {
    if (keyIdOf(publicKeyPem) !== signer.keyId) throw new Error(`signer ${signer.keyId}: its public key is ${keyIdOf(publicKeyPem)}`);
    try {
      verifyEnvelope({ ...envelope, signatures: envelope.signatures.filter((s) => s.keyId === signer.keyId) }, { [signer.keyId]: publicKeyPem });
    } catch {
      throw new Error(`the signature of key ${signer.keyId} does not verify with its public key: check the key version it is paired with`);
    }
  }
  let keyIds;
  try {
    ({ keyIds } = verifyEnvelope(envelope, keyringAt(git, commit)));
  } catch {
    throw new Error(`no signature verifies with the action's keyring at ${commit} (action/keys): signed with ${signers.map((s) => s.signer.keyId).join(', ')}`);
  }
  return { tools, toolsBytes, envelope, digest, previous, keyIds };
}
