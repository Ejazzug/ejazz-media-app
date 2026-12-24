#!/usr/bin/env bash
# Refuse to publish an update no installed app would accept.
#
#   usage: tools/ota/check-fingerprint.sh <branch> <environment> [platform] [--if-recorded]
#   env:   OTA_EXPECTED_FINGERPRINT       optional; the hash read out of the
#                                         android artifact actually installed
#          OTA_EXPECTED_FINGERPRINT_IOS   the same, for the installed .ipa
#
# PLATFORM defaults to android, so every existing caller behaves exactly as
# before. There is one fingerprint per platform and they are never equal -- the
# android hash takes in the Gradle projects, the ios hash the Pods -- so a single
# check could only ever be right about one of them.
#
# --if-recorded makes a platform with NO reference at all (no operator value, no
# registered EAS build, no recorded file) pass with a note instead of refusing.
# That is the honest reading for a platform with nothing installed anywhere: the
# bundle `eas update` publishes for it reaches nobody, which is harmless, and is
# true of iOS until the first TestFlight build goes out. It is NOT a way to skip
# the check once a build exists -- the moment a reference is recorded, the
# comparison is made and can refuse.
#
# With runtimeVersion.policy = "fingerprint" an update is only ever offered to a
# binary whose native fingerprint matches. That is the safety property -- a JS
# update needing a native module an older install lacks reaches nobody instead
# of crashing it. The cost is that a mismatch is a SILENT no-op: the publish
# succeeds, reports success, and no phone ever sees it. For a workflow whose
# entire purpose is to ship a fix, silent success is the worst outcome, so this
# compares the two and refuses rather than letting it pass unnoticed.
#
# Writes CURRENT_FINGERPRINT to $CM_ENV when running under Codemagic, so the
# publish step can assert that what landed carries the runtime it expected.
set -euo pipefail

BRANCH="${1:?usage: check-fingerprint.sh <branch> <environment> [platform]}"
ENVIRONMENT="${2:?usage: check-fingerprint.sh <branch> <environment> [platform]}"
PLATFORM="android"
IF_RECORDED=0
shift 2
while [ $# -gt 0 ]; do
  case "$1" in
    android|ios) PLATFORM="$1" ;;
    --if-recorded) IF_RECORDED=1 ;;
    *) echo "REFUSING: unknown argument '$1'." >&2; exit 2 ;;
  esac
  shift
done

# Per-platform names, with the android ones kept exactly as they were:
# codemagic.yaml documents OTA_EXPECTED_FINGERPRINT by that name, and the publish
# step asserts on CURRENT_FINGERPRINT.
if [ "$PLATFORM" = "ios" ]; then
  EXPECTED="${OTA_EXPECTED_FINGERPRINT_IOS:-}"
  CURRENT_VAR="CURRENT_FINGERPRINT_IOS"
else
  EXPECTED="${OTA_EXPECTED_FINGERPRINT:-}"
  CURRENT_VAR="CURRENT_FINGERPRINT"
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$HERE/../../artifacts/ejazz-media-app" && pwd)"
cd "$APP_DIR"

# eas-cli prints an "Environment variables ... loaded" banner on STDOUT even with
# --json, so JSON.parse on the whole stream throws and the hash comes back empty.
# Verified 2026-11-12. Skip to the first brace/bracket rather than trusting the
# stream to start with one.
read_hash() {
  node -e '
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      try { const i=s.indexOf("{"); console.log(i<0?"":(JSON.parse(s.slice(i)).hash||"")); }
      catch (e) { console.log(""); }
    });'
}
# Pick the newest FINISHED build that lands on the target channel. `--channel`
# looked like the obvious filter but returns nothing for this project -- EAS has
# no channel recorded against these builds, verified 2026-11-12 -- and
# `--build-profile "$BRANCH"` would silently miss a binary built with the
# `preview-aab` or `production-apk` profile. So the channel-to-profile mapping is
# read from eas.json, which is where it is actually defined, and the filtering
# happens here.
read_build_fingerprint() {
  TARGET_CHANNEL="$1" node -e '
    const eas = require("./eas.json");
    const want = process.env.TARGET_CHANNEL;
    const profiles = Object.entries(eas.build || {})
      .filter(([, p]) => p && p.channel === want)
      .map(([name]) => name);
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      try {
        const i=s.indexOf("[");
        const rows=i<0?[]:JSON.parse(s.slice(i));
        const mine=(rows||[])
          .filter(b => b && b.status === "FINISHED" && profiles.includes(b.buildProfile))
          .sort((a,b) => String(b.completedAt||"").localeCompare(String(a.completedAt||"")));
        const b=mine[0];
        if (!b) { console.log(""); process.exit(0); }
        console.log(((b.fingerprint||{}).hash)||"");
        console.error("    newest build on channel \"" + want + "\": v" + b.appVersion +
                      " (" + b.appBuildVersion + ") profile=" + b.buildProfile +
                      " built " + String(b.completedAt||"").slice(0,10));
      } catch (e) { console.log(""); }
    });'
}

CURRENT="$(eas fingerprint:generate --platform "$PLATFORM" \
             --environment "$ENVIRONMENT" --json --non-interactive | read_hash)"

# Scoped to the TARGET CHANNEL, not merely the newest build of any profile.
# Unscoped, a production publish measures itself against whatever was built
# last, which is routinely a preview APK. That comparison happens to pass today
# only because eas.json is hashed as a whole file, so the fingerprint does not
# vary by build profile -- an accident, not a guarantee, and not something to
# rest a production gate on.
LATEST="$(eas build:list --platform "$PLATFORM" --limit 30 \
            --non-interactive --json | read_build_fingerprint "$BRANCH")"

echo "--- runtime check: branch=$BRANCH platform=$PLATFORM"
echo "current project fingerprint        : ${CURRENT:-(could not compute)}"
echo "newest registered build on channel : ${LATEST:-(none recorded on EAS)}"

if [ -z "$CURRENT" ]; then
  echo "REFUSING: could not compute this project's $PLATFORM fingerprint. Nothing was published."
  exit 1
fi

if [ -n "${CM_ENV:-}" ]; then
  echo "$CURRENT_VAR=$CURRENT" >> "$CM_ENV"
fi

# An operator-supplied hash is a BETTER reference than EAS's record, not a way
# of switching the check off. `eas build --local` builds are never registered on
# EAS, so for a locally built binary the server has nothing to compare with --
# but the artifact itself does:
#
#     unzip -p app-release.apk assets/fingerprint
#
# Pass that value as OTA_EXPECTED_FINGERPRINT and the check still runs, just
# against the thing that is genuinely installed.
if [ -n "$EXPECTED" ]; then
  echo "operator-supplied fingerprint      : $EXPECTED"
  if [ "$CURRENT" != "$EXPECTED" ]; then
    echo
    echo "REFUSING: this commit fingerprints to $CURRENT, but the installed"
    echo "binary you named is $EXPECTED. Installed apps would"
    echo "ignore this update entirely. Either publish the commit that matches"
    echo "that binary, or build a new one. Nothing was published."
    exit 1
  fi
  echo "ok      matches the operator-supplied installed-binary fingerprint"
  exit 0
fi

if [ -n "$LATEST" ] && [ "$CURRENT" = "$LATEST" ]; then
  echo "ok      matches the newest registered build on the '$BRANCH' channel"
  exit 0
fi

# THE RECORDED FINGERPRINT, when EAS has nothing. Every build of this project is
# made with `eas build --local`, which EAS never registers, so the check above
# finds no build on any channel and refuses -- correctly, but every single time,
# and the only way past it was to paste OTA_EXPECTED_FINGERPRINT by hand on each
# run (which is exactly what happened on 2026-11-23). The repo already knows the
# answer: tools/ota/record-shipped-fingerprint.sh writes the hash of the build
# that is installed, next to the commit it was taken from. So read it.
#
# This is the same reference as the variable above, just remembered instead of
# retyped, and it is the LAST resort: an operator-supplied value wins, and so
# does a real EAS record. A recorded hash that has gone stale -- because
# something native moved after it was written -- makes this refuse, which is the
# behaviour we want from a stale reference.
RECORDED_FILE="$HERE/last-shipped-fingerprint.$PLATFORM.txt"
if [ -f "$RECORDED_FILE" ]; then
  RECORDED="$(tr -d '[:space:]' < "$RECORDED_FILE")"
  STAMP="$(cat "$HERE/last-shipped-fingerprint.$PLATFORM.commit" 2>/dev/null || true)"
  if [ -n "$RECORDED" ]; then
    echo "recorded installed-build fingerprint: $RECORDED"
    [ -n "$STAMP" ] && echo "    recorded at: $STAMP"
    if [ "$CURRENT" = "$RECORDED" ]; then
      echo "ok      matches the recorded fingerprint of the installed build"
      exit 0
    fi
    echo
    echo "REFUSING: this commit fingerprints to $CURRENT, but the build recorded"
    echo "as installed is $RECORDED. Either something native changed since that"
    echo "build -- in which case this needs a BUILD, not an update -- or the"
    echo "recording is out of date. Installed apps would ignore this update."
    echo
    echo "If a newer build is installed, record it and try again:"
    echo "    bash tools/ota/record-shipped-fingerprint.sh --platform $PLATFORM"
    echo "    bash tools/ota/record-shipped-fingerprint.sh --platform $PLATFORM <artifact>"
    echo
    echo "Nothing was published."
    exit 1
  fi
fi

echo
if [ "$IF_RECORDED" = "1" ] && [ -z "$LATEST" ]; then
  # Both conditions, not just the flag. The operator value and the recorded file
  # each return above when present, so reaching here means neither exists -- but
  # a build registered on EAS is still a real reference, and if it disagrees with
  # this commit the refusal below is correct and must not be skipped. Requiring
  # $LATEST to be empty is what keeps --if-recorded a statement about "nothing is
  # installed" rather than a way of ignoring an answer we do not like.
  echo "no $PLATFORM reference of any kind -- no operator-supplied hash, no build"
  echo "registered on EAS, no recorded file. Nothing of this platform is known to"
  echo "be installed anywhere, so the $PLATFORM half of this publish can reach"
  echo "nobody and cannot break anybody. Passing on --if-recorded."
  echo
  echo "Once an installed $PLATFORM build exists, record it and this starts checking:"
  echo "    bash tools/ota/record-shipped-fingerprint.sh --platform $PLATFORM"
  exit 0
fi

if [ -z "$LATEST" ]; then
  echo "REFUSING: EAS has no registered build for the '$BRANCH' channel, so there"
  echo "is nothing to compare this commit against. Note that \`eas build --local\`"
  echo "builds are never registered on EAS, so a binary can be installed and in"
  echo "the store while EAS has no record of it."
else
  echo "REFUSING: this commit fingerprints to $CURRENT, but the newest registered"
  echo "build for the '$BRANCH' channel is $LATEST. Installed apps would ignore"
  echo "this update -- the publish would succeed and reach nobody."
fi
echo
echo "Resolve it one of two ways, both deliberate:"
echo "  * build a matching binary for this channel, then publish; or"
echo "  * record the fingerprint of the binary that IS installed, once -- every"
echo "    later run then reads it from the repo instead of asking:"
echo "      bash tools/ota/record-shipped-fingerprint.sh --platform $PLATFORM"
echo "      bash tools/ota/record-shipped-fingerprint.sh --platform $PLATFORM <artifact>"
echo "    or set OTA_EXPECTED_FINGERPRINT for this one run only."
echo
echo "Nothing was published."
exit 1
