import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MINI_PLAYER_CLEARANCE, PlayButton, PlayingEqualizer } from '@/components/MediaComponents';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { PodcastsPanel } from '@/components/PodcastsPanel';
import { useAppConfig, type RequestStatus } from '@/lib/appConfig';
import { useColors } from '@/hooks/useColors';
import { usePlayer, type StationId } from '@/context/PlayerContext';
import {
  formatScheduleLength,
  formatScheduleWhen,
  useExtraSchedule,
  useExtraSongRequest,
  useExtraSongSearch,
  useSongRequest,
} from '@/lib/radio';
import {
  usePastChart, usePastChartCard, useSongFact, useStationCharts,
  type StationChart, type StationChartDesign, type StationChartEntry,
} from '@/lib/stationExtras';
import { classifyLineup, useShows } from '@/lib/shows';
import { LineupCard, LineupRow, ShowLineupCard } from '@/components/LineupCard';
import { useShareApp } from '@/lib/shareApp';
import { OfflineState } from '@/components/OfflineState';
import { useService } from '@/lib/reachability';

/* A station id, or the podcasts pane. Was a closed three-way union, which made a third
   station a compile error instead of a configuration change. */
type RadioView = StationId | 'podcasts';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Fri 17 Oct" from a YYYY-MM-DD calendar date (UTC arithmetic: it is a date, not an instant). */
function formatChartDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`;
}

/** Where a gradient runs, as the dashboard's three directions. */
const GRADIENT_ENDS = {
  vertical: { start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } },
  horizontal: { start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
  diagonal: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
} as const;

/** Used when a countdown has no design chosen -- the app's own palette, not a blank box. */
const BOARD_FALLBACK = { bg: '#0E1E3A', accent: '#FF6B6B', text: '#F7F9FC' };

/**
 * What happened to a song since the previous chart, drawn the way the picture draws it: an arrow,
 * a NEW mark for an entry that was not there before, and last week's position.
 *
 * Inside the design's own two colours rather than the usual green and red -- the whole point of
 * this board is that it is in the operator's palette, and a design has no "good" and "bad" colour
 * to borrow. A rise gets the accent, a fall and a hold get the text colour at lower strength, so
 * direction still reads at a glance without inventing a third colour.
 *
 * Nothing is drawn when the server said nothing (a chart on its first day has no movement for any
 * row), which is why `move` being absent is not the same as "same".
 */
/** The card's own movement colours (share_cards.py: UP_COLOUR / DOWN_COLOUR), so the board and
 *  the picture never disagree about which way is good news. */
const CHART_UP = '#2ECC71';
const CHART_DOWN = '#FF5A5F';

function ChartMoveMark({
  entry, design, accent, ink,
}: {
  entry: StationChartEntry;
  design?: StationChartDesign | null;
  accent: string;
  ink: string;
}) {
  const arrows = design ? design.showArrows : true;
  const badge = design ? design.showNewBadge : true;
  const lastWeek = design ? design.showLastWeek : false;
  const isNew = entry.move === 'new';
  const showBadge = isNew && badge;
  const showArrow = arrows && (entry.move === 'up' || entry.move === 'down' || entry.move === 'same');
  // Last week's number says nothing for a new entry -- it had none.
  const showLast = lastWeek && !isNew && typeof entry.lastWeek === 'number';
  if (!showBadge && !showArrow && !showLast) return null;
  // THE NUMBER IS THE POINT -- the same rule the shared card follows (share_cards.py,
  // `_move_chip`). An arrow says a song moved; "+4" says how far, which is the part worth
  // reading. Where last week's place is unknown the arrow stands alone, because inventing a
  // distance would be worse than showing none. A non-mover gets a dash rather than an arrow:
  // ten arrows down a chart read as ten things happening.
  const delta = !isNew && typeof entry.lastWeek === 'number'
    ? entry.lastWeek - entry.position
    : null;
  const movedUp = entry.move === 'up';
  const moveColour = entry.move === 'same' || !delta
    ? `${ink}8C`
    : movedUp ? CHART_UP : CHART_DOWN;
  return (
    <View style={styles.chartBoardMove}>
      {showBadge ? (
        <Text style={[styles.chartBoardNew, { color: accent, borderColor: accent }]}>NEW</Text>
      ) : null}
      {showArrow ? (
        entry.move === 'same' || !delta ? (
          <Text style={[styles.chartBoardDash, { color: `${ink}8C` }]}>–</Text>
        ) : (
          <View style={styles.chartBoardChip}>
            <Feather name={movedUp ? 'arrow-up' : 'arrow-down'} size={12} color={moveColour} />
            <Text style={[styles.chartBoardDelta, { color: moveColour }]}>
              {delta > 0 ? `+${delta}` : String(delta)}
            </Text>
          </View>
        )
      ) : null}
      {showLast ? <Text style={[styles.chartBoardLast, { color: `${ink}99` }]}>{entry.lastWeek}</Text> : null}
    </View>
  );
}

/**
 * The chart drawn as TEXT, in the colours of the card design the operator chose.
 *
 * It used to be the card PNG for today and a drawn box for earlier days. Now it is this box for
 * both: text is crisp at any size, selectable, readable by a screen reader, costs no image
 * download, and -- unlike the picture -- it still works for a countdown with no design and for a
 * design that is not 9:16. The PICTURE is still what gets shared, so what people post is unchanged.
 *
 * Colours only, deliberately: the server sends no layout switches, because this draws the app's own
 * layout rather than imitating the renderer's. It will not be pixel-identical to the picture and is
 * not meant to be.
 */
function ChartBoard({
  design, kicker, title, entries,
}: {
  design?: StationChartDesign | null;
  kicker: string;
  title: string;
  entries: StationChartEntry[];
}) {
  const [width, setWidth] = React.useState(0);
  const accent = design?.accentColor || BOARD_FALLBACK.accent;
  const ink = design?.textColor || BOARD_FALLBACK.text;
  // With no design chosen the app shows what it has, which is what it did before these switches
  // existed. With one, the operator's choice on the Card Designs tab decides -- the same choice
  // the picture obeys, so the two never disagree about whether this chart has covers.
  const artwork = design ? design.showArtwork : true;
  // The card's own shape, while still free to grow: a chart longer than ten rows is never clipped.
  const box = [styles.chartBoard, width ? { minHeight: (width * 16) / 9 } : null];
  const onLayout = (e: { nativeEvent: { layout: { width: number } } }) => setWidth(e.nativeEvent.layout.width);

  const inner = (
    <>
      {kicker ? <Text style={[styles.chartBoardKicker, { color: accent }]}>{kicker.toUpperCase()}</Text> : null}
      <Text style={[styles.chartBoardTitle, { color: ink }]}>{title}</Text>
      <View style={[styles.chartBoardRule, { backgroundColor: accent }]} />
      {entries.map((entry, index) => (
        /* THE TOP THREE ARE LIT, as they are on the card: ten identical rows give the eye
           nothing to land on, and the three places anybody argues about are the top three.
           The tint is mixed from the design's OWN accent over its own background and fades
           across the three, so a recoloured design stays one design -- never a colour of this
           screen's own. Skipped on a chart of three or fewer, where lighting everything lights
           nothing. */
        <View
          key={`board-${entry.position}`}
          style={[
            styles.chartBoardRow,
            index < 3 && entries.length > 3
              ? {
                  backgroundColor: `${accent}${['24', '18', '0E'][index]}`,
                  borderLeftWidth: 3,
                  borderLeftColor: accent,
                  paddingLeft: 9,
                  borderRadius: 8,
                }
              : null,
          ]}
        >
          <Text style={[styles.chartBoardPos, { color: accent }]}>{entry.position}</Text>
          {artwork ? (
            // The empty square is deliberate: a row with no cached cover keeps the same shape as
            // the rows around it, so the list does not comb in and out down the chart.
            <Image
              source={entry.artUrl ? { uri: entry.artUrl } : undefined}
              style={[styles.chartBoardArt, { backgroundColor: `${ink}1F` }]}
              contentFit="cover"
              transition={120}
              accessibilityIgnoresInvertColors
            />
          ) : null}
          <View style={styles.historyCopy}>
            <Text numberOfLines={1} style={[styles.chartBoardTrack, { color: ink }]}>{entry.title}</Text>
            {!!entry.artist && (
              <Text numberOfLines={1} style={[styles.chartBoardArtist, { color: ink }]}>{entry.artist}</Text>
            )}
          </View>
          <ChartMoveMark entry={entry} design={design} accent={accent} ink={ink} />
        </View>
      ))}
      {design?.footerText ? (
        <Text style={[styles.chartBoardFooter, { color: accent }]}>{design.footerText}</Text>
      ) : null}
    </>
  );

  if (design?.bgMode === 'gradient') {
    const ends = GRADIENT_ENDS[design.gradientDirection] ?? GRADIENT_ENDS.vertical;
    return (
      <LinearGradient
        colors={[design.bgColor, design.bgColor2]}
        start={ends.start}
        end={ends.end}
        onLayout={onLayout}
        style={box}
      >
        {inner}
      </LinearGradient>
    );
  }
  return (
    <View onLayout={onLayout} style={[...box, { backgroundColor: design?.bgColor || BOARD_FALLBACK.bg }]}>
      {inner}
    </View>
  );
}

/**
 * One chart on a station's screen -- ONE day of it, never several side by side. A saved countdown
 * shows today's, and, only if the Control Room has allowed past days, a calendar icon beside the
 * title opens the list of days to look back at. The list is the server's own `pastDates`, so it
 * never offers a day that cannot be shown; a free calendar would, because the history only has a
 * row for a day the chart actually changed.
 */
function ChartSection({ chart, station }: { chart: StationChart; station: 'radio' | 'xtra' }) {
  const [picked, setPicked] = React.useState<string | null>(null);
  const [choosing, setChoosing] = React.useState(false);
  const past = usePastChart(station, chart.countdownId, picked);
  const share = useShareApp();
  const dates = chart.kind === 'countdown' ? (chart.pastDates ?? []) : [];
  const viewingPast = picked !== null && dates.includes(picked);
  // The picture of an earlier day, drawn in the SAME design as today's. Only asked for once a day
  // is actually being looked at, so the usual case costs nothing.
  const pastCard = usePastChartCard(chart.countdownId, viewingPast ? picked : null);
  const [cardFailed, setCardFailed] = React.useState(false);
  // The card for whichever day is on screen. Today's travels with the chart; an earlier day's is
  // fetched. Null means this countdown has no design yet, and the chart is drawn below instead.
  const card = viewingPast ? (pastCard.data ?? null) : (chart.card ?? null);
  const cardLoading = viewingPast && pastCard.isLoading;
  // A card that will not load must not leave an empty screen: one failure and this falls back to
  // drawing the chart, which needs nothing from the network.
  React.useEffect(() => { setCardFailed(false); }, [card?.url]);
  const showPicture = Boolean(card?.url) && !cardFailed;
  const entries = viewingPast ? (past.data ?? []) : chart.entries;
  const shown = chart.kind === 'countdown' ? entries : entries.slice(0, 10);
  // An earlier day's caption, written the way the dashboard writes the picture's: title and date,
  // then the rows. There is no image link to put under it, so the share is the words alone.
  const pastCaption = [
    `${chart.title}${picked ? ` — ${formatChartDay(picked)}` : ''}`,
    '',
    ...shown.map((e) => `${e.position}. ${e.title}${e.artist ? ` — ${e.artist}` : ''}`),
  ].join('\n');

  const choose = (date: string | null) => {
    setPicked(date);
    setChoosing(false);
  };

  return (
    <View style={styles.chartSection}>
      <Text style={styles.sectionEyebrow}>{viewingPast && picked ? `CHART · ${formatChartDay(picked).toUpperCase()}` : 'CHART'}</Text>
      <View style={styles.chartTitleRow}>
        <Text style={styles.chartTitle}>{chart.title}</Text>
        {dates.length > 0 ? (
          <Pressable
            onPress={() => setChoosing(true)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Choose a day"
            style={styles.chartDayButton}
          >
            <Feather name="calendar" size={16} color="#A7B7CC" />
          </Pressable>
        ) : null}
      </View>
      {viewingPast ? (
        <Pressable onPress={() => choose(null)} accessibilityRole="button" style={styles.chartBack}>
          <Text style={styles.chartBackText}>Back to today</Text>
        </Pressable>
      ) : null}
      {dates.length > 0 ? (
        <Modal visible={choosing} transparent animationType="fade" onRequestClose={() => setChoosing(false)}>
          {/* The backdrop is the way out as well as the Close row, so a tap anywhere sensible
              dismisses it -- Android's own back gesture is handled by onRequestClose. */}
          <Pressable style={styles.chartSheetBackdrop} onPress={() => setChoosing(false)}>
            <Pressable style={styles.chartSheet} onPress={() => {}}>
              <Text style={styles.chartSheetTitle}>Choose a day</Text>
              <ScrollView style={styles.chartSheetScroll}>
                {[null, ...dates].map((date) => {
                  const active = (date ?? null) === (viewingPast ? picked : null);
                  return (
                    <Pressable
                      key={date ?? 'today'}
                      onPress={() => choose(date)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={[styles.chartSheetRow, active ? styles.chartSheetRowActive : null]}
                    >
                      <Text style={[styles.chartSheetRowText, active ? styles.chartSheetRowTextActive : null]}>
                        {date ? formatChartDay(date) : 'Today'}
                      </Text>
                      {active ? <Feather name="check" size={16} color="#0B1730" /> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
              <Pressable onPress={() => setChoosing(false)} accessibilityRole="button" style={styles.chartSheetClose}>
                <Text style={styles.chartSheetCloseText}>Close</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}
      {viewingPast && (past.isLoading || cardLoading) ? <ActivityIndicator style={styles.chartStatus} /> : null}
      {viewingPast && past.isError ? <Text style={styles.chartStatusText}>That day's chart isn't available.</Text> : null}
      {/* The PICTURE is the chart on this screen: the card the dashboard drew, in the operator's
          own design, logos and all. An earlier day has its own picture in that same design -- same
          background, that day's songs -- fetched when the day is chosen. The drawn board below is
          the fallback for a countdown with no design yet, and for an image that will not load. */}
      {shown.length > 0 || showPicture ? (
        <View style={styles.chartCardBlock}>
          {showPicture && card ? (
            <Image
              source={{ uri: card.url }}
              style={styles.chartCardImage}
              contentFit="contain"
              transition={180}
              accessibilityLabel={`${chart.title}${picked ? ` — ${formatChartDay(picked)}` : ''}`}
              onError={() => setCardFailed(true)}
            />
          ) : shown.length > 0 ? (
            <ChartBoard
              design={chart.design}
              kicker={viewingPast && picked ? formatChartDay(picked) : (chart.design?.headerText ?? '')}
              title={chart.title}
              entries={shown}
            />
          ) : null}
          {share.enabled ? (
            <Pressable
              onPress={() =>
                card
                  ? share.shareCardImage(card.caption || chart.title, card.url)
                  : share.shareCard(pastCaption, '')
              }
              accessibilityRole="button"
              style={styles.chartCardShare}
            >
              <Feather name="share-2" size={14} color="#0B1730" />
              <Text style={styles.chartCardShareText}>Share this chart</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * When requests close or open again, under a request panel. The server computes this from
 * the windows set in the Control Room (lib/requestWindows.ts on the API side); nothing
 * here knows the rules, only the answer.
 */
function RequestHours({ status }: { status: RequestStatus }) {
  if (!status.nextChangeLabel && !status.schedule.length) return null;
  return (
    <View style={styles.requestHours}>
      {status.nextChangeLabel ? <Text style={styles.requestHoursLead}>{status.nextChangeLabel}</Text> : null}
      {status.schedule.length ? (
        <>
          <Text style={styles.requestHoursLead}>When requests are open</Text>
          {status.schedule.map((line) => (
            <Text key={line} style={styles.requestHoursLine}>{line}</Text>
          ))}
        </>
      ) : null}
    </View>
  );
}

export default function RadioScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // WHAT AN AIMED TAP ASKED FOR (lib/destination.ts). A notification, a takeover or a shared
  // link can land here with an instruction: this station, playing, requests open, the chart.
  const { mode, play, requests, chart, show, episode } = useLocalSearchParams<{
    mode?: string; play?: string; requests?: string; chart?: string; show?: string; episode?: string;
  }>();
  const [artist, setArtist] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [sender, setSender] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [dedication, setDedication] = React.useState('');
  const [formError, setFormError] = React.useState('');
  const [extraSearch, setExtraSearch] = React.useState('');
  const [debouncedExtraSearch, setDebouncedExtraSearch] = React.useState('');
  const { features, songRequests, links } = useAppConfig();
  const [rawViewMode, setViewMode] = React.useState<RadioView>(
    mode === 'podcasts' ? 'podcasts' : mode === 'extra' || mode === 'xtra' ? 'extra' : 'radio',
  );
  // If the Control Room switches podcasts off while someone is on that tab, fall back to the radio.
  const viewMode: RadioView = rawViewMode === 'podcasts' && !features.podcasts ? 'radio' : rawViewMode;
  const shareMessage = (fallback: string) => (links.shareText ? `${links.shareText}` : fallback);
  // Station shares carry the app download link too (it used to be text only).
  // `share` as a whole as well as the two helpers: the fact card shares a PICTURE
  // (`shareCardImage`), which the destructured pair does not include.
  const share = useShareApp();
  const { shareWithLink, shareApp } = share;
  // The request panel starts folded: one strip, tapped open when somebody actually wants it.
  const [requestPanelOpen, setRequestPanelOpen] = React.useState(false);
  // Already includes the request window: the server applies the schedule before it
  // answers, so these two booleans are the whole gate.
  const radioRequestsOpen = features.songRequests && songRequests.radioEnabled;
  const xtraRequestsOpen = features.songRequests && songRequests.xtraEnabled;
  const request = useSongRequest();
  const {
    playbackKind,
    isPlaying,
    isBuffering,
    streamError,
    streamErrorMessage,
    stations,
    selectStation,
    toggleRadioPlayback,
    retryPlayback,
    stopPlayback,
    viewingPreviousTracks,
    refreshMetadata,
    selectedStationId,
    viewingStationId,
    setViewingStation,
    viewingStation,
    viewingCurrentTrack,
    viewingNextTrack,
    viewingMetadataLoading,
    viewingMetadataError,
    viewingTrackTitle,
    viewingTrackArtist,
  } = usePlayer();

  React.useEffect(() => {
    if (viewMode === 'radio' || viewMode === 'extra') setViewingStation(viewMode);
  }, [viewMode, setViewingStation]);
  const isRadio = viewMode === 'radio';

  // Which of the two the strip above the panel is talking about: a listener on Xtra must not
  // be told requests are open because they happen to be open on Radio.
  const requestsOpenNow = isRadio
    ? radioRequestsOpen
    : viewMode === 'extra'
      ? xtraRequestsOpen
      /* Song requests, the schedule and the per-station copy all read config keys that exist
         only for the two built-in stations (`songRequests.radioEnabled` / `.xtraEnabled`), so
         a station added through config gets the plain player -- correct and quiet -- rather
         than Xtra's request state, which is what a bare `!isRadio` would have handed it. */
      : false;
  const pulseService = useService('pulse');

  /* ACTING ON AN AIMED TAP.
     Runs once per arrival, keyed by the parameters themselves, so coming back to this screen
     by hand never replays an instruction a notification gave earlier. `play` is handled here
     rather than inside the navigation helper, which keeps a cold start from a notification
     and a tap inside the app on exactly the same path.
     Requests only open when the station is actually taking them: a panel that opens onto
     "requests are closed" is a worse answer than leaving it folded. */
  /**
   * AN AIM IS AN INSTRUCTION, NOT A SETTING -- and `show`/`episode` were the two that never
   * learned it. They stay on the route after they have been honoured, and `PodcastsPanel`
   * unmounts every time the switcher leaves Podcasts, so each trip back mounted it afresh
   * with the same aim still attached and it started the episode again. Owner, 2026-11-23:
   * *"switching to the podcasts tab, plays the podcast automatically, turn it off"*.
   *
   * Cleared from the route once consumed. The panel's own effect runs first -- React runs a
   * child's effects before its parent's -- so it has already taken the aim into its own
   * state by the time this empties the params. A later tap on an episode sets them again,
   * which is a NEW instruction and still plays, exactly as it should.
   */
  const router = useRouter();
  React.useEffect(() => {
    if (!show && !episode) return;
    router.setParams({ show: '', episode: '' });
  }, [show, episode, router]);

  const aimed = `${mode ?? ''}|${play ?? ''}|${requests ?? ''}|${chart ?? ''}`;
  const aimedDone = React.useRef('');
  React.useEffect(() => {
    if (aimedDone.current === aimed) return;
    aimedDone.current = aimed;
    if (mode === 'podcasts') setViewMode('podcasts');
    else if (mode === 'extra' || mode === 'xtra') setViewMode('extra');
    else if (mode === 'radio') setViewMode('radio');
    if (requests === '1' && requestsOpenNow) setRequestPanelOpen(true);
    if (play === '1') {
      const wanted = mode === 'extra' || mode === 'xtra' ? 'extra' : 'radio';
      // Only ever starts; never stops. Someone already listening who taps "play Xtra" must
      // end up on Xtra, not in silence, which is what calling a toggle blindly would do.
      if (!(playbackKind === 'radio' && isPlaying && selectedStationId === wanted)) {
        selectStation(wanted);
        toggleRadioPlayback();
      }
    }
  }, [aimed, mode, play, requests, requestsOpenNow, playbackKind, isPlaying, selectedStationId,
      selectStation, toggleRadioPlayback]);
  const isPodcasts = viewMode === 'podcasts';
  const radioPlaying = playbackKind === 'radio' && isPlaying && selectedStationId === viewMode;
  const extraSearchResults = useExtraSongSearch(debouncedExtraSearch, viewMode === 'extra');
  // "Coming Up" is one sideways row, switched on its own in the Control Room (separately from
  // Home). EJazz Xtra shows what AzuraCast has scheduled; EJazz Radio has no such schedule, so
  // it shows its Control Room programme line-up, the same source Home uses.
  const xtraSchedule = useExtraSchedule(viewMode === 'extra' && features.scheduleRadio);
  const upcoming = (xtraSchedule.data ?? []).slice(0, 8);
  const showsQuery = useShows();
  const radioLineup = classifyLineup(showsQuery.data ?? [], new Date(), 'radio');
  const radioLineupCount = (radioLineup.now ? 1 : 0) + (radioLineup.next ? 1 : 0) + radioLineup.later.length;
  const extraRequest = useExtraSongRequest();
  // "Clock this..." fact for the song on air, and the charts assigned to this station.
  // ONE fact at a time, and the SYSTEM picks it (owner, 2026-11-22): no index is passed, so the
  // server rotates over the song's facts and a listener gets one. There is deliberately no
  // "another one" control -- the listener is given a fact, not a list to page through.
  const songFact = useSongFact(
    viewingCurrentTrack?.artist,
    viewingCurrentTrack?.title,
    undefined,
    viewMode === 'extra' ? 'xtra' : 'radio',
  );
  const stationCharts = useStationCharts(viewMode === 'extra' ? 'xtra' : 'radio');
  const charts = viewMode === 'podcasts' ? [] : (stationCharts.data ?? []);

  React.useEffect(() => {
    const timeout = setTimeout(() => setDebouncedExtraSearch(extraSearch.trim()), 500);
    return () => clearTimeout(timeout);
  }, [extraSearch]);

  const submitRequest = () => {
    const cleanArtist = artist.trim();
    const cleanTitle = title.trim();
    const cleanSender = sender.trim();
    const cleanEmail = email.trim();
    if (!cleanArtist || !cleanTitle || !cleanSender || !cleanEmail) {
      setFormError('Song title, artist, your name, and email are required.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Enter a valid email address.');
      return;
    }
    setFormError('');
    request.reset();
    request.mutate(
      { artist: cleanArtist, title: cleanTitle, sender: cleanSender, email: cleanEmail, dedication },
      {
        onSuccess: (result) => {
          if (result.success) {
            setArtist('');
            setTitle('');
            setSender('');
            setEmail('');
            setDedication('');
          }
        },
      },
    );
  };

  return (
    <LinearGradient colors={[colors.gradientStart, colors.background, colors.gradientEnd]} style={styles.screen}>
      <KeyboardAwareScrollViewCompat
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: insets.top + 18, paddingBottom: MINI_PLAYER_CLEARANCE + insets.bottom }}
        bottomOffset={24}
      >
        <View style={styles.header}>
          <Text style={styles.eyebrow}>EJAZZ LIVE</Text>
          <Text style={styles.title}>Radio</Text>
          {features.share && (
            <Pressable
              onPress={() =>
                isPodcasts
                  ? shareApp()
                  : shareWithLink(shareMessage(`Listen live on ${viewingStation.name} — EJazz Media App`))
              }
              accessibilityRole="button"
              accessibilityLabel={isPodcasts ? 'Share the EJazz Media app' : 'Share station'}
              style={styles.shareButton}
            >
              <Feather name="share-2" size={18} color={colors.foreground} />
            </Pressable>
          )}
        </View>

        {/* Scrolls sideways. Every tab used to be `flex: 1`, so each new station made all of
            them narrower -- at two stations plus Podcasts the label was already down to 9pt,
            and a fourth would have crushed it. Sized by its own content now, so the strip
            grows sideways instead of inwards and the text goes back up to a readable size.
            The owner, 2026-12-10: "scroll tabs left and right to listen to what I want". */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.switcher}
          accessibilityLabel="Stations and podcasts. Swipe sideways for more."
        >
          {stations.map((station) => {
            const selected = station.id === viewMode;
            return (
              <Pressable
                key={station.id}
                onPress={() => {
                  setViewMode(station.id);
                }}
                style={[styles.switcherItem, selected && { backgroundColor: colors.primary }]}
              >
                <View style={styles.switcherLogoChip}>
                  <Image source={station.logo} contentFit="contain" style={styles.switcherLogo} />
                </View>
                <Text style={[styles.switcherText, selected && { color: colors.primaryForeground }]}>
                  {station.shortName}
                </Text>
              </Pressable>
            );
          })}
          {features.podcasts && (
          <Pressable
            onPress={() => setViewMode('podcasts')}
            style={[styles.switcherItem, isPodcasts && { backgroundColor: colors.primary }]}
          >
            <View style={styles.podcastTabIcon}>
              <Feather name="mic" size={15} color={isPodcasts ? colors.primary : colors.accent} />
            </View>
            <Text style={[styles.switcherText, isPodcasts && { color: colors.primaryForeground }]}>
              Podcasts
            </Text>
          </Pressable>
          )}
        </ScrollView>

        {isPodcasts ? (
          <PodcastsPanel openShow={show} openEpisode={episode} />
        ) : (
          <>
        <View style={styles.playerArtworkWrap}>
          <View style={styles.playerLogoFallback}>
            <Image source={viewingStation.logo} contentFit="cover" style={styles.playerLogo} />
          </View>
          <LinearGradient colors={['transparent', 'rgba(7,8,11,0.72)']} style={StyleSheet.absoluteFill} />
          <View style={styles.artworkLive}>
            <View style={[styles.liveDot, { backgroundColor: colors.accent }]} />
            <Text style={styles.liveText}>LIVE NOW</Text>
          </View>
          <View style={styles.artworkStation}>
            <View>
              <Text style={styles.artworkStationName}>{viewingStation.name}</Text>
              <Text style={styles.artworkStationDescription}>{viewingStation.genre}</Text>
            </View>
          </View>
        </View>

        <View style={styles.controls}>
          {features.share ? (
            /* FLEX THIS SONG (owner, 2026-11-22). The button under the player used to share
               the station in the abstract; it now sends what is actually on air, with the
               station's logo as the picture. With no track metadata yet it still works -- the
               template drops the empty placeholders rather than sending their seams. */
            <Pressable
              style={styles.secondaryControl}
              accessibilityRole="button"
              accessibilityLabel="Share the song playing now"
              onPress={() =>
                share.shareNowPlaying({
                  song: viewingCurrentTrack?.title || viewingTrackTitle,
                  artist: viewingCurrentTrack?.artist || viewingTrackArtist,
                  station: viewingStation.name,
                  logo: viewingStation.logo,
                })
              }
            >
              <Feather name="share-2" size={19} color={colors.mutedForeground} />
              <Text style={styles.controlText}>Flex this song</Text>
            </Pressable>
          ) : (
            <View style={styles.secondaryControl} />
          )}
          <PlayButton
            playing={radioPlaying}
            onPress={() => {
              if (viewingStationId !== selectedStationId) selectStation(viewingStationId);
              else toggleRadioPlayback();
            }}
            loading={playbackKind === 'radio' && isBuffering && selectedStationId === viewingStationId}
          />
          <Pressable style={styles.secondaryControl} onPress={stopPlayback}>
            <Feather name="square" size={19} color={colors.mutedForeground} />
            <Text style={styles.controlText}>Stop</Text>
          </Pressable>
        </View>

        <View style={styles.trackBlock}>
          <View style={styles.onAirHeading}>
            <Text style={styles.trackEyebrow}>ON AIR</Text>
            <PlayingEqualizer playing={radioPlaying} />
          </View>
          {/* NEVER A FABRICATED TRACK (owner, 2026-11-22). With the metadata service
              unreachable the station name stays -- it is bundled and true -- and the track
              line says it cannot be read, rather than spinning for ever or inventing one. */}
          {pulseService.unreachable && !viewingCurrentTrack ? (
            <>
              <Text style={styles.trackTitle}>{viewingStation.name}</Text>
              <Text style={styles.trackArtist}>Track details unavailable offline</Text>
            </>
          ) : viewingMetadataLoading && isRadio && !viewingCurrentTrack ? (
            <View style={styles.metadataLoading}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={styles.trackArtist}>Finding the current track…</Text>
            </View>
          ) : (
            <>
              <Text style={styles.trackTitle}>{viewingTrackTitle}</Text>
              <Text style={styles.trackArtist}>{viewingTrackArtist}</Text>
            </>
          )}
          {viewingMetadataError && isRadio && !viewingCurrentTrack && (
            <Pressable onPress={() => refreshMetadata()} style={styles.metadataRetry}>
              <Text style={styles.metadataRetryText}>TRACK INFO UNAVAILABLE · RETRY</Text>
            </Pressable>
          )}
        </View>

        {!isPodcasts && songFact.data ? (
          <View style={styles.factCard}>
            <Text style={styles.factKicker}>CLOCK THIS...</Text>
            <Text style={styles.factText}>{songFact.data.body}</Text>
            <View style={styles.factActions}>
              {share.enabled && songFact.data.shareUrl ? (
                <Pressable
                  onPress={() =>
                    share.shareCardImage(
                      songFact.data?.body ?? '',
                      songFact.data?.shareUrl ?? '',
                    )
                  }
                  accessibilityRole="button"
                  accessibilityLabel="Share this fact as a card"
                  style={styles.factAction}
                >
                  <Feather name="share-2" size={12} color="#FF6B6B" />
                  <Text style={styles.factActionText}>Share this fact</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {viewingNextTrack && (
          <View style={styles.nextTrackSection}>
            <View style={styles.nextTrackRow}>
              <Text style={styles.nextTrackLabel}>NEXT</Text>
              {viewingNextTrack.imageUrl ? (
                <Image source={viewingNextTrack.imageUrl} contentFit="cover" style={styles.nextTrackArtwork} />
              ) : (
                <View style={styles.nextTrackArtworkFallback}>
                  <Feather name="music" size={13} color={colors.accent} />
                </View>
              )}
              <View style={styles.historyCopy}>
                <Text numberOfLines={1} style={styles.nextTrackTitle}>{viewingNextTrack.title}</Text>
                {!!viewingNextTrack.artist && (
                  <Text numberOfLines={1} style={styles.nextTrackArtist}>{viewingNextTrack.artist}</Text>
                )}
              </View>
            </View>
          </View>
        )}

        {viewingPreviousTracks.length > 0 && (
          <View style={styles.historySection}>
            <Text style={styles.sectionEyebrow}>PREVIOUS TRACKS</Text>
            {viewingPreviousTracks.map((track, index) => (
              <View key={`${track.artist}-${track.title}-${index}`} style={styles.historyRow}>
                {track.imageUrl ? (
                  <Image source={track.imageUrl} contentFit="cover" style={styles.historyArtwork} />
                ) : (
                  <View style={styles.historyArtworkFallback}>
                    <Feather name="music" size={16} color={colors.accent} />
                  </View>
                )}
                <View style={styles.historyCopy}>
                  <Text numberOfLines={1} style={styles.historyTitle}>{track.title}</Text>
                  {/* Guarded: an AzuraCast file with no artist tag would otherwise
                      render an empty line under the title. */}
                  {!!track.artist && (
                    <Text numberOfLines={1} style={styles.historyArtist}>{track.artist}</Text>
                  )}
                </View>
              </View>
            ))}
          </View>
        )}

        {!isPodcasts && features.scheduleRadio && (viewMode === 'extra' ? upcoming.length > 0 : radioLineupCount > 0) && (
          <View style={styles.scheduleSection}>
            <Text style={styles.sectionEyebrow}>COMING UP</Text>
            <LineupRow>
              {isRadio ? (
                <>
                  {radioLineup.now ? <ShowLineupCard show={radioLineup.now} badge="LIVE NOW" live /> : null}
                  {radioLineup.next ? <ShowLineupCard show={radioLineup.next} badge="NEXT" /> : null}
                  {radioLineup.later.map((show) => (
                    <ShowLineupCard key={show.id} show={show} badge="LATER" />
                  ))}
                </>
              ) : (
                upcoming.map((entry) => (
                  <LineupCard
                    key={`${entry.id}-${entry.startTimestamp}`}
                    badge={entry.isNow ? 'ON AIR' : formatScheduleWhen(entry.startTimestamp)}
                    live={entry.isNow}
                    name={entry.name}
                    time={formatScheduleLength(entry) ?? undefined}
                  />
                ))
              )}
            </LineupRow>
          </View>
        )}

        {streamError && (
          <View style={styles.errorBox}>
            <Feather name="wifi-off" size={17} color={colors.accent} />
            <View style={styles.errorCopy}>
              <Text style={styles.errorTitle}>Unable to connect to the live stream.</Text>
              <Text style={styles.errorSubtext}>
                {streamErrorMessage || 'Trying again when you are ready.'}
              </Text>
            </View>
            <Pressable onPress={retryPlayback} hitSlop={10}>
              <Text style={styles.retry}>RETRY</Text>
            </Pressable>
          </View>
        )}

        <View style={styles.backgroundNote}>
          <Feather name="headphones" size={18} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.noteTitle}>Keep listening</Text>
            <Text style={styles.noteText}>Audio continues while you explore EJazz News.</Text>
          </View>
        </View>

        {/* REQUESTS, FOLDED AWAY (owner, 2026-11-22: "instead of a big ass find it
            request it session just show a small row"). The whole request experience -- the
            radio form, the Xtra library search, the closed-hours notice -- now sits behind one
            strip. Closed rather than open by default: most people open the app to listen, and
            the request panel was pushing everything else off the screen. The strip itself says
            which of the two states it will open into, so a listener does not tap to find out
            requests are shut. */}
        <View style={styles.requestWrap}>
          <Pressable
            onPress={() => setRequestPanelOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: requestPanelOpen }}
            accessibilityLabel={requestsOpenNow ? 'Make your request now' : 'Requests are closed'}
            style={styles.requestStrip}
          >
            <Feather name={requestsOpenNow ? 'radio' : 'clock'} size={14} color="#FF6B6B" />
            <Text style={styles.requestStripText}>
              {requestsOpenNow ? 'Make your request now' : 'Requests are closed'}
            </Text>
            <Feather
              name={requestPanelOpen ? 'chevron-up' : 'chevron-down'}
              size={16}
              color="#A7B7CC"
            />
          </Pressable>
          {requestPanelOpen ? (
            <>
          {isRadio && !radioRequestsOpen && (
            <View style={styles.requestSection}>
              <Text style={styles.requestTitle}>Requests are closed</Text>
              <Text style={styles.requestIntro}>{songRequests.closedMessage}</Text>
              <RequestHours status={songRequests.radioStatus} />
            </View>
          )}

          {isRadio && radioRequestsOpen && (
            <View style={styles.requestSection}>
              <Text style={styles.requestTitle}>Request a track</Text>
              <Text style={styles.requestIntro}>Tell the EJazz team what you want to hear next.</Text>
              <RequestHours status={songRequests.radioStatus} />

              <View style={styles.fieldRow}>
                <TextInput
                  value={title}
                  onChangeText={setTitle}
                  placeholder="Song title *"
                  placeholderTextColor={colors.mutedForeground}
                  style={[styles.input, styles.halfInput]}
                  autoCapitalize="words"
                />
                <TextInput
                  value={artist}
                  onChangeText={setArtist}
                  placeholder="Artist *"
                  placeholderTextColor={colors.mutedForeground}
                  style={[styles.input, styles.halfInput]}
                  autoCapitalize="words"
                />
              </View>
              <TextInput
                value={sender}
                onChangeText={setSender}
                placeholder="Your name *"
                placeholderTextColor={colors.mutedForeground}
                style={styles.input}
                autoCapitalize="words"
              />
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="Email *"
                placeholderTextColor={colors.mutedForeground}
                style={styles.input}
                autoCapitalize="none"
                keyboardType="email-address"
              />
              <TextInput
                value={dedication}
                onChangeText={setDedication}
                placeholder="Dedication (optional)"
                placeholderTextColor={colors.mutedForeground}
                style={[styles.input, styles.dedicationInput]}
                multiline
                textAlignVertical="top"
              />

              {!!formError && <Text style={styles.formError}>{formError}</Text>}
              {request.isError && (
                <View style={styles.requestMessageError}>
                  <Feather name="wifi-off" size={16} color={colors.destructive} />
                  <Text style={styles.requestMessageText}>The request service is unavailable. Please try again.</Text>
                </View>
              )}
              {request.data && (
                <View style={request.data.success ? styles.requestMessageSuccess : styles.requestMessageError}>
                  <Feather
                    name={request.data.success ? 'check-circle' : 'info'}
                    size={16}
                    color={request.data.success ? colors.success : colors.destructive}
                  />
                  <Text style={styles.requestMessageText}>{request.data.message}</Text>
                </View>
              )}

              <Pressable
                onPress={submitRequest}
                disabled={request.isPending}
                style={({ pressed }) => [
                  styles.requestButton,
                  { backgroundColor: colors.primary, opacity: pressed || request.isPending ? 0.72 : 1 },
                ]}
              >
                {request.isPending ? (
                  <ActivityIndicator size="small" color={colors.primaryForeground} />
                ) : (
                  <>
                    <Feather name="send" size={16} color={colors.primaryForeground} />
                    <Text style={styles.requestButtonText}>SEND REQUEST</Text>
                  </>
                )}
              </Pressable>
            </View>
          )}

          {viewMode === 'extra' && !xtraRequestsOpen && (
            <View style={styles.requestSection}>
              <Text style={styles.requestTitle}>Requests are closed</Text>
              <Text style={styles.requestIntro}>{songRequests.closedMessage}</Text>
              <RequestHours status={songRequests.xtraStatus} />
            </View>
          )}

          {viewMode === 'extra' && xtraRequestsOpen && (
            <View style={styles.requestSection}>
              <Text style={styles.requestTitle}>Request on EJazz Xtra</Text>
              <Text style={styles.requestIntro}>Search the station library, then request the track you want.</Text>
              <RequestHours status={songRequests.xtraStatus} />
              <View style={styles.searchInputWrap}>
                <Feather name="search" size={17} color={colors.mutedForeground} />
                <TextInput
                  value={extraSearch}
                  onChangeText={(value) => {
                    setExtraSearch(value);
                    extraRequest.reset();
                  }}
                  placeholder="Search artist or song"
                  placeholderTextColor={colors.mutedForeground}
                  style={styles.searchInput}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {extraSearchResults.isFetching && (
                  <ActivityIndicator size="small" color={colors.primary} />
                )}
              </View>

              {extraSearch.length > 0 && extraSearch.trim().length < 3 && (
                <Text style={styles.searchHint}>Type at least 3 characters to search.</Text>
              )}
              {extraSearchResults.isError && (
                <View style={styles.requestMessageError}>
                  <Feather name="wifi-off" size={16} color={colors.destructive} />
                  <Text style={styles.requestMessageText}>Search is unavailable right now. Please try again.</Text>
                </View>
              )}
              {!!extraSearchResults.data?.message && (
                <Text style={styles.searchHint}>{extraSearchResults.data.message}</Text>
              )}
              {extraSearchResults.data?.tracks.map((track) => (
                <View key={track.id} style={styles.searchResultRow}>
                  <Text numberOfLines={2} style={styles.searchResultTitle}>{track.title}</Text>
                  <Pressable
                    onPress={() => extraRequest.mutate(track.id)}
                    disabled={extraRequest.isPending}
                    style={({ pressed }) => [
                      styles.resultRequestButton,
                      { opacity: pressed || extraRequest.isPending ? 0.6 : 1 },
                    ]}
                  >
                    {extraRequest.isPending && extraRequest.variables === track.id ? (
                      <ActivityIndicator size="small" color={colors.primary} />
                    ) : (
                      <Text style={styles.resultRequestText}>REQUEST</Text>
                    )}
                  </Pressable>
                </View>
              ))}

              {extraRequest.isError && (
                <View style={styles.requestMessageError}>
                  <Feather name="wifi-off" size={16} color={colors.destructive} />
                  <Text style={styles.requestMessageText}>The request could not be sent. Please try again.</Text>
                </View>
              )}
              {extraRequest.data && (
                <View style={extraRequest.data.success ? styles.requestMessageSuccess : styles.requestMessageError}>
                  <Feather
                    name={extraRequest.data.success ? 'check-circle' : 'info'}
                    size={16}
                    color={extraRequest.data.success ? colors.success : colors.destructive}
                  />
                  <Text style={styles.requestMessageText}>{extraRequest.data.message}</Text>
                </View>
              )}
            </View>
          )}
            </>
          ) : null}
        </View>

          </>
        )}
        {charts.map((chart) => (
          <ChartSection key={chart.id} chart={chart} station={viewMode === 'extra' ? 'xtra' : 'radio'} />
        ))}
        {/* A chart is only ever shown when the server confirms it is the current one, so an
            unreachable service means no chart -- said out loud, not left as a gap. */}
        {!isPodcasts && charts.length === 0 && pulseService.unreachable ? (
          <OfflineState kind="charts" service="pulse" compact />
        ) : null}

      </KeyboardAwareScrollViewCompat>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { paddingHorizontal: 20, paddingBottom: 22 },
  eyebrow: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.6, marginBottom: 7 },
  title: { color: '#F7F9FC', fontSize: 34, fontWeight: '700', letterSpacing: -1.2 },
  shareButton: { position: 'absolute', right: 20, bottom: 5, width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2C4B75' },
  switcher: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, marginBottom: 20, alignItems: 'stretch' },
  switcherItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 13, paddingVertical: 8, borderWidth: 1, borderColor: '#2C4B75' },
  switcherLogoChip: { width: 24, height: 24, padding: 3, borderRadius: 6, backgroundColor: '#FFFFFF' },
  switcherLogo: { width: '100%', height: '100%' },
  podcastTabIcon: { width: 24, height: 24, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  switcherText: { color: '#A7B7CC', fontSize: 11, fontWeight: '700', letterSpacing: 0.2 },
  playerArtworkWrap: { height: 370, marginHorizontal: 20, overflow: 'hidden', backgroundColor: '#13161E' },
  playerArtwork: { ...StyleSheet.absoluteFill },
  playerLogoFallback: { ...StyleSheet.absoluteFill, backgroundColor: '#FFFFFF' },
  playerLogo: { ...StyleSheet.absoluteFill },
  artworkLive: { position: 'absolute', top: 16, left: 16, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: 'rgba(7,8,11,0.72)' },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  liveText: { color: '#F5F1E9', fontSize: 10, fontWeight: '700', letterSpacing: 1.4 },
  artworkStation: { position: 'absolute', bottom: 18, left: 18, right: 18 },
  artworkStationName: { color: '#F7F9FC', fontSize: 28, fontWeight: '700', letterSpacing: -1 },
  artworkStationDescription: { color: '#FF6B6B', fontSize: 11, fontWeight: '700', letterSpacing: 1.3, marginTop: 5 },
  trackBlock: { paddingHorizontal: 20, paddingTop: 25 },
  onAirHeading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  trackEyebrow: { color: '#3E79FF', fontSize: 10, fontWeight: '700', letterSpacing: 1.5 },
  trackTitle: { color: '#F7F9FC', fontSize: 22, fontWeight: '700', marginTop: 8 },
  trackArtist: { color: '#A7B7CC', fontSize: 14, marginTop: 5 },
  metadataLoading: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 10 },
  metadataRetry: { alignSelf: 'flex-start', marginTop: 12, borderBottomWidth: 1, borderBottomColor: '#E43B48' },
  metadataRetryText: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 0.8 },
  factCard: { marginHorizontal: 20, marginTop: 16, padding: 14, borderLeftWidth: 2, borderLeftColor: '#FF6B6B', backgroundColor: '#0D2A57' },
  factKicker: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.5, marginBottom: 6 },
  factText: { color: '#F7F9FC', fontSize: 13, lineHeight: 19 },
  factActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 10 },
  factAction: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  factActionText: { color: '#FF6B6B', fontSize: 11, fontWeight: '700', letterSpacing: 0.4 },
  chartSection: { marginHorizontal: 20, marginTop: 26, borderTopWidth: 1, borderTopColor: '#204570', paddingTop: 18 },
  chartTitle: { color: '#F7F9FC', fontSize: 18, fontWeight: '700', letterSpacing: -0.4, marginBottom: 8 },
  chartTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  chartDayButton: { padding: 6, borderRadius: 8, borderWidth: 1, borderColor: '#204570' },
  chartBack: { paddingBottom: 10 },
  chartCardBlock: { gap: 12, paddingBottom: 14 },
  // Full width at 9:16, the shape the dashboard's default design draws. contentFit="contain"
  // means a square or wide design is letterboxed rather than cropped -- a cropped chart loses
  // the songs at the bottom, which is the whole point of it.
  chartCardImage: { width: '100%', aspectRatio: 9 / 16, borderRadius: 14, backgroundColor: '#0B1730' },
  // Full width at 9:16, the shape the dashboard's default design draws: the picture IS the chart
  // on this screen now, so it is shown at the size you can read it rather than as a thumbnail.
  // The chart board: one box for both days. Colours come from the design at render time, so only
  // the shape and type live here.
  chartBoard: { width: '100%', borderRadius: 14, padding: 18, overflow: 'hidden' },
  chartBoardKicker: { fontSize: 12, fontWeight: '800', letterSpacing: 1.2 },
  chartBoardTitle: { fontSize: 28, fontWeight: '800', letterSpacing: -0.6, marginTop: 6 },
  chartBoardRule: { width: 54, height: 4, borderRadius: 2, marginTop: 10, marginBottom: 14 },
  chartBoardRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 7 },
  chartBoardPos: { fontSize: 18, fontWeight: '800', width: 30 },
  chartBoardTrack: { fontSize: 15, fontWeight: '700' },
  chartBoardArtist: { fontSize: 13, opacity: 0.7 },
  chartBoardArt: { width: 42, height: 42, borderRadius: 6 },
  chartBoardMove: { flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 34, justifyContent: 'flex-end' },
  chartBoardNew: { fontSize: 9, fontWeight: '800', letterSpacing: 0.6, borderWidth: 1, borderRadius: 4,
                   paddingHorizontal: 3, paddingVertical: 1 },
  chartBoardLast: { fontSize: 12, fontWeight: '700' },
  chartBoardChip: { flexDirection: 'row', alignItems: 'center', gap: 1 },
  chartBoardDelta: { fontSize: 12.5, fontWeight: '800' },
  chartBoardDash: { fontSize: 14, fontWeight: '700' },
  chartBoardFooter: { fontSize: 12, fontWeight: '700', marginTop: 14, opacity: 0.9 },
  chartCardShare: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
                    backgroundColor: '#FF6B6B', paddingVertical: 7, paddingHorizontal: 12, borderRadius: 999 },
  chartCardShareText: { color: '#0B1730', fontSize: 12, fontWeight: '700' },
  chartBackText: { color: '#FF6B6B', fontSize: 12, fontWeight: '700' },
  chartSheetBackdrop: { flex: 1, backgroundColor: 'rgba(5,12,26,0.72)', justifyContent: 'flex-end' },
  chartSheet: { backgroundColor: '#0E1E3A', borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 18, paddingHorizontal: 20, paddingBottom: 28 },
  chartSheetTitle: { color: '#F7F9FC', fontSize: 16, fontWeight: '700', marginBottom: 12 },
  chartSheetScroll: { maxHeight: 320 },
  chartSheetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, paddingHorizontal: 14, borderRadius: 10, marginBottom: 6, borderWidth: 1, borderColor: '#204570' },
  chartSheetRowActive: { backgroundColor: '#FF6B6B', borderColor: '#FF6B6B' },
  chartSheetRowText: { color: '#F7F9FC', fontSize: 14, fontWeight: '600' },
  chartSheetRowTextActive: { color: '#0B1730' },
  chartSheetClose: { paddingVertical: 12, alignItems: 'center' },
  chartSheetCloseText: { color: '#A7B7CC', fontSize: 13, fontWeight: '700' },
  chartStatus: { marginVertical: 14 },
  chartStatusText: { color: '#A7B7CC', fontSize: 13, paddingVertical: 12 },
  scheduleSection: { marginHorizontal: 20, marginTop: 22 },
  scheduleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9 },
  scheduleWhen: { color: '#7890AE', fontSize: 12, fontWeight: '700', width: 104 },
  scheduleCopy: { flex: 1 },
  scheduleOnAir: { color: '#4ADE80', fontSize: 10, fontWeight: '700', letterSpacing: 1 },
  historySection: { marginHorizontal: 20, marginTop: 26, borderTopWidth: 1, borderTopColor: '#204570', paddingTop: 18 },
  /* NEXT UP is a strip now, not a section (owner, 2026-11-22: "it's a huge row, reduce it's
     size"). Half the padding, a 36px cover instead of 54, its own inline "NEXT" label instead
     of a section heading above it, and the type one step down -- what is coming next is worth
     a glance, not a third of the screen. */
  nextTrackSection: { marginHorizontal: 20, marginTop: 14, paddingVertical: 8, paddingHorizontal: 10, borderLeftWidth: 2, borderLeftColor: '#E43B48', backgroundColor: '#0D2A57' },
  nextTrackRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  nextTrackLabel: { color: '#E43B48', fontSize: 9, fontWeight: '700', letterSpacing: 1.2 },
  nextTrackArtwork: { width: 36, height: 36, backgroundColor: '#123363' },
  nextTrackArtworkFallback: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: '#123363' },
  nextTrackTitle: { color: '#F7F9FC', fontSize: 12.5, fontWeight: '700' },
  nextTrackArtist: { color: '#A7B7CC', fontSize: 10.5, marginTop: 1 },
  requestWrap: { marginHorizontal: 20, marginTop: 22 },
  requestStrip: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 12,
    paddingHorizontal: 13, borderWidth: 1, borderColor: '#2C4B75', backgroundColor: '#0D2A57' },
  requestStripText: { flex: 1, color: '#F7F9FC', fontSize: 13, fontWeight: '700' },
  sectionEyebrow: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.5, marginBottom: 12 },
  historyRow: { flexDirection: 'row', alignItems: 'center', minHeight: 58, borderBottomWidth: 1, borderBottomColor: '#17365E', paddingVertical: 8 },
  historyArtwork: { width: 42, height: 42, backgroundColor: '#123363' },
  historyArtworkFallback: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', backgroundColor: '#123363' },
  historyCopy: { flex: 1, marginLeft: 12 },
  historyTitle: { color: '#F7F9FC', fontSize: 13, fontWeight: '700' },
  historyArtist: { color: '#A7B7CC', fontSize: 11, marginTop: 4 },
  errorBox: { flexDirection: 'row', alignItems: 'center', gap: 11, marginHorizontal: 20, marginTop: 20, padding: 14, borderWidth: 1, borderColor: '#682B38', backgroundColor: '#2A1A2E' },
  errorCopy: { flex: 1, gap: 4 },
  errorTitle: { color: '#F7F9FC', fontSize: 12, fontWeight: '600' },
  errorSubtext: { color: '#A7B7CC', fontSize: 11 },
  retry: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.1 },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 52, paddingVertical: 30 },
  secondaryControl: { alignItems: 'center', gap: 6, minWidth: 50 },
  controlText: { color: '#A7B7CC', fontSize: 10 },
  backgroundNote: { flexDirection: 'row', alignItems: 'center', gap: 13, marginHorizontal: 20, padding: 16, borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#204570' },
  noteTitle: { color: '#F7F9FC', fontSize: 13, fontWeight: '700', marginBottom: 4 },
  noteText: { color: '#A7B7CC', fontSize: 12, lineHeight: 18 },
  requestSection: { marginHorizontal: 20, marginTop: 30, padding: 18, borderWidth: 1, borderColor: '#2C4B75', backgroundColor: 'rgba(13,42,87,0.75)' },
  requestTitle: { color: '#F7F9FC', fontSize: 24, fontWeight: '700', letterSpacing: -0.7 },
  requestIntro: { color: '#A7B7CC', fontSize: 12, lineHeight: 18, marginTop: 6, marginBottom: 18 },
  requestHours: { marginTop: -8, marginBottom: 18 },
  requestHoursLead: { color: '#F7F9FC', fontSize: 12, fontWeight: '600', lineHeight: 18 },
  requestHoursLine: { color: '#A7B7CC', fontSize: 12, lineHeight: 18 },
  fieldRow: { flexDirection: 'row', gap: 10 },
  input: { minHeight: 48, marginBottom: 10, paddingHorizontal: 13, borderWidth: 1, borderColor: '#2C4B75', backgroundColor: '#071B3A', color: '#F7F9FC', fontSize: 13 },
  halfInput: { flex: 1, minWidth: 0 },
  dedicationInput: { minHeight: 82, paddingTop: 13 },
  formError: { color: '#FF7A82', fontSize: 12, marginBottom: 10 },
  requestMessageSuccess: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: '#397A57', backgroundColor: '#102F38' },
  requestMessageError: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: '#682B38', backgroundColor: '#2A1A2E' },
  requestMessageText: { flex: 1, color: '#F7F9FC', fontSize: 12, lineHeight: 18 },
  requestButton: { height: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  requestButtonText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700', letterSpacing: 1.2 },
  searchInputWrap: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 13, marginBottom: 12, borderWidth: 1, borderColor: '#2C4B75', backgroundColor: '#071B3A' },
  searchInput: { flex: 1, minWidth: 0, color: '#F7F9FC', fontSize: 13 },
  searchHint: { color: '#A7B7CC', fontSize: 12, lineHeight: 18, marginBottom: 12 },
  searchResultRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, borderBottomColor: '#204570', paddingVertical: 10 },
  searchResultTitle: { flex: 1, color: '#F7F9FC', fontSize: 12, lineHeight: 17, fontWeight: '600' },
  resultRequestButton: { minWidth: 76, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E43B48' },
  resultRequestText: { color: '#FF6B6B', fontSize: 9, fontWeight: '700', letterSpacing: 1 },
});