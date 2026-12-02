// The release (PLAN.md D7, D8, D13, D16): the release in progress, its tools.json built on the previous signed release and the
// records changed since, the checks of a release's assets, its notes and its Renovate files. Built-in modules only: the sign job
// imports it without npm (M1).
import { indexEntriesOf, indexOf, keyIdOf, KEYS_DIR, mergeTools, parseRecord, parseToolsJson, RECORD_PATH, recordPath, toolsJson, verifyEnvelope } from './contract.mjs';
import { sha256 } from './oci.mjs';
import { archOf } from './tool-definition.mjs';
import { compareVersions } from './versions.mjs';

// The tag name of a release X.Y.Z (tool releases are named after their tool image).
export const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

// The assets of a release (D13): its tools.json and the envelope signing its statement, the one pushed as its signature artifact.
export const TOOLS_ASSET = 'tools.json';
export const ENVELOPE_ASSET = 'index.envelope.json';

// The release to publish: the one draft release-please created, null when every release is published. Tool releases are never
// drafts. A second draft, or a draft whose tag name is not X.Y.Z, throws instead of being skipped: GitHub resets the tag name of
// a draft updated without it to untagged-<hash>, and publishing that draft would create that tag.
// releases: GitHub releases ({ id, name, tag_name, target_commitish, draft }). repository: owner/name, for the command.
export function draftRelease(releases, repository) {
  const drafts = releases.filter((r) => r.draft);
  if (drafts.length > 1) {
    throw new Error(`${drafts.length} draft releases, 1 at most: ${drafts.map((r) => `${r.name} (id ${r.id}, tag name ${r.tag_name})`).join(', ')}`);
  }
  const [draft = null] = drafts;
  if (draft && !RELEASE_VERSION.test(draft.tag_name)) {
    throw new Error(
      `draft release ${draft.name} (id ${draft.id}) has tag name ${draft.tag_name}, not X.Y.Z: restore it with ` +
        `gh api -X PATCH repos/${repository}/releases/${draft.id} -f tag_name=<X.Y.Z> -f target_commitish=${draft.target_commitish}, then run the workflow`,
    );
  }
  return draft;
}

// The published release before version (without one: the latest), null before the first: the highest published X.Y.Z among
// the GitHub releases. A dropped release was never published, so it is never one (D8).
export function previousRelease(releases, version) {
  return (
    releases
      .filter((r) => !r.draft && !r.prerelease && RELEASE_VERSION.test(r.tag_name) && (!version || compareVersions(r.tag_name, version) < 0))
      .sort((a, b) => compareVersions(a.tag_name, b.tag_name))
      .at(-1) ?? null
  );
}

// The release in progress: the draft (lib/release.mjs draftRelease), else the latest published release, whose last steps (latest,
// Pages) a rerun may still have to take; null before the first release. ref: the commit of its files, the draft's target or the
// published release's tag.
export function releaseInProgress(releases, repository) {
  const draft = draftRelease(releases, repository);
  if (draft) return { version: draft.tag_name, release: draft, draft: true, ref: draft.target_commitish };
  const latest = previousRelease(releases);
  return latest && { version: latest.tag_name, release: latest, draft: false, ref: `refs/tags/${latest.tag_name}` };
}

// The release-please manifest, which the merged release PR sets to the version it releases.
export const RELEASE_MANIFEST = '.github/config/.release-please-manifest.json';

// Whether release version may be built and signed at commit target, checked by the prepare job and again, on its own, by the sign
// job: target is in the history of branch (the reviewed branch the release runs from, origin/<run's branch>), so a draft aimed
// at an unreviewed commit releases nothing; the release-please manifest at target names version, so target is the merge of its
// release PR; and version is above every published release, so a signed number is never reused (D8). releases: the GitHub
// releases, published ones at least. Throws naming the check that failed.
export function checkReleaseTarget(git, releases, { version, target, branch }) {
  const fail = (text) => {
    throw new Error(`release ${version} at ${target}: ${text}`);
  };
  if (!git.isAncestor(target, branch)) fail(`not in the history of ${branch}: a release is built from reviewed commits only`);
  let manifest;
  try {
    manifest = JSON.parse(git.show(target, RELEASE_MANIFEST) ?? 'null')?.['.'];
  } catch {
    // an invalid manifest names no version
  }
  if (manifest !== version) fail(`${RELEASE_MANIFEST} names ${manifest === undefined ? 'no version' : manifest}, not ${version}: not the merge of its release PR`);
  const highest = previousRelease(releases);
  if (highest && compareVersions(version, highest.tag_name) <= 0) fail(`not above ${highest.tag_name}, the highest published release: a release number is never reused`);
}

// Whether the draft of the release in progress is release-please's, created with the Releases App's token (app: its login,
// <slug>[bot]): anyone who can push may draft a release. Throws otherwise.
export function checkDraftAuthor(draft, app) {
  if (!app) throw new Error('no Releases App login to check the draft against');
  const author = draft.author?.login;
  if (author !== app) throw new Error(`draft release ${draft.tag_name} (id ${draft.id}) was created by ${author ?? 'nobody known'}, not ${app}: delete it unless release-please created it`);
}

// The action's keyring at ref ({ keyId: PEM }, action/keys), keyed by the keyId of each key, whatever its file name.
export function keyringAt(git, ref) {
  const pems = git
    .list(ref, KEYS_DIR)
    .filter((path) => path.endsWith('.pem'))
    .map((path) => git.show(ref, path));
  return Object.fromEntries(pems.map((pem) => [keyIdOf(pem), pem]));
}

// The tools.json of release version, from the bytes of its assets ({ tools, envelope }), trusted only once the envelope verifies
// with keyring and its statement names this release, the sha256 of these bytes and the index they make (D7): a forged envelope,
// another release's (a rollback) or another tools.json throws. Returns tools.json, the statement and the keyIds that signed it.
export function verifyReleaseAssets(version, assets, keyring) {
  const fail = (text) => {
    throw new Error(`release ${version}: ${text}`);
  };
  if (!assets.tools || !assets.envelope) fail(`no ${assets.tools ? ENVELOPE_ASSET : TOOLS_ASSET} asset`);
  let verified;
  try {
    verified = verifyEnvelope(JSON.parse(assets.envelope), keyring);
  } catch (err) {
    fail(`${ENVELOPE_ASSET}: ${err.message}`);
  }
  const { statement, keyIds } = verified;
  if (statement.release !== version) fail(`${ENVELOPE_ASSET} is signed for release ${statement.release}`);
  if (statement.tools !== sha256(assets.tools)) fail(`${TOOLS_ASSET} is not the one signed (${sha256(assets.tools)}, signed: ${statement.tools})`);
  const tools = parseToolsJson(assets.tools);
  if (tools.release !== version) fail(`${TOOLS_ASSET} is of release ${tools.release}`);
  const { digest } = indexOf(tools);
  if (digest !== statement.index) fail(`${TOOLS_ASSET} makes index ${digest}, signed: ${statement.index}`);
  return { tools, statement, keyIds };
}

// The verified tools.json of a published release or a draft (verifyReleaseAssets), read from its assets, with the keyring at ref:
// the commit of the release being built, whose action is the one that will verify it.
export async function releaseAssets(github, git, release, ref) {
  const [tools, envelope] = await Promise.all([github.asset(release, TOOLS_ASSET), github.asset(release, ENVELOPE_ASSET)]);
  return verifyReleaseAssets(release.tag_name, { tools, envelope }, keyringAt(git, ref));
}

// The tools.json of release version at commit target (D7): the previous release's tools.json (previous: { version, tools }, its
// tag the start of the diff; null for the first signed release, built from every record) + the version items changed since in
// the records − the versions the tool definitions at target remove (D5).
export function releaseTools(git, { version, target, previous }) {
  git.commit(target);
  const from = previous && git.commit(`refs/tags/${previous.version}`);
  const paths = from ? git.changed(from, target, 'published') : git.list(target, 'published');
  const changed = {};
  for (const path of paths.filter((p) => RECORD_PATH.test(p))) {
    const json = git.show(target, path);
    // A deleted record removes nothing: records are never trimmed (D4), and only removed removes a version.
    if (json === null) continue;
    const tool = path.slice('published/'.length, -'.json'.length);
    // Items, not files: an item recorded before the previous release and left out of it (removed then) stays out once taken off
    // removed, until a new revision of its version is recorded (ADR 0020).
    const old = JSON.parse((from && git.show(from, path)) ?? '[]');
    const before = new Map((Array.isArray(old) ? old : []).map((item) => [item?.version, JSON.stringify(item)]));
    changed[tool] = parseRecord(tool, json).filter((item) => before.get(item.version) !== JSON.stringify(item));
  }
  return toolsJson(version, mergeTools({ previous: previous?.tools.tools ?? {}, changed, removed: removedAt(git, target) }));
}

// The tools.json of the release in progress (releaseTools), on the previous published release's assets (none: the first signed
// release), verified with the keyring at ref, the target: a key removed since the previous release no longer vouches for it.
// releases: the GitHub releases. Returns it with the previous release ({ version, tools }, or null).
export async function buildReleaseTools(github, git, releases, { version, ref }) {
  const before = previousRelease(releases, version);
  // Its tag starts the diff: a clone without it fails here, before any download.
  if (before) git.commit(`refs/tags/${before.tag_name}`);
  const previous = before && { version: before.tag_name, tools: (await releaseAssets(github, git, before, ref)).tools };
  return { tools: releaseTools(git, { version, target: ref, previous }), previous };
}

// The versions each tool definition at ref removes (tool.json removed.versions), by tool.
function removedAt(git, ref) {
  const removed = {};
  for (const dir of git.list(ref, 'tools')) {
    const json = git.show(ref, `${dir}/tool.json`);
    if (json === null) continue;
    const versions = JSON.parse(json).removed?.versions ?? [];
    if (!Array.isArray(versions) || versions.some((v) => typeof v !== 'string')) throw new Error(`${dir}/tool.json: removed.versions is not a list of versions`);
    removed[dir.slice('tools/'.length)] = versions;
  }
  return removed;
}

// The version items of tools.json that previous (tools.json, or null) lacks, by tag: the tool images a release verifies and copies
// to the mirrors ({ tool, item }). The others were by an earlier release.
export function newEntries(previous, tools) {
  const released = new Set(Object.values(previous?.tools ?? {}).flatMap((items) => items.map((i) => i.tag)));
  return Object.entries(tools.tools).flatMap(([tool, items]) => items.filter((i) => !released.has(i.tag)).map((item) => ({ tool, item })));
}

// One tool version.
const versionKey = (e) => `${e.tool}|${e.version}`;

// Tool versions added, replaced (new revision, even with the same layers: a rebuild can be reproducible) and removed between two
// indexes, once per version.
function diffIndex(before, after) {
  const byVersion = (entries) => {
    const versions = new Map();
    for (const e of entries) {
      const key = versionKey(e);
      const item = versions.get(key) ?? { tool: e.tool, version: e.version, line: e.line, revision: e.revision, tag: e.tag, platforms: [], digests: {} };
      item.platforms.push(e.platform);
      item.digests[e.platform] = e.digest;
      versions.set(key, item);
    }
    return versions;
  };
  const [oldVersions, newVersions] = [byVersion(before), byVersion(after)];
  const changes = { added: [], replaced: [], removed: [] };
  for (const [key, item] of newVersions) {
    const old = oldVersions.get(key);
    if (!old) changes.added.push(item);
    else if (old.revision !== item.revision || JSON.stringify(old.digests) !== JSON.stringify(item.digests)) changes.replaced.push({ ...item, previousRevision: old.revision });
  }
  for (const [key, item] of oldVersions) if (!newVersions.has(key)) changes.removed.push(item);
  return changes;
}

// Release notes of release `version` (none: the next release, previewed on PRs): the Added / Replaced / Removed tables against
// the previous release. before, after: index entries (contract.mjs indexEntriesOf).
export function releaseNotes({ version, previousVersion, repository, before, after }) {
  const changes = diffIndex(before, after);
  const link = (i) => `[${i.tag}](https://github.com/${repository}/releases/tag/${i.tag})`;
  const arches = (i) => i.platforms.map(archOf).sort().join(', ');
  const out = [`Index: ${version ? `\`${version}-tools\`` : 'next release'}${previousVersion ? `, previous: \`${previousVersion}-tools\`` : ''}`, ''];
  const table = (title, header, rows) => {
    if (!rows.length) return;
    out.push(`### ${title}`, '', `| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`), '');
  };
  table('➕ Added', ['Tool', 'Version', 'Line', 'Platforms', 'Tool release'], changes.added.map((i) => [i.tool, i.version, i.line, arches(i), link(i)]));
  table('🔁 Replaced', ['Tool', 'Version', 'Line', 'Revision', 'Tool release'], changes.replaced.map((i) => [i.tool, i.version, i.line, `r${i.previousRevision} → r${i.revision}`, link(i)]));
  table('➖ Removed', ['Tool', 'Version', 'Line', 'Tool release'], changes.removed.map((i) => [i.tool, i.version, i.line, link(i)]));
  if (out.length === 2) out.push('No tool changes.', '');
  return out.join('\n');
}

// The notes of a release from its tools.json and the previous release's (null for the first).
export const releaseNotesOf = ({ repository, tools, previous }) =>
  releaseNotes({ version: tools.release, previousVersion: previous?.release, repository, before: previous ? indexEntriesOf(previous) : [], after: indexEntriesOf(tools) });

// Marks the tool tables in the notes of a release, so a rerun replaces them.
const TOOLS_MARKER = '<!-- infra-tools: tools -->';

// The body of a release: its release-please changelog (body; null when empty), then the release notes (releaseNotes).
export function releaseBody(body, notes) {
  const changelog = (body ?? '').split(TOOLS_MARKER)[0].trimEnd();
  return `${changelog ? `${changelog}\n\n` : ''}${TOOLS_MARKER}\n## Tools\n\n${notes}`;
}

// The file of the Pages site naming the release it was built from, which tells a rerun whether to deploy it again.
export const PAGES_MARKER = 'release.json';

// The files of the Pages site (D16), by name: <tool>.json for each tool of tools.json, its versions with the time its record says
// each was published, as Renovate's custom datasources read them; and PAGES_MARKER. git, ref: the record files at the release's
// commit.
export function pagesFiles(git, ref, tools) {
  const files = {};
  for (const [tool, items] of Object.entries(tools.tools)) {
    const json = git.show(ref, recordPath(tool));
    const publishedAt = new Map((json === null ? [] : parseRecord(tool, json)).map((i) => [i.version, i.publishedAt]));
    const releases = items.map(({ version }) => ({ version, ...(publishedAt.get(version) && { releaseTimestamp: publishedAt.get(version) }) }));
    files[`${tool}.json`] = `${JSON.stringify({ releases }, null, 2)}\n`;
  }
  files[PAGES_MARKER] = `${JSON.stringify({ release: tools.release })}\n`;
  return files;
}
