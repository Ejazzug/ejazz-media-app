/**
 * Tests for the expo-audio patch that keeps the lock screen current
 * (plugins/withEjazzBackgroundMetadata.js).
 *
 * Plain CommonJS, so unlike the lib/*.test.ts files this needs no esbuild step:
 *
 *   cd /opt/ejazz-media/artifacts/ejazz-media-app && node plugins/withEjazzBackgroundMetadata.test.js
 *
 * WHY THIS FILE EXISTS. Every defect this plugin fixes was invisible until a listener saw it
 * on a phone, and the patch itself has two silent failure modes that no compiler catches:
 *
 *   1. An expo-audio upgrade moves an anchor. replaceOnce() throws, which is the good case --
 *      but only if something actually RUNS the patch. Nothing did before this file.
 *   2. replaceOnce() uses String.replace(), which replaces THE FIRST MATCH ONLY. The session
 *      rebuild appears TWICE in AudioControlsService.kt with byte-identical inner lines, so a
 *      single anchor patches one site and leaves the other silently broken. That is a bug that
 *      reads as fixed, builds green, and still shows a finished song on half the code paths.
 *
 * So these assertions are about the PATCHED OUTPUT, not about the patch's source text.
 * The Kotlin itself only compiles on Codemagic (see docs/BUILDS), which is exactly why
 * everything checkable without a compiler is checked here.
 */
const fs = require('node:fs');
const path = require('node:path');
const { patchAudioControlsService } = require('./withEjazzBackgroundMetadata.js');

const SERVICE = path.join(
  __dirname,
  '../node_modules/expo-audio/android/src/main/java/expo/modules/audio/service/AudioControlsService.kt',
);

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; return; }
  fail++;
  console.error(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`);
}

if (!fs.existsSync(SERVICE)) {
  console.error(`SKIP: expo-audio is not installed at ${SERVICE}`);
  process.exit(0);
}

const original = fs.readFileSync(SERVICE, 'utf8');

// The patch must apply at all. A thrown error here is an expo-audio upgrade that moved an
// anchor -- the loud failure the plugin is designed to produce rather than a quiet no-op.
let out;
try {
  out = patchAudioControlsService(original);
  check('the patch applies to the installed expo-audio', true);
} catch (error) {
  check('the patch applies to the installed expo-audio', false, error.message);
  console.error(`\n${pass} passed, ${fail} failed`);
  process.exit(1);
}

const count = (needle) => out.split(needle).length - 1;

// ---------------------------------------------------------------------------------------
// 1. The artwork guard that swallowed the notification repost.
//
// loadArtworkFromUrl() returned without calling its callback when the URL had not changed,
// and in updateMetadataInternal() that callback is the ONLY thing that reposts the
// notification -- so two tracks in a row with the same artwork left the finished song on
// screen. EJazz Radio serves covers/nocover.png for every untagged track and every show, so
// this fired constantly rather than rarely.
check(
  'an unchanged artwork url still gets its callback',
  out.includes('if (url == currentArtworkUrl) {\n      callback(currentArtwork)\n      return\n    }'),
);
check(
  'the callback is handed the artwork already loaded for that url, not null',
  /if \(url == currentArtworkUrl\) \{\s*\n\s*callback\(currentArtwork\)/.test(out),
);
check(
  "the original load path is still there for a url that HAS changed",
  out.includes('artworkLoadJob?.cancel()') && out.includes('BitmapFactory.decodeStream(inputStream)'),
);

// ---------------------------------------------------------------------------------------
// 2. The media session that went deaf once the activity was gone.
//
// sessionMetadataPlayer is cleared before the session is rebuilt and only set again at the end
// of a block that bailed out when React's context was missing -- leaving it null for the whole
// session while audio kept playing, so every later updateMetadata() call did nothing silently.
// A locked phone is precisely when the activity is gone.
check(
  'no session rebuild bails out when react is gone',
  !out.includes('val context = appContext?.reactContext ?: return@launch'),
  'a `?: return@launch` survived -- that site still leaves sessionMetadataPlayer null',
);
check(
  'BOTH session rebuild sites fall back to the service as Context',
  count('appContext?.reactContext ?: this@AudioControlsService') === 2,
  `found ${count('appContext?.reactContext ?: this@AudioControlsService')}, expected 2 ` +
    '(replaceOnce replaces the first match only -- the second site was missed)',
);
check(
  'BOTH session rebuild sites dispatch without needing React to exist',
  count('android.os.Handler(android.os.Looper.getMainLooper()).post {') === 2,
  `found ${count('android.os.Handler(android.os.Looper.getMainLooper()).post {')}, expected 2`,
);
check(
  'both rebuilt sessions still publish themselves',
  count('sessionMetadataPlayer = sessionPlayer') === 2,
);
// The converted blocks were coroutine bodies; a suspend call or a `return@launch` left inside
// one would not compile, and the compiler only runs on Codemagic.
for (const marker of ['android.os.Handler(android.os.Looper.getMainLooper()).post {']) {
  const lines = out.split('\n');
  lines.forEach((line, i) => {
    if (!line.includes(marker)) return;
    let depth = 0, j = i;
    do {
      depth += (lines[j].split('{').length - 1) - (lines[j].split('}').length - 1);
      j++;
    } while (depth > 0 && j < lines.length);
    const body = lines.slice(i, j).join('\n');
    check(
      `the converted block at line ${i + 1} has balanced braces`,
      depth === 0,
    );
    check(
      `the converted block at line ${i + 1} carries no coroutine-only syntax`,
      !/return@launch|withContext\(|\bdelay\(|\.await\(/.test(body),
      'a suspend call or return@launch inside a Handler.post lambda does not compile',
    );
  });
}

// ---------------------------------------------------------------------------------------
// 3. The poll must actually ask the station.
//
// Centova answers this RPC with Cache-Control: max-age=120 -- eight times the poll interval.
// lib/radio.ts was fixed for this on 2026-11-23; the native half was not.
check('the station fetch busts the cache by url', out.includes('val bust = "_ts=" + System.currentTimeMillis()'));
check('the station fetch disables the connection cache', out.includes('useCaches = false'));
check('the station fetch sends no-cache', out.includes('setRequestProperty("Cache-Control", "no-cache")'));
check(
  'every station url carries the cache buster',
  out.includes('&charset=UTF-8&limit=10&" + bust') && out.includes('/api/nowplaying/2?" + bust'),
);

// ---------------------------------------------------------------------------------------
// 4. What earlier sessions fixed must stay fixed.
check(
  'the player is still read on the main thread (the 2026-11-23 wrong-thread fix)',
  out.includes('withContext(Dispatchers.Main) { activePlayer.ref.isPlaying }'),
);
check(
  'the lock-screen flag is still forced when it has been cleared mid-stream',
  // Not pinned to the variable's name: the point is that SOMETHING sets the flag back.
  out.includes('.isActiveForLockScreen = true'),
);
// The first time anything compiled this Kotlin (2026-12-24, once expo-audio was moved off
// its prebuilt AAR) it failed on four nullable receivers: currentPlayer is AudioPlayer?,
// and neither comparing it to currentPlayer nor a true 'playing' narrows it. The narrowing
// now happens once, outside the coroutine, so these three assertions are about a build
// error that reached a release branch because nothing on earth had ever compiled the file.
check(
  'the player is narrowed to a non-null local before the main-thread coroutine',
  out.includes('val target: AudioPlayer = activePlayer'),
);
check(
  'nothing dereferences the nullable player inside the main-thread coroutine',
  !out.includes('activePlayer.isActiveForLockScreen')
    && !out.includes('updateMetadataInternal(activePlayer'),
);
check(
  'the generated Kotlin balances its braces and parentheses',
  (out.match(/{/g) || []).length === (out.match(/}/g) || []).length
    && (out.match(/\(/g) || []).length === (out.match(/\)/g) || []).length,
);
check(
  'the poller still logs with Log.i, which survives a release build',
  out.includes('Log.i("EJazzNowPlaying"'),
);

// ---------------------------------------------------------------------------------------
// 5. The prebuild runs this against an already-patched tree more than once.
check('patching twice changes nothing the second time', patchAudioControlsService(out) === out);
check('the patch never rewrites the file it was given', original !== out && original.length < out.length);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
