#!/usr/bin/env bash
# Usage: scripts/check-records.sh <dir>
# Check of the records the record job wrote, in the commit job of reconcile.yml, before they are committed to the run's branch
# (PLAN.md M2): <dir> is the downloaded artifact, untrusted, and the working directory the repository at the branch's tip.
# Accepts only regular files published/<tool>.json of a tool of tools/, no symbolic link or other path, each a JSON array of
# contract version items (scripts/lib/contract.mjs): the expected keys, versions matching ^[0-9A-Za-z][0-9A-Za-z.+_-]*$ without
# "..", tags, folders and digests of the expected form; against the repository's record, every recorded version kept (records
# are never trimmed) at the same item or a higher revision; and each new or changed item laid out as tools/<tool>/tool.json
# says (cacheFolder, archFolder per platform, addToPath), so a forged record cannot move a tool elsewhere in the tool cache or
# onto PATH. Prints the paths of the record files, sorted, one per line; fails with every error found on stderr. git, jq and
# bash only: no npm, no Node script.
set -euo pipefail
# [a-z] means ASCII letters only.
export LC_ALL=C

dir="${1:?usage: scripts/check-records.sh <dir>}"
if [[ -L "${dir}" || ! -d "${dir}" ]]; then
  echo "${dir}: not a directory" >&2
  exit 1
fi

errors=0
fail() {
  echo "$*" >&2
  errors=$((errors + 1))
}

files=()
while IFS= read -r -d '' entry; do
  path="${entry#"${dir}"/}"
  if [[ -L "${entry}" ]]; then
    fail "${path}: a symbolic link"
  elif [[ -d "${entry}" ]]; then
    [[ "${path}" == published ]] || fail "${path}: a directory other than published/"
  elif [[ ! -f "${entry}" ]]; then
    fail "${path}: not a regular file"
  elif [[ ! "${path}" =~ ^published/[a-z0-9][a-z0-9-]*\.json$ ]]; then
    fail "${path}: not a record file published/<tool>.json"
  else
    files+=("${path}")
  fi
done < <(find "${dir}" -mindepth 1 -print0)
if ((${#files[@]} == 0 && errors == 0)); then fail "${dir}: no record file"; fi

# The errors of a record file, one per line: none when it holds valid contract version items. Patterns are anchored with \A
# and \z: jq's $ also matches before a trailing newline.
# shellcheck disable=SC2016 # jq variables
items='
  def digest: type == "string" and test("\\Asha256:[0-9a-f]{64}\\z");
  def folder: type == "string" and test("\\A[A-Za-z0-9][A-Za-z0-9._-]*\\z");
  def count: type == "number" and . == floor and . >= 1;
  def check(ok; message): if ok then empty else message end;
  def keys_are($expected): type == "object" and keys == ($expected | sort);
  if type != "array" then "not a JSON array"
  else
    check([.[] | objects | .version] | (unique | length) == length; "duplicate versions"),
    (.[]
      | if type != "object" then "an item is not an object"
        elif (.version | type == "string" and test("\\A[0-9A-Za-z][0-9A-Za-z.+_-]*\\z") and (contains("..") | not)) | not then
          "invalid version \(.version | tojson)"
        else
          "\($tool) \(.version)" as $at
          | check(keys_are(["version", "line", "folderVersion", "revision", "tag", "cacheFolder", "addToPath", "platforms", "publishedAt"]); "\($at): unexpected keys"),
            check(.line | type == "string" and length > 0; "\($at): invalid line"),
            check(.folderVersion == (.version | gsub("\\+"; "-")); "\($at): invalid folderVersion"),
            check(.revision | count; "\($at): invalid revision"),
            check(.tag == "\($tool)-\(.folderVersion)-r\(.revision)"; "\($at): invalid tag"),
            check(.cacheFolder | folder; "\($at): invalid cacheFolder"),
            check(.addToPath == null or (.addToPath | type == "string" and (split("/") | all(. != "" and . != "..")));
              "\($at): invalid addToPath"),
            check(.publishedAt | type == "string" and length > 0; "\($at): invalid publishedAt"),
            if (.platforms | type == "object" and length > 0 and (keys - ["linux/amd64", "linux/arm64"] | length == 0)) | not then
              "\($at): invalid platforms"
            else
              .platforms | to_entries[] | "\($at) \(.key)" as $on | .value
              | if keys_are(["archFolder", "manifest", "digest", "size", "mediaType", "upstream"]) | not then "\($on): unexpected keys"
                else
                  check(.archFolder | folder; "\($on): invalid archFolder"),
                  check((.manifest | digest) and (.digest | digest); "\($on): invalid digest"),
                  check(.size | count; "\($on): invalid size"),
                  check(.mediaType | type == "string"; "\($on): invalid mediaType"),
                  check(.upstream == null or (.upstream | digest); "\($on): invalid upstream")
                end
            end
        end)
  end'

# The errors of a record file against the repository's ($old): every recorded version kept, at the same item or a higher
# revision.
# shellcheck disable=SC2016 # jq variables
kept='
  . as $new
  | $old[0][]
  | . as $was
  | ($new | map(select(.version == $was.version)) | .[0]) as $now
  | if $now == null then "\($tool) \($was.version): recorded, missing from the new record; records are never trimmed"
    elif $now.revision < $was.revision then "\($tool) \($was.version): r\($now.revision) is below the recorded r\($was.revision)"
    elif $now.revision == $was.revision and $now != $was then "\($tool) \($was.version): r\($was.revision) changed without a higher revision"
    else empty
    end'

# The errors of a record file against the tool definition ($definition) and the repository's record ($old, empty without one):
# each item not in the repository's record has the layout the tool definition gives (lib/tool-definition.mjs defaults).
# shellcheck disable=SC2016 # jq variables
layout='
  ($definition[0].install // {}) as $install
  | ($install.cacheFolder // $tool) as $cache
  | ($install.archFolders // {amd64: "x64", arm64: "arm64"}) as $arches
  | ($install.addToPath // null) as $path
  | ($old[0] // []) as $recorded
  | .[]
  | . as $item
  | select(any($recorded[]; . == $item) | not)
  | "\($tool) \(.version)" as $at
  | (if .cacheFolder != $cache then "\($at): cacheFolder \(.cacheFolder | tojson) is not \($cache | tojson), as tools/\($tool)/tool.json says" else empty end),
    (if .addToPath != $path then "\($at): addToPath \(.addToPath | tojson) is not \($path | tojson), as tools/\($tool)/tool.json says" else empty end),
    (.platforms | to_entries[] | (.key | split("/")[1]) as $arch
      | if .value.archFolder != $arches[$arch] then "\($at) \(.key): archFolder \(.value.archFolder | tojson) is not \($arches[$arch] | tojson), as tools/\($tool)/tool.json says" else empty end)'

for path in "${files[@]}"; do
  tool="${path#published/}"
  tool="${tool%.json}"
  if [[ ! -d "tools/${tool}" ]]; then
    fail "${path}: unknown tool ${tool}"
    continue
  fi
  if ! found="$(jq -r --arg tool "${tool}" "${items}" "${dir}/${path}" 2>&1)"; then
    fail "${path}: invalid JSON"
    continue
  fi
  if [[ -z "${found}" && -f "${path}" ]]; then
    found="$(jq -r --arg tool "${tool}" --slurpfile old "${path}" "${kept}" "${dir}/${path}")"
  fi
  if [[ -z "${found}" ]]; then
    old="${path}"
    [[ -f "${old}" ]] || old=/dev/null
    if ! found="$(jq -r --arg tool "${tool}" --slurpfile definition "tools/${tool}/tool.json" --slurpfile old "${old}" "${layout}" "${dir}/${path}" 2>&1)"; then
      fail "${path}: cannot check the layout against tools/${tool}/tool.json"
      continue
    fi
  fi
  if [[ -n "${found}" ]]; then
    while IFS= read -r line; do fail "${path}: ${line}"; done <<<"${found}"
  fi
done

if ((errors)); then
  echo "${errors} error(s): nothing is committed" >&2
  exit 1
fi
printf '%s\n' "${files[@]}" | sort
