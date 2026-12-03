// Tool definitions (tools/<tool>/tool.json): source (Renovate lookup, passed as-is), publish (version lines), verify (the checks
// install.sh runs on what it downloads, or none with the reason) and install (tool cache layout), plus setup for tool-cache tools
// (their setup-* action, for the usage snippet of their tool releases), test (the apt packages its test needs) and removed
// (versions never built and left out of the next release, with the reason). Blocks with only defaults can be left out; verify
// never has defaults.
import { compareVersions, inLine } from './versions.mjs';

const OPTIONS = {
  source: ['datasource', 'packageName', 'versioning', 'extractVersion'],
  publish: ['minAge', 'lines'],
  verify: ['sha256', 'gpg', 'attestation', 'none'],
  install: ['cacheFolder', 'archFolders', 'addToPath'],
  setup: ['action', 'versionInput', 'with'],
  test: ['packages'],
  removed: ['versions', 'reason'],
};

const DEFAULTS = {
  publish: { minAge: '1 day' },
  install: { archFolders: { amd64: 'x64', arm64: 'arm64' }, addToPath: null },
  test: { packages: [] },
  removed: { versions: [], reason: null },
};

// Parses and validates a tool definition; throws with the file and option at fault. validate: false only fills the defaults,
// for a definition that passed its checks under other rules (a pull request's base, which the pull request can tighten).
export function parseToolDefinition(name, json, { validate = true } = {}) {
  const where = `tools/${name}/tool.json`;
  const fail = (message) => {
    throw new Error(`${where}: ${message}`);
  };
  const tool = {
    name,
    source: { packageName: name, ...json.source },
    publish: { ...DEFAULTS.publish, ...json.publish },
    verify: { ...json.verify },
    install: { cacheFolder: name, ...DEFAULTS.install, ...json.install },
    ...(json.setup && { setup: { with: {}, ...json.setup } }),
    test: { ...DEFAULTS.test, ...json.test },
    removed: { ...DEFAULTS.removed, ...json.removed },
  };
  if (!validate) return tool;
  for (const [block, options] of Object.entries(json)) {
    if (!OPTIONS[block]) fail(`unknown block ${block}`);
    for (const option of Object.keys(options ?? {})) {
      if (!OPTIONS[block].includes(option)) fail(`unknown option ${block}.${option}`);
    }
  }
  if (!tool.source.datasource) fail('missing source.datasource');
  if (!tool.publish.lines || !Object.keys(tool.publish.lines).length) fail('missing publish.lines');
  if (!json.verify) fail('missing verify: the checks install.sh runs on what it downloads (sha256, gpg, attestation), or none with the reason');
  const { archFolders, addToPath } = tool.install;
  if (typeof archFolders?.amd64 !== 'string' || typeof archFolders?.arm64 !== 'string') fail('install.archFolders needs a folder for amd64 and arm64');
  if (addToPath !== null && typeof addToPath !== 'string') fail('install.addToPath is a folder name');
  if (typeof tool.publish.minAge !== 'string') fail('publish.minAge is a duration string (e.g. "1 day")');
  checkDuration(fail, 'publish.minAge', tool.publish.minAge);
  if (tool.setup) {
    if (isPlainTool(tool)) fail('setup is for tool-cache tools; a plain tool (install.addToPath) is ready to use');
    if (typeof tool.setup.action !== 'string' || typeof tool.setup.versionInput !== 'string') fail('setup needs action and versionInput');
    const inputs = tool.setup.with;
    if (typeof inputs !== 'object' || inputs === null || Array.isArray(inputs) || Object.values(inputs).some((v) => typeof v !== 'string')) fail('setup.with maps inputs to strings');
  }
  // Debian package names only: the test stage passes them to apt-get install unquoted.
  const { packages } = tool.test;
  if (!Array.isArray(packages) || packages.some((p) => typeof p !== 'string' || !/^[a-z0-9][a-z0-9+.-]+$/.test(p))) fail('test.packages is a list of apt package names');
  // Removing a version is a reviewed decision, not a closed issue (ADR 0012): the tool definition says why. A removed version
  // can be in no line: deleting a line does not remove its versions.
  const { versions, reason } = tool.removed;
  if (!isVersionList(versions) || new Set(versions).size !== versions.length) fail('removed.versions is a list of distinct versions');
  if (reason !== null && typeof reason !== 'string') fail('removed.reason is a string');
  if (versions.length && !reason) fail('removed.versions needs removed.reason, why they are never published (ADR 0012)');
  validateLines(tool, fail);
  validateVerify(tool.verify, fail);
  return tool;
}

const CHECKS = ['sha256', 'gpg', 'attestation'];

// The checks install.sh runs on the downloads of a version, which install-tool requires (build/builder.Dockerfile): those of
// verify, attestation from its from on.
export const checksOf = (tool, version) =>
  CHECKS.filter((check) => tool.verify[check] && (check !== 'attestation' || !tool.verify.attestation.from || compareVersions(version, tool.verify.attestation.from) >= 0));

export const PLATFORMS = ['linux/amd64', 'linux/arm64'];

// A plain tool is ready to use once installed (its install.addToPath folder is added to PATH); any other tool is a tool-cache
// tool, configured by its setup-* action.
export const isPlainTool = (tool) => tool.install.addToPath !== null;

// Architecture of a platform: amd64 for linux/amd64.
export const archOf = (platform) => platform.split('/')[1];

// Tool cache arch folder of a platform, as the tool's setup-* action expects it (e.g. aarch64 for Java).
export const archFolder = (tool, platform) => tool.install.archFolders[archOf(platform)];

const ANY = '*';

const LINE_OPTIONS = ['from', 'versions', 'revisions', 'minAge', 'reason'];

const explicitKeys = (tool) => Object.keys(tool.publish.lines).filter((key) => key !== ANY);

// Line of a version, with its key: the explicit line it belongs to, else "*" from its `from` on, else undefined.
export function lineFor(tool, version) {
  const key = explicitKeys(tool).find((k) => inLine(version, k));
  if (key) return { key, ...tool.publish.lines[key] };
  const any = tool.publish.lines[ANY];
  if (any?.from && compareVersions(version, any.from) >= 0) return { key: ANY, ...any };
  return undefined;
}

export const revisionOf = (tool, version) => lineFor(tool, version)?.revisions?.[version] ?? 1;

const isVersionList = (value) => Array.isArray(value) && value.every((v) => typeof v === 'string');

function validateLines(tool, fail) {
  const { lines } = tool.publish;
  const owns = (key, version) => (key === ANY ? lineFor(tool, version)?.key === ANY : inLine(version, key));
  for (const [key, line] of Object.entries(lines)) {
    const lineFail = (message) => fail(`publish.lines.${key}: ${message}`);
    if (key !== ANY && !/^\d+(\.\d+)?$/.test(key)) lineFail('a line is a major ("21"), a minor ("1.25") or "*"');
    for (const option of Object.keys(line)) {
      if (!LINE_OPTIONS.includes(option)) lineFail(`unknown option ${option}`);
    }
    // A line without these keeps nothing: reason documents, minAge only matters next to from.
    if (key !== ANY && !['from', 'versions', 'revisions'].some((o) => line[o] !== undefined)) lineFail('empty line; delete it, or set from, versions or revisions');
    // JSON numbers would lose precision silently ("from": 1.10 is 1.1).
    if (line.from !== undefined && typeof line.from !== 'string') lineFail('from is a version string');
    if (line.reason !== undefined && typeof line.reason !== 'string') lineFail('reason is a string');
    if (line.minAge !== undefined && typeof line.minAge !== 'string') lineFail('minAge is a duration string (e.g. "1 day")');
    if (line.minAge !== undefined) checkDuration(lineFail, 'minAge', line.minAge);
    if (line.versions !== undefined && !isVersionList(line.versions)) lineFail('versions is a list of versions');
    const revisions = Object.entries(line.revisions ?? {});
    if (revisions.some(([, r]) => !Number.isInteger(r) || r < 1)) lineFail('revisions maps a version to a revision number from 1');
    if (key === ANY) {
      if (!line.from) lineFail('"*" needs from');
      if (line.versions) lineFail('"*" cannot have versions; pin them in their own line');
    }
    if (line.from !== undefined && key !== ANY && !inLine(line.from, key)) lineFail(`from ${line.from} is not in line ${key}`);
    const named = [...(line.versions ?? []).map((version) => ['versions', version]), ...revisions.map(([version]) => ['revisions', version])];
    for (const [option, version] of named) {
      if (!owns(key, version)) lineFail(`${option} ${version} is not in line ${key}`);
    }
    for (const version of line.versions ?? []) {
      if (line.from && compareVersions(version, line.from) >= 0) lineFail(`versions ${version} is at or above from ${line.from}; from already publishes it`);
    }
  }
  const keys = explicitKeys(tool);
  for (const a of keys) {
    for (const b of keys) {
      if (a !== b && inLine(b, a)) fail(`publish.lines.${a} and publish.lines.${b} overlap; keep the major or its minors`);
    }
  }
  const from = lines[ANY]?.from;
  for (const key of from ? keys : []) {
    if (inLine(from, key) || compareVersions(from, key) < 0) {
      fail(`publish.lines.${key} is at or above publish.lines.* (from ${from}); move "*".from past ${key}`);
    }
  }
}

// A tool states what is checked, or that nothing can be (ADR 0014): no check is ever implied.
function validateVerify(verify, fail) {
  if (verify.none !== undefined) {
    if (typeof verify.none !== 'string' || !verify.none) fail('verify.none is the reason upstream offers nothing to check');
    if (Object.keys(verify).length > 1) fail('verify.none goes alone: it says no check is possible');
    return;
  }
  // The checksum is always checked (ADR 0014): it applies to every version, and gives the record its upstream digest.
  if (verify.sha256 !== true) fail('verify.sha256 is true: upstream\'s checksum is always checked; without one, verify.none with the reason');
  if (verify.gpg !== undefined && verify.gpg !== true) fail('verify.gpg is true: the keys are the armored keys in the tool\'s keys/ folder (*.asc)');
  const { attestation } = verify;
  if (attestation !== undefined && (typeof attestation !== 'object' || attestation === null || Array.isArray(attestation))) fail('verify.attestation is an object');
  for (const option of Object.keys(attestation ?? {})) {
    if (!['identity', 'from'].includes(option)) fail(`unknown option verify.attestation.${option}`);
  }
  // {version} in the ref ties the signature to the version: an attested older binary never passes for a newer one.
  if (attestation && (typeof attestation.identity !== 'string' || !/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/\S+@\S*\{version\}\S*$/.test(attestation.identity))) {
    fail('verify.attestation.identity is the workflow that signs, https://github.com/<owner>/<repo>/<workflow path>@<ref>, its ref holding {version} (e.g. @refs/tags/v{version})');
  }
  if (attestation?.from !== undefined && typeof attestation.from !== 'string') fail('verify.attestation.from is a version string');
}

const checkDuration = (fail, option, value) => {
  try {
    parseDuration(value);
  } catch (err) {
    fail(`${option}: ${err.message}`);
  }
};

const UNITS = { minute: 60e3, hour: 3600e3, day: 86400e3, week: 604800e3 };

// Milliseconds of a duration such as "1 day" or "6 hours".
export function parseDuration(text) {
  const match = /^(\d+)\s*(minute|hour|day|week)s?$/.exec(String(text).trim());
  if (!match) throw new Error(`invalid duration ${text} (e.g. "1 day", "6 hours")`);
  return Number(match[1]) * UNITS[match[2]];
}
