import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';
import React, { createContext, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { getPodcastShows, setRemotePodcasts, type PodcastConfig } from '@/lib/podcasts';
import { isPulseConfigured } from '@/lib/pulse';

/**
 * Remote app controls, edited in the EJazz Control Room (App controls tab) and
 * served by GET /api/app-config. Everything has a safe built-in default, so the
 * app behaves exactly as before when the server is unreachable or not configured.
 */

export type StreamConfig = { url: string; backupUrl: string };

/**
 * A station the Control Room can ADD, not just re-point.
 *
 * The app shipped with its two stations compiled in, so a third could never appear without a
 * release. This list is merged over the built-ins at runtime: an entry whose `id` matches a
 * built-in overrides that station's fields, and an entry with a new id is a new station.
 *
 * `source` says where its now-playing comes from, which is the one thing the app cannot
 * guess: "azuracast" reads /api/nowplaying/<azuracastId>, "centova" uses the Centova
 * scraper. A new station is almost certainly on AzuraCast, so that is the default.
 *
 * Pictures are URLs here, never bundled assets -- a station added after the build has no
 * way to ship a `require()`d image.
 */
export type StationConfig = {
  id: string;
  name: string;
  shortName: string;
  description: string;
  genre: string;
  url: string;
  backupUrl: string;
  logoUrl: string;
  artworkUrl: string;
  color: string;
  source: 'azuracast' | 'centova';
  azuracastId: string;
  /** Whether this station takes song requests. Built-ins keep using the `requests` block. */
  requestsEnabled: boolean;
  /** Whether the app shows this station at all. See StationEntry on the server. */
  appEnabled: boolean;
};

/**
 * Empty strings rather than nulls for the two instants: mergeDefaults() below keeps a
 * remote value only when its type matches the default's, and typeof null is "object", so
 * a null default would throw the server's ISO string away.
 */
export type RequestStatus = {
  open: boolean;
  mode: 'always' | 'scheduled';
  closesAt: string;
  opensAt: string;
  nextChangeLabel: string;
  schedule: string[];
};

export type StationLinks = {
  instagramUrl: string;
  facebookUrl: string;
  xUrl: string;
  tiktokUrl: string;
  youtubeUrl: string;
  whatsappUrl: string;
  websiteUrl: string;
};

export type AppConfig = {
  features: {
    news: boolean;
    podcasts: boolean;
    songRequests: boolean;
    share: boolean;
    pulse: boolean;
    /** "Coming Up" row on Home. */
    schedule: boolean;
    /** "Coming Up" row on the Radio screen (switched separately from Home). */
    scheduleRadio: boolean;
  };
  /**
   * `radioEnabled`/`xtraEnabled` are the EFFECTIVE answer: the server has already applied
   * the station switch and the request-window schedule set in the Control Room, so a
   * closed window closes the form here without the app knowing the rules. The status
   * carries what to say about it -- when it closes, when it opens next, the hours.
   */
  songRequests: {
    radioEnabled: boolean;
    xtraEnabled: boolean;
    closedMessage: string;
    radioStatus: RequestStatus;
    xtraStatus: RequestStatus;
  };
  update: { minVersion: string; latestVersion: string; message: string; storeUrl: string };
  maintenance: { enabled: boolean; title: string; message: string };
  streams: { radio: StreamConfig; xtra: StreamConfig };
  /** Extra or overriding stations. Empty means "exactly the two the app was built with". */
  stations: StationConfig[];
  featured: {
    enabled: boolean;
    kicker: string;
    title: string;
    body: string;
    imageUrl: string;
    linkUrl: string;
    startAt: string;
    endAt: string;
  };
  banner: {
    enabled: boolean;
    title: string;
    message: string;
    imageUrl: string;
    linkUrl: string;
    startAt: string;
    endAt: string;
    dismissible: boolean;
  };
  /**
   * THE TAKEOVER: the loudest thing the app can do without a push -- a full-width panel
   * across the top of Home. Never a modal: someone who opened EJazz to hear the radio must
   * still be able to press play, so this takes the screen's attention, never its controls.
   *
   * `enabled` already has the server's window applied, but a CACHED config carries the answer
   * the server gave when it was fetched, so the window is checked again here before drawing.
   * `dest` is the grammar of lib/destination.ts; `showUntilTapped` retires it for this
   * listener once they have acted on it, which is what stops the loudest element in the app
   * from becoming the most ignored one.
   */
  takeover: {
    enabled: boolean;
    kicker: string;
    title: string;
    message: string;
    imageUrl: string;
    buttonLabel: string;
    dest: string;
    linkUrl: string;
    startAt: string;
    endAt: string;
    dismissible: boolean;
    showUntilTapped: boolean;
  };
  sponsor: {
    enabled: boolean;
    label: string;
    imageUrl: string;
    linkUrl: string;
    startAt: string;
    endAt: string;
  };
  /**
   * HOME'S CARD RAIL. Shape only -- which cards are in it comes from the content feed, so
   * `max` and `perCategory` are the operator's limits and nothing here is a list of cards.
   * Declared in BOTH this type and DEFAULT_APP_CONFIG below, or `mergeDefaults` drops the
   * whole section on the floor and the operator's save silently does nothing.
   */
  homeCards: {
    enabled: boolean;
    max: number;
    perCategory: number;
    heading: string;
  };
  links: {
    contactEmail: string;
    instagramUrl: string;
    whatsappUrl: string;
    websiteUrl: string;
    privacyUrl: string;
    termsUrl: string;
    shareText: string;
    /** Wording of the "share the app" invitation; the download link is added automatically. */
    shareAppText: string;
    /** Wording of "Flex this song": {song}, {artist}, {station}, {link}. Blank = built-in. */
    nowPlayingShareText: string;
    radio: StationLinks;
    xtra: StationLinks;
  };
  podcasts: PodcastConfig[];
};

/** Open, with nothing to say about hours: how the app behaved before windows existed. */
const DEFAULT_REQUEST_STATUS: RequestStatus = {
  open: true, mode: 'always', closesAt: '', opensAt: '', nextChangeLabel: '', schedule: [],
};

export const DEFAULT_APP_CONFIG: AppConfig = {
  features: { news: true, podcasts: true, songRequests: true, share: true, pulse: true, schedule: true, scheduleRadio: true },
  songRequests: {
    radioEnabled: true,
    xtraEnabled: true,
    closedMessage: 'Song requests are closed right now. Try again later.',
    radioStatus: DEFAULT_REQUEST_STATUS,
    xtraStatus: DEFAULT_REQUEST_STATUS,
  },
  update: { minVersion: '', latestVersion: '', message: 'A new version of EJazz Media is available.', storeUrl: '' },
  maintenance: {
    enabled: false,
    title: "We'll be right back",
    message: 'EJazz Media is being updated. Please check back shortly.',
  },
  streams: { radio: { url: '', backupUrl: '' }, xtra: { url: '', backupUrl: '' } },
  stations: [],
  featured: { enabled: false, kicker: 'FEATURED', title: '', body: '', imageUrl: '', linkUrl: '', startAt: '', endAt: '' },
  banner: { enabled: false, title: '', message: '', imageUrl: '', linkUrl: '', startAt: '', endAt: '', dismissible: true },
  takeover: {
    enabled: false, kicker: '', title: '', message: '', imageUrl: '', buttonLabel: '',
    dest: '', linkUrl: '', startAt: '', endAt: '', dismissible: true, showUntilTapped: true,
  },
  sponsor: { enabled: false, label: 'SPONSORED', imageUrl: '', linkUrl: '', startAt: '', endAt: '' },
  homeCards: { enabled: true, max: 3, perCategory: 2, heading: 'Fresh from EJazz' },
  links: {
    contactEmail: '',
    instagramUrl: '',
    whatsappUrl: '',
    websiteUrl: '',
    privacyUrl: '',
    termsUrl: '',
    shareText: '',
    shareAppText: '',
    nowPlayingShareText: '',
    radio: { instagramUrl: '', facebookUrl: '', xUrl: '', tiktokUrl: '', youtubeUrl: '', whatsappUrl: '', websiteUrl: '' },
    xtra: { instagramUrl: '', facebookUrl: '', xUrl: '', tiktokUrl: '', youtubeUrl: '', whatsappUrl: '', websiteUrl: '' },
  },
  podcasts: [],
};

export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.ejazzug.ejazzmedia';

const PULSE_API_URL = process.env.EXPO_PUBLIC_PULSE_API_URL?.trim() ?? '';
const CACHE_KEY = 'ejazz-app-config-v1';
const REQUEST_TIMEOUT_MS = 8_000;

/** Deep-merge `input` over `defaults`, keeping only values of the expected type. */
function mergeDefaults<T>(defaults: T, input: unknown): T {
  if (Array.isArray(defaults)) {
    return (Array.isArray(input) ? input : defaults) as unknown as T;
  }
  if (defaults && typeof defaults === 'object') {
    const src = input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(defaults as Record<string, unknown>)) {
      out[key] = mergeDefaults(value, src[key]);
    }
    return out as T;
  }
  return (typeof input === typeof defaults ? input : defaults) as T;
}

export function parseAppConfig(input: unknown): AppConfig {
  const config = mergeDefaults(DEFAULT_APP_CONFIG, input);
  // Podcasts must have both a name and an https feed; drop anything malformed.
  config.podcasts = config.podcasts.filter(
    (show) =>
      show &&
      typeof show.slug === 'string' &&
      typeof show.name === 'string' &&
      typeof show.feedUrl === 'string' &&
      /^https?:\/\//i.test(show.feedUrl),
  );
  /* mergeDefaults takes an ARRAY wholesale -- it does not merge item by item -- so every
     station here arrives exactly as the server sent it, possibly missing fields. Each one is
     filled in and anything unusable is dropped: a station with no id could never be selected,
     and one with no playable stream is a dead tab a listener can tap forever. */
  config.stations = (Array.isArray(config.stations) ? config.stations : [])
    .map((station) => {
      const row = (station ?? {}) as Partial<StationConfig>;
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      const id = str(row.id).trim();
      const name = str(row.name).trim();
      return {
        id,
        name,
        shortName: str(row.shortName).trim() || name,
        description: str(row.description),
        genre: str(row.genre),
        url: str(row.url).trim(),
        backupUrl: str(row.backupUrl).trim(),
        logoUrl: str(row.logoUrl).trim(),
        artworkUrl: str(row.artworkUrl).trim(),
        color: str(row.color).trim() || '#E43B48',
        source: row.source === 'centova' ? 'centova' : 'azuracast',
        azuracastId: str(row.azuracastId).trim(),
        requestsEnabled: row.requestsEnabled === true,
        // Absent means shown: only an explicit false hides a station.
        appEnabled: row.appEnabled !== false,
      } satisfies StationConfig;
    })
    /* An entry that only RE-POINTS a built-in is allowed to carry no url of its own, so the
       stream test applies to genuinely new stations. 'radio' and 'extra' are the two the app
       was built with; PlayerContext merges onto those and keeps their compiled streams. */
    .filter((station) => station.id.length > 0
      && (station.url.length > 0 || station.id === 'radio' || station.id === 'extra'))
    .slice(0, 12);

  // The opening-hours lines are rendered as text, so anything that is not a string is
  // dropped rather than handed to <Text>.
  for (const status of [config.songRequests.radioStatus, config.songRequests.xtraStatus]) {
    status.schedule = (Array.isArray(status.schedule) ? status.schedule : [])
      .filter((line): line is string => typeof line === 'string' && line.length > 0)
      .slice(0, 12);
  }
  return config;
}

/** True when `current` is older than `required` (both like "2.0.5"). Blank `required` never blocks. */
export function isVersionBelow(current: string, required: string): boolean {
  if (!required) return false;
  const a = current.split('.').map((n) => parseInt(n, 10) || 0);
  const b = required.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

/**
 * True when `now` falls inside [startAt, endAt]; a blank or unparseable end is an open one.
 *
 * The server already applies this window before it answers, but the answer is CACHED: a phone
 * that has been offline since Tuesday is holding Tuesday's verdict. Anything timed -- the
 * takeover above all, because it is the loudest -- re-checks it here before drawing.
 */
export function isWithinWindow(startAt: string, endAt: string, now: Date = new Date()): boolean {
  const at = now.getTime();
  const start = startAt ? Date.parse(startAt) : NaN;
  const end = endAt ? Date.parse(endAt) : NaN;
  if (!Number.isNaN(start) && at < start) return false;
  if (!Number.isNaN(end) && at > end) return false;
  return true;
}

export function getAppVersion(): string {
  return Constants.expoConfig?.version ?? '0.0.0';
}

/** Opens only http(s) and mailto links; ignores anything else or any failure. */
export function openLink(target: string) {
  if (!target || !/^(https?:\/\/|mailto:)/i.test(target)) return;
  Linking.openURL(target).catch(() => undefined);
}

async function fetchAppConfig(): Promise<AppConfig> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${PULSE_API_URL.replace(/\/$/, '')}/api/app-config`, {
      headers: {
        Accept: 'application/json',
        ...(Platform.OS === 'web' ? {} : { 'User-Agent': 'EJazzMediaApp/2.0' }),
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`App config returned HTTP ${response.status}`);
    const body: unknown = await response.json();
    const raw = body && typeof body === 'object' && 'config' in body ? (body as { config: unknown }).config : body;
    const config = parseAppConfig(raw);
    AsyncStorage.setItem(CACHE_KEY, JSON.stringify(config)).catch(() => undefined);
    return config;
  } finally {
    clearTimeout(timeout);
  }
}

type AppConfigContextValue = {
  config: AppConfig;
  /** True only when this session got a live answer from the server (not a cached copy). */
  isLive: boolean;
};

const AppConfigContext = createContext<AppConfigContextValue>({ config: DEFAULT_APP_CONFIG, isLive: false });

export function AppConfigProvider({ children }: PropsWithChildren) {
  const [cached, setCached] = useState<AppConfig | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(CACHE_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = parseAppConfig(JSON.parse(raw));
        // A cached copy must never lock someone out: only a live answer can block the app.
        parsed.maintenance.enabled = false;
        parsed.update.minVersion = '';
        setCached(parsed);
      })
      .catch(() => undefined);
  }, []);

  const query = useQuery({
    queryKey: ['ejazz-app-config'],
    queryFn: fetchAppConfig,
    enabled: isPulseConfigured(),
    staleTime: 60_000,
    retry: 1,
  });
  const { refetch } = query;

  useEffect(() => {
    if (!isPulseConfigured()) return undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refetch();
    });
    return () => subscription.remove();
  }, [refetch]);

  const value = useMemo<AppConfigContextValue>(
    () => ({ config: query.data ?? cached ?? DEFAULT_APP_CONFIG, isLive: Boolean(query.data) }),
    [cached, query.data],
  );

  // The podcast screens read the list from a plain module (they call hooks per show).
  setRemotePodcasts(value.config.podcasts);

  return <AppConfigContext.Provider value={value}>{children}</AppConfigContext.Provider>;
}

export function useAppConfig(): AppConfig {
  return useContext(AppConfigContext).config;
}

export function useAppConfigState(): AppConfigContextValue {
  return useContext(AppConfigContext);
}

/** The podcast list: the Control Room's list if one is set, otherwise the built-in shows. */
export function usePodcastShows(): ReadonlyArray<PodcastConfig> {
  useAppConfig(); // re-render when the remote list changes
  return getPodcastShows();
}
