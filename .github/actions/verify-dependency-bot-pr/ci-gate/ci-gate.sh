#!/usr/bin/env bash
# Decides whether the approval that follows a passing CI run may be given. The pull request of a
# dependency bot (Dependabot or Renovate, by account id) is approved only when Justice's dependency
# review judged the very commit CI passed on, against the base the pull request has now (the rules
# are read at the base), and the judgement was approve or security. Anything
# else is not approved: no review of that commit (it did not run, or is still running, or the
# commit is newer than the review), warn, block, manual, a review that failed. The pull request of
# anyone else is not the concern of this gate and passes it unchanged: what approves it is a matter
# of its own.
#
# The judgement is read from the comment Justice leaves on the pull request. It opens with a mark
# that names the commit, the base the rules were read at, and the verdict:
#   <!-- justice-verdict: sha=<40 hex digits> base=<40 hex digits> verdict=<word> -->
# Only a comment by the account nullvariant-justice[bot] (a login only a GitHub App can have, so no
# user can write as it, and a comment of a user that quotes the mark is not read) counts, and only
# a mark whose sha is the one asked about. Every such mark must name the base the pull request has
# now, say approve or security, and there must be one. A mark of another form, such as one with no
# base, is not read. Anyone who can edit another's comment on the repository could change a mark, but
# anyone who can can also approve and merge, so the mark is not a boundary against them.
#
# Usage: ci-gate.sh <pull-request-number> <tested-sha>
# Environment: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT (all set by Actions)
# Output (GITHUB_OUTPUT): may_approve (true or false), reason, and base_sha (the base the verdicts were
# checked against, for a dependency bot's pull request that may be approved; empty otherwise): the
# approval checks again, just before it is given, that the pull request still has that base
#
# A request that fails fails the script, and the step after it does not approve.
set -euo pipefail

# The account ids of the dependency bots come from the one place that holds them
# shellcheck source=../verify.sh
source "$(dirname "${BASH_SOURCE[0]}")/../verify.sh"

readonly JUSTICE_LOGIN='nullvariant-justice[bot]'

# Prints the base and the verdict of every mark for the commit in the comments of the pull request,
# one per line, tab separated
verdicts_for_commit() {
  local pr=$1 sha=$2 comments
  comments=$(gh api --paginate "repos/${GITHUB_REPOSITORY}/issues/${pr}/comments" \
    --jq ".[] | select(.user.login == \"${JUSTICE_LOGIN}\" and .user.type == \"Bot\") | {body}") || return 1
  jq -r --arg sha "$sha" '
    (.body | capture("\\A<!-- justice-verdict: sha=(?<sha>[0-9a-f]{40}) base=(?<base>[0-9a-f]{40}) verdict=(?<verdict>[a-z]+) -->")? // empty)
    | select(.sha == $sha)
    | .base + "\t" + .verdict' <<<"$comments"
}

# Succeeds when there is at least one verdict and every one is approve or security
all_verdicts_approve() {
  local verdicts=$1 verdict count=0
  while IFS= read -r verdict; do
    [ -z "$verdict" ] && continue
    count=$((count + 1))
    if [ "$verdict" != approve ] && [ "$verdict" != security ]; then
      return 1
    fi
  done <<<"$verdicts"
  [ "$count" -gt 0 ]
}

# Succeeds when every base in the list (one per line) is the base given
all_bases_are() {
  local bases=$1 expected=$2 base
  while IFS= read -r base; do
    [ -z "$base" ] && continue
    if [ "$base" != "$expected" ]; then
      return 1
    fi
  done <<<"$bases"
}

emit() {
  echo "may_approve=$1" >>"$GITHUB_OUTPUT"
  echo "reason=$2" >>"$GITHUB_OUTPUT"
  echo "base_sha=${3:-}" >>"$GITHUB_OUTPUT"
  echo "::notice::$2"
}

main() {
  local pr=$1 tested_sha=$2 pull_request author_id head_sha base_sha marks verdicts bases
  pull_request=$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${pr}" --jq '{author: .user.id, head: .head.sha, base: .base.sha}')
  author_id=$(jq -r '.author' <<<"$pull_request")
  head_sha=$(jq -r '.head' <<<"$pull_request")
  base_sha=$(jq -r '.base' <<<"$pull_request")

  if [ -z "$tested_sha" ] || [ "$head_sha" != "$tested_sha" ]; then
    emit false "The head of the PR (${head_sha}) is not the commit CI passed on (${tested_sha})."
    return 0
  fi
  if ! is_bot_id "$author_id"; then
    emit true "The PR is not a dependency bot's: the dependency review does not apply to it."
    return 0
  fi

  marks=$(verdicts_for_commit "$pr" "$tested_sha")
  if [ -z "$marks" ]; then
    emit false "Justice has no dependency verdict for ${tested_sha}: the review did not run, has not finished, or is of another commit."
    return 0
  fi
  bases=$(cut -f1 <<<"$marks")
  verdicts=$(cut -f2 <<<"$marks")
  # The rules are read at the base: a review made against another base is not a review of this one
  if [ -z "$base_sha" ] || [ "$base_sha" = null ] || ! all_bases_are "$bases" "$base_sha"; then
    emit false "Justice's dependency review of ${tested_sha} was made against another base than the one the PR has now (${base_sha})."
    return 0
  fi
  if all_verdicts_approve "$verdicts"; then
    emit true "Justice's dependency review of ${tested_sha} is approve or security." "$base_sha"
  else
    emit false "Justice's dependency review of ${tested_sha} is not approve or security ($(tr '\n' ' ' <<<"$verdicts"))."
  fi
}

# Run as a script, not when a test sources the functions
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
