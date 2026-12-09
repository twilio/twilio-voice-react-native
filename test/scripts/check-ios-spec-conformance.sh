#!/usr/bin/env bash
# Checks that spec conformance mistakes fail an app's iOS build. Run this script
# after `pod install` and the unsigned Release `xcodebuild` with
# `-derivedDataPath ./build`, so that only the SDK sources rebuild here.
#
# The script edits the SDK source that the app's twilio-voice-react-native pod
# builds from, and rebuilds the pod twice:
#
# 1. With the `voice_getVersion:` export renamed, the rebuild must fail on
#    -Wprotocol.
# 2. With the `onHold` parameter of `call_hold` typed `double`, and the `uuid`
#    parameter of `call_mute` typed `NSMutableString *`, the rebuild must fail
#    on -Wmismatched-parameter-types and on -Wmethod-signatures.
#
# test/scripts/spec_conformance_errors.rb turns those warnings into errors. The
# bare apps call spec_conformance_errors.rb from their Podfiles, and the Expo
# apps call spec_conformance_errors.rb through the
# test/plugins/withSpecConformanceErrors.js plugin. The script restores the SDK
# source on exit. For apps that link the SDK from this repository, the SDK
# source is ios/TwilioVoiceReactNative.mm at the root.
#
# Run this script after any step that uploads or checks the build products,
# because the failed rebuilds leave the SDK pod's products out of date.
#
# <ios-dir> is the app's ios/ folder. <workspace> is the .xcworkspace name.
# Each CI job's build step has the exact `xcodebuild` command for that app.
# The script exits 0 when both checks pass, 1 when a check or the restore
# fails, and 2 on a setup problem. The rebuild logs are in
# <ios-dir>/build/check-ios-spec-conformance-*.log.
#
# Do not edit the SDK source while the script runs, because the restore
# overwrites the SDK source with the backup.
set -uo pipefail

if [ $# -ne 2 ]; then
  echo "usage: check-ios-spec-conformance.sh <ios-dir> <workspace>" >&2
  exit 2
fi
if [ ! -d "$1/$2" ]; then
  echo "::error::$1/$2 does not exist."
  exit 2
fi

IOS_DIR="$1"
WORKSPACE="$2"
POD=twilio-voice-react-native
PODFILE_LOCK="${IOS_DIR}/Podfile.lock"
LOG_PREFIX="${IOS_DIR}/build/check-ios-spec-conformance"
FLAGS=(-Werror=protocol -Werror=method-signatures -Werror=mismatched-parameter-types)

# Each edit replaces literal text on one line of the SDK source.
RENAME_FROM='RCT_EXPORT_METHOD(voice_getVersion:'
RENAME_TO='RCT_EXPORT_METHOD(voice_getVersionRenamedByConformanceCheck:'
PRIMITIVE_FROM='onHold:(BOOL)onHold'
PRIMITIVE_TO='onHold:(double)onHold'
OBJECT_FROM='RCT_EXPORT_METHOD(call_mute:(NSString *)uuid'
OBJECT_TO='RCT_EXPORT_METHOD(call_mute:(NSMutableString *)uuid'

# Podfile.lock gives the SDK pod's path relative to <ios-dir>, under
# EXTERNAL SOURCES.
POD_PATH="$(awk -v pod="  ${POD}:" '
  /^EXTERNAL SOURCES:/ { in_sources = 1; next }
  in_sources && /^[^ ]/ { exit }
  in_sources && $0 == pod { in_pod = 1; next }
  in_pod && /:path:/ { sub(/.*:path: */, ""); gsub(/"/, ""); print; exit }
' "$PODFILE_LOCK" 2>/dev/null)"
if [ -z "$POD_PATH" ]; then
  echo "::error::${PODFILE_LOCK} has no ${POD} path under EXTERNAL SOURCES. Run pod install first."
  exit 2
fi
case "$POD_PATH" in
  /*) SOURCE="${POD_PATH}/ios/TwilioVoiceReactNative.mm" ;;
  *) SOURCE="${IOS_DIR}/${POD_PATH}/ios/TwilioVoiceReactNative.mm" ;;
esac
if [ ! -f "$SOURCE" ]; then
  echo "::error::${SOURCE} does not exist. Check the ${POD} path in ${PODFILE_LOCK}."
  exit 2
fi

for text in "$RENAME_FROM" "$PRIMITIVE_FROM" "$OBJECT_FROM"; do
  count="$(grep -cF -- "$text" "$SOURCE")"
  if [ "$count" != 1 ]; then
    echo "::error::${SOURCE} has ${count} '${text}' lines, expected 1. Update the edits in this script to match the SDK source."
    exit 2
  fi
done

# Without a good backup, an edit below would change the SDK source with nothing
# to restore the SDK source from.
if ! BACKUP="$(mktemp)" || ! cp -p "$SOURCE" "$BACKUP" || ! EDITED="$(mktemp)"; then
  echo "::error::Could not back up ${SOURCE}, so the script left the SDK source untouched."
  if [ -n "${BACKUP:-}" ]; then
    rm -f "$BACKUP"
  fi
  exit 2
fi
reset_source() {
  if ! cp -p "$BACKUP" "$SOURCE"; then
    echo "::error::Could not restore ${SOURCE}. The original is in ${BACKUP}."
    exit 1
  fi
}
restore() {
  reset_source
  rm -f "$BACKUP" "$EDITED"
}
trap restore EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Replaces the <from> text with the <to> text in the SDK source.
edit() {
  if ! awk -v from="$1" -v to="$2" '
      i = index($0, from) { $0 = substr($0, 1, i - 1) to substr($0, i + length(from)) }
      { print }
    ' "$SOURCE" >"$EDITED" || ! cp "$EDITED" "$SOURCE"; then
    echo "::error::Could not replace '$1' in ${SOURCE}."
    exit 2
  fi
}

# Rebuilds the SDK pod with its output in <log>, and sets STATUS.
rebuild() {
  local log="$1" start="$SECONDS"
  (
    cd "$IOS_DIR" &&
      xcodebuild \
        -workspace "$WORKSPACE" \
        -scheme "$POD" \
        -configuration Release \
        -sdk iphoneos \
        -derivedDataPath ./build \
        CODE_SIGNING_ALLOWED=NO \
        CODE_SIGNING_REQUIRED=NO \
        CODE_SIGN_IDENTITY="" \
        CODE_SIGN_ENTITLEMENTS="" \
        build
  ) >"$log" 2>&1
  STATUS=$?
  echo "      the rebuild took $((SECONDS - start))s. The log is ${log}."
}

report_flags() {
  local settings
  settings="$(cd "$IOS_DIR" &&
    xcodebuild -project Pods/Pods.xcodeproj -target "$POD" -configuration Release \
      -showBuildSettings 2>/dev/null)"
  for key in OTHER_CFLAGS OTHER_CPLUSPLUSFLAGS; do
    for flag in "${FLAGS[@]}"; do
      if grep -E "^ *${key} = " <<<"$settings" | grep -qF -- "$flag"; then
        echo "    ${key} has ${flag}"
      else
        echo "    ${key} has no ${flag}"
      fi
    done
  done
}

# Exits unless the last rebuild failed, and <log> has a line with each pair of
# <message> and <warning flag>.
expect_errors() {
  local log="$1" missing=0
  shift
  if [ "$STATUS" = 0 ]; then
    echo "::error::The ${POD} pod built anyway, so the -Werror flags are not on. Check the add_spec_conformance_errors call in a bare app's Podfile, or the withSpecConformanceErrors plugin entry in an Expo app's config."
    report_flags
    exit 1
  fi
  while [ $# -gt 0 ]; do
    if grep -F -- "$1" "$log" | grep -qF -- "$2"; then
      echo "ok    $1 $2"
    else
      echo "::error::The rebuild did not report: $1 $2"
      missing=1
    fi
    shift 2
  done
  if [ "$missing" = 1 ]; then
    echo "The errors:"
    grep -E 'error:' "$log" | sort -u | head -20
    report_flags
    exit 1
  fi
}

mkdir -p "$(dirname "$LOG_PREFIX")"

echo "check 1: rename the voice_getVersion: export in ${SOURCE}"
edit "$RENAME_FROM" "$RENAME_TO"
rebuild "${LOG_PREFIX}-rename.log"
expect_errors "${LOG_PREFIX}-rename.log" \
  "does not conform to protocol 'NativeTwilioVoiceReactNativeSpec'" '[-Werror,-Wprotocol]'
reset_source

echo "check 2: change the onHold and uuid parameter types in ${SOURCE}"
edit "$PRIMITIVE_FROM" "$PRIMITIVE_TO"
edit "$OBJECT_FROM" "$OBJECT_TO"
rebuild "${LOG_PREFIX}-types.log"
expect_errors "${LOG_PREFIX}-types.log" \
  "in implementation of 'call_hold:onHold:resolve:reject:'" '[-Werror,-Wmismatched-parameter-types]' \
  "in implementation of 'call_mute:muted:resolve:reject:'" '[-Werror,-Wmethod-signatures]'
