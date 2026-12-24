#!/usr/bin/env bash
# Record the runtime fingerprint the installed build shipped, so ship.sh can
# answer "OTA or build?" exactly instead of guessing from changed paths.
#
#   usage: bash tools/ota/record-shipped-fingerprint.sh [--platform android|ios]
#          bash tools/ota/record-shipped-fingerprint.sh [--platform ...] <artifact>
#          bash tools/ota/record-shipped-fingerprint.sh [--platform ...] --hash <40-hex>
#
#   where <artifact> is an .apk or .aab for android, an .ipa for ios.
#
# TWO WAYS, because the owner does not always have the artifact on a machine with
# a shell. A fingerprint is a pure function of the project files, so computing it
# from the commit Codemagic built gives the same answer as reading it out of
# that build -- provided this tree IS that commit, which is why the commit is
# stamped beside it and ship.sh warns when they have drifted apart.
#
# The artifact form is the authoritative one. Use it when in doubt.
#
# PER PLATFORM, since 2026-12-24. There is one fingerprint per platform and they
# are never equal: the Android hash takes in the Gradle projects and the iOS hash
# the Pods, so a single recorded value could only ever be right about one of
# them. A platform with no file recorded yet is not an error -- it means no build
# of that platform is installed anywhere, which is true of iOS until the first
# TestFlight build goes out.
set -euo pipefail
cd "$(dirname "$0")/../.."

PLATFORM="android"
if [ "${1:-}" = "--platform" ]; then
  PLATFORM="${2:?--platform needs android or ios}"
  shift 2
fi
case "$PLATFORM" in
  android|ios) ;;
  *) echo "REFUSING: --platform must be android or ios, not '$PLATFORM'." >&2; exit 2 ;;
esac

OUT="tools/ota/last-shipped-fingerprint.$PLATFORM.txt"
STAMP="tools/ota/last-shipped-fingerprint.$PLATFORM.commit"

HASH=""
SOURCE=""
case "${1:-}" in
  --hash)
    HASH="${2:?--hash needs the 40-character value}"
    SOURCE="supplied by hand"
    ;;
  "")
    command -v npx >/dev/null || { echo "REFUSING: npx is not on PATH." >&2; exit 2; }
    [ -n "${EXPO_TOKEN:-}${EAS_ACCESS_TOKEN:-}" ] || {
      echo "REFUSING: no EXPO_TOKEN. On the box: set -a; . /etc/ejazz-eas.env; set +a" >&2; exit 2; }
    echo "computing this tree's fingerprint (production, $PLATFORM)..."
    HASH="$( ( cd artifacts/ejazz-media-app && npx eas fingerprint:generate --platform "$PLATFORM" \
                 --environment production --json --non-interactive 2>/dev/null ) \
             | python3 -c 'import json,sys
raw=sys.stdin.read(); i=raw.find("{")
print(json.loads(raw[i:]).get("hash","") if i>=0 else "")' )"
    SOURCE="computed from $(git rev-parse --short HEAD)"
    ;;
  *)
    ARTIFACT="$1"
    [ -f "$ARTIFACT" ] || { echo "REFUSING: no such file: $ARTIFACT" >&2; exit 2; }
    case "$ARTIFACT" in
      # expo-updates writes a file literally named "fingerprint" next to the
      # bundle. On Android that is assets/fingerprint; on iOS the build phase
      # (scripts/create-updates-resources-ios.sh) puts it in EXUpdates.bundle,
      # inside the .app, inside Payload/. The glob is quoted so unzip expands it
      # rather than the shell -- the .app's name is the product name, not the
      # slug, and it is not worth hard-coding.
      *.ipa)
        # The extension and --platform must agree BEFORE anything is read: a
        # value extracted from the wrong artifact and filed under the wrong
        # platform is the one failure mode this whole file exists to prevent.
        [ "$PLATFORM" = "ios" ] || { echo "REFUSING: $ARTIFACT is an .ipa, but --platform is $PLATFORM." >&2; exit 2; }
        HASH="$(unzip -p "$ARTIFACT" 'Payload/*.app/EXUpdates.bundle/fingerprint' 2>/dev/null | tr -d '[:space:]')"
        # BUNDLE_FORMAT=deep nests it a level further. Unverified against a real
        # .ipa -- this project has never produced one -- so both are tried and
        # the 40-hex check below is what actually decides.
        [ -n "$HASH" ] || HASH="$(unzip -p "$ARTIFACT" 'Payload/*.app/EXUpdates.bundle/Contents/Resources/fingerprint' 2>/dev/null | tr -d '[:space:]')"
        ;;
      *.apk|*.aab)
        [ "$PLATFORM" = "android" ] || { echo "REFUSING: $ARTIFACT is an Android artifact, but --platform is $PLATFORM." >&2; exit 2; }
        HASH="$(unzip -p "$ARTIFACT" assets/fingerprint 2>/dev/null | tr -d '[:space:]')"
        ;;
      *)
        echo "REFUSING: $ARTIFACT is not an .apk, .aab or .ipa." >&2; exit 2 ;;
    esac
    SOURCE="read out of $(basename "$ARTIFACT")"
    ;;
esac

HASH="$(printf '%s' "$HASH" | tr -d '[:space:]')"
# A fingerprint is 40 hex characters. Anything else is a mistake worth catching
# here: a wrong value in this file is worse than an empty one, because ship.sh
# would then confidently say "an OTA carries this" when it does not.
case "$HASH" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]\
[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]\
[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]\
[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
  *) echo "REFUSING: '$HASH' is not a 40-character fingerprint ($SOURCE, $PLATFORM)." >&2; exit 1 ;;
esac

printf '%s\n' "$HASH" > "$OUT"
printf '%s  %s  %s\n' "$(git rev-parse --short HEAD)" "$(date -u +%Y-%m-%dT%H:%MZ)" "$SOURCE" > "$STAMP"
echo "recorded ($PLATFORM): $HASH"
echo "  $SOURCE"
echo "  -> $OUT"
echo
echo "ship.sh will now say OTA or build exactly for $PLATFORM, instead of guessing"
echo "from changed paths."
