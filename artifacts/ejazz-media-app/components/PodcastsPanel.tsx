import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { usePlayer } from '@/context/PlayerContext';
import { useColors } from '@/hooks/useColors';
import { usePodcastShows } from '@/lib/appConfig';
import {
  PodcastConfig,
  PodcastSlug,
  usePodcastFeed,
} from '@/lib/podcasts';
import { PodcastScrubber } from '@/components/PodcastScrubber';
import { OfflineState } from '@/components/OfflineState';
import { destinationLink, episodeRef } from '@/lib/destination';
import { useShareApp } from '@/lib/shareApp';
import { useService } from '@/lib/reachability';

function ExpandableDescription({
  children,
  collapsedLines = 3,
  textStyle,
}: {
  children: string;
  collapsedLines?: number;
  textStyle: object;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const [canExpand, setCanExpand] = React.useState(false);
  const [measureWidth, setMeasureWidth] = React.useState(0);
  const showToggle = canExpand || children.trim().length > (collapsedLines <= 3 ? 100 : 180);

  return (
    <View onLayout={(event) => setMeasureWidth(event.nativeEvent.layout.width)}>
      {measureWidth > 0 && (
        <Text
          accessible={false}
          onTextLayout={(event) => setCanExpand(event.nativeEvent.lines.length > collapsedLines)}
          style={[textStyle, styles.descriptionMeasure, { width: measureWidth }]}
        >
          {children}
        </Text>
      )}
      <Text
        numberOfLines={expanded ? undefined : collapsedLines}
        style={textStyle}
      >
        {children}
      </Text>
      {(showToggle || expanded) && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? 'Show less description' : 'Show full description'}
          hitSlop={8}
          onPress={() => setExpanded((value) => !value)}
          style={styles.descriptionToggle}
        >
          <Text style={styles.descriptionToggleText}>{expanded ? 'Show less' : 'Show more'}</Text>
        </Pressable>
      )}
    </View>
  );
}

function ShowCard({ config, onOpen }: { config: PodcastConfig; onOpen: (slug: PodcastSlug) => void }) {
  const colors = useColors();
  const query = usePodcastFeed(config.slug);
  return (
    <View style={styles.showCard}>
      {query.data?.artworkUrl ? (
        <Image source={query.data.artworkUrl} contentFit="cover" style={styles.showArtwork} />
      ) : (
        <View style={styles.showArtworkFallback}>
          {query.isLoading
            ? <ActivityIndicator color={colors.primary} />
            : <Feather name="mic" size={30} color={colors.accent} />}
        </View>
      )}
      <View style={styles.showCopy}>
        <Text style={styles.showTitle}>{config.name}</Text>
        {query.data && (
          <>
            <ExpandableDescription textStyle={styles.showDescription}>
              {query.data.description}
            </ExpandableDescription>
            <Text style={styles.episodeCount}>{query.data.episodes.length} LATEST EPISODES</Text>
          </>
        )}
        {query.isError && (
          <Pressable onPress={() => query.refetch()}>
            <Text style={styles.errorText}>Couldn’t load this show. TAP TO RETRY</Text>
          </Pressable>
        )}
        <Pressable
          onPress={() => onOpen(config.slug)}
          disabled={!query.data}
          style={({ pressed }) => [
            styles.openShow,
            { opacity: !query.data ? 0.4 : pressed ? 0.7 : 1 },
          ]}
        >
          <Text style={styles.openShowText}>VIEW EPISODES</Text>
          <Feather name="arrow-right" size={14} color={colors.primary} />
        </Pressable>
      </View>
    </View>
  );
}

export function PodcastsPanel({ openShow, openEpisode }: {
  /** An aimed tap can ask for one show, or one episode of it (lib/destination.ts). */
  openShow?: string;
  openEpisode?: string;
} = {}) {
  const colors = useColors();
  const shows = usePodcastShows();
  const [selectedShow, setSelectedShow] = React.useState<PodcastSlug | null>(null);
  const selectedQuery = usePodcastFeed(selectedShow);
  const podcastService = useService('pulse');

  /* Applied once per instruction, so pressing "all shows" afterwards is not undone on the
     next render -- which is what a plain `if (openShow)` would do. */
  const asked = React.useRef('');
  /* An aimed episode cannot be opened on the spot: the show's feed has not been fetched yet,
     so the reference is parked here and claimed by the effect below once the episodes exist. */
  const [wantedEpisode, setWantedEpisode] = React.useState('');
  React.useEffect(() => {
    const want = `${openShow ?? ''}|${openEpisode ?? ''}`;
    if (!openShow || asked.current === want) return;
    asked.current = want;
    const known = shows.find((show) => show.slug === openShow);
    if (known) setSelectedShow(known.slug);
    setWantedEpisode(known && openEpisode ? episodeRef(openEpisode) : '');
  }, [openShow, openEpisode, shows]);
  const {
    playbackKind,
    currentPodcast,
    podcastQueue,
    isPlaying,
    isBuffering,
    playbackError,
    togglePlayback,
    playPodcast,
    enqueuePodcast,
    removeQueuedPodcast,
    skipPodcast,
    seekPodcastForward,
    seekPodcastTo,
    podcastPosition,
    podcastDuration,
  } = usePlayer();

  /**
   * THE AIMED EPISODE (`episode:<slug>:<ref>`). It plays, for the same reason the `play`
   * destination plays: someone who tapped "listen to this episode" has already asked for it.
   *
   * Matched on episodeRef of the episode's own guid, because the stored reference is a
   * cleaned guid rather than the guid itself. The reference is cleared whether or not the
   * episode was found -- an episode that has aged out of the feed leaves the show open, which
   * is the honest fallback, instead of a search that retries on every render.
   *
   * Like `play`, it only ever STARTS: an episode already playing is left alone rather than
   * toggled off by the tap that was meant to open it.
   */
  const episodes = selectedQuery.data?.episodes;
  React.useEffect(() => {
    if (!wantedEpisode || !selectedQuery.data || !episodes) return;
    setWantedEpisode('');
    const match = episodes.find((episode) => episodeRef(episode.id) === wantedEpisode);
    if (!match) return;
    if (playbackKind === 'podcast' && currentPodcast?.id === match.id) return;
    playPodcast(match, selectedQuery.data);
  }, [wantedEpisode, episodes, selectedQuery.data, playbackKind, currentPodcast, playPodcast]);
  if (!selectedShow) {
    return (
      <View style={styles.panel}>
        <View style={styles.intro}>
          <Text style={styles.eyebrow}>EJAZZ ORIGINAL AUDIO</Text>
          <Text style={styles.title}>Podcasts</Text>
          <Text style={styles.introCopy}>Fresh conversations, culture and ideas—ready when you are.</Text>
        </View>
        <View style={styles.showList}>
          {shows.map((config) => (
            <ShowCard key={config.slug} config={config} onOpen={setSelectedShow} />
          ))}
        </View>
      </View>
    );
  }

  if (selectedQuery.isLoading) {
    return (
      <View style={styles.fullStatus}>
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.statusText}>Loading episodes…</Text>
      </View>
    );
  }

  if (selectedQuery.isError || !selectedQuery.data) {
    // An unreachable service gets the offline card, which says so and offers one button; a
    // reachable service that failed keeps the old wording, because that is a different thing
    // and the listener can do something about it by tapping.
    if (podcastService.unreachable) return <OfflineState kind="podcasts" service="pulse" />;
    return (
      <Pressable onPress={() => selectedQuery.refetch()} style={styles.fullStatus}>
        <Feather name="wifi-off" size={24} color={colors.accent} />
        <Text style={styles.statusTitle}>Couldn’t load this podcast right now.</Text>
        <Text style={styles.errorText}>TAP TO RETRY</Text>
      </Pressable>
    );
  }

  const show = selectedQuery.data;
  const { shareWithLink } = useShareApp();
  /** This episode's shareable link, or '' when its guid gives no usable reference. */
  const episodeLink = (id: string) => {
    const ref = episodeRef(id);
    return ref && selectedShow ? destinationLink(`episode:${selectedShow}:${ref}`) : '';
  };
  return (
    <View style={styles.panel}>
      <Pressable onPress={() => setSelectedShow(null)} style={styles.allShows}>
        <Feather name="arrow-left" size={15} color={colors.primary} />
        <Text style={styles.allShowsText}>ALL SHOWS</Text>
      </Pressable>
      <View style={styles.showHero}>
        {show.artworkUrl ? (
          <Image source={show.artworkUrl} contentFit="cover" style={styles.heroArtwork} />
        ) : (
          <View style={styles.heroArtworkFallback}>
            <Feather name="mic" size={42} color={colors.accent} />
          </View>
        )}
        <Text style={styles.eyebrow}>EJAZZ PODCASTS</Text>
        <Text style={styles.showHeroTitle}>{show.name}</Text>
        <ExpandableDescription collapsedLines={4} textStyle={styles.showHeroDescription}>
          {show.description}
        </ExpandableDescription>
      </View>

      {playbackKind === 'podcast' && currentPodcast && (
        <View style={styles.nowPlayingCard}>
          <View style={styles.nowPlayingTop}>
            <View style={styles.nowPlayingCopy}>
              <Text style={styles.eyebrow}>NOW PLAYING</Text>
              <Text numberOfLines={1} style={styles.nowPlayingTitle}>{currentPodcast.title}</Text>
              <Text numberOfLines={1} style={styles.nowPlayingShow}>{currentPodcast.showName}</Text>
            </View>
            <Pressable
              onPress={() => seekPodcastForward(30)}
              accessibilityRole="button"
              accessibilityLabel="Skip podcast forward 30 seconds"
              style={styles.transportButton}
            >
              <Feather name="rotate-cw" size={17} color={colors.primary} />
              <Text style={styles.forwardSeconds}>30</Text>
            </Pressable>
            <Pressable
              onPress={togglePlayback}
              accessibilityRole="button"
              accessibilityLabel={isPlaying ? 'Pause podcast' : 'Play podcast'}
              style={styles.transportButton}
            >
              {isBuffering
                ? <ActivityIndicator size="small" color={colors.primary} />
                : <Feather name={isPlaying ? 'pause' : 'play'} size={18} color={colors.primary} />}
            </Pressable>
          </View>
          <PodcastScrubber
            position={podcastPosition}
            duration={podcastDuration}
            onSeek={seekPodcastTo}
          />
        </View>
      )}

      {podcastQueue.length > 0 && (
        <View style={styles.queueCard}>
          <View style={styles.queueHeading}>
            <View>
              <Text style={styles.eyebrow}>UP NEXT</Text>
              <Text style={styles.queueTitle}>{podcastQueue.length} queued</Text>
            </View>
            <Pressable onPress={skipPodcast} accessibilityLabel="Play next queued episode" style={styles.skipButton}>
              <Feather name="skip-forward" size={16} color={colors.primary} />
            </Pressable>
          </View>
          {podcastQueue.slice(0, 5).map((episode, index) => (
            <View key={episode.id} style={styles.queueRow}>
              <Text style={styles.queueNumber}>{index + 1}</Text>
              <View style={styles.queueCopy}>
                <Text numberOfLines={1} style={styles.queueEpisode}>{episode.title}</Text>
                <Text numberOfLines={1} style={styles.queueShow}>{episode.showName}</Text>
              </View>
              <Pressable
                onPress={() => removeQueuedPodcast(episode.id)}
                accessibilityLabel={`Remove ${episode.title} from queue`}
                hitSlop={8}
              >
                <Feather name="x" size={16} color={colors.mutedForeground} />
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {playbackError && (
        <View style={styles.playbackError}>
          <Text style={styles.statusText}>This episode couldn’t play. Try it again in a moment.</Text>
        </View>
      )}

      <View style={styles.episodeList}>
        {show.episodes.map((episode, index) => {
          const isCurrent = playbackKind === 'podcast' && currentPodcast?.id === episode.id;
          const playing = isCurrent && isPlaying;
          const loading = isCurrent && isBuffering;
          const queued = podcastQueue.some((queuedEpisode) => queuedEpisode.id === episode.id);
          return (
            <View key={episode.id} style={styles.episodeRow}>
              <Text style={styles.episodeNumber}>{String(index + 1).padStart(2, '0')}</Text>
              <View style={styles.episodeCopy}>
                <Text style={styles.episodeDate}>{episode.dateLabel}</Text>
                <Text style={styles.episodeTitle}>{episode.title}</Text>
              </View>
              <Pressable
                onPress={() => enqueuePodcast(episode, show)}
                disabled={queued || isCurrent}
                accessibilityLabel={`Add ${episode.title} to queue`}
                style={[styles.queueButton, (queued || isCurrent) && styles.buttonDisabled]}
              >
                <Feather name={queued ? 'check' : 'plus'} size={17} color={colors.primary} />
              </Pressable>
              {/* SHARING AN EPISODE. Owner, 2026-12-03: "how do i share articles and podcasts
                  from the app?" -- articles had a share button and podcasts had none. The
                  link is the aimed-destination one the dashboard already answers at
                  /app/<path>, so a friend with the app lands on this episode and a friend
                  without it lands in the Play Store. Hidden rather than broken when an
                  episode has no usable reference. */}
              {episodeLink(episode.id) ? (
                <Pressable
                  onPress={() => {
                    void shareWithLink(`${episode.title} — ${show.name}\n${episodeLink(episode.id)}`);
                  }}
                  accessibilityLabel={`Share ${episode.title}`}
                  style={styles.queueButton}
                >
                  <Feather name="share-2" size={16} color={colors.primary} />
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => {
                  if (isCurrent) togglePlayback();
                  else playPodcast(episode, show);
                }}
                accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${episode.title}`}
                style={styles.episodePlay}
              >
                {loading
                  ? <ActivityIndicator size="small" color={colors.primary} />
                  : <Feather name={playing ? 'pause' : 'play'} size={17} color={colors.primary} />}
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { paddingBottom: 30 },
  intro: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 },
  eyebrow: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.5, marginBottom: 7 },
  title: { color: '#F7F9FC', fontSize: 34, fontWeight: '700', letterSpacing: -1.2 },
  introCopy: { color: '#A7B7CC', fontSize: 13, lineHeight: 20, marginTop: 9, maxWidth: 320 },
  showList: { paddingHorizontal: 20, gap: 18 },
  showCard: { overflow: 'hidden', borderWidth: 1, borderColor: '#204570', backgroundColor: '#0D2A57' },
  showArtwork: { width: '100%', height: 200, backgroundColor: '#123363' },
  showArtworkFallback: { width: '100%', height: 200, alignItems: 'center', justifyContent: 'center', backgroundColor: '#123363' },
  showCopy: { padding: 17 },
  showTitle: { color: '#F7F9FC', fontSize: 22, fontWeight: '700', letterSpacing: -0.6 },
  showDescription: { color: '#A7B7CC', fontSize: 12, lineHeight: 18, marginTop: 8 },
  descriptionToggle: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' },
  descriptionToggleText: { color: '#FF6B6B', fontSize: 11, fontWeight: '700' },
  descriptionMeasure: { position: 'absolute', opacity: 0, pointerEvents: 'none' },
  episodeCount: { color: '#7890AE', fontSize: 9, fontWeight: '700', letterSpacing: 1.1, marginTop: 12 },
  openShow: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14, borderTopWidth: 1, borderTopColor: '#204570' },
  openShowText: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.1 },
  errorText: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 0.7, lineHeight: 16, marginTop: 10 },
  fullStatus: { minHeight: 420, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 32 },
  statusTitle: { color: '#F7F9FC', fontSize: 17, fontWeight: '700', textAlign: 'center' },
  statusText: { color: '#A7B7CC', fontSize: 13, lineHeight: 19, textAlign: 'center' },
  allShows: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', marginHorizontal: 20, marginBottom: 16 },
  allShowsText: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.1 },
  showHero: { paddingHorizontal: 20, paddingBottom: 20 },
  heroArtwork: { width: '100%', aspectRatio: 1, maxHeight: 340, marginBottom: 20, backgroundColor: '#123363' },
  heroArtworkFallback: { width: '100%', height: 280, alignItems: 'center', justifyContent: 'center', marginBottom: 20, backgroundColor: '#123363' },
  showHeroTitle: { color: '#F7F9FC', fontSize: 29, fontWeight: '700', letterSpacing: -1 },
  showHeroDescription: { color: '#A7B7CC', fontSize: 13, lineHeight: 20, marginTop: 10 },
  nowPlayingCard: { marginHorizontal: 20, marginBottom: 20, padding: 14, minHeight: 112, borderWidth: 1, borderColor: '#2C4B75', backgroundColor: '#0D2A57' },
  nowPlayingTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  nowPlayingCopy: { flex: 1 },
  nowPlayingTitle: { color: '#F7F9FC', fontSize: 14, fontWeight: '700' },
  nowPlayingShow: { color: '#A7B7CC', fontSize: 11, marginTop: 4 },
  transportButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E43B48' },
  forwardSeconds: { position: 'absolute', color: '#FF6B6B', fontSize: 8, fontWeight: '800' },
  queueCard: { marginHorizontal: 20, marginBottom: 20, padding: 15, borderWidth: 1, borderColor: '#2C4B75', backgroundColor: '#0D2A57' },
  queueHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  queueTitle: { color: '#F7F9FC', fontSize: 18, fontWeight: '700' },
  skipButton: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E43B48' },
  queueRow: { minHeight: 51, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: 1, borderTopColor: '#204570' },
  queueNumber: { width: 16, color: '#7890AE', fontSize: 10, fontWeight: '700' },
  queueCopy: { flex: 1 },
  queueEpisode: { color: '#F7F9FC', fontSize: 12, fontWeight: '600' },
  queueShow: { color: '#A7B7CC', fontSize: 10, marginTop: 3 },
  playbackError: { marginHorizontal: 20, marginBottom: 12, padding: 12, borderWidth: 1, borderColor: '#682B38', backgroundColor: '#2A1A2E' },
  episodeList: { paddingHorizontal: 20 },
  episodeRow: { minHeight: 84, flexDirection: 'row', alignItems: 'center', gap: 9, borderTopWidth: 1, borderTopColor: '#204570', paddingVertical: 12 },
  episodeNumber: { width: 24, color: '#7890AE', fontSize: 10, fontWeight: '700' },
  episodeCopy: { flex: 1 },
  episodeDate: { color: '#FF6B6B', fontSize: 9, fontWeight: '700', letterSpacing: 0.8, marginBottom: 5 },
  episodeTitle: { color: '#F7F9FC', fontSize: 13, lineHeight: 18, fontWeight: '600' },
  queueButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2C4B75' },
  buttonDisabled: { opacity: 0.45 },
  episodePlay: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E43B48' },
});