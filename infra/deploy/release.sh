#!/usr/bin/env bash
# The production and drill drivers share the same deploy, verification and recovery order.
set -euo pipefail

sha=$1
driver=$2
baseline=$(bash "$driver" baseline)
read -r previous old_frontend old_version <<< "$baseline"
for revision in "$sha" "$previous" "$old_frontend"; do
  [[ $revision == - || $revision =~ ^[0-9a-f]{40}$ ]] || {
    echo "Invalid deployment state: expected a full commit SHA." >&2
    exit 1
  }
done
[[ $old_version == - || $old_version =~ ^[0-9a-f-]{36}$ ]]

# A staging failure leaves the live release untouched.
bash "$driver" prepare "$sha" "$previous"

if bash "$driver" deploy-frontend "$sha" &&
   bash "$driver" deploy-backend "$sha" &&
   bash "$driver" verify "$sha" "$sha" &&
   bash "$driver" record "$sha"; then
  exit 0
fi

echo "::error::Release $sha failed. Restoring the previous deployment." >&2
restored=true
bash "$driver" restore-backend "$previous" "$sha" || restored=false
bash "$driver" restore-frontend "$old_version" || restored=false
if [[ $restored == true ]] && bash "$driver" verify "$old_frontend" "$previous"; then
  if [[ $previous == - ]]; then
    bash "$driver" clear "$sha"
    if [[ $old_version == - ]]; then
      echo "Stopped the candidate API. There was no previous release to restore."
    else
      echo "Restored the frontend baseline and stopped the candidate API."
    fi
  else
    # Also restore the marker if the deploy failed while confirming its final write.
    bash "$driver" record "$previous" "$old_version"
    echo "Restored and verified both components at $previous."
    if [[ -n ${GITHUB_OUTPUT:-} ]]; then
      echo "rollback_sha=$previous" >> "$GITHUB_OUTPUT"
    fi
  fi
else
  echo "::error::Rollback was not verified. See the production recovery runbook." >&2
fi
exit 1
