#!/usr/bin/env bash
# Usage: scripts/record-message.sh <published/<tool>.json>...
# The record commit message, in the commit job of reconcile.yml, of record files changed in the working tree against HEAD
# (checked by check-records.sh first): one conventional entry per version a record adds (feat(node): publish 26.14.0, "for
# amd64" when it lacks a platform) or replaces with a higher revision (feat(node): publish 26.14.0 for arm64 (r2) when it adds
# platforms, fix(node): republish 26.14.0 (r2) otherwise), the first as subject, the others as nested commits in the body,
# which release-please reads as one commit each. Prints nothing when no version changed: no commit. git, jq and bash only
# (PLAN.md M2).
set -euo pipefail
export LC_ALL=C

# The entries of one record file ($old: its items at HEAD).
# shellcheck disable=SC2016 # jq variables
changes='
  def arches: map(split("/")[1]) | join(", ");
  # PLATFORMS of scripts/lib/tool-definition.mjs.
  ["linux/amd64", "linux/arm64"] as $all
  | ($old[0] | map({ key: .version, value: . }) | from_entries) as $before
  | .[]
  | $before[.version] as $was
  | (.platforms | keys) as $platforms
  | if $was == null then
      "feat(\($tool)): publish \(.version)\(if ($all - $platforms | length) > 0 then " for \($platforms | arches)" else "" end)"
    elif .revision > $was.revision then
      ($platforms - ($was.platforms | keys)) as $added
      | if ($added | length) > 0 then "feat(\($tool)): publish \(.version) for \($added | arches) (r\(.revision))"
        else "fix(\($tool)): republish \(.version) (r\(.revision))"
        end
    else empty
    end'

entries=()
for path in "$@"; do
  tool="${path#published/}"
  tool="${tool%.json}"
  # [] before the tool's first record commit.
  found="$(jq -r --arg tool "${tool}" --slurpfile old <(git show "HEAD:${path}" 2>/dev/null || echo '[]') "${changes}" "${path}")"
  if [[ -n "${found}" ]]; then
    while IFS= read -r entry; do entries+=("${entry}"); done <<<"${found}"
  fi
done

((${#entries[@]})) || exit 0
printf '%s\n' "${entries[0]}"
if ((${#entries[@]} > 1)); then
  echo
  printf 'BEGIN_NESTED_COMMIT\n%s\nEND_NESTED_COMMIT\n' "${entries[@]:1}"
fi
