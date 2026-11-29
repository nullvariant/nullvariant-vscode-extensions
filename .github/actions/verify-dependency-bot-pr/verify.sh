#!/usr/bin/env bash
# Checks through the API, by account id, that a pull request and the author of every one of its
# commits are a dependency bot (Dependabot or Renovate), and reports the head commit that was
# checked. Anything that cannot be checked is not a bot's: a failed request, a failed page of a
# list, an empty list, a commit with no account, a list the API cut short, and a pull request
# whose head is not the head the event (the thing the workflow goes on to analyze) named.
#
# Usage: verify.sh <pull-request-number> <event-head-sha>
# Environment: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT (all set by Actions)
# Output (GITHUB_OUTPUT): is_bot (true or false), head_sha (the checked head, empty unless true)
#
# The ids of the two accounts, as `gh api 'users/dependabot%5Bbot%5D' --jq .id` and
# `gh api 'users/renovate%5Bbot%5D' --jq .id` print them. A login can be spoofed, an id cannot.
set -uo pipefail

readonly DEPENDENCY_BOT_ACCOUNT_IDS="49699333 29139614"
# The most commits the API lists for a pull request: a pull request at the limit was cut short
readonly COMMIT_LIST_LIMIT=250

is_bot_id() {
  local bot_id
  for bot_id in $DEPENDENCY_BOT_ACCOUNT_IDS; do
    if [ "$1" = "$bot_id" ]; then
      return 0
    fi
  done
  return 1
}

# Prints the author's account id of every commit of a pull request, one per line ("none" for a commit
# with no account). Fails when any request of the list fails.
list_commit_author_ids() {
  gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls/$1/commits" --jq '.[] | (.author.id // "none")'
}

# Succeeds only when the list of the commits could be taken whole, is not empty, is not cut short,
# and every author is a dependency bot
all_commit_authors_are_bots() {
  local author_ids author_id count
  author_ids=$(list_commit_author_ids "$1") || return 1
  if [ -z "$author_ids" ]; then
    return 1
  fi
  count=$(printf '%s\n' "$author_ids" | wc -l | tr -d ' ')
  if [ "$count" -ge "$COMMIT_LIST_LIMIT" ]; then
    return 1
  fi
  while IFS= read -r author_id; do
    if ! is_bot_id "$author_id"; then
      return 1
    fi
  done <<<"$author_ids"
  return 0
}

emit() {
  echo "is_bot=$1" >>"$GITHUB_OUTPUT"
  echo "head_sha=$2" >>"$GITHUB_OUTPUT"
}

# Succeeds only when the head the API reports now is the head the event named
head_is_the_events() {
  [ -n "$1" ] && [ "$1" = "$2" ]
}

main() {
  local pr=$1 event_head=$2 pull_request author_id head_sha current_head
  if ! pull_request=$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${pr}" --jq '{author: .user.id, head: .head.sha}'); then
    echo "::notice::The pull request could not be read. It is not taken for a dependency bot's."
    emit false ""
    return 0
  fi
  author_id=$(jq -r '.author' <<<"$pull_request")
  head_sha=$(jq -r '.head' <<<"$pull_request")

  if ! head_is_the_events "$head_sha" "$event_head"; then
    echo "::notice::The head of the PR (${head_sha}) is not the head of the event (${event_head}). Skipping review."
    emit false ""
    return 0
  fi
  if ! is_bot_id "$author_id"; then
    echo "::notice::PR author (account $author_id) is not a dependency bot. Skipping review."
    emit false ""
    return 0
  fi
  if ! all_commit_authors_are_bots "$pr"; then
    echo "::notice::The commits of the PR could not all be taken, or one is not authored by a dependency bot. Skipping review."
    emit false ""
    return 0
  fi
  # The head must not have moved while the commits were listed
  if ! current_head=$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${pr}" --jq '.head.sha') || ! head_is_the_events "$current_head" "$head_sha"; then
    echo "::notice::The head of the PR moved during the check. Skipping review."
    emit false ""
    return 0
  fi

  echo "Verified: the PR and all its commits are authored by a dependency bot, head ${head_sha}"
  emit true "$head_sha"
}

# Run as a script, not when a test sources the functions
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
