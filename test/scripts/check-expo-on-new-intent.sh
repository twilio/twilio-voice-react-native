#!/usr/bin/env bash
# Checks an Expo app's Android prebuild output after
# `TEST_EXPO_ON_NEW_INTENT=true yarn run prebuild --clean`: the second plugin's
# `onNewIntent` override is in `MainActivity.kt` exactly once, and the SDK
# plugin still wrote both launcher keys.
#
# Without `--clean`, an override from an earlier prebuild stays in
# `MainActivity.kt`, so the check can pass without the switch.
#
# <android-dir> is the app's android/ folder.
set -uo pipefail

if [ $# -ne 1 ]; then
  echo "usage: check-expo-on-new-intent.sh <android-dir>" >&2
  exit 2
fi
if [ ! -d "$1" ]; then
  echo "::error::$1 is not a directory."
  exit 2
fi

APP="$1/app"
MANIFEST="${APP}/src/main/AndroidManifest.xml"
LAUNCHER_KEYS=(
  com.twilio.voice.launcher_window_flags
  com.twilio.voice.launcher_permission_prompt
)

FAILURES=0
pass() { echo "ok    $1"; }
fail() {
  echo "::error::$1"
  FAILURES=$((FAILURES + 1))
}

MAIN_ACTIVITY=$(find "${APP}/src/main/java" -name MainActivity.kt 2>/dev/null)
if [ -z "$MAIN_ACTIVITY" ]; then
  fail "No MainActivity.kt under ${APP}/src/main/java."
else
  OVERRIDES=$(grep -c 'override fun onNewIntent' "$MAIN_ACTIVITY")
  if [ "$OVERRIDES" = 1 ]; then
    pass "${MAIN_ACTIVITY} overrides onNewIntent once"
  else
    fail "${MAIN_ACTIVITY} overrides onNewIntent ${OVERRIDES} times, expected 1. Check that the prebuild ran with TEST_EXPO_ON_NEW_INTENT=true and --clean."
  fi
fi

if [ ! -f "$MANIFEST" ]; then
  fail "${MANIFEST} does not exist."
else
  for key in "${LAUNCHER_KEYS[@]}"; do
    if grep -qF "android:name=\"${key}\" android:value=\"true\"" "$MANIFEST"; then
      pass "AndroidManifest.xml sets ${key} to true"
    else
      fail "${MANIFEST} does not set ${key} to true, so the SDK plugin did not write the launcher keys."
    fi
  done
fi

if [ "$FAILURES" != 0 ]; then
  echo "${FAILURES} check(s) failed."
  exit 1
fi
echo "all checks passed"
