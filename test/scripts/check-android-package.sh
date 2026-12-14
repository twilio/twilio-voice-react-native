#!/usr/bin/env bash
# Checks a package-check app's release build after `./gradlew assembleRelease`:
# the release APK exists, R8 ran, React Native autolinking registered the SDK
# package, the merged manifest starts the SDK through androidx.startup, R8 kept
# VoiceInitializer by name, and the SDK's Codegen output exists.
#
# <android-dir> is the app's android/ folder. The app's node_modules/ is next to
# <android-dir>.
#
# --no-provider checks a build that removes InitializationProvider. The manifest
# must then have no InitializationProvider.
#
# Needs yq v4 on PATH, and apkanalyzer on PATH or in the Android SDK at
# $ANDROID_HOME.
set -uo pipefail

usage() {
  echo "usage: check-android-package.sh [--no-provider] <android-dir>" >&2
  exit 2
}

NO_PROVIDER=false
if [ "${1:-}" = "--no-provider" ]; then
  NO_PROVIDER=true
  shift
fi
if [ $# -ne 1 ]; then
  usage
fi
if [ ! -d "$1" ]; then
  echo "::error::$1 is not a directory."
  exit 2
fi
if ! command -v apkanalyzer >/dev/null 2>&1; then
  PATH="${ANDROID_HOME:-}/cmdline-tools/latest/bin:${PATH}"
fi
if ! command -v apkanalyzer >/dev/null 2>&1; then
  echo "::error::apkanalyzer is not on PATH or in \$ANDROID_HOME/cmdline-tools/latest/bin."
  exit 2
fi
if ! command -v yq >/dev/null 2>&1; then
  echo "::error::yq is not on PATH."
  exit 2
fi

APP="$1/app"
APK="${APP}/build/outputs/apk/release/app-release.apk"
MAPPING="${APP}/build/outputs/mapping/release/mapping.txt"
PACKAGE_LIST="${APP}/build/generated/autolinking/src/main/java/com/facebook/react/PackageList.java"
CODEGEN="$1/../node_modules/@twilio/voice-react-native-sdk/android/build/generated/source/codegen"
VOICE_INITIALIZER="com.twiliovoicereactnative.VoiceInitializer"

FAILURES=0
pass() { echo "ok    $1"; }
fail() {
  echo "::error::$1"
  FAILURES=$((FAILURES + 1))
}

if [ -f "$APK" ]; then
  pass "${APK} exists"
else
  fail "${APK} does not exist."
fi

# R8 writes a mapping file only when minification ran.
if [ -s "$MAPPING" ]; then
  pass "R8 ran (${MAPPING} exists)"
else
  fail "${MAPPING} is missing or empty, so R8 did not run. Check that minifyEnabled is on for release."
fi

if [ ! -f "$PACKAGE_LIST" ]; then
  fail "${PACKAGE_LIST} does not exist, so React Native autolinking did not run."
# Newer autolinking writes the fully qualified class name.
elif grep -qE 'new (com\.twiliovoicereactnative\.)?TwilioVoiceReactNativePackage\(\)' "$PACKAGE_LIST"; then
  pass "PackageList.java registers TwilioVoiceReactNativePackage"
else
  fail "${PACKAGE_LIST} does not register TwilioVoiceReactNativePackage, so the SDK did not autolink."
fi

for file in \
  "java/com/twiliovoicereactnative/NativeTwilioVoiceReactNativeSpec.java" \
  "jni/TwilioVoiceReactNativeSpec.h" \
  "jni/TwilioVoiceReactNativeSpec-generated.cpp"; do
  if [ -s "${CODEGEN}/${file}" ]; then
    pass "Codegen generated ${file}"
  else
    fail "${CODEGEN}/${file} is missing or empty, so Codegen did not run for the SDK."
  fi
done

if [ -f "$APK" ]; then
  # BSD mktemp ignores TMPDIR without an explicit template.
  if ! WORK="$(mktemp -d "${TMPDIR:-/tmp}/check-android-package.XXXXXX")"; then
    echo "::error::Could not create a temporary directory."
    exit 2
  fi
  trap 'rm -rf "$WORK"' EXIT

  # `yq -p xml` reads one element as an object and repeated elements as an
  # array, so `[...] | flatten` always gives an array.
  VOICE_SERVICES='[.manifest.application.service] | flatten | map(select(. != null and .["+@android:name"] == "com.twiliovoicereactnative.VoiceService")) | length'
  if ! apkanalyzer manifest print "$APK" > "${WORK}/manifest.xml"; then
    fail "apkanalyzer could not print the manifest of ${APK}."
  # The SDK manifest declares VoiceService. Finding VoiceService proves that yq
  # parsed the manifest with these selectors, so a provider count of 0 is real.
  elif [ "$(yq -p xml -oy "$VOICE_SERVICES" "${WORK}/manifest.xml")" != 1 ]; then
    fail "yq did not find com.twiliovoicereactnative.VoiceService in the manifest of ${APK}, so the manifest checks did not run."
  else
    PROVIDERS='[.manifest.application.provider] | flatten | map(select(. != null and .["+@android:name"] == "androidx.startup.InitializationProvider"))'
    GOT_PROVIDERS="$(yq -p xml -oy "${PROVIDERS} | length" "${WORK}/manifest.xml")"
    WANT_PROVIDERS=1
    if $NO_PROVIDER; then
      WANT_PROVIDERS=0
    fi
    if [ "$GOT_PROVIDERS" = "$WANT_PROVIDERS" ]; then
      pass "the manifest has ${GOT_PROVIDERS} InitializationProvider"
    else
      fail "the manifest has ${GOT_PROVIDERS:-an unreadable number of} InitializationProvider, expected ${WANT_PROVIDERS}."
    fi

    if ! $NO_PROVIDER; then
      VALUES="$(yq -p xml -oy "${PROVIDERS}"' | map([.["meta-data"]] | flatten) | flatten | map(select(. != null and .["+@android:name"] == "'"${VOICE_INITIALIZER}"'")) | map(.["+@android:value"] // "<missing>") | .[]' "${WORK}/manifest.xml")"
      COUNT="$(grep -c . <<< "$VALUES")"
      if [ "$COUNT" != 1 ]; then
        fail "InitializationProvider has ${COUNT} ${VOICE_INITIALIZER} meta-data entries, expected 1."
      elif [ "$VALUES" != "androidx.startup" ]; then
        fail "the ${VOICE_INITIALIZER} meta-data value is '${VALUES}', not 'androidx.startup'. InitializationProvider skips any other value without an error."
      else
        pass "the ${VOICE_INITIALIZER} meta-data value is androidx.startup"
      fi
    fi
  fi

  # InitializationProvider loads VoiceInitializer by the name in the meta-data.
  if ! $NO_PROVIDER; then
    if ! apkanalyzer dex packages --defined-only "$APK" > "${WORK}/dex.txt"; then
      fail "apkanalyzer could not list the dex classes of ${APK}."
    elif awk -v class="$VOICE_INITIALIZER" '$1 == "C" && $NF == class { found = 1 } END { exit !found }' "${WORK}/dex.txt"; then
      pass "the dex defines ${VOICE_INITIALIZER}"
    else
      fail "the dex does not define ${VOICE_INITIALIZER} under that name, so R8 removed or renamed the class."
    fi
  fi
fi

if [ "$FAILURES" != 0 ]; then
  echo "${FAILURES} check(s) failed."
  exit 1
fi
echo "all checks passed"
