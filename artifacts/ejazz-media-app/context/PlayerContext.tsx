import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
} from 'expo-audio';
import { AppState } from 'react-native';
import { podcastLockScreenMetadata, stationLockScreenMetadata } from '@/lib/lockScreen';
import { useOnAirShow } from '@/lib/stationExtras';
import { useAppConfig } from '@/lib/appConfig';
import { PodcastEpisode, PodcastShow } from '@/lib/podcasts';
import {
  RadioTrack,
  useNowPlaying,
  useRecentTracks,
} from '@/lib/radio';

/**
 * Any station id, not a closed pair.
 *
 * This was `'radio' | 'extra'`, which made a third station a compile error rather than a
 * configuration change. 'radio' and 'extra' are still the two the app ships with and are
 * still the ids everything else refers to; the type simply no longer forbids others.
 */
export type StationId = string;

/** A bundled `require()` (a number) or a URL for a station the app was not built with. */
export type StationImage = number | { uri: string };
export type PlaybackKind = 'radio' | 'podcast';

export type Station = {
  id: StationId;
  name: string;
  shortName: string;
  description: string;
  genre: string;
  streamUrl: string;
  /** Optional second stream the app switches to when the main one keeps failing. */
  backupUrl: string;
  artwork: StationImage;
  logo: StationImage;
  color: string;
  /** Where now-playing comes from. The one thing the app cannot infer about a new station. */
  source: 'azuracast' | 'centova';
  /** For source==='azuracast': which station on the AzuraCast instance (/api/nowplaying/<id>). */
  azuracastId: string;
};

export type PodcastPlaybackItem = {
  id: string;
  title: string;
  audioUrl: string;
  showName: string;
  artworkUrl: string;
};

/**
 * EJazz Xtra's live stream. The station moved to AzuraCast (HTTPS, no cleartext exception
 * needed), so this is a stable public address and is baked in as the fallback rather than
 * left empty: an unset or empty EXPO_PUBLIC_EJAZZ_EXTRA_STREAM_URL used to mean a station
 * with no stream at all, which the player can only report as an error.
 *
 * Precedence, lowest to highest: this constant -> EXPO_PUBLIC_EJAZZ_EXTRA_STREAM_URL baked
 * in at build time -> the Control Room's streams.xtra.url (applied in useMemo below), which
 * is the only one that reaches phones already installed.
 */
const EXTRA_STREAM_FALLBACK_URL = 'https://stream.ejazzug.com/listen/ejazzxtra/radio.mp3';

const BASE_STATIONS: Station[] = [
  {
    id: 'radio',
    source: 'centova',
    azuracastId: '',
    name: 'EJazz Radio',
    shortName: 'EJazz Radio',
    description: 'AT40, Pop & Indie',
    genre: 'AT40 • POP • INDIE',
    streamUrl: process.env.EXPO_PUBLIC_EJAZZ_RADIO_STREAM_URL ?? '',
    backupUrl: '',
    artwork: require('@/assets/images/editorial-vocalist.jpg'),
    logo: require('@/assets/images/ejazz-radio-logo.png'),
    color: '#E43B48',
  },
  {
    id: 'extra',
    source: 'azuracast',
    azuracastId: '2',
    name: 'EJazz Xtra',
    shortName: 'EJazz Xtra',
    description: 'African Pop',
    genre: 'AFRICAN POP',
    // `||`, not `??`: EXPO_PUBLIC_* inlining can leave an empty string, which `??` keeps.
    streamUrl: process.env.EXPO_PUBLIC_EJAZZ_EXTRA_STREAM_URL || EXTRA_STREAM_FALLBACK_URL,
    backupUrl: '',
    artwork: require('@/assets/images/editorial-african-pop.jpg'),
    logo: require('@/assets/images/ejazz-xtra-logo.png'),
    color: '#FF6B6B',
  },
];

function podcastItem(episode: PodcastEpisode, show: PodcastShow): PodcastPlaybackItem {
  return {
    id: episode.id,
    title: episode.title,
    audioUrl: episode.audioUrl,
    showName: show.name,
    artworkUrl: show.artworkUrl,
  };
}

type PlayerContextValue = {
  stations: Station[];
  activeStation: Station;
  selectedStationId: StationId;
  viewingStationId: StationId;
  viewingStation: Station;
  setViewingStation: (stationId: StationId) => void;
  viewingCurrentTrack: RadioTrack | null;
  viewingPreviousTracks: RadioTrack[];
  viewingNextTrack: RadioTrack | null;
  viewingMetadataLoading: boolean;
  viewingMetadataError: boolean;
  viewingTrackTitle: string;
  viewingTrackArtist: string;
  playbackKind: PlaybackKind;
  isPlaying: boolean;
  isBuffering: boolean;
  streamError: boolean;
  streamErrorMessage: string;
  playbackError: boolean;
  trackTitle: string;
  trackArtist: string;
  currentTrack: RadioTrack | null;
  previousTracks: RadioTrack[];
  nextTrack: RadioTrack | null;
  metadataLoading: boolean;
  metadataError: boolean;
  currentPodcast: PodcastPlaybackItem | null;
  podcastQueue: PodcastPlaybackItem[];
  podcastPosition: number;
  podcastDuration: number;
  refreshMetadata: () => void;
  selectStation: (stationId: StationId) => void;
  togglePlayback: () => void;
  toggleRadioPlayback: () => void;
  retryPlayback: () => void;
  stopPlayback: () => void;
  playPodcast: (episode: PodcastEpisode, show: PodcastShow) => void;
  enqueuePodcast: (episode: PodcastEpisode, show: PodcastShow) => void;
  removeQueuedPodcast: (episodeId: string) => void;
  skipPodcast: () => void;
  seekPodcastForward: (seconds?: number) => void;
  seekPodcastTo: (seconds: number) => void;
};

const PlayerContext = createContext<PlayerContextValue | null>(null);

export function PlayerProvider({ children }: PropsWithChildren) {
  const { streams, stations: configStations } = useAppConfig();
  /**
   * The two built-in stations, then whatever the Control Room adds.
   *
   * An entry whose id matches a built-in OVERRIDES that station's fields; an entry with a new
   * id is a new station, and appears in the app with no release. Order is built-ins first so
   * Radio and Xtra never move out from under someone who knows where they are.
   *
   * A new station's pictures are URLs. Where one is missing the EJazz mark is used rather
   * than another station's logo -- borrowing Xtra's badge for a station that is not Xtra is
   * worse than a generic one.
   */
  const stations = useMemo<Station[]>(
    () => {
      const base = BASE_STATIONS.map((station) => {
        const remote = station.id === 'radio' ? streams.radio : streams.xtra;
        return {
          ...station,
          streamUrl: remote.url || station.streamUrl,
          backupUrl: remote.backupUrl,
        };
      });
      if (!configStations.length) return base;
      const out = [...base];
      for (const row of configStations) {
        const at = out.findIndex((station) => station.id === row.id);
        const existing = at >= 0 ? out[at] : null;
        const merged: Station = {
          id: row.id,
          name: row.name || existing?.name || row.id,
          shortName: row.shortName || existing?.shortName || row.name || row.id,
          description: row.description || existing?.description || '',
          genre: row.genre || existing?.genre || '',
          // A re-pointing entry may carry no url; the built-in's own stream stands.
          streamUrl: row.url || existing?.streamUrl || '',
          backupUrl: row.backupUrl || existing?.backupUrl || '',
          artwork: row.artworkUrl
            ? { uri: row.artworkUrl }
            : existing?.artwork ?? require('@/assets/images/editorial-african-pop.jpg'),
          logo: row.logoUrl
            ? { uri: row.logoUrl }
            : existing?.logo ?? require('@/assets/images/ejazz-icon.png'),
          color: row.color || existing?.color || '#E43B48',
          source: row.source || existing?.source || 'azuracast',
          azuracastId: row.azuracastId || existing?.azuracastId || '',
        };
        if (at >= 0) out[at] = merged;
        else out.push(merged);
      }
      /* Hidden stations drop out here, AFTER the merge, so switching one off also works for
         the two built-ins -- that is the point: EJazz Radio can be taken off phones without
         being taken off air.

         THE GUARD MATTERS MORE THAN THE FILTER. An app with no stations has no stream to
         play, no `stations[0]` to fall back on, and no way for the listener to fix it; one
         bad config write would brick every phone until the next one. So if the switches
         would leave nothing, they are ignored and the full list stands. Turning every
         station off is not a way to close the app -- maintenance mode is, and it says so on
         screen instead of showing an empty player. */
      const hidden = new Set(
        configStations.filter((row) => row.appEnabled === false).map((row) => row.id),
      );
      if (!hidden.size) return out;
      const shown = out.filter((station) => !hidden.has(station.id));
      return shown.length ? shown : out;
    },
    [streams.radio, streams.xtra, configStations],
  );
  // Which stations are currently on their backup stream (flips on every failed attempt).
  // Keyed by whatever stations exist, not by a fixed pair: a station absent from this map
  // simply reads undefined, which is falsey and means "not on backup" -- the right default.
  const onBackupRef = useRef<Record<string, boolean>>({});
  const retryRef = useRef<() => void>(() => undefined);
  const [selectedStationId, setSelectedStationId] = useState<StationId>('radio');
  const [viewingStationId, setViewingStation] = useState<StationId>('radio');
  const [playbackKind, setPlaybackKind] = useState<PlaybackKind>('radio');
  const [isPlaying, setIsPlaying] = useState(false);
  const [streamError, setStreamError] = useState(false);
  const [streamErrorMessage, setStreamErrorMessage] = useState('');
  const [isAppActive, setIsAppActive] = useState(AppState.currentState === 'active');
  const [currentPodcast, setCurrentPodcast] = useState<PodcastPlaybackItem | null>(null);
  const [podcastQueue, setPodcastQueue] = useState<PodcastPlaybackItem[]>([]);
  const wasFinished = useRef(false);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRetryingRef = useRef(false);
  const retryStartedAtRef = useRef<number | null>(null);

  const clearAutoRetry = useCallback(() => {
    if (autoRetryTimerRef.current) {
      clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
    autoRetryingRef.current = false;
    retryStartedAtRef.current = null;
  }, []);

  const scheduleAutoRetry = useCallback(() => {
    if (autoRetryTimerRef.current) return;
    if (retryStartedAtRef.current === null) retryStartedAtRef.current = Date.now();
    const elapsed = Date.now() - retryStartedAtRef.current;
    if (elapsed >= 3 * 60 * 1000) {
      console.log('[EJazz Radio] Auto-retry window elapsed (3 min). Giving up.');
      clearAutoRetry();
      return;
    }
    autoRetryingRef.current = true;
    autoRetryTimerRef.current = setTimeout(() => {
      autoRetryTimerRef.current = null;
      console.log('[EJazz Radio] Auto-retry attempting reconnect...');
      retryRef.current();
    }, 6000);
  }, [clearAutoRetry]);
  const activeStation = useMemo(
    () => stations.find((station) => station.id === selectedStationId) ?? stations[0],
    [selectedStationId, stations],
  );
  const player = useAudioPlayer(null, {
    updateInterval: 800,
    keepAudioSessionActive: true,
  });
  const status = useAudioPlayerStatus(player);
  /**
   * NOW-PLAYING FOR WHATEVER TWO STATIONS MATTER, instead of for Radio and Xtra by name.
   *
   * At most two stations ever need metadata at once -- the one playing and the one being
   * looked at -- so there are at most two live pollers however long the station list grows.
   * Each slot reads the source its OWN station declares, rather than the old pair of
   * ternaries that treated "not Radio" as "must be Xtra" and would have fed a third station
   * Xtra's track list.
   *
   * Hooks are still called unconditionally and in a fixed order, as the rules require; it is
   * their arguments that vary. When both slots are the same AzuraCast station the two queries
   * share a key, so React Query serves one fetch to both.
   */
  const viewingRow = useMemo(
    () => stations.find((station) => station.id === viewingStationId) ?? stations[0],
    [viewingStationId, stations],
  );
  const recentTracks = useRecentTracks(
    (viewingRow?.source === 'centova' && isAppActive) || activeStation?.source === 'centova',
    isAppActive,
  );
  const selectedAz = useNowPlaying(
    activeStation?.source === 'azuracast' ? activeStation.azuracastId : '',
    activeStation?.source === 'azuracast',
    isAppActive,
  );
  const viewingAz = useNowPlaying(
    viewingRow?.source === 'azuracast' ? viewingRow.azuracastId : '',
    viewingRow?.source === 'azuracast' && isAppActive,
    isAppActive,
  );
  /** One shape for both sources, so the screens stop asking which station they are on. */
  const centovaView = {
    current: recentTracks.data?.[0] ?? null,
    previous: recentTracks.data?.slice(1, 5) ?? [],
    next: null,
    isLoading: recentTracks.isLoading,
    isError: recentTracks.isError,
  };
  const azView = (q: ReturnType<typeof useNowPlaying>) => ({
    current: q.data?.currentTrack ?? null,
    previous: q.data?.history.slice(0, 6) ?? [],
    next: q.data?.nextTrack ?? null,
    isLoading: q.isLoading,
    isError: q.isError,
  });
  const selectedMeta = activeStation?.source === 'centova' ? centovaView : azView(selectedAz);
  const viewingMeta = viewingRow?.source === 'centova' ? centovaView : azView(viewingAz);

  const currentTrack = selectedMeta.current;
  const previousTracks = selectedMeta.previous;
  const nextTrack = selectedMeta.next;
  const metadataLoading = selectedMeta.isLoading;
  const metadataError = selectedMeta.isError;
  // Same row as the metadata slot above reads -- one lookup, so the picture and the track
  // on screen can never be describing two different stations.
  const viewingStation = viewingRow;
  const viewingCurrentTrack = viewingMeta.current;
  const viewingPreviousTracks = viewingMeta.previous;
  const viewingNextTrack = viewingMeta.next;
  const viewingMetadataLoading = viewingMeta.isLoading;
  const viewingMetadataError = viewingMeta.isError;
  const viewingTrackTitle = viewingCurrentTrack?.title ?? 'Live from EJazz';
  const viewingTrackArtist = viewingCurrentTrack?.artist || viewingStation.description;

  const playbackError = playbackKind === 'podcast' && !!status.error;

  const refreshMetadata = useCallback(() => {
    // EVERY QUERY THAT FEEDS A TRACK ON SCREEN, not only the station being played.
    //
    // This used to branch on `activeStation` alone and return, so the station the listener
    // was LOOKING AT was refreshed only when it happened to be the one playing. Everywhere
    // else -- the other station's card, the radio screen while a podcast plays -- the track
    // on screen was left to react-query's own `refetchInterval`, which is the mechanism the
    // comment below records as unreliable on this phone and which the owned tick exists to
    // replace. Half the screens therefore still depended on the thing that was broken.
    //
    // Deliberately the same set the AppState 'active' handler refreshes, so coming back to
    // the app and sitting in it cannot disagree about what is current.
    if (activeStation?.source === 'centova' || viewingRow?.source === 'centova') {
      void recentTracks.refetch();
    }
    if (activeStation?.source === 'azuracast') void selectedAz.refetch();
    if (viewingRow?.source === 'azuracast') void viewingAz.refetch();
  }, [selectedAz, viewingAz, recentTracks, activeStation, viewingRow]);

  /**
   * ONE TICK WE OWN, instead of trusting the query's own interval.
   *
   * Owner, 2026-11-23: *"the sticky player doesn't update except when i go to the radio
   * menu"* and *"if i am on the radio menu in the app, song changes are instant"*. A screen
   * being open is the difference, and that points straight at how react-query schedules:
   * `refetchInterval` belongs to the OBSERVERS of a query, and it is paused whenever the
   * query has no active one or its `enabled` is false. The provider's own subscription is
   * meant to keep it alive everywhere, and reading the code it should -- but the phone says
   * otherwise.
   *
   * WHAT THIS TIMER CANNOT DO, written down because this comment used to claim the
   * opposite: an interval owned by this provider most certainly IS paused without the
   * provider unmounting. React Native stops JS timers when the host activity pauses, so
   * with the screen locked this stops firing altogether. Measured on the owner's phone on
   * 2026-12-24: "Application backgrounded at 1798122918868" (14:35:18Z), last tick before
   * it 14:35:08.752, next tick 14:39:56.909 when the activity came back -- four minutes
   * thirty-eight seconds and roughly fourteen missed ticks, while the mp3 decoder ran
   * without a break the whole time. Nothing here can refresh a locked lock screen, and
   * nothing here should try: that is what the 15-second Kotlin loop in
   * plugins/withEjazzBackgroundMetadata.js is for, inside the playback service, which
   * Android keeps alive precisely because the notification is a foreground one.
   *
   * So the metadata refresh no longer depends on which screen is open. Live values are read
   * through a ref rather than listed as dependencies, so the timer is created once and keeps
   * an even cadence instead of restarting every time the player's clock ticks.
   *
   * While the app is in the background it only asks when something is actually playing:
   * a phone in a pocket with the radio off has nothing to keep fresh.
   */
  const metadataTickRef = useRef({ active: true, playing: false, refresh: refreshMetadata });
  useEffect(() => {
    metadataTickRef.current = {
      active: isAppActive,
      playing: isPlaying || status.playing,
      refresh: refreshMetadata,
    };
  }, [isAppActive, isPlaying, status.playing, refreshMetadata]);
  useEffect(() => {
    const id = setInterval(() => {
      const { active, playing, refresh } = metadataTickRef.current;
      if (!active && !playing) return;
      // Logged on purpose: this one line in `adb logcat -s ReactNativeJS` is what tells
      // whether a stale now-playing line is the app not asking or the station not moving.
      console.log('[EJazz NowPlaying] metadata tick', new Date().toISOString());
      refresh();
    }, 20_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    setAudioModeAsync({
      playsInSilentMode: true,
      interruptionMode: 'doNotMix',
      allowsRecording: false,
      shouldPlayInBackground: true,
      shouldRouteThroughEarpiece: false,
    }).catch((error: unknown) => {
      console.error('[EJazz Radio] Failed to configure the audio session.', error);
      setStreamErrorMessage('Audio could not be configured on this device.');
      setStreamError(true);
    });
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setIsAppActive(state === 'active');
      if (state === 'active') {
        if (activeStation?.source === 'centova' || viewingRow?.source === 'centova') {
          void recentTracks.refetch();
        }
        if (activeStation?.source === 'azuracast') void selectedAz.refetch();
        if (viewingRow?.source === 'azuracast') void viewingAz.refetch();
      }
    });
    return () => subscription.remove();
  }, [
    selectedAz.refetch,
    viewingAz.refetch,
    recentTracks.refetch,
    activeStation,
    viewingRow,
  ]);

  useEffect(() => {
    if (status.playing !== isPlaying) setIsPlaying(status.playing);
    if (status.error) {
      if (playbackKind === 'radio') {
        console.error('[EJazz Radio] Audio player reported a runtime error.', status.error);
        setStreamErrorMessage(`Live stream error: ${String(status.error)}`);
        setStreamError(true);
        if (activeStation.backupUrl) {
          onBackupRef.current[activeStation.id] = !onBackupRef.current[activeStation.id];
        }
        scheduleAutoRetry();
      }
      setIsPlaying(false);
    }
  }, [activeStation.backupUrl, activeStation.id, isPlaying, playbackKind, scheduleAutoRetry, status.error, status.playing]);

  useEffect(() => {
    return () => {
      if (autoRetryTimerRef.current) clearTimeout(autoRetryTimerRef.current);
    };
  }, []);

  // Programme on air on the station being listened to, for the lock screen / notification.
  const onAirShow = useOnAirShow(selectedStationId === 'extra' ? 'xtra' : 'radio', playbackKind === 'radio');

  const hasActivatedLockScreenRef = useRef(false);
  /**
   * ACTIVATE ONCE, THEN UPDATE (owner, 2026-11-22: the notification kept the song it started
   * with).
   *
   * `setActiveForLockScreen` is not an update call. In expo-audio's Android service
   * (`setPlayerOptions`) a second call for the SAME player **releases the MediaSession**,
   * clears `sessionMetadataPlayer`, and rebuilds the session on `appContext.mainQueue` --
   * and `appContext` is null once the activity is gone. So every track change while the
   * phone was locked tore the session down and then failed to build the new one, which is
   * precisely when the lock screen is the only thing a listener can see.
   *
   * `updateLockScreenMetadata` is the call meant for this: it routes to the service's
   * `setPlayerMetadata` -> `updateMetadataInternal`, which swaps the words and the artwork
   * on the session that is already there. So: activate the first time, update every time
   * after, and only when the words have actually changed -- re-pushing identical metadata
   * makes some launchers flash the notification.
   */
  const lastLockScreenRef = useRef('');
  const lastLockOptionsRef = useRef('');
  useEffect(() => {
    const push = (
      metadata: { title: string; artist: string; albumTitle: string; artworkUrl?: string },
      options: { isLiveStream?: boolean; showSeekForward: boolean; showSeekBackward: boolean },
    ) => {
      const fingerprint = [metadata.title, metadata.artist, metadata.albumTitle, metadata.artworkUrl ?? ''].join('\u0001');
      // The CONTROLS are part of the session, not the metadata: going from the live stream to
      // a podcast has to add the seek buttons, and only a re-activation does that. It happens
      // when somebody presses play on an episode -- in the foreground, where rebuilding the
      // session is safe -- never on a track change behind a locked screen.
      const optionSig = [options.isLiveStream ?? false, options.showSeekForward, options.showSeekBackward].join('|');
      if (!hasActivatedLockScreenRef.current || optionSig !== lastLockOptionsRef.current) {
        hasActivatedLockScreenRef.current = true;
        lastLockScreenRef.current = fingerprint;
        lastLockOptionsRef.current = optionSig;
        player.setActiveForLockScreen(true, metadata, options);
        return;
      }
      if (fingerprint === lastLockScreenRef.current) return;
      lastLockScreenRef.current = fingerprint;
      // Older runtimes may not carry this method; falling back to re-activation is worse
      // than doing nothing only when the session would be rebuilt, so the fallback stays
      // but is reached just once per app version rather than once per song.
      if (typeof player.updateLockScreenMetadata === 'function') {
        player.updateLockScreenMetadata(metadata);
      } else {
        player.setActiveForLockScreen(true, metadata, options);
      }
    };

    if (playbackKind === 'podcast' && currentPodcast) {
      if (!status.playing && !hasActivatedLockScreenRef.current) return;
      push(
        podcastLockScreenMetadata({
          episodeTitle: currentPodcast.title,
          showName: currentPodcast.showName,
          artworkUrl: currentPodcast.artworkUrl || undefined,
        }),
        { showSeekForward: true, showSeekBackward: true },
      );
      return;
    }
    if (!status.playing && !hasActivatedLockScreenRef.current) return;
    push(
      stationLockScreenMetadata({
        title: currentTrack?.title,
        artist: currentTrack?.artist,
        stationName: activeStation.name,
        stationDescription: activeStation.description,
        show: onAirShow.data,
        artworkUrl: currentTrack?.imageUrl || undefined,
      }),
      { isLiveStream: true, showSeekForward: false, showSeekBackward: false },
    );
  }, [
    activeStation.description,
    activeStation.name,
    currentPodcast,
    currentTrack?.artist,
    currentTrack?.imageUrl,
    currentTrack?.title,
    onAirShow.data,
    playbackKind,
    player,
    status.playing,
  ]);

  useEffect(() => {
    const justFinished = status.didJustFinish && !wasFinished.current;
    wasFinished.current = status.didJustFinish;
    if (!justFinished || playbackKind !== 'podcast' || !currentPodcast) return;
    const nextEpisode = podcastQueue[0];
    if (!nextEpisode) {
      setIsPlaying(false);
      return;
    }
    setPodcastQueue((queue) => queue.slice(1));
    setCurrentPodcast(nextEpisode);
    player.replace(nextEpisode.audioUrl);
    player.play();
    setIsPlaying(true);
  }, [currentPodcast, playbackKind, player, podcastQueue, status.didJustFinish]);

  useEffect(() => {
    AsyncStorage.getItem('ejazz-selected-station')
      .then((savedStation) => {
        /* Was `=== 'radio' || === 'extra'`, so a listener whose station came from config
           would be sent back to Radio on every launch. Any saved id is accepted now.
           It is deliberately NOT checked against the station list: this runs once on mount,
           before the remote config has arrived, so a config station would always fail the
           check. A station that has since been REMOVED is handled where it matters instead --
           `activeStation` falls back to `stations[0]`, so the player still has something to
           play rather than a dangling id. */
        if (savedStation) {
          setSelectedStationId(savedStation);
          setViewingStation(savedStation);
        }
      })
      .catch(() => undefined);
  }, []);

  const selectStation = useCallback(
    (stationId: StationId) => {
      if (stationId === selectedStationId) return;
      const nextStation = stations.find((station) => station.id === stationId);
      clearAutoRetry();
      onBackupRef.current[stationId] = false;
      setStreamError(false);
      setSelectedStationId(stationId);
      AsyncStorage.setItem('ejazz-selected-station', stationId).catch(() => undefined);
      if (!nextStation?.streamUrl) {
        console.error('[EJazz Radio] Selected station has no stream URL.', stationId);
        setStreamErrorMessage('The live stream URL is empty or undefined in this app build.');
        setStreamError(true);
        setIsPlaying(false);
        return;
      }
      try {
        player.pause();
        player.replace(nextStation.streamUrl);
        setPlaybackKind('radio');
        setCurrentPodcast(null);
        player.play();
        setIsPlaying(true);
        console.log('[EJazz Radio] play() dispatched to the shared audio player after station switch.');
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[EJazz Radio] Failed to start the live stream after station switch.', error);
        setStreamErrorMessage(`Could not start the live stream: ${message}`);
        setStreamError(true);
        setIsPlaying(false);
        scheduleAutoRetry();
      }
    },
    [player, selectedStationId, stations, clearAutoRetry, scheduleAutoRetry],
  );

  const toggleRadioPlayback = useCallback(() => {
    setStreamError(false);
    setStreamErrorMessage('');
    console.log('[EJazz Radio] Play handler invoked.', {
      station: activeStation.id,
      streamUrl: activeStation.streamUrl || '(empty)',
    });
    if (!activeStation.streamUrl) {
      const message = 'The live stream URL is empty or undefined in this app build.';
      console.error('[EJazz Radio]', message);
      setStreamErrorMessage(message);
      setStreamError(true);
      setIsPlaying(false);
      return;
    }
    if (playbackKind === 'radio' && (isPlaying || status.playing)) {
      player.pause();
      setIsPlaying(false);
      return;
    }
    try {
      clearAutoRetry();
      onBackupRef.current[activeStation.id] = false;
      player.pause();
      player.replace(activeStation.streamUrl);
      setPlaybackKind('radio');
      setCurrentPodcast(null);
      player.play();
      setIsPlaying(true);
      console.log('[EJazz Radio] play() dispatched to the shared audio player.');
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[EJazz Radio] Failed to start the live stream.', error);
      setStreamErrorMessage(`Could not start the live stream: ${message}`);
      setStreamError(true);
      setIsPlaying(false);
      scheduleAutoRetry();
    }
  }, [activeStation.id, activeStation.streamUrl, clearAutoRetry, isPlaying, playbackKind, player, scheduleAutoRetry, status.playing]);

  const togglePlayback = useCallback(() => {
    if (playbackKind === 'radio') {
      toggleRadioPlayback();
      return;
    }
    if (isPlaying || status.playing) {
      player.pause();
      setIsPlaying(false);
    } else if (currentPodcast) {
      player.play();
      setIsPlaying(true);
    }
  }, [currentPodcast, isPlaying, playbackKind, player, status.playing, toggleRadioPlayback]);

  const retryPlayback = useCallback(() => {
    setStreamError(false);
    setStreamErrorMessage('');
    if (!activeStation.streamUrl) {
      const message = 'The live stream URL is empty or undefined in this app build.';
      console.error('[EJazz Radio]', message);
      setStreamErrorMessage(message);
      setStreamError(true);
      return;
    }
    try {
      const retryUrl = onBackupRef.current[activeStation.id] && activeStation.backupUrl
        ? activeStation.backupUrl
        : activeStation.streamUrl;
      console.log('[EJazz Radio] Retry handler invoked.', {
        station: activeStation.id,
        streamUrl: retryUrl,
      });
      player.replace(retryUrl);
      setPlaybackKind('radio');
      setCurrentPodcast(null);
      player.play();
      setIsPlaying(true);
      console.log('[EJazz Radio] retry play() dispatched to the shared audio player.');
      clearAutoRetry();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[EJazz Radio] Retry failed.', error);
      setStreamErrorMessage(`Could not start the live stream: ${message}`);
      setStreamError(true);
      setIsPlaying(false);
      scheduleAutoRetry();
    }
  }, [activeStation.backupUrl, activeStation.id, activeStation.streamUrl, clearAutoRetry, player, scheduleAutoRetry]);
  retryRef.current = retryPlayback;

  const stopPlayback = useCallback(() => {
    clearAutoRetry();
    player.pause();
    setIsPlaying(false);
    setStreamError(false);
    setStreamErrorMessage('');
  }, [clearAutoRetry, player]);

  const playPodcast = useCallback((episode: PodcastEpisode, show: PodcastShow) => {
    const item = podcastItem(episode, show);
    player.pause();
    player.replace(item.audioUrl);
    setPlaybackKind('podcast');
    setCurrentPodcast(item);
    setPodcastQueue((queue) => queue.filter((queued) => queued.id !== item.id));
    setStreamError(false);
    player.play();
    setIsPlaying(true);
  }, [player]);

  const enqueuePodcast = useCallback((episode: PodcastEpisode, show: PodcastShow) => {
    const item = podcastItem(episode, show);
    setPodcastQueue((queue) => {
      if (currentPodcast?.id === item.id || queue.some((queued) => queued.id === item.id)) {
        return queue;
      }
      return [...queue, item];
    });
  }, [currentPodcast?.id]);

  const removeQueuedPodcast = useCallback((episodeId: string) => {
    setPodcastQueue((queue) => queue.filter((episode) => episode.id !== episodeId));
  }, []);

  const skipPodcast = useCallback(() => {
    const nextEpisode = podcastQueue[0];
    if (!nextEpisode) return;
    player.pause();
    player.replace(nextEpisode.audioUrl);
    setPodcastQueue((queue) => queue.slice(1));
    setPlaybackKind('podcast');
    setCurrentPodcast(nextEpisode);
    player.play();
    setIsPlaying(true);
  }, [player, podcastQueue]);

  const seekPodcastForward = useCallback((seconds = 30) => {
    if (playbackKind !== 'podcast' || !currentPodcast) return;
    const duration = Number.isFinite(status.duration) ? status.duration : 0;
    const currentTime = player.currentTime;
    const target = duration > 0
      ? Math.min(currentTime + seconds, duration)
      : currentTime + seconds;
    void player.seekTo(Math.max(0, target));
  }, [currentPodcast, playbackKind, player, status.duration]);

  const seekPodcastTo = useCallback((seconds: number) => {
    if (playbackKind !== 'podcast' || !currentPodcast) return;
    const duration = Number.isFinite(status.duration) ? status.duration : 0;
    const target = duration > 0 ? Math.min(seconds, duration) : seconds;
    void player.seekTo(Math.max(0, target));
  }, [currentPodcast, playbackKind, player, status.duration]);

  const value = useMemo<PlayerContextValue>(
    () => ({
      stations,
      activeStation,
      selectedStationId,
      viewingStationId,
      viewingStation,
      setViewingStation,
      viewingCurrentTrack,
      viewingPreviousTracks,
      viewingNextTrack,
      viewingMetadataLoading,
      viewingMetadataError,
      viewingTrackTitle,
      viewingTrackArtist,
      playbackKind,
      isPlaying,
      isBuffering: status.isBuffering,
      streamError,
      streamErrorMessage,
      playbackError,
      trackTitle: currentTrack?.title || 'Live from EJazz',
      // `||`, not `??`: an AzuraCast file with no artist tag gives an empty string, and
      // `??` would keep it and render a blank line where the artist belongs.
      trackArtist: currentTrack?.artist || activeStation.description,
      currentTrack,
      previousTracks,
      nextTrack,
      metadataLoading,
      metadataError,
      currentPodcast,
      podcastQueue,
      podcastPosition: playbackKind === 'podcast' ? status.currentTime : 0,
      podcastDuration: playbackKind === 'podcast' ? status.duration : 0,
      refreshMetadata,
      selectStation,
      togglePlayback,
      toggleRadioPlayback,
      retryPlayback,
      stopPlayback,
      playPodcast,
      enqueuePodcast,
      removeQueuedPodcast,
      skipPodcast,
      seekPodcastForward,
      seekPodcastTo,
    }),
    [
      stations,
      activeStation,
      currentPodcast,
      currentTrack,
      enqueuePodcast,
      isPlaying,
      metadataError,
      metadataLoading,
      nextTrack,
      playbackError,
      playbackKind,
      playPodcast,
      podcastQueue,
      playbackKind,
      previousTracks,
      refreshMetadata,
      removeQueuedPodcast,
      retryPlayback,
      selectStation,
      selectedStationId,
      viewingStationId,
      viewingStation,
      setViewingStation,
      viewingCurrentTrack,
      viewingPreviousTracks,
      viewingNextTrack,
      viewingMetadataLoading,
      viewingMetadataError,
      viewingTrackTitle,
      viewingTrackArtist,
      seekPodcastForward,
      seekPodcastTo,
      skipPodcast,
      status.currentTime,
      status.duration,
      status.isBuffering,
      stopPlayback,
      streamError,
      streamErrorMessage,
      togglePlayback,
      toggleRadioPlayback,
    ],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer() {
  const context = useContext(PlayerContext);
  if (!context) throw new Error('usePlayer must be used inside PlayerProvider');
  return context;
}