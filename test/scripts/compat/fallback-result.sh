#!/usr/bin/env bash
# Writes a fail result line for a cell that wrote none, so the report still
# lists the cell. <build-outcome> is the build step's outcome. `skipped` means
# the build step never ran, because an earlier step failed or the job was
# cancelled. Any other outcome means the build step stopped before
# run-cell.sh wrote the line, such as on a timeout.
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: fallback-result.sh <android|ios> <target> <build-outcome>" >&2
  exit 2
fi

PLATFORM="$1"
TARGET="$2"
OUTCOME="$3"
RESULT="${RUNNER_TEMP}/compat-result/${PLATFORM}-${TARGET}.json"

if [ -f "$RESULT" ]; then
  exit 0
fi

if [ "$OUTCOME" = skipped ]; then
  STAGE=setup
  MESSAGE="The build step did not run."
else
  STAGE=build
  MESSAGE="The build step ended as ${OUTCOME} without a result line."
fi

mkdir -p "$(dirname "$RESULT")"
jq -nc \
  --arg target "$TARGET" \
  --arg platform "$PLATFORM" \
  --arg stage "$STAGE" \
  --arg message "$MESSAGE" \
  '{target: $target, platform: $platform, result: "fail",
    failure: {stage: $stage, cause: "no-result", message: $message}}' > "$RESULT"
echo "::error title=${TARGET} ${PLATFORM}::${STAGE} failed (cause: no-result). ${MESSAGE}"
