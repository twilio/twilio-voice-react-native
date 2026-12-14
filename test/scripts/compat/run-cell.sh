#!/usr/bin/env bash
# Builds one compatibility matrix cell in CI, from the SDK tarball that the
# pack job uploads. <target> is `expo-<major|latest>` or `bare-<version>`, where
# <version> is an `@react-native-community/template` version or `latest`.
#
# Writes the cell's result line to
# $RUNNER_TEMP/compat-result/<platform>-<target>.json, and turns a failure into
# an error annotation that names the failed stage.
set -uo pipefail

# Defense in depth. The Artifactory OIDC exchange is done by now, and the cell
# installs unpinned packages, so the packages should not inherit a way to mint
# OIDC tokens. A package can still read the variables from a parent process,
# so this only stops a package that dumps its own environment.
unset ACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL

if [ $# -ne 2 ]; then
  echo "usage: run-cell.sh <android|ios> <expo-<major|latest>|bare-<version|latest>>" >&2
  exit 2
fi

PLATFORM="$1"
TARGET="$2"
SCRIPTS="$(cd "$(dirname "$0")/.." && pwd)"
TARBALL="${RUNNER_TEMP}/sdk-tarball/voice-react-native-sdk.tgz"
WORK_DIR="${RUNNER_TEMP}/compat"
RESULT="${RUNNER_TEMP}/compat-result/${PLATFORM}-${TARGET}.json"
COMMON=("$TARBALL" "$WORK_DIR" --platform "$PLATFORM" --build --result "$RESULT" --drop-registry-token)

case "$TARGET" in
  bare-*) node "${SCRIPTS}/bare-matrix.mjs" "${TARGET#bare-}" "${COMMON[@]}" ;;
  expo-*) node "${SCRIPTS}/expo-matrix.mjs" "${TARGET#expo-}" "${COMMON[@]}" ;;
  *)
    echo "::error::Unknown target ${TARGET}. Use expo-<major|latest> or bare-<version|latest>."
    exit 2
    ;;
esac
STATUS=$?

if [ "$STATUS" -ne 0 ] && [ -f "$RESULT" ]; then
  jq -r '"::error title=\(.target) \(.platform)::\(.failure.stage) failed (cause: \(.failure.cause)). \(.failure.message | split("\n")[0])"' "$RESULT"
fi
exit "$STATUS"
