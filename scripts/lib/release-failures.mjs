// Failures of a release run (ADR 0012, PLAN.md "Release (resumable)"): the report of a release step that failed, as
// scripts/failure-issues.mjs takes it ({ key, context, state, errors }).

// The observed state of a release whose publication stopped before its index was signed.
const STAYS_A_DRAFT = (v) =>
  `Release ${v} stays a draft, without its tag, and release-please opens no release PR until it is published; consumers keep the previous release. Rerun the workflow once fixed: each step resumes from its end state.`;
// Once signed: its number is never reused (D8).
const NEVER_REUSED = '(`Release-As: <next X.Y.Z>` in a commit footer of the next release PR)';
const SIGNED_DRAFT = (v) => `${STAYS_A_DRAFT(v)} It is signed: if it is dropped, its number is never reused ${NEVER_REUSED}.`;
const SIGNING_DRAFT = (v) => `${STAYS_A_DRAFT(v)} If the sign job signed it already, its number is never reused, even if it is dropped ${NEVER_REUSED}.`;
// Once published.
const PUBLISHED = (v) => `Release ${v} is published and signed. Rerun the workflow once fixed: it resumes from the step that failed; release-please opens no release PR until then.`;

// The context and observed state of each release step's run failure, for release <v>; its runbook is
// docs/runbooks/release/<step>.md.
const RELEASE_STEPS = {
  setup: {
    context: () =>
      'A step of a release job outside the release steps failed: the secrets from Vault, the infra-releases App token, release-please (the draft or the release PR), the Node.js setup, a mirror login or an artifact transfer.',
    state: () => 'Whatever the release steps did is kept; a draft stays a draft, and the release PR is not updated, until a run passes.',
  },
  drafts: {
    context: () => 'The release could not list the releases, or found a second draft release, or a draft whose tag name is not `X.Y.Z`: it publishes one draft at a time, and publishing a draft creates the tag it is named after.',
    state: () => 'No draft is published, and release-please opens no release PR, until one draft `X.Y.Z` is left.',
  },
  index: {
    context: (v) =>
      `The release could not build, verify or push the \`${v}-tools\` index of release ${v}: its \`tools.json\` is the previous published release's, verified with its signature, plus the records changed since its tag, minus the removed versions (PLAN.md D7); each tool image new to it must be on \`ghcr.io/camunda/infra-tools\` as its record says (platform manifest digests, layers present).`,
    state: STAYS_A_DRAFT,
  },
  mirror: {
    context: (v) => `The release could not copy the tool images new to release ${v}, or its \`${v}-tools\` index, to a mirror: a release is published only once every mirror holds them, with the same digests.`,
    state: STAYS_A_DRAFT,
  },
  sign: {
    context: (v) =>
      `The release could not sign the \`${v}-tools\` index of release ${v}, or push its signature artifact to \`ghcr.io\` and every mirror: the sign job's login to the signing pool, Cloud KMS, or its own rebuild of the index from git and the previous release, which must give the digest pushed.`,
    state: SIGNING_DRAFT,
  },
  notes: {
    context: (v) => `The release could not attach \`tools.json\` and \`index.envelope.json\` to release ${v}, or add the tool tables to its notes.`,
    state: SIGNED_DRAFT,
  },
  smoke: {
    context: (v) => `The action at the commit of release ${v} could not install jq and node from its \`${v}-tools\` index, signature verified.`,
    state: SIGNED_DRAFT,
  },
  undraft: {
    context: (v) => `The release could not publish the draft release ${v}, which creates its tag \`${v}\`. Its index, signature, notes and assets are in place.`,
    state: SIGNED_DRAFT,
  },
  latest: {
    context: (v) => `The release could not move \`latest\` to the \`${v}-tools\` index on a mirror or on \`ghcr.io\`: consumers reading \`latest\` still get the previous release.`,
    state: PUBLISHED,
  },
  pages: {
    context: (v) => `The release could not build or deploy the Renovate files of release ${v} to GitHub Pages: consumers' Renovate still reads the previous release's versions.`,
    state: PUBLISHED,
  },
};

// The release steps, in their order; mirror stands for mirror.<name>.
export const STEPS = Object.keys(RELEASE_STEPS).filter((s) => s !== 'setup');

// Lines of an error kept in a run failure report: its cause is at the end.
const ERROR_LINES = 50;

// The report of a release step that failed (STEPS, mirror.<name> for a mirror, or setup for a step of a job outside them) for
// release (none for drafts and setup), with its error. Without an error, the step did not finish: its timeout.
export function releaseFailureReport({ step, release, error }) {
  const known = RELEASE_STEPS[step.split('.')[0]];
  if (!known) throw new Error(`unknown release step ${step}: one of setup, ${STEPS.join(', ')}`);
  const { context, state } = known;
  const excerpt = error?.trim() ? error.trimEnd().split('\n').slice(-ERROR_LINES).join('\n') : `No log: the ${step} step did not finish (its timeout); see the run's job log.`;
  return { key: { flow: 'release', step, ...(release && { release }) }, context: context(release), state: state(release), errors: { [step]: excerpt } };
}
