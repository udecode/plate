'use client';

import {
  defaultEmojiDataResolver,
  type EmojiData,
  type EmojiDataResolver,
  type EmojiDetails,
  type SkinTone,
} from 'frimousse';
import * as React from 'react';

/**
 * To self-host, serve `en/data.json` and `en/messages.json`, which frimousse
 * reads, and `en/shortcodes/github.json` from this Emojibase release, then
 * point this URL at them.
 */
const EMOJIBASE_URL = 'https://cdn.jsdelivr.net/npm/emojibase-data@17.0.0';
const SHORTCODES_KEY = `emoji-shortcodes:v1:${EMOJIBASE_URL}`;
const FREQUENT_KEY = 'emoji-frequent:v1';
const MAX_FREQUENT = 64;
const SKIN_TONE_KEY = 'emoji-skin-tone:v1';
const LOAD_TIMEOUT_MS = 10_000;
const TRAILING_COLON = /:$/;
const SEPARATOR_PATTERN = /[\s_-]+/;
// Shortcode files key emoji by hexcode, frimousse keeps only the glyph, and
// the two disagree on variation selectors, so both sides drop them.
const VARIATION_SELECTORS = /[\uFE0E\uFE0F]/gu;
const SKIN_TONES = new Set<SkinTone>([
  'dark',
  'light',
  'medium',
  'medium-dark',
  'medium-light',
  'none',
]);

/** An Emojibase emoji with the GitHub shortcodes people type after `:`. */
export type EmojiEntry = EmojiDetails & { shortcodes: readonly string[] };

/** A picked emoji stored in browser preferences or returned by exact shortcode lookup. */
export type EmojiPick = { emoji: string; label: string; shortcode?: string };

type FrequentEmoji = EmojiPick & { count: number };

type EmojiCatalog = EmojiData & {
  byShortcode: Map<string, EmojiEntry>;
  emojis: EmojiEntry[];
  entryByGlyph: Map<string, EmojiEntry>;
  shortcodeByGlyph: Map<string, string>;
};

type EmojiStatus = 'failed' | 'loading' | 'ready';

const EMPTY_FREQUENT: readonly FrequentEmoji[] = [];
const DEFAULT_SUGGESTION_LIMIT = 10;

const DEFAULT_EMOJI_ENTRIES: readonly EmojiEntry[] = [
  {
    category: 1,
    emoji: '👍',
    label: 'Thumbs up',
    shortcodes: ['+1', 'thumbsup'],
    tags: ['yes', 'ok'],
    version: 0.6,
  },
  {
    category: 0,
    emoji: '❤️',
    label: 'Red heart',
    shortcodes: ['heart'],
    tags: ['love'],
    version: 0.6,
  },
  {
    category: 5,
    emoji: '🔥',
    label: 'Fire',
    shortcodes: ['fire'],
    tags: ['hot'],
    version: 0.6,
  },
  {
    category: 5,
    emoji: '🎉',
    label: 'Party popper',
    shortcodes: ['tada'],
    tags: ['celebrate'],
    version: 0.6,
  },
  {
    category: 1,
    emoji: '👀',
    label: 'Eyes',
    shortcodes: ['eyes'],
    tags: ['look'],
    version: 0.6,
  },
  {
    category: 7,
    emoji: '✅',
    label: 'Check mark button',
    shortcodes: ['white_check_mark'],
    tags: ['done', 'yes'],
    version: 0.6,
  },
  {
    category: 4,
    emoji: '🚀',
    label: 'Rocket',
    shortcodes: ['rocket'],
    tags: ['ship', 'launch'],
    version: 0.6,
  },
  {
    category: 0,
    emoji: '😄',
    label: 'Grinning face with smiling eyes',
    shortcodes: ['smile'],
    tags: ['happy'],
    version: 0.6,
  },
  {
    category: 1,
    emoji: '🙏',
    label: 'Folded hands',
    shortcodes: ['pray'],
    tags: ['thanks'],
    version: 0.6,
  },
  {
    category: 0,
    emoji: '💯',
    label: 'Hundred points',
    shortcodes: ['100'],
    tags: ['perfect'],
    version: 0.6,
  },
];

const normalizeGlyph = (glyph: string) =>
  glyph.replace(VARIATION_SELECTORS, '');

const glyphFromHexcode = (hexcode: string) =>
  normalizeGlyph(
    String.fromCodePoint(
      ...hexcode.split('-').map((code) => Number.parseInt(code, 16))
    )
  );

function parseShortcodes(text: string) {
  const value: unknown = JSON.parse(text);

  if (typeof value !== 'object' || value === null) return null;

  const shortcodes = new Map<string, readonly string[]>();

  for (const [hexcode, codes] of Object.entries(value)) {
    if (typeof codes === 'string') {
      shortcodes.set(glyphFromHexcode(hexcode), [codes]);
    } else if (
      Array.isArray(codes) &&
      codes.every((code) => typeof code === 'string')
    ) {
      shortcodes.set(glyphFromHexcode(hexcode), codes);
    } else {
      return null;
    }
  }

  return shortcodes.size > 0 ? shortcodes : null;
}

let storedShortcodes: Map<string, readonly string[]> | null | undefined;
let storedGlyphByShortcode: Map<string, string> | undefined;

function readStoredShortcodes() {
  if (storedShortcodes !== undefined) return storedShortcodes;

  try {
    const stored = localStorage.getItem(SHORTCODES_KEY);

    storedShortcodes = stored ? parseShortcodes(stored) : null;
  } catch {
    storedShortcodes = null;
  }

  return storedShortcodes;
}

// The cached shortcodes answer an exact `:code:` while the catalog loads.
function findStoredShortcodeGlyph(code: string) {
  if (!storedGlyphByShortcode) {
    storedGlyphByShortcode = new Map();

    for (const [glyph, codes] of readStoredShortcodes() ?? []) {
      for (const shortcode of codes) {
        const lower = shortcode.toLowerCase();

        if (!storedGlyphByShortcode.has(lower)) {
          storedGlyphByShortcode.set(lower, glyph);
        }
      }
    }
  }

  return storedGlyphByShortcode.get(code);
}

async function loadShortcodes(signal: AbortSignal) {
  const stored = readStoredShortcodes();

  if (stored) return stored;

  const response = await fetch(`${EMOJIBASE_URL}/en/shortcodes/github.json`, {
    signal,
  });

  if (!response.ok) {
    throw new Error(`Emoji shortcodes failed to load (${response.status}).`);
  }

  const text = await response.text();
  const shortcodes = parseShortcodes(text);

  if (!shortcodes) throw new Error('Emoji shortcodes are malformed.');

  try {
    localStorage.setItem(SHORTCODES_KEY, text);
  } catch {
    // Blocked or full storage only costs a refetch on the next page load.
  }

  return shortcodes;
}

let catalog: EmojiCatalog | undefined;
let pending: Promise<EmojiCatalog> | undefined;
let status: EmojiStatus = 'loading';
const listeners = new Set<() => void>();

const setStatus = (next: EmojiStatus) => {
  status = next;
  listeners.forEach((listener) => listener());
};

/**
 * frimousse caches Emojibase in localStorage and drops emoji the device
 * cannot draw, so only the shortcodes need a cache of their own. Shortcodes
 * are optional: without them the list still loads and only `:code:` matching
 * goes away. Both requests time out, so a hung CDN ends in `failed`.
 */
function loadEmojis() {
  if (!pending) {
    if (status === 'failed') setStatus('loading');

    const signal = AbortSignal.timeout(LOAD_TIMEOUT_MS);

    pending = Promise.all([
      defaultEmojiDataResolver('en', { emojibaseUrl: EMOJIBASE_URL, signal }),
      loadShortcodes(signal).catch(() => new Map<string, readonly string[]>()),
    ]).then(([data, shortcodes]) => {
      const byShortcode = new Map<string, EmojiEntry>();
      const entryByGlyph = new Map<string, EmojiEntry>();
      const shortcodeByGlyph = new Map<string, string>();
      const emojis = data.emojis.map((emoji) => {
        const codes = shortcodes.get(normalizeGlyph(emoji.emoji)) ?? [];
        const entry: EmojiEntry = { ...emoji, shortcodes: codes };
        const primary = codes[0];
        const baseKey = normalizeGlyph(emoji.emoji);

        entryByGlyph.set(baseKey, entry);
        if (emoji.skins) {
          for (const skinGlyph of Object.values(emoji.skins)) {
            entryByGlyph.set(normalizeGlyph(skinGlyph), entry);
          }
        }
        if (primary) {
          shortcodeByGlyph.set(baseKey, primary);
          if (emoji.skins) {
            for (const skinGlyph of Object.values(emoji.skins)) {
              shortcodeByGlyph.set(normalizeGlyph(skinGlyph), primary);
            }
          }
        }
        for (const code of codes) {
          const lower = code.toLowerCase();

          if (!byShortcode.has(lower)) byShortcode.set(lower, entry);
        }

        return entry;
      });

      return { ...data, byShortcode, emojis, entryByGlyph, shortcodeByGlyph };
    });
    pending.then(
      (loaded) => {
        catalog = loaded;
        setStatus('ready');
      },
      () => {
        pending = undefined;
        setStatus('failed');
      }
    );
  }

  return pending;
}

/** The data source for frimousse pickers, shared with the `:` popup. */
export const resolveEmojiData: EmojiDataResolver = () => loadEmojis();

/** Starts loading the shared emoji list, or retries it after a failure. */
export function loadEmojiData() {
  void loadEmojis();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

let skinToneCache: SkinTone | undefined;
const skinToneListeners = new Set<() => void>();

function readSkinTone(): SkinTone {
  if (skinToneCache !== undefined) return skinToneCache;

  try {
    const stored = localStorage.getItem(SKIN_TONE_KEY);

    skinToneCache =
      stored && SKIN_TONES.has(stored as SkinTone)
        ? (stored as SkinTone)
        : 'none';
  } catch {
    skinToneCache = 'none';
  }

  return skinToneCache;
}

const subscribeSkinTone = (listener: () => void) => {
  skinToneListeners.add(listener);

  return () => skinToneListeners.delete(listener);
};

function setSkinTone(next: SkinTone) {
  if (!SKIN_TONES.has(next) || readSkinTone() === next) return;

  skinToneCache = next;
  try {
    localStorage.setItem(SKIN_TONE_KEY, next);
  } catch {
    // Blocked storage only drops persistence across reloads.
  }
  skinToneListeners.forEach((listener) => listener());
}

/** Persisted browser-local skin tone shared across the picker and `:` popup. */
export function useEmojiSkinTone(): readonly [
  SkinTone,
  (skinTone: SkinTone) => void,
] {
  const skinTone = React.useSyncExternalStore(
    subscribeSkinTone,
    readSkinTone,
    () => 'none' as const
  );

  return [skinTone, setSkinTone] as const;
}

/** Applies a skin tone to an emoji entry when it supports tone variations. */
export function applyEmojiSkinTone(
  entry: Pick<EmojiDetails, 'emoji' | 'skins'>,
  skinTone: SkinTone
) {
  return skinTone === 'none'
    ? entry.emoji
    : (entry.skins?.[skinTone] ?? entry.emoji);
}

/** Returns the primary GitHub shortcode for a loaded base or skin-toned glyph. */
export function getEmojiShortcode(emoji: string) {
  return catalog?.shortcodeByGlyph.get(normalizeGlyph(emoji));
}

/**
 * Synchronously resolves an exact GitHub shortcode, applying the user's
 * persisted skin tone. Before the catalog loads, it answers from shortcodes
 * cached by an earlier visit, without skin tone, or returns null.
 */
export function findExactShortcodeEmoji(code: string): EmojiPick | null {
  const normalized = code.toLowerCase();

  if (!catalog) {
    void loadEmojis();

    const glyph = findStoredShortcodeGlyph(normalized);

    return glyph
      ? {
          emoji: glyph,
          label: normalized.replaceAll('_', ' '),
          shortcode: normalized,
        }
      : null;
  }

  const entry = catalog.byShortcode.get(normalized);

  if (!entry) return null;

  return {
    emoji: applyEmojiSkinTone(entry, readSkinTone()),
    label: entry.label,
    shortcode: entry.shortcodes[0] ?? normalized,
  };
}

const isFrequentEmoji = (item: unknown): item is FrequentEmoji =>
  typeof item === 'object' &&
  item !== null &&
  'emoji' in item &&
  typeof item.emoji === 'string' &&
  'label' in item &&
  typeof item.label === 'string' &&
  'count' in item &&
  typeof item.count === 'number';

let frequentCache: readonly FrequentEmoji[] | undefined;
const frequentListeners = new Set<() => void>();

function readFrequentEmojis(): readonly FrequentEmoji[] {
  if (frequentCache !== undefined) return frequentCache;

  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(FREQUENT_KEY) ?? '[]'
    );

    frequentCache = Array.isArray(stored)
      ? stored.filter(isFrequentEmoji)
      : EMPTY_FREQUENT;
  } catch {
    frequentCache = EMPTY_FREQUENT;
  }

  return frequentCache;
}

const subscribeFrequent = (listener: () => void) => {
  frequentListeners.add(listener);

  return () => frequentListeners.delete(listener);
};

/** Records a picked emoji in browser-local frequent picks for both popup and picker. */
export function recordFrequentEmoji({ emoji, label, shortcode }: EmojiPick) {
  const frequent = readFrequentEmojis().map((item) => ({ ...item }));
  const baseEntry = catalog?.entryByGlyph.get(normalizeGlyph(emoji));
  const canonicalEmoji = baseEntry?.emoji ?? emoji;
  const resolvedShortcode =
    shortcode ?? baseEntry?.shortcodes[0] ?? getEmojiShortcode(canonicalEmoji);
  const existing = frequent.find((item) => {
    const itemBase = catalog?.entryByGlyph.get(normalizeGlyph(item.emoji));

    return (itemBase?.emoji ?? item.emoji) === canonicalEmoji;
  });

  if (existing) {
    existing.count += 1;
    existing.emoji = canonicalEmoji;
    if (resolvedShortcode && !existing.shortcode) {
      existing.shortcode = resolvedShortcode;
    }
  } else {
    frequent.push({
      count: 1,
      emoji: canonicalEmoji,
      label: baseEntry?.label ?? label,
      ...(resolvedShortcode ? { shortcode: resolvedShortcode } : {}),
    });
  }

  frequent.sort((a, b) => b.count - a.count);
  const trimmed = frequent.slice(0, MAX_FREQUENT);

  frequentCache = trimmed;

  try {
    localStorage.setItem(FREQUENT_KEY, JSON.stringify(trimmed));
  } catch {
    // A frequent row is a convenience; blocked storage only loses it.
  }

  frequentListeners.forEach((listener) => listener());
}

/** Returns the browser-local most frequently picked emoji, highest counts first. */
export function useFrequentEmojis(limit = 9): readonly EmojiPick[] {
  const frequent = React.useSyncExternalStore(
    subscribeFrequent,
    readFrequentEmojis,
    () => EMPTY_FREQUENT
  );
  const current = React.useSyncExternalStore(
    subscribe,
    () => status,
    () => 'loading' as const
  );
  const [skinTone] = useEmojiSkinTone();

  return React.useMemo(() => {
    const slice = frequent.slice(0, limit);

    if (current !== 'ready' || !catalog || skinTone === 'none') return slice;

    return slice.map((item) => {
      const entry = catalog?.entryByGlyph.get(normalizeGlyph(item.emoji));

      if (!entry) return item;

      const toned = applyEmojiSkinTone(entry, skinTone);

      return toned === item.emoji ? item : { ...item, emoji: toned };
    });
  }, [current, frequent, limit, skinTone]);
}

/**
 * Loads the shared emoji list on mount and returns its status and ranked
 * matches for a non-null query with the user's persisted skin tone applied.
 * An empty string query returns frequent picks padded with default emoji so
 * typing `:` shows suggestions immediately. After a failure, each new query
 * retries the load.
 */
export function useEmojiSearch(query: string | null) {
  const current = React.useSyncExternalStore(
    subscribe,
    () => status,
    () => 'loading' as const
  );
  const frequent = React.useSyncExternalStore(
    subscribeFrequent,
    readFrequentEmojis,
    () => EMPTY_FREQUENT
  );
  const [skinTone] = useEmojiSkinTone();
  const results = React.useMemo(() => {
    if (query === null) return [];

    if (query === '') {
      const seen = new Set<string>();
      const picks: EmojiEntry[] = [];
      const add = (entry: EmojiEntry) => {
        const key = normalizeGlyph(entry.emoji);

        if (seen.has(key)) return;

        seen.add(key);

        const resolved =
          current === 'ready' && catalog
            ? (catalog.entryByGlyph.get(key) ?? entry)
            : entry;
        const toned = applyEmojiSkinTone(resolved, skinTone);

        picks.push(
          toned === resolved.emoji ? resolved : { ...resolved, emoji: toned }
        );
      };

      for (const item of frequent) {
        add({
          category: 0,
          emoji: item.emoji,
          label: item.label,
          shortcodes: item.shortcode ? [item.shortcode] : [],
          tags: [],
          version: 0.6,
        });
        if (picks.length >= DEFAULT_SUGGESTION_LIMIT) return picks;
      }

      for (const entry of DEFAULT_EMOJI_ENTRIES) {
        add(entry);
        if (picks.length >= DEFAULT_SUGGESTION_LIMIT) break;
      }

      return picks;
    }

    if (current !== 'ready' || !catalog) return [];

    const matched = searchEmojis(catalog.emojis, query);

    if (skinTone === 'none') return matched;

    return matched.map((entry) => {
      const toned = applyEmojiSkinTone(entry, skinTone);

      return toned === entry.emoji ? entry : { ...entry, emoji: toned };
    });
  }, [current, frequent, query, skinTone]);

  React.useEffect(() => {
    void loadEmojis();
  }, [query]);

  return { results, status: current };
}

type IndexedEntry = {
  entry: EmojiEntry;
  label: string;
  shortcodes: readonly string[];
  text: string;
  words: readonly string[];
};

const COMBINING_MARKS = /\p{M}+/gu;
const NON_ASCII = /[^\p{ASCII}]/u;

const foldEmojiText = (text: string) =>
  NON_ASCII.test(text)
    ? text.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase()
    : text.toLowerCase();

const indexes = new WeakMap<readonly EmojiEntry[], IndexedEntry[]>();

function getIndex(entries: readonly EmojiEntry[]) {
  let index = indexes.get(entries);

  if (!index) {
    index = entries.map((entry) => {
      const label = foldEmojiText(entry.label);
      const shortcodes = entry.shortcodes.map(foldEmojiText);
      const tags = entry.tags.map(foldEmojiText);

      return {
        entry,
        label,
        shortcodes,
        text: [label, ...tags, ...shortcodes].join('\n'),
        words: label.split(SEPARATOR_PATTERN),
      };
    });
    indexes.set(entries, index);
  }

  return index;
}

// Among shortcode prefixes the shortest wins, so the top result stays put
// while the query grows toward it: `smil` ranks `smile` before `smiley`.
const rank = (
  { label, shortcodes, text, words }: IndexedEntry,
  query: string,
  shortcodeQuery: string,
  tokens: readonly string[],
  spaced: string
) => {
  if (shortcodes.includes(query) || shortcodes.includes(shortcodeQuery)) {
    return { length: 0, rank: 0 };
  }

  let shortest = Infinity;

  for (const code of shortcodes) {
    if (code.startsWith(query) || code.startsWith(shortcodeQuery)) {
      shortest = Math.min(shortest, code.length);
    }
  }

  if (shortest !== Infinity) return { length: shortest, rank: 1 };

  if (text.includes(query)) {
    if (words.some((word) => word.startsWith(query))) {
      return { length: 0, rank: 2 };
    }

    return { length: 0, rank: 3 };
  }

  if (tokens.length > 1) {
    if (label === spaced) return { length: 0, rank: 2 };
    if (label.startsWith(spaced)) return { length: label.length, rank: 3 };
    if (tokens.every((token) => text.includes(token))) {
      return { length: label.length, rank: 4 };
    }
  }

  return null;
};

/**
 * Ranks entries for a query typed after `:` or in a picker: exact shortcode,
 * shortest shortcode prefix, label word prefix, contiguous substring, then
 * multi-word/separator-normalized matches across label, tags and shortcodes.
 * One trailing `:` is ignored, and at most 60 results come back.
 */
export function searchEmojis(
  entries: readonly EmojiEntry[],
  query: string
): EmojiEntry[] {
  const search = foldEmojiText(query.trim()).replace(TRAILING_COLON, '');

  if (!search) return [];

  const shortcodeQuery = search.replace(/-/g, '_');
  const tokens = search.split(SEPARATOR_PATTERN).filter(Boolean);
  const spaced = tokens.join(' ');
  const index = getIndex(entries);
  const matches: Array<{
    entry: EmojiEntry;
    length: number;
    order: number;
    rank: number;
  }> = [];

  for (let order = 0; order < index.length; order++) {
    const ranked = rank(index[order], search, shortcodeQuery, tokens, spaced);

    if (ranked) matches.push({ entry: index[order].entry, order, ...ranked });
  }

  matches.sort(
    (a, b) => a.rank - b.rank || a.length - b.length || a.order - b.order
  );

  return matches.slice(0, 60).map((match) => match.entry);
}
