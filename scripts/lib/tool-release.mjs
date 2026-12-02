// Tool release: the GitHub release documenting one published tool image, tagged like it on the commit its layers
// were built from, never marked latest.
import { archFolder, isPlainTool, PLATFORMS } from './tool-definition.mjs';
import { folderVersion } from './versions.mjs';

const MB = 1024 * 1024;

// recorded: a recorded tool version that needs its tool release ({ version, line, revision, tag, upstream }). layers: its layer
// per platform ({ 'linux/amd64': { digest, size } }, its record item's platforms); digest: its image digest; image:
// <registry>/<repository> it is pushed to;
// repository: owner/name; commit: the build commit. Returns the GitHub REST API fields of the release.
export function toolRelease({ tool, recorded, layers, digest, image, repository, commit }) {
  const plain = isPlainTool(tool);
  const rows = PLATFORMS.filter((platform) => layers[platform]).map((platform) => {
    const { digest: layer, size } = layers[platform];
    return `| ${platform} | \`${tool.install.cacheFolder}/${folderVersion(recorded.version)}/${archFolder(tool, platform)}\` | \`${layer}\` | ${(size / MB).toFixed(1)} MB |`;
  });
  return {
    tag_name: recorded.tag,
    target_commitish: commit,
    name: `${tool.name} ${recorded.version} (r${recorded.revision})`,
    make_latest: 'false',
    body: [
      `${tool.name} ${recorded.version}${plain ? ', ready to use' : ' in the runner tool cache, for its setup-* action'}.${recorded.upstream ? ` Upstream: ${recorded.upstream}` : ''}`,
      '',
      '## Usage',
      '',
      plain
        ? 'In jobs pinning an infra-tools release that lists it:'
        : 'In jobs pinning an infra-tools release that lists it. The setup-* step takes the version the infra-tools step installed, so it finds it in the tool cache instead of downloading it:',
      '',
      '```yaml',
      ...usage(tool, recorded.version),
      '```',
      '',
      '## Tool image',
      '',
      '| Platform | Tool cache path | Layer digest | Size |',
      '| --- | --- | --- | --- |',
      ...rows,
      '',
      `Image \`${image}:${recorded.tag}@${digest}\`, line \`${recorded.line}\`, revision ${recorded.revision}, built from ${repository}@${commit.slice(0, 7)}.`,
    ].join('\n'),
  };
}

// The tool release of a tool image this run pushed and recorded (pushed: scripts/build.mjs --record's { item, index, commit }),
// from what the build wrote, never from the registry: its record item's layers, its image index digest and its build commit.
// upstream: the upstream project link (the plan's).
export function pushedToolRelease({ tool, pushed: { item, index, commit }, upstream, image, repository }) {
  const { version, line, revision, tag } = item;
  return toolRelease({ tool, recorded: { version, line, revision, tag, upstream }, layers: item.platforms, digest: index, image, repository, commit });
}

// The workflow steps: the infra-tools step, then for a tool-cache tool its setup-* step with the resolved version.
function usage(tool, version) {
  if (isPlainTool(tool)) return ['- uses: camunda/infra-tools@<sha> # X.Y.Z', '  with:', `    tools: ${tool.name}@${version}`];
  const resolved = `\${{ fromJSON(steps.tools.outputs.versions).${tool.name} }}`;
  const steps = ['- id: tools', '  uses: camunda/infra-tools@<sha> # X.Y.Z', '  with:', `    tool-cache: ${tool.name}@${version}`];
  if (!tool.setup) return [...steps, `# Then the setup-* action of ${tool.name}, with its version input set to ${resolved}`];
  const inputs = Object.entries(tool.setup.with).map(([input, value]) => `    ${input}: ${value}`);
  return [...steps, `- uses: ${tool.setup.action}@<sha> # vX.Y.Z`, '  with:', ...inputs, `    ${tool.setup.versionInput}: ${resolved}`];
}
