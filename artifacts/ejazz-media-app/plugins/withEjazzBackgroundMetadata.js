const path = require('node:path');
const fs = require('node:fs/promises');
const { withDangerousMod } = require('expo/config-plugins');

function replaceOnce(source, needle, replacement, label) {
  if (source.includes(replacement)) return source;
  if (!source.includes(needle)) {
    throw new Error(`EJazz background metadata plugin could not find ${label} in expo-audio.`);
  }
  return source.replace(needle, replacement);
}

function patchAudioControlsService(source) {
  source = replaceOnce(
    source,
    'import kotlinx.coroutines.launch',
    'import kotlinx.coroutines.launch\nimport kotlinx.coroutines.delay\nimport kotlinx.coroutines.withContext\nimport android.util.Log\nimport org.json.JSONObject\nimport java.net.HttpURLConnection',
    'coroutine imports',
  );
  source = replaceOnce(
    source,
    '  private var artworkLoadJob: Job? = null',
    '  private var artworkLoadJob: Job? = null\n  private var stationMetadataPollingJob: Job? = null',
    'service state fields',
  );

  const pollingMethods = `  private fun stopStationMetadataPolling() {
    stationMetadataPollingJob?.cancel()
    stationMetadataPollingJob = null
  }

  private fun startStationMetadataPolling() {
    if (stationMetadataPollingJob?.isActive == true) return
    stationMetadataPollingJob = scope.launch {
      while (isActive) {
        try {
          val activePlayer = currentPlayer
          val metadata = currentMetadata
          // THE PLAYER MAY ONLY BE TOUCHED FROM THE MAIN THREAD. The service scope is
          // Dispatchers.IO, and ExoPlayer's verifyApplicationThread() throws
          // "Player is accessed on the wrong thread" for a read as innocent as
          // isPlaying. The catch below swallowed that exception every 15 seconds, so
          // the loop ran for the whole session and never once updated the lock screen
          // -- which is why the only thing that refreshed it was a push waking the JS
          // side, where this all happens on the main thread anyway (owner, 2026-11-23:
          // *"lock screen still doesn't update, but when i send a notification it
          // updates"*). The fetch stays on IO; only the read hops.
          val playing = if (activePlayer != null) {
            withContext(Dispatchers.Main) { activePlayer.ref.isPlaying }
          } else {
            false
          }
          // LOGGED FOR REAL, with Log.i rather than console.log. A release build does not
          // bridge JS console output into logcat, so every line the JS side prints about
          // this is invisible on the owner's phone -- which is how 2026-11-23 was spent
          // hunting for lines that could never appear. These survive a release build.
          Log.i("EJazzNowPlaying", "tick playing=" + playing +
            " player=" + (if (activePlayer != null) "yes" else "null") +
            " metadata=" + (if (metadata != null) "yes" else "null") +
            " session=" + (if (sessionMetadataPlayer != null) "yes" else "NULL") +
            " active=" + (activePlayer?.isActiveForLockScreen ?: false))
          if (playing && metadata != null) {
            val latest = fetchStationMetadata(metadata)
            Log.i("EJazzNowPlaying", "fetched=" + (latest?.title ?: "(nothing)"))
            if (latest != null && activePlayer != null && activePlayer == currentPlayer) {
              // NARROWED HERE, not inside the lambda. activePlayer is AudioPlayer? and
              // nothing below narrows it: comparing it to currentPlayer sets one nullable
              // against another and proves nothing, and a true 'playing' is a fact about a
              // Boolean, not about this reference. Every use of it inside the coroutine
              // below was therefore a nullable receiver -- four errors that would have
              // failed :expo-audio:compileReleaseKotlin, which NOTHING had ever run: this
              // patch has only ever been applied to source that was then replaced by the
              // prebuilt AAR. Binding a non-null local also removes any question of
              // whether a smart cast survives being captured by the lambda.
              val target: AudioPlayer = activePlayer
              // Main dispatcher directly, NOT appContext?.mainQueue: appContext can be null
              // once the activity is gone, and that made this update silently do nothing,
              // which is exactly when the lock screen needs it (app in the background).
              launch(Dispatchers.Main) {
                if (target == currentPlayer && target.ref.isPlaying) {
                  // THE FLAG, FORCED. AudioPlayer.updateLockScreenMetadata returns without
                  // a word when isActiveForLockScreen is false, and the service clears that
                  // flag on its own in two places (clearSessionInternal, and the first lines
                  // of setPlayerOptions before it sets it again). If it has been cleared
                  // while the stream is still playing, every later metadata update -- from
                  // here AND from the JS side -- is dropped silently, which is exactly the
                  // owner's report: the song moves in the app and the lock screen does not.
                  // Setting it costs nothing when it is already true.
                  if (!target.isActiveForLockScreen) {
                    Log.w("EJazzNowPlaying", "lock screen flag was FALSE while playing; setting it")
                    target.isActiveForLockScreen = true
                  }
                  val before = currentMetadata?.title
                  updateMetadataInternal(target, latest)
                  // Square brackets, not escaped quotes. This string is written inside a JS
                  // template literal and then again inside Kotlin: a backslash-quote here
                  // survives Python, is unescaped by JS, and reaches the compiler as a bare
                  // quote -- which produced "pushed "" + ..." and would have failed the build
                  // four minutes in. Verified by running the patch, not by reading it.
                  Log.i("EJazzNowPlaying", "pushed [" + (before ?: "") + "] -> [" +
                    (currentMetadata?.title ?: "") + "] session=" +
                    (if (sessionMetadataPlayer != null) "yes" else "NULL"))
                }
              }
            }
          }
        } catch (error: Exception) {
          Log.w("EJazzNowPlaying", "Background station metadata refresh failed", error)
        }
        delay(15_000L)
      }
    }
  }

  // The programme on air now, from the Control Room line-up. Blank on any failure or when
  // nothing is scheduled, so a hiccup here never costs the song update itself.
  private fun fetchOnAirShow(stationKey: String): String {
    return try {
      val connection = (URL("https://control.ejazzug.com/api/shows/on-air?station=" + stationKey).openConnection() as HttpURLConnection).apply {
        connectTimeout = 5_000
        readTimeout = 5_000
        setRequestProperty("Accept", "application/json")
        setRequestProperty("User-Agent", "EJazzMediaApp/0.1.0")
      }
      try {
        if (connection.responseCode !in 200..299) return ""
        val root = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        if (root.isNull("show")) "" else root.optString("show").trim()
      } finally {
        connection.disconnect()
      }
    } catch (error: Exception) {
      ""
    }
  }

  private fun fetchStationMetadata(metadata: Metadata): Metadata? {
    val station = metadata.albumTitle?.trim()?.lowercase() ?: return null
    // A DIFFERENT URL EVERY TIME, for the same reason lib/radio.ts does it on the JS side.
    // Centova answers this RPC with Cache-Control: max-age=120 (measured again 2026-12-14),
    // which is EIGHT TIMES this loop's interval -- so any response cache in the process can
    // serve a two-minute-old song to a fifteen-second poll. The JS half was fixed for this
    // on 2026-11-23 and this half never was.
    val bust = "_ts=" + System.currentTimeMillis()
    val url = when (station) {
      "ejazz radio" ->
        "https://eu1.reliastream.com:2199/external/rpc.php?m=recenttracks.get&username=ejazzug&charset=UTF-8&limit=10&" + bust
      "ejazz xtra" -> "https://stream.ejazzug.com/api/nowplaying/2?" + bust
      else -> return null
    }
    val connection = (URL(url).openConnection() as HttpURLConnection).apply {
      connectTimeout = 8_000
      readTimeout = 8_000
      // useCaches = false belongs with the cache-busting parameter above: the parameter
      // defeats a cache that keys on the URL, this defeats one that was installed on the
      // connection itself. Neither alone is enough to be sure the poll actually asked.
      useCaches = false
      setRequestProperty("Accept", "application/json")
      setRequestProperty("Cache-Control", "no-cache")
      setRequestProperty("Pragma", "no-cache")
      setRequestProperty("User-Agent", "EJazzMediaApp/0.1.0")
    }

    try {
      if (connection.responseCode !in 200..299) return null
      val payload = connection.inputStream.bufferedReader().use { it.readText() }
      val root = JSONObject(payload)
      val title: String
      val artist: String
      var artworkUrl = metadata.artworkUrl
      if (station == "ejazz radio") {
        val track = root.optJSONArray("data")?.optJSONArray(0)?.optJSONObject(0) ?: return null
        title = track.optString("title").trim()
        artist = track.optString("artist").trim()
        track.optString("image").trim().takeIf { it.startsWith("https://") }?.let {
          artworkUrl = URL(it)
        }
      } else {
        // AzuraCast: one payload, and song.art is already an absolute URL -- nothing to
        // build from a station id and a cache-busting timestamp any more.
        val song = root.optJSONObject("now_playing")?.optJSONObject("song") ?: return null
        var songTitle = song.optString("title").trim()
        var songArtist = song.optString("artist").trim()
        if (songArtist.isEmpty()) {
          // Untagged files carry "Artist - Title" (or "Artist- Title") in the title
          // alone. Same idea as splitCombinedTitle() in lib/radio.ts, kept deliberately
          // simple here: this Kotlin only compiles on Codemagic.
          val combined = songTitle.ifEmpty { song.optString("text").trim() }
          var cut = combined.indexOf(" - ")
          var skip = 3
          if (cut <= 0) {
            cut = combined.indexOf("- ")
            skip = 2
          }
          if (cut > 0) {
            songArtist = combined.substring(0, cut).trim()
            songTitle = combined.substring(cut + skip).trim()
          } else {
            songTitle = combined
          }
        }
        title = songTitle
        artist = songArtist
        song.optString("art").trim().takeIf { it.startsWith("https://") }?.let {
          artworkUrl = URL(it)
        }
      }
      if (title.isEmpty() && artist.isEmpty()) return null
      // Same wording as lib/lockScreen.ts: line 1 "Song - Artist", line 2 "EJazz Media App
      // - station - show on air" (show left out when the Control Room has none).
      val stationName = metadata.albumTitle?.trim().orEmpty()
      val show = fetchOnAirShow(if (station == "ejazz radio") "radio" else "xtra")
      val line1 = if (title.isNotEmpty() && artist.isNotEmpty()) title + " - " + artist else title.ifEmpty { artist }
      val line2 = listOf("EJazz Media App", stationName, show).filter { it.isNotEmpty() }.joinToString(" \u00B7 ")
      return Metadata(line1, line2, metadata.albumTitle, artworkUrl)
    } finally {
      connection.disconnect()
    }
  }

`;
  source = replaceOnce(
    source,
    '  private fun setActivePlayerInternal(',
    pollingMethods + '  private fun setActivePlayerInternal(',
    'metadata polling insertion point',
  );
  source = replaceOnce(
    source,
    '    player?.isActiveForLockScreen = true',
    '    player?.isActiveForLockScreen = true\n    if (player != null) startStationMetadataPolling() else stopStationMetadataPolling()',
    'lock-screen activation',
  );
  source = replaceOnce(
    source,
    '  private fun clearSessionInternal() {\n    currentPlayer?.isActiveForLockScreen = false',
    '  private fun clearSessionInternal() {\n    stopStationMetadataPolling()\n    currentPlayer?.isActiveForLockScreen = false',
    'lock-screen cleanup',
  );
  source = replaceOnce(
    source,
    '      override fun onIsPlayingChanged(isPlaying: Boolean) {\n        updateSessionCustomLayout(isPlaying)\n        postOrStartForegroundNotification(startInForeground = false)',
    '      override fun onIsPlayingChanged(isPlaying: Boolean) {\n        updateSessionCustomLayout(isPlaying)\n        if (isPlaying) startStationMetadataPolling() else stopStationMetadataPolling()\n        postOrStartForegroundNotification(startInForeground = false)',
    'playback-state listener',
  );
  // ------------------------------------------------------------------------------------
  // THE SAME ARTWORK URL IS NOT "NOTHING TO DO".
  //
  // loadArtworkFromUrl() guards on `if (url != currentArtworkUrl)` and, when the URL has not
  // changed, returns WITHOUT EVER CALLING THE CALLBACK. In updateMetadataInternal() that
  // callback is the only thing that calls postOrStartForegroundNotification(), so when two
  // tracks in a row carry the same artwork the metadata advances internally -- currentMetadata
  // is set, the media session is told -- and the NOTIFICATION IS NEVER REDRAWN. What the owner
  // sees is a song that has already finished (reported 2026-12-14).
  //
  // EJazz Radio hits this constantly rather than rarely: Centova serves
  // covers/nocover.png for every untagged track and every show -- 4 of the last 10 tracks when
  // measured on 2026-12-14, landing on consecutive items -- and the station jingles repeat one
  // cover between them. Nothing else reposts the notification on a timer, so it stays stale
  // until some unrelated event (a push arriving, a play/pause) happens to redraw it. That is
  // exactly the "it updates when i send a notification" report from 2026-11-23, which the
  // wrong-thread fix explained only half of.
  //
  // Fixed where the fault is, not at the call site, so every caller -- the JS side's pushes as
  // well as this plugin's poller -- gets the callback it is entitled to.
  source = replaceOnce(
    source,
    '  private fun loadArtworkFromUrl(url: URL, callback: (Bitmap?) -> Unit) {\n    if (url != currentArtworkUrl) {',
    '  private fun loadArtworkFromUrl(url: URL, callback: (Bitmap?) -> Unit) {\n'
      + '    // EJAZZ: an unchanged URL still owes the caller its callback -- see the plugin.\n'
      + '    if (url == currentArtworkUrl) {\n'
      + '      callback(currentArtwork)\n'
      + '      return\n'
      + '    }\n'
      + '    if (url != currentArtworkUrl) {',
    'artwork callback for an unchanged url',
  );
  // ------------------------------------------------------------------------------------
  // THE MEDIA SESSION MUST SURVIVE THE ACTIVITY.
  //
  // Both places that (re)build the session do this:
  //
  //     mediaSession?.release()
  //     sessionMetadataPlayer = null
  //     appContext?.mainQueue?.launch {
  //       val context = appContext?.reactContext ?: return@launch
  //       ... sessionMetadataPlayer = sessionPlayer
  //
  // sessionMetadataPlayer is cleared FIRST and is only set again at the END of that block, so
  // if appContext is null the block never runs, and if reactContext is null it bails out --
  // either way the field stays null for the whole session while audio keeps playing. Every
  // later updateMetadataInternal() then sets currentMetadata and calls
  // `sessionMetadataPlayer?.updateMetadata(...)` on null, which does nothing SILENTLY. The
  // lock screen keeps whatever the session last had: a song that has already finished.
  //
  // appContext being null once the activity is gone is already recorded in this plugin (it is
  // why the poller uses Dispatchers.Main directly rather than appContext?.mainQueue), and a
  // phone with a locked screen is precisely when the activity is gone and the lock screen is
  // the only thing the listener can see.
  //
  // A MediaSession needs A Context, not the React one, and resolveSessionPlayer() needs only
  // the player and the options. The service IS a Context and outlives the activity -- that is
  // the entire point of a foreground playback service -- so it stands in when React has gone.
  // The dispatch moves to the main looper directly for the same reason: nothing in the block
  // suspends, so it does not need a coroutine scope that only exists while React does.
  //
  // Two sites, told apart by the blank line after `sessionMetadataPlayer = null` that only the
  // first has. Each is replaced separately, because replaceOnce() replaces the FIRST match and
  // a single anchor would patch one site and silently leave the other.
  source = replaceOnce(
    source,
    '      sessionMetadataPlayer = null\n\n      appContext?.mainQueue?.launch {\n        val context = appContext?.reactContext ?: return@launch',
    '      sessionMetadataPlayer = null\n\n      android.os.Handler(android.os.Looper.getMainLooper()).post {\n'
      + '        // EJazz: the service stands in when the activity is gone -- see the plugin.\n'
      + '        val context = appContext?.reactContext ?: this@AudioControlsService',
    'session rebuild without react (setActivePlayerInternal)',
  );
  source = replaceOnce(
    source,
    '      sessionMetadataPlayer = null\n      appContext?.mainQueue?.launch {\n        val context = appContext?.reactContext ?: return@launch',
    '      sessionMetadataPlayer = null\n      android.os.Handler(android.os.Looper.getMainLooper()).post {\n'
      + '        // EJazz: the service stands in when the activity is gone -- see the plugin.\n'
      + '        val context = appContext?.reactContext ?: this@AudioControlsService',
    'session rebuild without react (setPlayerOptions)',
  );
  source = replaceOnce(
    source,
    '    artworkLoadJob?.cancel()\n    artworkLoadJob = null\n    scope.cancel()',
    '    stopStationMetadataPolling()\n    artworkLoadJob?.cancel()\n    artworkLoadJob = null\n    scope.cancel()',
    'service shutdown',
  );
  return source;
}

module.exports = function withEjazzBackgroundMetadata(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const servicePath = path.join(
        modConfig.modRequest.projectRoot,
        'node_modules/expo-audio/android/src/main/java/expo/modules/audio/service/AudioControlsService.kt',
      );
      const original = await fs.readFile(servicePath, 'utf8');
      const patched = patchAudioControlsService(original);
      if (patched !== original) await fs.writeFile(servicePath, patched);
      return modConfig;
    },
  ]);
};

module.exports.patchAudioControlsService = patchAudioControlsService;
