#!/usr/bin/env bash
# Verifies one kind of signature or attestation of a release VSIX. Every fixed argument of
# the four verifications lives here and nowhere else: the signer workflow, the commit, the
# OIDC issuer, the predicate types, the lifecycle phases and the Cosign identity.
#
# Usage: verify.sh <provenance|analyzed-sbom|build-sbom|cosign|all|expect-refusal> <source-ref>
#
#   all             the four verifications, in order, until one fails
#   expect-refusal  the four verifications, each of which must be refused for the ref or the
#                   identity (status 3) and for no other reason: the rehearsal runs it with the
#                   ref of a release, to see that a rehearsal cannot pass as one
#
#   source-ref  the ref the VSIX was built for: the release tag in a release, the ref of the
#               run in a rehearsal. It is an argument, never read from the environment.
#
# Environment:
#   VSIX                    path of the VSIX; its attestation bundle is VSIX.intoto.jsonl, its
#                           Cosign bundle is VSIX.bundle, and its two SBOMs are the files of the
#                           same name with .analyzed-sbom.cdx.json and .build-sbom.cdx.json in
#                           place of .vsix (the files that are attached to the release)
#   GITHUB_REPOSITORY       owner/repo, set by Actions
#   GITHUB_SHA              the commit the VSIX was built from, set by Actions
#   GH_TOKEN                token for `gh attestation verify`
#   EXPECTED_RUN_URI_PREFIX optional; with an SBOM kind, only the attestations made by the run
#                           with this URI prefix count (the rehearsal sets it to its own run)
#
# Exit status:
#   0  verified
#   3  refused: the ref, the commit or the identity does not match (the message tells which)
#   1  any other failure (a tool failed, nothing found, the attestation is not what it should be)
#   2  wrong usage
set -uo pipefail

# --- the fixed arguments -------------------------------------------------------------------
readonly OIDC_ISSUER=https://token.actions.githubusercontent.com
readonly ANALYZED_SBOM_PREDICATE_TYPE=https://cyclonedx.org/bom
readonly ANALYZED_SBOM_PHASE=post-build
readonly BUILD_SBOM_PREDICATE_TYPE=https://variant.fit/attestation/cyclonedx-build/v1
readonly BUILD_SBOM_PHASE=build
readonly KINDS="provenance analyzed-sbom build-sbom cosign"

# The messages gh and cosign print when the ref, the commit or the identity differs, as they
# printed them for a release verified with the wrong value:
#   gh:     "expected SourceRepositoryRef to be <wanted>, got <found>"
#   gh:     "expected SourceRepositoryDigest to be <wanted>, got <found>"
#   cosign: "expected SAN value <wanted>, got <found>"
#   cosign: "expected GithubWorkflowSHA to be <wanted>, got <found>"
readonly REFUSED_MESSAGES='expected SourceRepositoryRef to be|expected SourceRepositoryDigest to be|expected SAN value|expected GithubWorkflowSHA to be'

usage() {
  echo "usage: verify.sh <provenance|analyzed-sbom|build-sbom|cosign|all|expect-refusal> <source-ref>" >&2
  exit 2
}

[ "$#" -eq 2 ] || usage
kind=$1
source_ref=$2
[ -n "${VSIX:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ] && [ -n "${GITHUB_SHA:-}" ] || usage
[ -n "$source_ref" ] || usage
# An expected run that is set to nothing would select every run: it is a mistake, not "no filter"
if [ "${EXPECTED_RUN_URI_PREFIX+set}" = set ] && [ -z "$EXPECTED_RUN_URI_PREFIX" ]; then
  usage
fi

signer_workflow="${GITHUB_REPOSITORY}/.github/workflows/build-vsix.yml"
source_digest=$GITHUB_SHA

# Runs a command, keeps its output, and turns its failure into 3 when the message says the ref,
# the commit or the identity differs, and into 1 otherwise
run_checked() {
  local stderr_file status=0
  stderr_file=$(mktemp)
  # The failure is taken in the condition, so that the status is read even where errexit is on
  output=$("$@" 2>"$stderr_file") || status=$?
  if [ "$status" -ne 0 ]; then
    cat "$stderr_file" >&2
    if grep -qE "$REFUSED_MESSAGES" "$stderr_file"; then
      status=3
    else
      status=1
    fi
  fi
  rm -f "$stderr_file"
  return "$status"
}

# shellcheck disable=SC2329 # run_checked calls it through "$@"
gh_verify() {
  gh attestation verify "$VSIX" \
    --repo "$GITHUB_REPOSITORY" \
    --signer-workflow "$signer_workflow" \
    --source-ref "$source_ref" \
    --source-digest "$source_digest" \
    --cert-oidc-issuer "$OIDC_ISSUER" \
    --deny-self-hosted-runners \
    "$@"
}

verify_provenance() {
  run_checked gh_verify --bundle "${VSIX}.intoto.jsonl"
}

# One SBOM attestation, selected by its predicate type: at least one is found, every one found
# has that type and a BOM of the expected lifecycle phase, and the predicate of at least one is,
# as JSON, the very SBOM file that is attached (what is signed is what is published)
verify_sbom() {
  local predicate_type=$1 phase=$2 sbom_file=$3 selected
  run_checked gh_verify --predicate-type "$predicate_type" --format json || return $?
  selected=$output
  if [ -n "${EXPECTED_RUN_URI_PREFIX:-}" ]; then
    selected=$(jq --arg prefix "$EXPECTED_RUN_URI_PREFIX" \
      '[.[] | select(.verificationResult.signature.certificate.runInvocationURI | startswith($prefix))]' <<<"$output") || return 1
  fi
  if ! jq -e --arg type "$predicate_type" --arg phase "$phase" \
    'length > 0 and all(.[]; .verificationResult.statement.predicateType == $type and .verificationResult.statement.predicate.metadata.lifecycles == [{phase: $phase}])' \
    >/dev/null <<<"$selected"; then
    echo "::error::The attestations of predicate type ${predicate_type} are not all a BOM of phase ${phase}, or none was found: $(jq -c '[.[] | {type: .verificationResult.statement.predicateType, phase: .verificationResult.statement.predicate.metadata.lifecycles[0].phase}]' <<<"$selected")" >&2
    return 1
  fi
  if [ ! -f "$sbom_file" ]; then
    echo "::error::The SBOM to attach, ${sbom_file}, is not there to compare with the attestation" >&2
    return 1
  fi
  # The file is one JSON value: a second one added after it, or an empty file, is refused
  if ! jq -e --slurpfile sbom "$sbom_file" '($sbom | length) == 1 and any(.[]; .verificationResult.statement.predicate == $sbom[0])' >/dev/null <<<"$selected"; then
    echo "::error::No attestation of predicate type ${predicate_type} holds the SBOM ${sbom_file}, which must be exactly one JSON value, as its predicate" >&2
    return 1
  fi
}

verify_cosign() {
  run_checked cosign verify-blob "$VSIX" \
    --bundle "${VSIX}.bundle" \
    --certificate-identity "https://github.com/${GITHUB_REPOSITORY}/.github/workflows/build-vsix.yml@${source_ref}" \
    --certificate-oidc-issuer "$OIDC_ISSUER" \
    --certificate-github-workflow-sha "$source_digest"
}

verify_kind() {
  case "$1" in
    provenance) verify_provenance ;;
    analyzed-sbom) verify_sbom "$ANALYZED_SBOM_PREDICATE_TYPE" "$ANALYZED_SBOM_PHASE" "${VSIX%.vsix}.analyzed-sbom.cdx.json" ;;
    build-sbom) verify_sbom "$BUILD_SBOM_PREDICATE_TYPE" "$BUILD_SBOM_PHASE" "${VSIX%.vsix}.build-sbom.cdx.json" ;;
    cosign) verify_cosign ;;
    *) usage ;;
  esac
}

if [ "$kind" = expect-refusal ]; then
  failed=0
  for each in $KINDS; do
    status=0
    refusal_output=$(verify_kind "$each" 2>&1) || status=$?
    if [ "$status" -eq 3 ]; then
      echo "Refused as expected: ${each} for ${source_ref}"
    else
      echo "$refusal_output" >&2
      echo "::error::${each} for ${source_ref} ended with status ${status}, not the refusal (3)" >&2
      failed=1
    fi
  done
  exit "$failed"
fi

if [ "$kind" = all ]; then
  for each in $KINDS; do
    verify_kind "$each" || exit $?
    echo "Verified: ${each} for ${source_ref}"
  done
  exit 0
fi

status=0
verify_kind "$kind" || status=$?
if [ "$status" -eq 0 ]; then
  echo "Verified: ${kind} for ${source_ref}"
fi
exit "$status"
