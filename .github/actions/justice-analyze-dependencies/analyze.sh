#!/usr/bin/env bash
# Justice's review of the dependency changes of a pull request: blocked packages, blocked field
# changes and major version bumps, judged by the rules of the base commit. It writes its findings
# to a file for the comment and prints the verdict to GITHUB_OUTPUT.
#
# What is judged is the manifests themselves, parsed as JSON, never the patches of the comparison
# (the API leaves a patch out of a large or binary diff). The old side of a manifest is read at
# the merge base the comparison itself used, the new side at the head, so the list of changed
# files and both sides of every manifest are of one pair of commits and none moves with the pull
# request. The rules are read at the base commit of the event: a pull request cannot change the
# rules it is judged by.
#
# Nothing is judged from a request that failed: a failed request, or a file that is not a JSON
# object, ends the script with a failure and the step after it does not approve. The comparison
# says which side of a manifest exists (a file that was added has no old side, one that was
# removed or renamed away has no new side); every side that exists is read and checked, and a
# side that does not exist is an empty manifest.
#
# What the review cannot interpret is not approved: it asks for a person (the verdict `manual`).
# That covers a change of the workspace file (pnpm-workspace.yaml), a change of an override whose
# key is not a plain package name or whose value is nested, and a workspace file it cannot parse.
# The review does not try to interpret every way of writing an override.
#
# Environment: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT, PR_NUMBER, BASE_SHA, HEAD_SHA, and
# optionally FINDINGS_FILE (default /tmp/justice-findings.md)
# shellcheck disable=SC2016 # the formats of the findings hold backticks, which must not expand
set -euo pipefail

# A file is a manifest, a workspace file or a lockfile by the last element of its path, which is
# the whole name: backup-package.json is not a manifest
readonly MANIFEST_NAME_PATTERN='(^|/)package\.json$'
readonly WORKSPACE_NAME_PATTERN='(^|/)pnpm-workspace\.yaml$'
readonly LOCKFILE_NAME_PATTERN='(^|/)pnpm-lock\.yaml$'
# The lockfileVersion values of the pnpm-lock.yaml structure this review understands (its importers,
# packages and snapshots), separated by spaces; any other version is left to a person
readonly KNOWN_LOCKFILE_VERSIONS='9.0'

# The API lists at most this many files for a comparison; a comparison that reaches it may be cut short
readonly COMPARISON_FILE_LIMIT=300
FINDINGS_FILE=${FINDINGS_FILE:-/tmp/justice-findings.md}
WORK_DIRECTORY=$(mktemp -d)
RULES_FILE="${WORK_DIRECTORY}/rules.json"
COMPARISON=""
MERGE_BASE=""
MANIFEST_NAMES=""
WORKSPACE_NAMES=""
LOCKFILE_NAMES=""
OLD_MANIFEST=""
NEW_MANIFEST=""

# The content of a file at a commit. Fails when the request fails, for any reason (a file that is
# not there is a failure too: callers ask only for files that the comparison says are there)
read_file_at() {
  gh api -H 'Accept: application/vnd.github.raw+json' "repos/${GITHUB_REPOSITORY}/contents/$1?ref=$2"
}

# Whether the comparison lists the file with this name, as changed or as the one renamed away
is_involved() {
  jq -e --arg name "$1" 'any(.[]; .filename == $name or .previous_filename == $name)' <<<"$COMPARISON" >/dev/null
}

# Where the file with this name is on the old side, at the merge base (empty when it did not
# exist there: it was added), and on the new side, at the head (empty when it does not exist
# there: it was removed, or renamed away). A file renamed to this name was at its previous name.
# A file renamed from a name that is not a package.json (whose last path element is not the whole
# name) had no manifest on the old side: the new one is an addition.
old_path_of() {
  jq -r --arg name "$1" --arg manifest "$MANIFEST_NAME_PATTERN" '
    (first(.[] | select(.filename == $name)) // null) as $at |
    if $at == null then $name
    elif $at.status == "added" then empty
    elif $at.previous_filename == null then $at.filename
    elif ($at.previous_filename | test($manifest)) then $at.previous_filename
    else empty end' <<<"$COMPARISON"
}

new_path_of() {
  jq -r --arg name "$1" '
    (first(.[] | select(.filename == $name)) // null) as $at |
    if $at != null then (if $at.status == "removed" then empty else $name end)
    elif any(.[]; .previous_filename == $name) then empty
    else $name end' <<<"$COMPARISON"
}

# Where the file at exactly this path is at each commit, for a rule that names a path: it is at the
# merge base unless it was added there (or is the target of a rename), and at the head unless it
# was removed (or renamed away). No other name stands in for it.
exact_old_path_of() {
  jq -r --arg name "$1" '
    if any(.[]; .filename == $name and (.status == "added" or .status == "renamed" or .status == "copied")) then empty else $name end' <<<"$COMPARISON"
}

exact_new_path_of() {
  jq -r --arg name "$1" '
    if any(.[]; .filename == $name and .status == "removed") then empty
    elif any(.[]; .filename != $name and .previous_filename == $name and .status == "renamed")
      and (any(.[]; .filename == $name) | not) then empty
    else $name end' <<<"$COMPARISON"
}

# Reads one side of a manifest into the work directory as one JSON object: every side that exists
# is read and must be a JSON object, a side that does not exist is {}. Fails on anything else.
# side: old, new, exact-old or exact-new (the last two read the file at exactly its own path)
load_manifest() {
  local side=$1 file=$2 target path ref
  target="${WORK_DIRECTORY}/${side}/${file}"
  if [ -f "$target" ]; then
    return 0
  fi
  mkdir -p "$(dirname "$target")"
  case "$side" in
    old) path=$(old_path_of "$file"); ref=$MERGE_BASE ;;
    new) path=$(new_path_of "$file"); ref=$HEAD_SHA ;;
    exact-old) path=$(exact_old_path_of "$file"); ref=$MERGE_BASE ;;
    exact-new) path=$(exact_new_path_of "$file"); ref=$HEAD_SHA ;;
    *) echo "::error::unknown side ${side}" >&2; exit 1 ;;
  esac
  if [ -z "$path" ]; then
    echo '{}' >"$target"
    return 0
  fi
  read_file_at "$path" "$ref" | jq -ce 'if type == "object" then . else error("not a JSON object") end' >"$target"
}

# Loads both sides of a manifest (a plain call, so that a failure ends the script) and names them
# in OLD_MANIFEST and NEW_MANIFEST; with a prefix ("exact-") the sides at exactly the path
load_manifests() {
  local prefix=${2:-}
  load_manifest "${prefix}old" "$1"
  load_manifest "${prefix}new" "$1"
  OLD_MANIFEST="${WORK_DIRECTORY}/${prefix}old/$1"
  NEW_MANIFEST="${WORK_DIRECTORY}/${prefix}new/$1"
}

# A change the review cannot interpret: it says so in the finding and asks for a person. A block
# stays a block.
request_manual_review() {
  add_finding '🔍 **MANUAL REVIEW**: %s\n\n' "$1"
  if [ "$VERDICT" != "block" ]; then
    VERDICT="manual"
  fi
}

# The first argument is a printf format, the rest its values
add_finding() {
  # shellcheck disable=SC2059 # the callers pass the format
  printf "$@" >>"$FINDINGS_FILE"
}

check_security_label() {
  local labels
  # The labels of the pull request, through the API: the gh pull request commands need a checkout
  labels=$(gh api --paginate "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/labels" --jq '.[].name')
  if grep -qi security <<<"$labels"; then
    add_finding '🔴 **PRIORITY**: Security advisory detected. Expedite review and merge.\n\n'
    VERDICT="security"
  fi
}

# Every declaration of a dependency in a manifest, as one object: the section and the name of the
# package, tab separated, to the declared value
readonly DECLARATIONS_JQ='
  . as $manifest
  | (["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides", "resolutions"] as $sections
     | [$sections[] as $section | ($manifest[$section] // {}) | objects | to_entries[] | {key: ($section + "\t" + .key), value}]
       + [($manifest.pnpm? // {}) | objects | (.overrides // {}) | objects | to_entries[] | {key: ("pnpm.overrides\t" + .key), value}])
  | from_entries'

# Prints true when the new side declares the package, in any section, with a value that the old
# side does not declare in the same section: it was added or its declaration changed. It prints
# the answer, which a caller takes with a plain assignment, so that a failure is not a "false".
declaration_changed() {
  local name=$1 old_file=$2 new_file=$3 old_declarations new_declarations
  old_declarations=$(jq -c "$DECLARATIONS_JQ" "$old_file") || return 1
  new_declarations=$(jq -c "$DECLARATIONS_JQ" "$new_file") || return 1
  jq -rn --arg name "$name" --argjson old "$old_declarations" --argjson new "$new_declarations" \
    '[$new | to_entries[] | select(.key | endswith("\t" + $name)) | select($old[.key] != .value)] | length > 0'
}

# Prints one line for each override (in overrides, resolutions or pnpm.overrides) that differs
# between the two sides and cannot be matched with a package name: its key is not a plain package
# name (a version, a parent, a path or a glob is part of it), or its value is nested
unmatchable_overrides() {
  local old_declarations new_declarations
  old_declarations=$(jq -c "$DECLARATIONS_JQ" "$1") || return 1
  new_declarations=$(jq -c "$DECLARATIONS_JQ" "$2") || return 1
  jq -rn --argjson old "$old_declarations" --argjson new "$new_declarations" '
    def plain: test("^(@[A-Za-z0-9._~-]+/)?[A-Za-z0-9._~-]+$");
    ($old + $new | keys[]) as $key
    | ($key | split("\t")) as [$section, $name]
    | select($old[$key] != $new[$key])
    | select($section | IN("overrides", "resolutions", "pnpm.overrides"))
    | select(($name | plain | not) or (($old[$key] | type) == "object") or (($new[$key] | type) == "object"))
    | "`\($name)` in \($section)"' || return 1
}

check_blocked_packages() {
  local blocked_names name reason file changed unmatchable line
  blocked_names=$(jq -r '.blocked_packages[].name' "$RULES_FILE")
  while IFS= read -r file; do
    [ -z "$file" ] && continue
    load_manifests "$file"
    unmatchable=$(unmatchable_overrides "$OLD_MANIFEST" "$NEW_MANIFEST")
    while IFS= read -r line; do
      [ -z "$line" ] && continue
      request_manual_review "The override ${line} of \`${file}\` changed, and its key or value is not a plain package name with a plain version, so it cannot be checked against the blocked packages."
    done <<<"$unmatchable"
    while IFS= read -r name; do
      [ -z "$name" ] && continue
      changed=$(declaration_changed "$name" "$OLD_MANIFEST" "$NEW_MANIFEST")
      if [ "$changed" = true ]; then
        reason=$(jq -r --arg name "$name" '.blocked_packages[] | select(.name == $name) | .reason' "$RULES_FILE")
        VERDICT="block"
        add_finding '🔴 **BLOCKED**: `%s` update detected in `%s`.\n%s\n\n' "$name" "$file" "$reason"
      fi
    done <<<"$blocked_names"
  done <<<"$MANIFEST_NAMES"
}

# The value at a field of a manifest, as a list of zero or one JSON value: empty when the path is
# not there, and [null] when the path is there and holds null, so that a missing field differs from
# a field that is null, and from an empty string
field_values() {
  jq -c "[try (path(${2}) as \$p | select([paths] | any(. == \$p)) | getpath(\$p))]" "$1"
}

# A protected field must be the same JSON value on both sides: a changed value, a removed field, a
# field set to an empty string and a field added are all changes
check_blocked_field_changes() {
  local rules rule file field reason old_values new_values
  rules=$(jq -c '.blocked_field_changes[]' "$RULES_FILE")
  while IFS= read -r rule; do
    [ -z "$rule" ] && continue
    file=$(jq -r '.file' <<<"$rule")
    field=$(jq -r '.field_path' <<<"$rule")
    reason=$(jq -r '.reason' <<<"$rule")

    # Only a file that the comparison lists can have a changed field
    if ! is_involved "$file"; then
      continue
    fi

    # The file at exactly the path of the rule, at each commit
    load_manifests "$file" exact-
    old_values=$(field_values "$OLD_MANIFEST" "$field")
    new_values=$(field_values "$NEW_MANIFEST" "$field")

    # Equal as JSON values (the order of the keys of an object does not matter)
    if ! jq -en --argjson old "$old_values" --argjson new "$new_values" '$old == $new' >/dev/null; then
      VERDICT="block"
      add_finding '🔴 **BLOCKED**: `%s` changed in `%s`\n- Base: `%s`\n- Head: `%s`\n%s\n\n' \
        "$field" "$file" "$old_values" "$new_values" "$reason"
    fi
  done <<<"$rules"
}

# Prints the content of a YAML file as one JSON value. It uses what the runner has, with no
# dependency added: PyYAML of the system python3, else mikefarah's yq. Fails when neither can read it.
yaml_to_json() {
  if python3 -I -c 'import yaml' 2>/dev/null; then
    python3 -I -c 'import json, sys, yaml; json.dump(yaml.safe_load(sys.stdin), sys.stdout)' <"$1"
    return
  fi
  if command -v yq >/dev/null 2>&1 && yq --version 2>&1 | grep -q mikefarah; then
    yq -o=json '.' "$1"
    return
  fi
  return 1
}

# Reads one side of a YAML file (a workspace file or a lockfile) as raw text (every side that exists is read, and a failed
# request fails the review) and converts it. A side that cannot be converted is written as the
# file "<side>.unreadable" next to it: that is a question for a person, not a failed review.
load_yaml_side() {
  local side=$1 file=$2 target path ref raw
  target="${WORK_DIRECTORY}/yaml-${side}/${file}"
  mkdir -p "$(dirname "$target")"
  if [ "$side" = old ]; then
    path=$(exact_old_path_of "$file")
    ref=$MERGE_BASE
  else
    path=$(exact_new_path_of "$file")
    ref=$HEAD_SHA
  fi
  if [ -z "$path" ]; then
    echo '{}' >"$target"
    : >"${target}.absent"
    return 0
  fi
  raw="${target}.raw"
  read_file_at "$path" "$ref" >"$raw"
  if ! yaml_to_json "$raw" 2>/dev/null | jq -ce 'if . == null then {} elif type == "object" then . else error("not a mapping") end' >"$target" 2>/dev/null; then
    : >"${target}.unreadable"
  fi
}

# A change of a workspace file is judged by a person: what it sets (overrides, catalogs, package
# extensions, patches and the rest) can change what any dependency resolves to, and the review does
# not interpret each of those. Only the list of the packages of the workspace is left out.
check_workspace_files() {
  local file changed
  while IFS= read -r file; do
    [ -z "$file" ] && continue
    load_yaml_side old "$file"
    load_yaml_side new "$file"
    if [ -e "${WORK_DIRECTORY}/yaml-old/${file}.unreadable" ] || [ -e "${WORK_DIRECTORY}/yaml-new/${file}.unreadable" ]; then
      request_manual_review "\`${file}\` changed and could not be read as YAML here, so what it sets cannot be checked."
      continue
    fi
    changed=$(jq -rn --slurpfile old "${WORK_DIRECTORY}/yaml-old/${file}" --slurpfile new "${WORK_DIRECTORY}/yaml-new/${file}" '
      ($old[0] | del(.packages)) as $before | ($new[0] | del(.packages)) as $after
      | [($before + $after | keys[]) | select($before[.] != $after[.])] | join(", ")')
    if [ -n "$changed" ]; then
      request_manual_review "\`${file}\` changed what it sets (${changed}), which can change what a dependency resolves to."
    fi
  done <<<"$WORKSPACE_NAMES"
}

# Succeeds when a lockfile (as JSON) has the structure of a version this review understands: a known
# lockfileVersion, importers that hold the resolved version of each dependency, and packages
lockfile_is_understood() {
  jq -e --arg versions "$KNOWN_LOCKFILE_VERSIONS" '
    ["dependencies", "devDependencies", "optionalDependencies"] as $sections
    | (.lockfileVersion | type) == "string"
      and (.lockfileVersion as $version | $versions | split(" ") | index($version) != null)
      and (.importers | type) == "object"
      and ((.packages // {}) | type) == "object"
      and all(.importers[]; type == "object" and all(to_entries[];
            ((.key | IN($sections[])) | not)
            or ((.value | type) == "object" and all(.value[]; type == "object" and (.version | type) == "string"))))' "$1" >/dev/null
}

# What a lockfile resolves a package to: every version of it in packages, and the version each
# importer (each workspace package) resolves it to, as one object
lockfile_resolutions() {
  jq -c --arg name "$2" '
    {packages: [(.packages // {}) | keys[] | select(startswith($name + "@"))],
     refs: ([(.importers // {}) | to_entries[] as $importer | $importer.value | to_entries[]
             | select(.key | IN("dependencies", "devDependencies", "optionalDependencies")) | .value | to_entries[]
             | select(.key == $name or (.value.version | startswith($name + "@")))
             | {key: ($importer.key + "\t" + .key), value: .value.version}] | from_entries)}' "$1"
}

# Prints true when the new lockfile resolves the package to a version the old one does not, or an
# importer to another version of it: a resolution that is new or moved. One that only goes away is
# not a change to block.
lockfile_resolution_changed() {
  local name=$1 old_resolutions new_resolutions
  old_resolutions=$(lockfile_resolutions "$2" "$name") || return 1
  new_resolutions=$(lockfile_resolutions "$3" "$name") || return 1
  jq -rn --argjson old "$old_resolutions" --argjson new "$new_resolutions" \
    '(($new.packages - $old.packages) | length > 0) or any($new.refs | to_entries[]; $old.refs[.key] != .value)'
}

# A lockfile is judged for the blocked packages: a version of one that its resolution newly holds, or
# moves to, is a block, however the manifests are written. What cannot be understood is left to a
# person: no YAML reader, a structure that is not the known one, a lockfile that was removed.
check_lockfiles() {
  local file old_json new_json blocked_names name reason changed
  blocked_names=$(jq -r '.blocked_packages[].name' "$RULES_FILE")
  while IFS= read -r file; do
    [ -z "$file" ] && continue
    load_yaml_side old "$file"
    load_yaml_side new "$file"
    old_json="${WORK_DIRECTORY}/yaml-old/${file}"
    new_json="${WORK_DIRECTORY}/yaml-new/${file}"
    if [ -e "${old_json}.unreadable" ] || [ -e "${new_json}.unreadable" ]; then
      request_manual_review "\`${file}\` changed and could not be read as YAML here, so the packages it resolves cannot be checked."
      continue
    fi
    if [ -e "${new_json}.absent" ] && [ ! -e "${old_json}.absent" ]; then
      request_manual_review "\`${file}\` was removed or renamed away, so the packages it resolved cannot be checked."
      continue
    fi
    if { [ ! -e "${old_json}.absent" ] && ! lockfile_is_understood "$old_json"; } || { [ ! -e "${new_json}.absent" ] && ! lockfile_is_understood "$new_json"; }; then
      request_manual_review "\`${file}\` is not in a structure this review knows (lockfileVersion ${KNOWN_LOCKFILE_VERSIONS} with importers and packages), so the packages it resolves cannot be checked."
      continue
    fi
    while IFS= read -r name; do
      [ -z "$name" ] && continue
      changed=$(lockfile_resolution_changed "$name" "$old_json" "$new_json")
      if [ "$changed" = true ]; then
        reason=$(jq -r --arg name "$name" '.blocked_packages[] | select(.name == $name) | .reason' "$RULES_FILE")
        VERDICT="block"
        add_finding '🔴 **BLOCKED**: `%s` resolves to a new version in `%s`.\n%s\n\n' "$name" "$file" "$reason"
      fi
    done <<<"$blocked_names"
  done <<<"$LOCKFILE_NAMES"
}

check_major_updates() {
  local eslint_packages eslint_prefixes eslint_reason default_reason file
  local old_deps new_deps major_changes change pkg_name old_version new_version is_eslint ep prefix reason
  eslint_packages=$(jq -r '.major_update_review.eslint_packages[]' "$RULES_FILE")
  eslint_prefixes=$(jq -r '.major_update_review.eslint_prefixes[]' "$RULES_FILE")
  eslint_reason=$(jq -er '.major_update_review.eslint_reason' "$RULES_FILE")
  default_reason=$(jq -er '.major_update_review.default_reason' "$RULES_FILE")

  while IFS= read -r file; do
    [ -z "$file" ] && continue
    load_manifests "$file"
    old_deps=$(jq -S '(.dependencies // {}) + (.devDependencies // {})' "$OLD_MANIFEST")
    new_deps=$(jq -S '(.dependencies // {}) + (.devDependencies // {})' "$NEW_MANIFEST")

    # The packages whose major version changed
    major_changes=$(jq -nc --argjson base "$old_deps" --argjson head "$new_deps" '
      $head | to_entries[] |
      select($base[.key] != null) |
      {
        key,
        old_major: ($base[.key] | gsub("[^0-9.]"; "") | split(".") | if length > 0 then .[0] else "0" end),
        new_major: (.value | gsub("[^0-9.]"; "") | split(".") | if length > 0 then .[0] else "0" end),
        old_ver: $base[.key],
        new_ver: .value
      } |
      select(.old_major != .new_major)
    ')
    [ -z "$major_changes" ] && continue

    while IFS= read -r change; do
      [ -z "$change" ] && continue
      pkg_name=$(jq -r '.key' <<<"$change")
      old_version=$(jq -r '.old_ver' <<<"$change")
      new_version=$(jq -r '.new_ver' <<<"$change")

      is_eslint=false
      for ep in $eslint_packages; do
        if [ "$pkg_name" = "$ep" ]; then
          is_eslint=true
        fi
      done
      for prefix in $eslint_prefixes; do
        if [[ "$pkg_name" == "$prefix"* ]]; then
          is_eslint=true
        fi
      done

      reason=$default_reason
      if [ "$is_eslint" = true ]; then
        reason=$eslint_reason
      fi
      add_finding '⚠️ **CAUTION**: Major update for `%s` (%s → %s). %s\n\n' "$pkg_name" "$old_version" "$new_version" "$reason"
    done <<<"$major_changes"
  done <<<"$MANIFEST_NAMES"
}

main() {
  VERDICT="approve"
  : >"$FINDINGS_FILE"

  # The rules of the base commit: a pull request cannot change the rules it is judged by
  read_file_at .github/justice-rules.json "$BASE_SHA" >"$RULES_FILE"

  check_security_label

  # A failed request fails the script: nothing is approved on a list that could not be taken
  # whole, and so is a response with no list of files at all. The comparison names the merge
  # base it diffed from, which is where the old side of every manifest is read
  local comparison_response
  comparison_response=$(gh api "repos/${GITHUB_REPOSITORY}/compare/${BASE_SHA}...${HEAD_SHA}" \
    --jq '{merge_base: .merge_base_commit.sha, files: [.files[] | {filename, previous_filename, status}]}')
  MERGE_BASE=$(jq -er '.merge_base' <<<"$comparison_response")
  COMPARISON=$(jq -c '.files' <<<"$comparison_response")
  if [ "$(jq 'length' <<<"$COMPARISON")" -ge "$COMPARISON_FILE_LIMIT" ]; then
    echo "::error::The comparison lists ${COMPARISON_FILE_LIMIT} files or more and may be cut short. Not analyzing." >&2
    exit 1
  fi
  # Every package.json that is changed, and every one that is renamed away: each has an old side
  # and a new side, and one of them may not exist
  MANIFEST_NAMES=$(jq -r --arg pattern "$MANIFEST_NAME_PATTERN" '[.[] | .filename, .previous_filename | select(. != null and test($pattern))] | unique | .[]' <<<"$COMPARISON")

  # Every workspace file that is changed or renamed away
  WORKSPACE_NAMES=$(jq -r --arg pattern "$WORKSPACE_NAME_PATTERN" '[.[] | .filename, .previous_filename | select(. != null and test($pattern))] | unique | .[]' <<<"$COMPARISON")

  # Every lockfile that is changed or renamed away
  LOCKFILE_NAMES=$(jq -r --arg pattern "$LOCKFILE_NAME_PATTERN" '[.[] | .filename, .previous_filename | select(. != null and test($pattern))] | unique | .[]' <<<"$COMPARISON")

  if [ -z "$MANIFEST_NAMES" ] && [ -z "$WORKSPACE_NAMES" ] && [ -z "$LOCKFILE_NAMES" ]; then
    echo "No package.json changes detected."
    echo "should_comment=false" >>"$GITHUB_OUTPUT"
    exit 0
  fi

  check_blocked_packages
  check_blocked_field_changes
  check_major_updates
  check_workspace_files
  check_lockfiles

  if grep -q 'CAUTION.*Major' "$FINDINGS_FILE" && [ "$VERDICT" = "approve" ]; then
    VERDICT="warn"
  fi

  if [ ! -s "$FINDINGS_FILE" ]; then
    add_finding '🟢 **APPROVED**: Patch/minor update. No blocked patterns detected. Safe to merge after CI passes.\n'
  fi

  echo "should_comment=true" >>"$GITHUB_OUTPUT"
  echo "verdict=${VERDICT}" >>"$GITHUB_OUTPUT"
}

# Run as a script, not when a test sources the functions
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main
fi
