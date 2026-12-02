#!/usr/bin/env bash
# Usage: scripts/superseded.sh
# Superseded-run guard of the reconciler, at the start of each job of reconcile.yml: a run whose commit
# (GITHUB_SHA) no longer matches the tip of its branch (GITHUB_REF_NAME: main, or the branch under test), published/ aside,
# is superseded and publishes nothing; the run on the tip does. Record commits only change published/ and start no run, so
# they supersede none. A run that is not superseded takes the records (published/) of the branch's tip: the plan and the push
# read the latest records, which a record commit pushed after the run's commit may have changed (PLAN.md D3). Fetches both
# commits at depth 1: works in a depth-1 checkout of either. Writes superseded=true or false to GITHUB_OUTPUT, and one line to
# GITHUB_STEP_SUMMARY when superseded.
set -euo pipefail

branch="${GITHUB_REF_NAME:?}"
git fetch --quiet --no-tags --depth=1 origin "${GITHUB_SHA}" "+refs/heads/${branch}:refs/remotes/origin/${branch}"
tip="$(git rev-parse "refs/remotes/origin/${branch}")"
# Exit status 1: the commits differ; any other failure fails the job.
status=0
git diff --quiet "${GITHUB_SHA}" "${tip}" -- . ':!published' || status=$?
case "${status}" in
0)
  echo "Not superseded: ${branch} (${tip}) matches this run's commit outside published/."
  # No published/ before the first record commit.
  if git cat-file -e "${tip}:published" 2>/dev/null; then
    git checkout --quiet "${tip}" -- published
    echo "Records: published/ as on ${branch} (${tip})."
  fi
  echo "superseded=false" >>"${GITHUB_OUTPUT}"
  ;;
1)
  message="Superseded: ${branch} changed outside published/ since this run's commit (${GITHUB_SHA}), so nothing is published here; the run on the tip of ${branch} (${tip}) publishes instead."
  echo "${message}"
  echo "superseded=true" >>"${GITHUB_OUTPUT}"
  echo "${message}" >>"${GITHUB_STEP_SUMMARY}"
  ;;
*) exit "${status}" ;;
esac
