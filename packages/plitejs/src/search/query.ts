import type {
  Descendant,
  EditorStateSchemaApi,
  NodeEntry,
  Path,
  Range,
  Text,
} from '../index';
import { ElementApi, RangeApi, TextApi } from '../index';
import { isTextRun } from '../internal/text-run';
import {
  getActiveTelemetrySink,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import type {
  CompiledSearchQuery,
  SearchMatch,
  SearchOptions,
  SearchReplaceOptions,
} from './types';

export type NormalizedSearchOptions = Readonly<{
  caseSensitive: boolean;
  regexp: boolean;
  wholeWord: boolean;
}>;

export type RunTextMatch = Readonly<{
  end: number;
  groups?: ReadonlyArray<string | undefined>;
  namedGroups?: Readonly<Record<string, string | undefined>>;
  start: number;
  text: string;
}>;

export type CompiledQueryInternal = Readonly<{
  captureFlags: string | null;
  captureSource: string | null;
  fallbackWholeWord: boolean;
  isEmpty: boolean;
  literalNeedle: string | null;
  options: NormalizedSearchOptions;
  query: string;
  regexFlags: string | null;
  regexSource: string | null;
}>;

export const DEFAULT_SEARCH_OPTIONS: NormalizedSearchOptions = Object.freeze({
  caseSensitive: false,
  regexp: false,
  wholeWord: false,
});

const ESCAPE_REGEXP = /[.*+?^${}()|[\]\\]/g;
const WORD_CHAR_RE = /[\p{L}\p{N}\p{M}_]/u;
const WHOLE_WORD_CLASS = '[\\p{L}\\p{N}\\p{M}_]';
const LEGACY_WORD_CLASS =
  '[0-9A-Za-z_\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F\\u0300-\\u036F]';

const COMPILED_INTERNALS = new WeakMap<
  CompiledSearchQuery,
  CompiledQueryInternal
>();

export const normalizeSearchOptions = (
  options?: SearchOptions
): NormalizedSearchOptions =>
  !options
    ? DEFAULT_SEARCH_OPTIONS
    : Object.freeze({
        caseSensitive: Boolean(options.caseSensitive),
        regexp: Boolean(options.regexp),
        wholeWord: Boolean(options.wholeWord),
      });

export const sameSearchOptions = (
  a: NormalizedSearchOptions,
  b: NormalizedSearchOptions
): boolean =>
  a.caseSensitive === b.caseSensitive &&
  a.regexp === b.regexp &&
  a.wholeWord === b.wholeWord;

const codePointAtStart = (text: string, index: number): string => {
  const cp = text.codePointAt(index);

  return cp === undefined ? '' : String.fromCodePoint(cp);
};

const codePointBefore = (text: string, index: number): string => {
  if (index <= 0) return '';
  const lo = text.charCodeAt(index - 1);

  if (lo >= 0xdc_00 && lo <= 0xdf_ff && index >= 2) {
    const hi = text.charCodeAt(index - 2);

    if (hi >= 0xd8_00 && hi <= 0xdb_ff) {
      return text.slice(index - 2, index);
    }
  }

  return text.charAt(index - 1);
};

export const isWholeWordMatch = (
  text: string,
  start: number,
  end: number
): boolean => {
  if (start >= end) return false;
  const first = codePointAtStart(text, start);
  const last = codePointBefore(text, end);

  if (
    WORD_CHAR_RE.test(first) &&
    start > 0 &&
    WORD_CHAR_RE.test(codePointBefore(text, start))
  ) {
    return false;
  }
  if (
    WORD_CHAR_RE.test(last) &&
    end < text.length &&
    WORD_CHAR_RE.test(codePointAtStart(text, end))
  ) {
    return false;
  }

  return true;
};

/** Compile a literal, whole-word, or regular-expression query into a reusable immutable `CompiledSearchQuery`. */
export const compileSearchQuery = (
  query: string,
  options?: SearchOptions
): CompiledSearchQuery => {
  const normalized = normalizeSearchOptions(options);
  const handle: CompiledSearchQuery = Object.freeze({
    caseSensitive: normalized.caseSensitive,
    query,
    regexp: normalized.regexp,
    wholeWord: normalized.wholeWord,
  });

  if (query.length === 0) {
    COMPILED_INTERNALS.set(
      handle,
      Object.freeze({
        captureFlags: null,
        captureSource: null,
        fallbackWholeWord: false,
        isEmpty: true,
        literalNeedle: null,
        options: normalized,
        query,
        regexFlags: null,
        regexSource: null,
      })
    );

    return handle;
  }

  const baseFlags = normalized.caseSensitive ? 'g' : 'gi';

  if (!normalized.regexp) {
    if (!normalized.wholeWord) {
      if (normalized.caseSensitive) {
        COMPILED_INTERNALS.set(
          handle,
          Object.freeze({
            captureFlags: null,
            captureSource: null,
            fallbackWholeWord: false,
            isEmpty: false,
            literalNeedle: query,
            options: normalized,
            query,
            regexFlags: null,
            regexSource: null,
          })
        );

        return handle;
      }

      const escaped = query.replace(ESCAPE_REGEXP, '\\$&');
      const regex = new RegExp(escaped, `${baseFlags}u`);

      COMPILED_INTERNALS.set(
        handle,
        Object.freeze({
          captureFlags: null,
          captureSource: null,
          fallbackWholeWord: false,
          isEmpty: false,
          literalNeedle: null,
          options: normalized,
          query,
          regexFlags: regex.flags,
          regexSource: regex.source,
        })
      );

      return handle;
    }

    const needLeft = WORD_CHAR_RE.test(codePointAtStart(query, 0));
    const needRight = WORD_CHAR_RE.test(codePointBefore(query, query.length));
    const escaped = query.replace(ESCAPE_REGEXP, '\\$&');
    const regex = new RegExp(
      `${needLeft ? `(?<!${WHOLE_WORD_CLASS})` : ''}${escaped}${needRight ? `(?!${WHOLE_WORD_CLASS})` : ''}`,
      `${baseFlags}u`
    );

    COMPILED_INTERNALS.set(
      handle,
      Object.freeze({
        captureFlags: null,
        captureSource: null,
        fallbackWholeWord: false,
        isEmpty: false,
        literalNeedle: null,
        options: normalized,
        query,
        regexFlags: regex.flags,
        regexSource: regex.source,
      })
    );

    return handle;
  }

  const raw = new RegExp(query, baseFlags);

  if (!normalized.wholeWord) {
    COMPILED_INTERNALS.set(
      handle,
      Object.freeze({
        captureFlags: raw.flags,
        captureSource: raw.source,
        fallbackWholeWord: false,
        isEmpty: false,
        literalNeedle: null,
        options: normalized,
        query,
        regexFlags: raw.flags,
        regexSource: raw.source,
      })
    );

    return handle;
  }

  try {
    const unicodeBounded = new RegExp(
      `(?:(?<!${WHOLE_WORD_CLASS})|(?!${WHOLE_WORD_CLASS}))(?:${query})(?:(?!${WHOLE_WORD_CLASS})|(?<!${WHOLE_WORD_CLASS}))`,
      `${baseFlags}u`
    );

    COMPILED_INTERNALS.set(
      handle,
      Object.freeze({
        captureFlags: unicodeBounded.flags,
        captureSource: unicodeBounded.source,
        fallbackWholeWord: false,
        isEmpty: false,
        literalNeedle: null,
        options: normalized,
        query,
        regexFlags: unicodeBounded.flags,
        regexSource: unicodeBounded.source,
      })
    );

    return handle;
  } catch {
    let legacyBounded: RegExp | null = null;

    try {
      legacyBounded = new RegExp(
        `(?:(?<!${LEGACY_WORD_CLASS})|(?!${LEGACY_WORD_CLASS}))(?:${query})(?:(?!${LEGACY_WORD_CLASS})|(?<!${LEGACY_WORD_CLASS}))`,
        baseFlags
      );
    } catch {
      legacyBounded = null;
    }

    const runner = legacyBounded ?? raw;

    COMPILED_INTERNALS.set(
      handle,
      Object.freeze({
        captureFlags: runner.flags,
        captureSource: runner.source,
        fallbackWholeWord: true,
        isEmpty: false,
        literalNeedle: null,
        options: normalized,
        query,
        regexFlags: runner.flags,
        regexSource: runner.source,
      })
    );

    return handle;
  }
};

export const getCompiledQueryInternal = (
  queryOrCompiled: CompiledSearchQuery | string,
  options?: SearchOptions
): CompiledQueryInternal => {
  if (typeof queryOrCompiled === 'string') {
    const compiled = compileSearchQuery(queryOrCompiled, options);
    const internal = COMPILED_INTERNALS.get(compiled);

    if (!internal) {
      throw new Error('Compiled search query internal state missing.');
    }

    return internal;
  }

  const cached = COMPILED_INTERNALS.get(queryOrCompiled);

  if (cached) return cached;

  const recompiled = compileSearchQuery(queryOrCompiled.query, {
    caseSensitive: queryOrCompiled.caseSensitive,
    regexp: queryOrCompiled.regexp,
    wholeWord: queryOrCompiled.wholeWord,
  });
  const internal = COMPILED_INTERNALS.get(recompiled);

  if (!internal) {
    throw new Error('Recompiled search query internal state missing.');
  }

  return internal;
};

export const DEFAULT_MAX_MATCHES_PER_RUN = 10_000;

/** Execute a compiled query against a single contiguous text run without sharing mutable `RegExp.lastIndex`. */
export const execQueryInRun = (
  internal: CompiledQueryInternal,
  text: string,
  maxMatchesPerRun = DEFAULT_MAX_MATCHES_PER_RUN
): readonly RunTextMatch[] => {
  if (internal.isEmpty || text.length === 0 || maxMatchesPerRun <= 0) {
    return [];
  }

  const activeSink = getActiveTelemetrySink();

  if (activeSink !== null) {
    activeSink.countWorkByIndex(
      TELEMETRY_WORK_COUNTER_INDEX.searchBlocksScanned,
      1
    );
  }

  const hits: RunTextMatch[] = [];

  if (internal.literalNeedle !== null) {
    const needle = internal.literalNeedle;
    let index = text.indexOf(needle, 0);

    while (index !== -1 && hits.length < maxMatchesPerRun) {
      const end = index + needle.length;

      hits.push({ end, start: index, text: needle });
      index = text.indexOf(needle, end);
    }

    if (activeSink !== null && hits.length > 0) {
      activeSink.countWorkByIndex(
        TELEMETRY_WORK_COUNTER_INDEX.searchMatchesFound,
        hits.length
      );
    }

    return hits;
  }

  if (internal.regexSource === null || internal.regexFlags === null) {
    return hits;
  }

  const runner = new RegExp(internal.regexSource, internal.regexFlags);
  const captureGroups = internal.options.regexp;

  while (runner.lastIndex <= text.length && hits.length < maxMatchesPerRun) {
    const match = runner.exec(text);

    if (!match) break;

    const start = match.index;
    const end = start + match[0].length;

    if (
      end > start &&
      (!internal.fallbackWholeWord || isWholeWordMatch(text, start, end))
    ) {
      const groups =
        captureGroups && match.length > 1
          ? Object.freeze(match.slice(1))
          : undefined;
      const namedGroups =
        captureGroups && match.groups !== undefined
          ? Object.freeze({ ...match.groups })
          : undefined;

      hits.push({
        end,
        ...(groups !== undefined ? { groups } : {}),
        ...(namedGroups !== undefined ? { namedGroups } : {}),
        start,
        text: match[0],
      });
      runner.lastIndex = end;
    } else {
      const cp = text.codePointAt(start);

      runner.lastIndex = start + (cp !== undefined && cp > 0xff_ff ? 2 : 1);
    }
  }

  if (activeSink !== null && hits.length > 0) {
    activeSink.countWorkByIndex(
      TELEMETRY_WORK_COUNTER_INDEX.searchMatchesFound,
      hits.length
    );
  }

  return hits;
};

export const toStickyRegExp = (source: string, flags: string): RegExp => {
  const withoutGlobal = flags.replace('g', '');
  const stickyFlags = withoutGlobal.includes('y')
    ? withoutGlobal
    : `${withoutGlobal}y`;

  return new RegExp(source, stickyFlags);
};

const isCasedChar = (ch: string) => ch.toUpperCase() !== ch.toLowerCase();
const isUpperChar = (ch: string) => isCasedChar(ch) && ch === ch.toUpperCase();
const isUpperOrTitleChar = (ch: string) =>
  isCasedChar(ch) && ch !== ch.toLowerCase();
const isLowerChar = (ch: string) => isCasedChar(ch) && ch === ch.toLowerCase();

const transformFirstCased = (text: string, mode: 'lower' | 'upper'): string => {
  const chars = Array.from(text);

  for (let i = 0; i < chars.length; i += 1) {
    if (isCasedChar(chars[i])) {
      chars[i] =
        mode === 'upper' ? chars[i].toUpperCase() : chars[i].toLowerCase();

      return chars.join('');
    }
  }

  return text;
};

/**
 * Apply locale-insensitive capitalization matching from `matchedText` onto `replacement`
 * (`ALL CAPS`, `lowercase`, `Title Case`, `Capitalized`, or lower-leading mixed case).
 */
export const applyPreserveCase = (
  matchedText: string,
  replacement: string
): string => {
  if (!matchedText || !replacement) return replacement;
  const matchChars = Array.from(matchedText);
  let casedCount = 0;
  let upperCount = 0;
  let lowerCount = 0;
  let firstCasedUpper = false;
  let firstCasedSeen = false;

  for (const ch of matchChars) {
    if (!isCasedChar(ch)) continue;
    casedCount += 1;
    const upper = isUpperChar(ch);
    const lower = isLowerChar(ch);

    if (upper) upperCount += 1;
    if (lower) lowerCount += 1;
    if (!firstCasedSeen) {
      firstCasedSeen = true;
      firstCasedUpper = isUpperOrTitleChar(ch);
    }
  }

  if (casedCount === 0) return replacement;
  if (casedCount >= 2 && upperCount === casedCount) {
    return replacement.toUpperCase();
  }
  if (lowerCount === casedCount) {
    return replacement.toLowerCase();
  }

  const matchWords = matchedText.split(/\s+/u).filter(Boolean);

  if (matchWords.length > 1) {
    let casedWords = 0;
    let allTitle = true;

    for (const word of matchWords) {
      const firstCased = Array.from(word).find(isCasedChar);

      if (!firstCased) continue;
      casedWords += 1;
      if (!isUpperOrTitleChar(firstCased)) {
        allTitle = false;
        break;
      }
    }
    if (casedWords > 1 && allTitle) {
      return replacement.replace(/\S+/gu, (word) =>
        transformFirstCased(word, 'upper')
      );
    }
  }

  if (firstCasedUpper) {
    return transformFirstCased(replacement, 'upper');
  }

  return transformFirstCased(replacement, 'lower');
};

export const expandCaptureTemplate = (
  template: string,
  matchedText: string,
  groups: ReadonlyArray<string | undefined> | undefined,
  namedGroups: Readonly<Record<string, string | undefined>> | undefined
): Readonly<{ hasDynamicCapture: boolean; text: string }> => {
  const groupCount = groups?.length ?? 0;
  let out = '';
  let hasDynamicCapture = false;
  let i = 0;

  while (i < template.length) {
    if (template.charCodeAt(i) !== 36 || i + 1 >= template.length) {
      out += template[i];
      i += 1;
      continue;
    }
    const next = template[i + 1];

    if (next === '$') {
      out += '$';
      i += 2;
      continue;
    }
    if (next === '&') {
      out += matchedText;
      hasDynamicCapture = true;
      i += 2;
      continue;
    }
    if (next >= '0' && next <= '9') {
      const d1 = next.charCodeAt(0) - 48;
      const next2 = i + 2 < template.length ? template[i + 2] : '';
      const hasTwo = next2 >= '0' && next2 <= '9';
      const d2 = hasTwo ? d1 * 10 + (next2.charCodeAt(0) - 48) : -1;

      if (hasTwo && d2 >= 1 && d2 <= groupCount) {
        out += groups?.[d2 - 1] ?? '';
        hasDynamicCapture = true;
        i += 3;
        continue;
      }
      if (d1 >= 1 && d1 <= groupCount) {
        out += groups?.[d1 - 1] ?? '';
        hasDynamicCapture = true;
        i += 2;
        continue;
      }
      out += hasTwo ? template.slice(i, i + 3) : template.slice(i, i + 2);
      i += hasTwo ? 3 : 2;
      continue;
    }
    if (next === '<' && namedGroups !== undefined) {
      const close = template.indexOf('>', i + 2);

      if (close !== -1) {
        const name = template.slice(i + 2, close);

        out += namedGroups[name] ?? '';
        hasDynamicCapture = true;
        i = close + 1;
        continue;
      }
    }
    out += '$';
    i += 1;
  }

  return { hasDynamicCapture, text: out };
};

/** Expand regex captures (`$&`, `$1`-`$99`, `$01`-`$09`, `$<name>`, `$$`) and/or `preserveCase` on a match replacement. */
export const expandSearchReplacement = (
  match: Pick<SearchMatch, 'groups' | 'namedGroups' | 'text'>,
  replacement: string,
  options?: SearchReplaceOptions & Readonly<{ regexp?: boolean }>
): string => {
  const expandCaptures = Boolean(options?.expandCaptures && options?.regexp);
  const preserveCase = Boolean(options?.preserveCase);

  if (expandCaptures) {
    const expanded = expandCaptureTemplate(
      replacement,
      match.text,
      match.groups,
      match.namedGroups
    );

    if (preserveCase && !expanded.hasDynamicCapture) {
      return applyPreserveCase(match.text, expanded.text);
    }

    return expanded.text;
  }

  return preserveCase
    ? applyPreserveCase(match.text, replacement)
    : replacement;
};

export type CachedRunSegment = Readonly<{
  offsets: ReadonlyMap<string, number>;
  text: string;
}>;

const pathKey = (path: Path): string => path.join(',');

const buildCachedRunSegments = (
  segments: ReadonlyArray<ReadonlyArray<NodeEntry<Text>>>
): readonly CachedRunSegment[] =>
  segments.map((segment) => {
    const offsets = new Map<string, number>();
    let text = '';

    for (const [leaf, leafPath] of segment) {
      offsets.set(pathKey(leafPath), text.length);
      text += leaf.text;
    }

    return { offsets, text };
  });

export const resolveRangeRunMatch = (
  schemaApi: EditorStateSchemaApi,
  children: readonly Descendant[],
  range: Range,
  cache?: Map<string, readonly CachedRunSegment[]>
): Readonly<{
  matchedText: string;
  runEnd: number;
  runStart: number;
  runText: string;
}> | null => {
  const [start, end] = RangeApi.edges(range);

  if (start.path.length === 0 || end.path.length === 0) return null;

  let currentChildren: readonly Descendant[] = children;
  const ancestorPath: number[] = [];
  let cachedSegments: readonly CachedRunSegment[] | undefined;

  for (let depth = 0; depth <= start.path.length; depth += 1) {
    const cacheId = pathKey(ancestorPath);
    const hit = cache?.get(cacheId);

    if (hit !== undefined) {
      cachedSegments = hit;
      break;
    }
    const rawSegments: Array<Array<NodeEntry<Text>>> = [];

    if (isTextRun(schemaApi, currentChildren, ancestorPath, rawSegments)) {
      cachedSegments = buildCachedRunSegments(rawSegments);
      cache?.set(cacheId, cachedSegments);
      break;
    }
    if (depth === start.path.length) break;
    const childIndex = start.path[depth];
    const nextNode = currentChildren[childIndex];

    if (!nextNode) return null;
    if (TextApi.isText(nextNode)) {
      const leafPath = start.path.slice(0, depth + 1);

      cachedSegments = buildCachedRunSegments([[[nextNode, leafPath]]]);
      break;
    }
    if (!ElementApi.isElement(nextNode)) return null;
    ancestorPath.push(childIndex);
    currentChildren = nextNode.children;
  }

  if (!cachedSegments) return null;

  const startKey = pathKey(start.path);
  const endKey = pathKey(end.path);

  for (const seg of cachedSegments) {
    const startBase = seg.offsets.get(startKey);

    if (startBase === undefined) continue;
    const endBase = seg.offsets.get(endKey);

    if (endBase === undefined) return null;
    const runStart = startBase + start.offset;
    const runEnd = endBase + end.offset;

    if (runStart < 0 || runEnd < runStart || runEnd > seg.text.length) {
      return null;
    }

    return {
      matchedText: seg.text.slice(runStart, runEnd),
      runEnd,
      runStart,
      runText: seg.text,
    };
  }

  return null;
};

/** Create a `NodeApi.findTextRanges`-compatible query adapter from `CompiledQueryInternal`. */
export const toFindTextRangesQuery = (
  internal: CompiledQueryInternal
):
  | RegExp
  | string
  | ((text: string) => ReadonlyArray<Readonly<{ end: number; start: number }>>)
  | null => {
  if (internal.isEmpty) return null;
  if (internal.literalNeedle !== null) return internal.literalNeedle;
  if (internal.regexSource === null || internal.regexFlags === null) {
    return null;
  }

  if (!internal.fallbackWholeWord) {
    return new RegExp(internal.regexSource, internal.regexFlags);
  }

  const { regexFlags, regexSource } = internal;

  return (text: string) => {
    const runner = new RegExp(regexSource, regexFlags);
    const hits: Array<Readonly<{ end: number; start: number }>> = [];

    while (runner.lastIndex <= text.length) {
      const match = runner.exec(text);

      if (!match) break;
      const start = match.index;
      const end = start + match[0].length;

      if (end > start && isWholeWordMatch(text, start, end)) {
        hits.push({ end, start });
        runner.lastIndex = end;
      } else {
        const cp = text.codePointAt(start);

        runner.lastIndex = start + (cp !== undefined && cp > 0xff_ff ? 2 : 1);
      }
    }

    return hits;
  };
};
