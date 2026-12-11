import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import React from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '@/hooks/useColors';
import { Station, usePlayer } from '@/context/PlayerContext';
import { Story } from '@/lib/news';
import { PodcastScrubber } from '@/components/PodcastScrubber';
import { ShareAppButton } from '@/components/ShareAppButton';
import { canEnterPictureInPicture, enterPictureInPicture } from '@/lib/pictureInPicture';

export function PlayingEqualizer({
  playing,
  compact = false,
}: {
  playing: boolean;
  compact?: boolean;
}) {
  const bars = React.useRef([
    new Animated.Value(0.35),
    new Animated.Value(0.7),
    new Animated.Value(0.45),
    new Animated.Value(0.8),
  ]).current;

  React.useEffect(() => {
    if (!playing) {
      bars.forEach((bar) => {
        bar.stopAnimation();
        bar.setValue(0.35);
      });
      return;
    }
    const loops = bars.map((bar, index) => Animated.loop(
      Animated.sequence([
        Animated.timing(bar, {
          toValue: index % 2 === 0 ? 1 : 0.65,
          duration: 280 + index * 65,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== 'web',
        }),
        Animated.timing(bar, {
          toValue: index % 2 === 0 ? 0.4 : 0.25,
          duration: 320 + index * 55,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== 'web',
        }),
      ]),
    ));
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [bars, playing]);

  if (!playing) return null;
  return (
    <View
      accessibilityLabel="Live audio playing"
      style={[styles.equalizer, compact && styles.equalizerCompact]}
    >
      {bars.map((bar, index) => (
        <Animated.View
          key={index}
          style={[
            styles.equalizerBar,
            compact && styles.equalizerBarCompact,
            { transform: [{ scaleY: bar }] },
          ]}
        />
      ))}
    </View>
  );
}

export function EditorialPlaceholder({
  style,
  label = 'EJAZZ NEWS',
}: {
  style?: StyleProp<ViewStyle>;
  label?: string;
}) {
  return (
    <LinearGradient colors={['#173A68', '#091B3A', '#3A132C']} style={[styles.editorialPlaceholder, style]}>
      <View style={styles.placeholderMark}>
        <View style={styles.placeholderCut} />
      </View>
      <View>
        <Text style={styles.placeholderLabel}>{label}</Text>
        <Text style={styles.placeholderTitle}>STORIES{'\n'}THAT MOVE</Text>
      </View>
      <View style={styles.placeholderRule} />
    </LinearGradient>
  );
}

export function EJazzWordmark({ compact = false }: { compact?: boolean }) {
  const colors = useColors();
  return (
    <View style={styles.wordmark}>
      <View style={[styles.mark, { backgroundColor: colors.primary }]}>
        <View style={styles.markCut} />
      </View>
      <Text style={[styles.wordmarkText, compact && styles.wordmarkCompact]}>EJAZZ</Text>
    </View>
  );
}

export function PlayButton({
  playing,
  onPress,
  size = 'large',
  loading = false,
}: {
  playing: boolean;
  onPress: () => void;
  size?: 'small' | 'large';
  loading?: boolean;
}) {
  const colors = useColors();
  const diameter = size === 'large' ? 64 : 42;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={playing ? 'Pause live stream' : 'Play live stream'}
      onPress={onPress}
      style={({ pressed }) => [
        styles.playButton,
        {
          width: diameter,
          height: diameter,
          borderRadius: diameter / 2,
          backgroundColor: colors.primary,
          opacity: pressed ? 0.78 : 1,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={colors.primaryForeground} />
      ) : (
        <Feather
          name={playing ? 'pause' : 'play'}
          size={size === 'large' ? 24 : 16}
          color={colors.primaryForeground}
          style={playing ? undefined : { marginLeft: 3 }}
        />
      )}
    </Pressable>
  );
}

export function StationCard({ station }: { station: Station }) {
  const { activeStation, isPlaying, playbackKind, selectStation, toggleRadioPlayback } = usePlayer();
  const colors = useColors();
  const isSelected = station.id === activeStation.id;
  /* TAP A STATION AND YOU ARE LISTENING TO IT. Both this card and its play button used to run
     `if (!isSelected) selectStation(id)` and stop there, so tapping play on a station you were
     not already on selected it and played NOTHING -- you had to tap a second time. The owner,
     2026-12-10: "tap play to tune in".

     Switching while something is already playing must not toggle: `selectStation` swaps the
     stream under a live player, so calling toggle as well would stop the audio you just asked
     for. Same rule the deep-link handler in radio.tsx follows -- only ever starts, never stops. */
  const tuneIn = () => {
    if (isSelected) {
      toggleRadioPlayback();
      return;
    }
    selectStation(station.id);
    if (!(playbackKind === 'radio' && isPlaying)) toggleRadioPlayback();
  };
  return (
    <Pressable
      onPress={tuneIn}
      style={({ pressed }) => [
        styles.stationCard,
        { borderColor: isSelected ? station.color : colors.border, opacity: pressed ? 0.9 : 1 },
      ]}
    >
      <Image source={station.artwork} contentFit="cover" style={styles.stationArtwork} />
      <LinearGradient
        colors={['rgba(52,21,46,0.08)', 'rgba(4,17,39,0.97)']}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.stationCardContent}>
        <View style={styles.stationTopRow}>
          <View style={styles.livePill}>
            <View style={[styles.liveDot, { backgroundColor: colors.accent }]} />
            <Text style={styles.liveText}>LIVE</Text>
          </View>
          <View style={styles.stationLogoChip}>
            <Image source={station.logo} contentFit="contain" style={styles.stationLogo} />
          </View>
        </View>
        <View style={styles.stationCardBottom}>
          <View style={styles.stationCopy}>
            <Text style={styles.stationName}>{station.name}</Text>
            <Text style={styles.stationDescription} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{station.genre}</Text>
          </View>
          <PlayButton
            playing={playbackKind === 'radio' && isSelected && isPlaying}
            onPress={tuneIn}
            size="small"
          />
        </View>
      </View>
    </Pressable>
  );
}

export function StoryCard({ story, featured = false }: { story: Story; featured?: boolean }) {
  const colors = useColors();
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.push(`/article?id=${story.id}`)}
      style={({ pressed }) => [
        styles.storyPressable,
        featured && styles.storyPressableFeatured,
        { opacity: pressed ? 0.88 : 1 },
      ]}
    >
      {story.imageUrl ? (
        <Image
          source={story.imageUrl}
          contentFit="cover"
          transition={180}
          style={[styles.storyImage, featured && styles.storyImageFeatured]}
        />
      ) : (
        <EditorialPlaceholder
          label={story.category}
          style={[styles.storyImage, featured && styles.storyImageFeatured]}
        />
      )}
      <View style={styles.storyMeta}>
        <Text style={[styles.storyCategory, { color: colors.accent }]}>{story.category}</Text>
        <Text style={[styles.storyTitle, featured && styles.storyTitleFeatured]}>{story.title}</Text>
        {featured && <Text style={styles.storyExcerpt}>{story.excerpt}</Text>}
        <Text style={styles.storyTime}>{[story.dateLabel, story.time].filter(Boolean).join('  •  ')}</Text>
      </View>
    </Pressable>
  );
}

// Vertical space the MiniPlayer + tab bar occupy above the screen bottom.
// 76 = tab bar height; 100 = MiniPlayer's tallest state (podcast mode with
// scrubber). Scrollable screens add `insets.bottom` to this for their
// bottom padding so nothing -- including inline success/error banners --
// ever renders behind the player.
export const MINI_PLAYER_CLEARANCE = 176;

export function MiniPlayer() {
  const {
    activeStation,
    playbackKind,
    currentPodcast,
    podcastQueue,
    isPlaying,
    isBuffering,
    togglePlayback,
    skipPodcast,
    seekPodcastForward,
    seekPodcastTo,
    podcastPosition,
    podcastDuration,
    trackArtist,
    trackTitle,
    stopPlayback,
  } = usePlayer();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const isPodcast = playbackKind === 'podcast' && !!currentPodcast;
  return (
    <View style={[styles.miniPlayerWrap, { bottom: 76 + Math.max(insets.bottom, 0) }]}>
      <Pressable
        onPress={() => router.push(
          isPodcast
            ? { pathname: '/radio', params: { mode: 'podcasts' } }
            : '/radio',
        )}
        style={[styles.miniPlayer, isPodcast && styles.miniPlayerPodcast]}
      >
        {isPodcast ? (
          currentPodcast.artworkUrl ? (
            <Image source={currentPodcast.artworkUrl} contentFit="cover" style={styles.miniPodcastArtwork} />
          ) : (
            <View style={styles.miniPodcastFallback}>
              <Feather name="mic" size={18} color={colors.accent} />
            </View>
          )
        ) : (
          <View style={styles.miniLogoChip}>
            <Image source={activeStation.logo} contentFit="contain" style={styles.miniLogo} />
          </View>
        )}
        <View style={styles.miniCopy}>
          <View style={styles.miniTitleRow}>
            <View style={[styles.liveDot, { backgroundColor: colors.accent }]} />
            <Text numberOfLines={1} style={styles.miniLive}>
              {isPodcast
                ? `PODCAST · ${currentPodcast.showName}`
                : `LIVE ON ${activeStation.shortName}`}
            </Text>
            <PlayingEqualizer playing={isPlaying} compact />
          </View>
          <Text numberOfLines={1} style={styles.miniTrack}>
            {isPodcast ? currentPodcast.title : `${trackArtist} · ${trackTitle}`}
          </Text>
        </View>
        <View style={styles.miniActions}>
          {isPodcast && (
            <Pressable
              onPress={(event) => {
                event.stopPropagation();
                seekPodcastForward(30);
              }}
              accessibilityRole="button"
              accessibilityLabel="Skip podcast forward 30 seconds"
              hitSlop={8}
              style={styles.miniNext}
            >
              <Feather name="rotate-cw" size={15} color={colors.mutedForeground} />
              <Text style={styles.miniQueueCount}>30</Text>
            </Pressable>
          )}
          {isPodcast && podcastQueue.length > 0 && (
            <Pressable
              onPress={(event) => {
                event.stopPropagation();
                skipPodcast();
              }}
              accessibilityRole="button"
              accessibilityLabel={`Play next episode. ${podcastQueue.length} queued`}
              hitSlop={8}
              style={styles.miniNext}
            >
              <Feather name="skip-forward" size={15} color={colors.mutedForeground} />
              <Text style={styles.miniQueueCount}>{podcastQueue.length}</Text>
            </Pressable>
          )}
          <Pressable
            onPress={(event) => {
              event.stopPropagation();
              togglePlayback();
            }}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? 'Pause playback' : 'Play playback'}
            hitSlop={10}
            style={styles.miniPlay}
          >
            {isBuffering ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Feather name={isPlaying ? 'pause' : 'play'} size={18} color={colors.primary} />
            )}
          </Pressable>
          {isPlaying && canEnterPictureInPicture() && (
            <Pressable
              onPress={(event) => {
                event.stopPropagation();
                void enterPictureInPicture().catch((error: unknown) => {
                  console.warn('[EJazz PiP] Could not enter picture-in-picture mode.', error);
                });
              }}
              accessibilityRole="button"
              accessibilityLabel="Open player in picture-in-picture"
              hitSlop={10}
              style={styles.miniNext}
            >
              <Feather name="minimize-2" size={16} color={colors.mutedForeground} />
            </Pressable>
          )}
        {!isPodcast && (
          <Pressable
            onPress={(event) => {
              event.stopPropagation();
              stopPlayback();
            }}
            accessibilityRole="button"
            accessibilityLabel="Stop playback"
            hitSlop={10}
            style={styles.miniNext}
          >
            <Feather name="square" size={15} color={colors.mutedForeground} />
          </Pressable>
        )}
        </View>
        {isPodcast && (
          <View style={styles.miniScrubber}>
            <PodcastScrubber
              compact
              position={podcastPosition}
              duration={podcastDuration}
              onSeek={seekPodcastTo}
            />
          </View>
        )}
      </Pressable>
    </View>
  );
}

export function PictureInPicturePlayer() {
  const {
    activeStation,
    currentPodcast,
    playbackKind,
    isPlaying,
    togglePlayback,
    stopPlayback,
    trackTitle,
    trackArtist,
  } = usePlayer();
  const colors = useColors();
  const isPodcast = playbackKind === 'podcast' && !!currentPodcast;

  return (
    <View style={[styles.pipPlayer, { backgroundColor: colors.background }]}>
      <View style={[styles.pipArtwork, { backgroundColor: colors.card }]}>
        {isPodcast && currentPodcast.artworkUrl ? (
          <Image source={currentPodcast.artworkUrl} contentFit="cover" style={styles.pipArtworkImage} />
        ) : isPodcast ? (
          <Feather name="mic" size={19} color={colors.accent} />
        ) : (
          <Image source={activeStation.logo} contentFit="contain" style={styles.pipArtworkImage} />
        )}
      </View>
      <View style={styles.pipCopy}>
        <Text numberOfLines={1} style={[styles.pipLabel, { color: colors.accent }]}>
          {isPodcast ? currentPodcast.showName : `LIVE · ${activeStation.shortName}`}
        </Text>
        <Text numberOfLines={1} style={[styles.pipTitle, { color: colors.foreground }]}>
          {isPodcast ? currentPodcast.title : trackTitle}
        </Text>
        <Text numberOfLines={1} style={[styles.pipSubtitle, { color: colors.mutedForeground }]}>
          {isPodcast ? currentPodcast.showName : trackArtist}
        </Text>
      </View>
      <Pressable
        onPress={togglePlayback}
        accessibilityRole="button"
        accessibilityLabel={isPlaying ? 'Pause playback' : 'Resume playback'}
        style={[styles.pipPlay, { backgroundColor: colors.primary }]}
      >
        <Feather
          name={isPlaying ? 'pause' : 'play'}
          size={17}
          color={colors.primaryForeground}
        />
      </Pressable>
      <Pressable
        onPress={stopPlayback}
        accessibilityRole="button"
        accessibilityLabel="Stop playback"
        hitSlop={8}
        style={styles.pipStop}
      >
        <Feather name="square" size={14} color={colors.mutedForeground} />
      </Pressable>
    </View>
  );
}

export function ScreenHeader({ eyebrow, title }: { eyebrow?: string; title: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.screenHeader, { paddingTop: insets.top + 12 }]}>
      <EJazzWordmark compact />
      <View>
        {eyebrow && <Text style={styles.headerEyebrow}>{eyebrow}</Text>}
        <Text style={styles.headerTitle}>{title}</Text>
      </View>
      {/* Top-right corner, level with the wordmark: share the app. */}
      <ShareAppButton style={{ position: 'absolute', right: 10, top: insets.top + 2 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  equalizer: { height: 16, flexDirection: 'row', alignItems: 'center', gap: 3 },
  equalizerCompact: { height: 10, gap: 2, marginLeft: 2 },
  equalizerBar: { width: 2, height: 14, borderRadius: 1, backgroundColor: '#FF6B6B' },
  equalizerBarCompact: { width: 1.5, height: 9 },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  mark: { width: 22, height: 22, transform: [{ skewX: '-16deg' }], justifyContent: 'center' },
  markCut: { width: 13, height: 3, backgroundColor: '#071B3A', alignSelf: 'center' },
  wordmarkText: { color: '#F7F9FC', fontSize: 18, fontWeight: '700', letterSpacing: 3.4 },
  wordmarkCompact: { fontSize: 14, letterSpacing: 2.4 },
  playButton: { alignItems: 'center', justifyContent: 'center' },
  stationCard: { flex: 1, height: 176, borderWidth: 1, overflow: 'hidden', backgroundColor: '#0D2A57' },
  stationArtwork: { ...StyleSheet.absoluteFill, opacity: 0.75 },
  stationCardContent: { flex: 1, justifyContent: 'space-between', padding: 16 },
  stationTopRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  livePill: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, paddingVertical: 6, backgroundColor: 'rgba(7,8,11,0.7)' },
  stationLogoChip: { width: 54, height: 42, padding: 5, borderRadius: 8, backgroundColor: '#FFFFFF' },
  stationLogo: { width: '100%', height: '100%' },
  liveDot: { width: 6, height: 6, borderRadius: 3 },
  liveText: { color: '#F7F9FC', fontSize: 10, fontWeight: '700', letterSpacing: 1.3 },
  stationCardBottom: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' },
  stationCopy: { flex: 1, paddingRight: 12 },
  stationName: { color: '#F7F9FC', fontSize: 19, fontWeight: '700', letterSpacing: -0.7 },
  stationDescription: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 0.6, marginTop: 6 },
  storyPressable: { flexDirection: 'row', gap: 14 },
  storyPressableFeatured: { flexDirection: 'column' },
  storyImage: { width: 104, height: 104, backgroundColor: '#163761' },
  storyImageFeatured: { width: '100%', height: 222 },
  editorialPlaceholder: { overflow: 'hidden', padding: 14, justifyContent: 'space-between' },
  placeholderMark: { width: 28, height: 28, backgroundColor: '#E43B48', transform: [{ skewX: '-16deg' }], justifyContent: 'center' },
  placeholderCut: { width: 16, height: 3, backgroundColor: '#091B3A', alignSelf: 'center' },
  placeholderLabel: { color: '#FF6B6B', fontSize: 8, fontWeight: '700', letterSpacing: 1.2, marginBottom: 4 },
  placeholderTitle: { color: '#F7F9FC', fontSize: 14, lineHeight: 15, fontWeight: '700', letterSpacing: -0.4 },
  placeholderRule: { width: '42%', height: 2, backgroundColor: '#E43B48' },
  storyMeta: { flex: 1, justifyContent: 'center' },
  storyCategory: { fontSize: 10, fontWeight: '700', letterSpacing: 1.5, marginBottom: 7 },
  storyTitle: { color: '#F7F9FC', fontSize: 16, lineHeight: 21, fontWeight: '700' },
  storyTitleFeatured: { fontSize: 24, lineHeight: 29, letterSpacing: -0.5 },
  storyExcerpt: { color: '#A7B7CC', fontSize: 13, lineHeight: 19, marginTop: 9 },
  storyTime: { color: '#7890AE', fontSize: 10, fontWeight: '600', letterSpacing: 1.1, marginTop: 10 },
  miniPlayerWrap: { position: 'absolute', left: 12, right: 12, zIndex: 20 },
  miniPlayer: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 8, paddingRight: 12, backgroundColor: '#102B55', borderWidth: 1, borderColor: '#2C4B75' },
  miniPlayerPodcast: { paddingBottom: 32 },
  miniScrubber: { position: 'absolute', left: 8, right: 8, bottom: 2 },
  miniLogoChip: { width: 42, height: 42, padding: 4, borderRadius: 8, backgroundColor: '#FFFFFF' },
  miniLogo: { width: '100%', height: '100%' },
  miniPodcastArtwork: { width: 42, height: 42, borderRadius: 7, backgroundColor: '#123363' },
  miniPodcastFallback: { width: 42, height: 42, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: '#123363' },
  miniCopy: { flex: 1, gap: 3 },
  miniTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  miniLive: { color: '#FF6B6B', fontSize: 9, fontWeight: '700', letterSpacing: 0.8 },
  miniTrack: { color: '#F7F9FC', fontSize: 12, fontWeight: '600' },
  miniActions: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  miniNext: { minWidth: 34, height: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 },
  miniQueueCount: { color: '#A7B7CC', fontSize: 8, fontWeight: '700' },
  miniPlay: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  pipPlayer: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  pipArtwork: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 6, overflow: 'hidden' },
  pipArtworkImage: { width: '100%', height: '100%' },
  pipCopy: { flex: 1, minWidth: 0, gap: 2 },
  pipLabel: { fontSize: 8, fontWeight: '700', letterSpacing: 0.5 },
  pipTitle: { fontSize: 11, fontWeight: '700' },
  pipSubtitle: { fontSize: 9 },
  pipPlay: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 17 },
  pipStop: { width: 28, height: 34, alignItems: 'center', justifyContent: 'center' },
  screenHeader: { paddingHorizontal: 20, paddingBottom: 18, gap: 21 },
  headerEyebrow: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.6, marginBottom: 5 },
  headerTitle: { color: '#F7F9FC', fontSize: 32, fontWeight: '700', letterSpacing: -1.2 },
});