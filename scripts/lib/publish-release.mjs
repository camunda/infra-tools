// The release jobs of release.yml that run with npm (PLAN.md "Release (resumable)"): prepare, attach and publish. Each runs steps
// that each check their own end state and do nothing once it is reached, so rerunning the workflow resumes a release (D8). A failed
// step stops its job and is reported for its failure issue (ADR 0012). The sign job between prepare and attach is scripts/sign.mjs,
// without npm (M1).
// Common arguments: registry, the Registry of ghcr.io, the source registry; mirrors, [{ name, registry }], or { name, error } for a
// mirror that cannot be reached (its login failed), whose step fails with error; repository, owner/name; github, the lib/github.mjs
// GitHub of the repository, with a token that lists drafts; git, the lib/git.mjs repository, a full clone. Each job returns the
// failure reports of the steps that failed ({ key, context, state, errors }, as scripts/failure-issues.mjs takes them) and the
// failure issue scopes the steps that passed resolve.
import { indexOf } from './contract.mjs';
import { duration } from './log.mjs';
import { copyToolImage } from './mirror.mjs';
import { moveTag, pushIndex, pushSignature, readSignature, verifyEntries } from './publish-index.mjs';
import { releaseFailureReport } from './release-failures.mjs';
import {
  buildReleaseTools,
  checkDraftAuthor,
  checkReleaseTarget,
  ENVELOPE_ASSET,
  keyringAt,
  newEntries,
  PAGES_MARKER,
  pagesFiles,
  previousRelease,
  releaseAssets,
  releaseBody,
  releaseInProgress,
  releaseNotesOf,
  TOOLS_ASSET,
  verifyReleaseAssets,
} from './release.mjs';

// Runs the steps of a job: step(name, release, action) runs action, whose result describes its outcome ('done' by default), and
// returns whether it passed. onStep(step, release, failures): called before each step starts, with the failure reports so far, so a
// step that never finishes (its timeout) can still be reported. log: called with each line of the run: the lines of a step in a
// collapsed group of the job log, then its outcome and duration (`mirror.ecr: 2 of 2 new tool images copied, … in 2m 21s`). failAt: the step
// that fails once its work is done, the resume test's hook (R3, release.yml fail-at): its rerun finds its end state reached.
export function stepRunner({ onStep = async () => {}, log = () => {}, failAt } = {}) {
  const failures = [];
  const resolve = [];
  const step = async (name, release, action) => {
    await onStep(name, release, [...failures]);
    const start = Date.now();
    log(`::group::${name}`);
    const outcome = (text) => {
      log('::endgroup::');
      log(`${name}: ${text} in ${duration(Date.now() - start)}`);
    };
    try {
      const text = (await action()) ?? 'done';
      if (failAt === name) throw new Error(`${name}: failure injected once its work is done (fail-at)`);
      outcome(text);
    } catch (err) {
      outcome('failed');
      failures.push(releaseFailureReport({ step: name, release, error: err.message }));
      return false;
    }
    resolve.push(`release/${name}`);
    return true;
  };
  return { step, failures, resolve, log };
}

// The steps before the publication: once a release is published, none is left to do.
const PRE_PUBLISH = (mirrors) => ['index', ...mirrors.map((m) => `mirror.${m.name}`), 'sign', 'notes', 'smoke', 'undraft'];

// The prepare job, run from branch (origin/<the run's branch>), with app (the Releases App's login):
// - drafts: the release in progress (lib/release.mjs releaseInProgress); without a draft, nothing more to do before the publication;
//   a draft must be the app's, at a target in the history of branch that may release it (lib/release.mjs checkReleaseTarget);
// - index: its tools.json built from git and the previous release (D7), its new tool images checked on registry against their
//   records, and its X.Y.Z-tools index pushed to registry;
// - mirror.<name>: its new tool images and its index copied to each mirror, same digests.
// Nothing reads the index before it is signed and published, so the order of the registries does not matter; the sign job runs
// once every registry holds it. Returns the release in progress (release: X.Y.Z, null without one; draft: whether it is a draft)
// and, for a draft, its target commit, tools.json and index digest.
export async function prepareRelease({ registry, mirrors = [], repository, github, git, branch, app, ...hooks }) {
  const { step, failures, resolve, log } = stepRunner(hooks);
  const result = (fields) => ({ release: null, draft: false, ...fields, failures, resolve });
  let releases;
  let current;
  const drafts = async () => {
    releases = await github.releases();
    current = releaseInProgress(releases, repository);
    if (!current) return 'no release yet';
    if (!current.draft) return `no draft; ${current.version} published`;
    checkDraftAuthor(current.release, app);
    checkReleaseTarget(git, releases, { version: current.version, target: current.ref, branch });
    return `draft ${current.version} at ${current.ref}, in the history of ${branch}`;
  };
  if (!(await step('drafts', undefined, drafts))) return result({});
  if (!current?.draft) {
    resolve.push(...PRE_PUBLISH(mirrors).map((s) => `release/${s}`));
    return result({ release: current?.version ?? null });
  }
  const { version, ref: target } = current;
  let built;
  let entries;
  const fields = () => ({ release: version, draft: true, target, tools: built?.tools ?? null, index: built ? indexOf(built.tools).digest : null });

  const index = async () => {
    built = await buildReleaseTools(github, git, releases, current);
    entries = newEntries(built.previous?.tools, built.tools);
    log(`${Object.values(built.tools.tools).flat().length} tool versions, ${entries.length} new since ${built.previous?.version ?? 'none (first signed release)'}`);
    await verifyEntries(registry, entries);
    log(`${entries.length} new tool images verified on ${registry.repository}`);
    const { digest, pushed } = await pushIndex(registry, built.tools, { log });
    return `${version}-tools ${pushed ? 'pushed' : 'present'} (${digest})`;
  };
  if (!(await step('index', version, index))) return result(fields());

  // Every mirror is tried, so each failing one is reported.
  for (const mirror of mirrors) {
    const copy = async () => {
      if (mirror.error) throw new Error(mirror.error);
      let copied = 0;
      for (const { tool, item } of entries) if (await copyToolImage(registry, mirror.registry, tool, item, { log })) copied++;
      const { pushed } = await pushIndex(mirror.registry, built.tools, { source: registry, log });
      return `${copied} of ${entries.length} new tool images copied, ${version}-tools ${pushed ? 'pushed' : 'present'}`;
    };
    await step(`mirror.${mirror.name}`, version, copy);
  }
  return result(fields());
}

// The attach job, once the sign job signed the draft version: signed, its output ({ tools, envelope }, the bytes of tools.json and
// of the envelope).
// - drafts: the draft version, still a draft;
// - sign: the signature artifact pushed to every mirror and registry; one registry already holds, valid for this index, stays: a
//   rerun signs again, with another issued time;
// - notes: tools.json and the envelope attached to the draft, and its notes written.
export async function attachRelease({ registry, mirrors = [], repository, github, git, version, signed, ...hooks }) {
  const { step, failures, resolve, log } = stepRunner(hooks);
  const result = () => ({ release: version, failures, resolve });
  let releases;
  let draft;
  const drafts = async () => {
    releases = await github.releases();
    draft = releaseInProgress(releases, repository);
    if (!draft?.draft || draft.version !== version) throw new Error(`no draft release ${version} to attach the signature to (in progress: ${draft ? `${draft.draft ? 'draft' : 'published'} ${draft.version}` : 'none'})`);
    return `draft ${version} at ${draft.ref}`;
  };
  if (!(await step('drafts', version, drafts))) return result();

  let tools;
  let envelope = signed.envelope;
  const signature = async () => {
    const keyring = keyringAt(git, draft.ref);
    let statement;
    ({ tools, statement } = verifyReleaseAssets(version, signed, keyring));
    const pushed = await readSignature(registry, statement.index);
    if (pushed && !pushed.equals(signed.envelope)) {
      try {
        verifyReleaseAssets(version, { tools: signed.tools, envelope: pushed }, keyring);
        envelope = pushed;
        log(`${registry.repository} holds a valid signature of ${statement.index} already: kept`);
      } catch (err) {
        log(`replacing the signature artifact on ${registry.repository}: ${err.message}`);
      }
    }
    const written = [];
    for (const { name, registry: target, error } of [...mirrors, { name: 'ghcr.io', registry }]) {
      if (error) throw new Error(error);
      if (await pushSignature(target, statement.index, envelope)) written.push(name);
    }
    return written.length ? `pushed to ${written.join(', ')}` : 'nothing to do';
  };
  if (!(await step('sign', version, signature))) return result();

  const notes = async () => {
    const before = previousRelease(releases, version);
    const previous = before && (await releaseAssets(github, git, before, draft.ref)).tools;
    const body = releaseBody(draft.release.body, releaseNotesOf({ repository, tools, previous }));
    const written = [];
    if (body !== draft.release.body) {
      await github.updateRelease(draft.release, { body });
      written.push('notes');
    }
    if (await github.attach(draft.release, TOOLS_ASSET, signed.tools)) written.push(TOOLS_ASSET);
    if (await github.attach(draft.release, ENVELOPE_ASSET, envelope)) written.push(ENVELOPE_ASSET);
    return written.length ? `${written.join(', ')} written` : 'nothing to do';
  };
  await step('notes', version, notes);
  return result();
}

// The publish job, once the smoke test passed: expected, the release in progress the prepare job found ({ version, draft }; version
// null without one).
// - drafts: the release in progress, still the expected one (or the expected draft, published by an earlier attempt);
// - undraft: its assets verified, then the draft published as the latest release, which creates its tag;
// - latest: latest moved to its index on every mirror, then on registry;
// - pages: the Renovate files of the Pages site (lib/release.mjs pagesFiles), returned as pages unless the site serves this
//   release's already. deployed(name): the content of a file of the deployed site, null when it has none.
export async function publishRelease({ registry, mirrors = [], repository, github, git, expected, deployed = async () => null, ...hooks }) {
  const { step, failures, resolve } = stepRunner(hooks);
  const version = expected.version || null;
  const result = (pages = null) => ({ release: version, pages, failures, resolve });
  let current;
  const drafts = async () => {
    current = releaseInProgress(await github.releases(), repository);
    // The expected draft, published by an earlier attempt of this job: "Re-run failed jobs" keeps the prepare job's outputs.
    const resumed = expected.draft && current && !current.draft && current.version === version;
    if (current?.version !== (version ?? undefined) || (current && current.draft !== expected.draft && !resumed)) {
      const found = (r) => (r?.version ? `${r.draft ? 'draft' : 'published'} ${r.version}` : 'none');
      throw new Error(`the release in progress changed since the prepare job: ${found(current)}, expected ${found({ ...expected, version })}`);
    }
    return current ? `${current.draft ? 'draft' : 'published'} ${version}` : 'no release yet';
  };
  if (!(await step('drafts', version ?? undefined, drafts))) return result();
  if (!current) return result();

  let assets;
  const publish = async () => {
    assets = await releaseAssets(github, git, current.release, current.ref);
    if (!current.draft) return 'nothing to do';
    await github.updateRelease(current.release, { draft: false, make_latest: 'true' });
    return `${version} published, signed by ${assets.keyIds.join(', ')}`;
  };
  if (!(await step('undraft', version, publish))) return result();

  const latest = async () => {
    const moved = [];
    for (const { name, registry: target, error } of [...mirrors, { name: 'ghcr.io', registry }]) {
      if (error) throw new Error(error);
      if (await moveTag(target, 'latest', assets.statement.index)) moved.push(name);
    }
    return moved.length ? `latest moved to ${version}-tools on ${moved.join(', ')}` : 'nothing to do';
  };
  if (!(await step('latest', version, latest))) return result();

  let pages = null;
  const site = async () => {
    const files = pagesFiles(git, current.ref, assets.tools);
    if ((await deployed(PAGES_MARKER)) === files[PAGES_MARKER]) return 'nothing to do';
    pages = files;
    return `${Object.keys(files).length - 1} Renovate files to deploy`;
  };
  await step('pages', version, site);
  return result(pages);
}
