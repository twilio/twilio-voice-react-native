#!/usr/bin/env bash
# Prints a markdown table of the compatibility result lines in <result-dir>,
# and writes the lines to <out-json> as one JSON array.
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: report.sh <result-dir> <out-json>" >&2
  exit 2
fi

shopt -s nullglob
FILES=("$1"/*.json)
if [ ${#FILES[@]} -eq 0 ]; then
  echo '[]' > "$2"
else
  jq -s 'sort_by(.platform, .target)' "${FILES[@]}" > "$2"
fi

echo "## Compatibility matrix"
echo
echo "| Target | Platform | Expo | React Native | Result | Failed stage | Cause | Seconds |"
echo "| --- | --- | --- | --- | --- | --- | --- | --- |"
jq -r '.[] | "| \(.target) | \(.platform) | \(.expo // "-") | \(.reactNative // "-") | \(.result) | \(.failure.stage // "-") | \(.failure.cause // "-") | \(.seconds) |"' "$2"
echo
# A cell that timed out or was cancelled writes no result line.
echo "$(jq length "$2") cells wrote a result line. A missing cell timed out or was cancelled."
