#!/usr/bin/env bash
# Checks, just before an approval is given, that the pull request still has the head that was
# judged and, when a base is given, the base the judgement was made against (the rules of the review
# are read at the base). The approvals call it as the last step before they approve: an approval
# that was prepared for a commit or a base the pull request no longer has is not given.
#
# Usage: still-current.sh <pull-request-number> <head-sha> [base-sha]
#   base-sha  empty or absent: the base is not checked (the pull request is not one that a review
#             judged against a base)
# Environment: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT (all set by Actions)
# Output (GITHUB_OUTPUT): current (true or false), reason
#
# A request that fails fails the script, and the step after it does not approve.
set -euo pipefail

emit() {
  echo "current=$1" >>"$GITHUB_OUTPUT"
  echo "reason=$2" >>"$GITHUB_OUTPUT"
  echo "::notice::$2"
}

main() {
  local pr=$1 head_sha=$2 base_sha=${3:-} current current_head current_base
  current=$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${pr}" --jq '.head.sha + " " + .base.sha')
  current_head=${current%% *}
  current_base=${current##* }
  if [ -z "$head_sha" ] || [ "$current_head" != "$head_sha" ]; then
    emit false "The head of the PR is ${current_head}, not the ${head_sha} that was judged. Not approving."
    return 0
  fi
  if [ -n "$base_sha" ] && [ "$current_base" != "$base_sha" ]; then
    emit false "The base of the PR is ${current_base}, not the ${base_sha} the judgement was made against. Not approving."
    return 0
  fi
  emit true "The PR still has the head${base_sha:+ and the base} that were judged."
}

# Run as a script, not when a test sources the functions
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
