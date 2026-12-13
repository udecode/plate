import { withEditorUpdateRootScope } from '../core/draft-selection';
import { hasNonWritableAt } from '../core/non-writable';
import type {
  Descendant,
  Editor,
  EditorStateSchemaApi,
  NodeEntry,
  Path,
  Range,
  RootKey,
  Text,
} from '../index';
import { ElementApi, PathApi, RangeApi, TextApi } from '../index';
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

export const DEFAULT_MAX_MATCHES_PER_RUN = 10_000;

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

    if (hi >= 0xd8_00 && hi <= 0xdb_ff) return text.slice(index - 2, index);
  }

  return text.charAt(index - 1);
};

const isWholeWordMatch = (text: string, start: number, end: number): boolean =>
  start < end &&
  !(
    WORD_CHAR_RE.test(codePointAtStart(text, start)) &&
    start > 0 &&
    WORD_CHAR_RE.test(codePointBefore(text, start))
  ) &&
  !(
    WORD_CHAR_RE.test(codePointBefore(text, end)) &&
    end < text.length &&
    WORD_CHAR_RE.test(codePointAtStart(text, end))
  );

const makeInternal = (
  query: string,
  options: NormalizedSearchOptions,
  fields: Partial<CompiledQueryInternal>
): CompiledQueryInternal =>
  Object.freeze({
    captureFlags: null,
    captureSource: null,
    fallbackWholeWord: false,
    isEmpty: false,
    literalNeedle: null,
    options,
    query,
    regexFlags: null,
    regexSource: null,
    ...fields,
  });

const buildCompiledInternal = (
  query: string,
  normalized: NormalizedSearchOptions
): CompiledQueryInternal => {
  if (query.length === 0) {
    return makeInternal(query, normalized, { isEmpty: true });
  }

  const baseFlags = normalized.caseSensitive ? 'g' : 'gi';

  if (!normalized.regexp) {
    if (!normalized.wholeWord && normalized.caseSensitive) {
      return makeInternal(query, normalized, { literalNeedle: query });
    }
    const escaped = query.replace(ESCAPE_REGEXP, '\\$&');
    const source = normalized.wholeWord
      ? `${WORD_CHAR_RE.test(codePointAtStart(query, 0)) ? `(?<!${WHOLE_WORD_CLASS})` : ''}${escaped}${WORD_CHAR_RE.test(codePointBefore(query, query.length)) ? `(?!${WHOLE_WORD_CLASS})` : ''}`
      : escaped;
    const regex = new RegExp(source, `${baseFlags}u`);

    return makeInternal(query, normalized, {
      regexFlags: regex.flags,
      regexSource: regex.source,
    });
  }

  const raw = new RegExp(query, baseFlags);

  if (!normalized.wholeWord) {
    return makeInternal(query, normalized, {
      captureFlags: raw.flags,
      captureSource: raw.source,
      regexFlags: raw.flags,
      regexSource: raw.source,
    });
  }

  try {
    const unicodeBounded = new RegExp(
      `(?:(?<!${WHOLE_WORD_CLASS})|(?!${WHOLE_WORD_CLASS}))(?:${query})(?:(?!${WHOLE_WORD_CLASS})|(?<!${WHOLE_WORD_CLASS}))`,
      `${baseFlags}u`
    );

    return makeInternal(query, normalized, {
      captureFlags: unicodeBounded.flags,
      captureSource: unicodeBounded.source,
      regexFlags: unicodeBounded.flags,
      regexSource: unicodeBounded.source,
    });
  } catch {
    let runner = raw;

    try {
      runner = new RegExp(
        `(?:(?<!${LEGACY_WORD_CLASS})|(?!${LEGACY_WORD_CLASS}))(?:${query})(?:(?!${LEGACY_WORD_CLASS})|(?<!${LEGACY_WORD_CLASS}))`,
        baseFlags
      );
    } catch {
      runner = raw;
    }

    return makeInternal(query, normalized, {
      captureFlags: runner.flags,
      captureSource: runner.source,
      fallbackWholeWord: true,
      regexFlags: runner.flags,
      regexSource: runner.source,
    });
  }
};

/** Compile a literal, whole-word, or regular-expression query into a reusable immutable `CompiledSearchQuery`. */
export const compileSearchQuery = (
  query: string,
  options?: SearchOptions
): CompiledSearchQuery => {
  const normalized = normalizeSearchOptions(options);
  const internal = buildCompiledInternal(query, normalized);
  const handle: CompiledSearchQuery = Object.freeze({
    caseSensitive: normalized.caseSensitive,
    query,
    regexp: normalized.regexp,
    wholeWord: normalized.wholeWord,
  });

  COMPILED_INTERNALS.set(handle, internal);

  return handle;
};

export const getCompiledQueryInternal = (
  queryOrCompiled: CompiledSearchQuery | string,
  options?: SearchOptions
): CompiledQueryInternal => {
  if (typeof queryOrCompiled === 'string') {
    return buildCompiledInternal(
      queryOrCompiled,
      normalizeSearchOptions(options)
    );
  }

  return (
    COMPILED_INTERNALS.get(queryOrCompiled) ??
    buildCompiledInternal(
      queryOrCompiled.query,
      normalizeSearchOptions(queryOrCompiled)
    )
  );
};

/** Execute a compiled query against a single contiguous text run without sharing mutable `RegExp.lastIndex`. */
export const execQueryInRun = (
  internal: CompiledQueryInternal,
  text: string,
  maxMatchesPerRun = DEFAULT_MAX_MATCHES_PER_RUN
): readonly RunTextMatch[] => {
  if (internal.isEmpty || text.length === 0 || maxMatchesPerRun <= 0) return [];

  const activeSink = getActiveTelemetrySink();

  activeSink?.countWorkByIndex(
    TELEMETRY_WORK_COUNTER_INDEX.searchBlocksScanned,
    1
  );

  const hits: RunTextMatch[] = [];

  if (internal.literalNeedle !== null) {
    const needle = internal.literalNeedle;
    let index = text.indexOf(needle, 0);

    while (index !== -1 && hits.length < maxMatchesPerRun) {
      const end = index + needle.length;

      hits.push({ end, start: index, text: needle });
      index = text.indexOf(needle, end);
    }
  } else if (internal.regexSource !== null && internal.regexFlags !== null) {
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
            ? Object.freeze(Object.assign(Object.create(null), match.groups))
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
        const cp = runner.unicode ? text.codePointAt(start) : undefined;

        runner.lastIndex = start + (cp !== undefined && cp > 0xff_ff ? 2 : 1);
      }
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

export const compileStickyCaptureRegExp = (
  internal: CompiledQueryInternal | null,
  expandCaptures?: boolean
): RegExp | null => {
  if (
    !expandCaptures ||
    !internal?.options.regexp ||
    internal.captureSource === null ||
    internal.captureFlags === null
  ) {
    return null;
  }
  const withoutGlobal = internal.captureFlags.replace('g', '');

  return new RegExp(
    internal.captureSource,
    withoutGlobal.includes('y') ? withoutGlobal : `${withoutGlobal}y`
  );
};

const isCasedChar = (ch: string) => ch.toUpperCase() !== ch.toLowerCase();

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
  let casedCount = 0;
  let upperCount = 0;
  let lowerCount = 0;
  let firstCasedUpper = false;

  for (const ch of matchedText) {
    if (!isCasedChar(ch)) continue;
    if (casedCount === 0) firstCasedUpper = ch !== ch.toLowerCase();
    casedCount += 1;
    if (ch === ch.toUpperCase()) upperCount += 1;
    if (ch === ch.toLowerCase()) lowerCount += 1;
  }

  if (casedCount === 0) return replacement;
  if (casedCount >= 2 && upperCount === casedCount) {
    return replacement.toUpperCase();
  }
  if (lowerCount === casedCount) return replacement.toLowerCase();

  const words = matchedText.split(/\s+/u).filter(Boolean);

  if (words.length > 1) {
    let casedWords = 0;
    let allTitle = true;

    for (const word of words) {
      const firstCased = Array.from(word).find(isCasedChar);

      if (!firstCased) continue;
      casedWords += 1;
      if (firstCased === firstCased.toLowerCase()) {
        allTitle = false;
        break;
      }
    }
    if (casedWords > 1 && allTitle) {
      return replacement.replace(/\S+/gu, (w) =>
        transformFirstCased(w, 'upper')
      );
    }
  }

  return transformFirstCased(replacement, firstCasedUpper ? 'upper' : 'lower');
};

const expandCaptureTemplate = (
  template: string,
  matchedText: string,
  groups: ReadonlyArray<string | undefined> | undefined,
  namedGroups: Readonly<Record<string, string | undefined>> | undefined
): Readonly<{ hasDynamicCapture: boolean; text: string }> => {
  const groupCount = groups?.length ?? 0;
  let hasDynamicCapture = false;
  const pattern =
    namedGroups !== undefined
      ? /\$(?:\$|&|(\d)(\d)?|<([^>]*)>)/g
      : /\$(?:\$|&|(\d)(\d)?)/g;

  const text = template.replace(
    pattern,
    (full, d1Str?: string, d2Str?: string, name?: string) => {
      if (full === '$$') return '$';
      if (full === '$&') {
        hasDynamicCapture = true;

        return matchedText;
      }
      if (d1Str !== undefined) {
        const d1 = Number(d1Str);
        const d2 = d2Str !== undefined ? d1 * 10 + Number(d2Str) : -1;

        if (d2 >= 1 && d2 <= groupCount) {
          hasDynamicCapture = true;

          return groups?.[d2 - 1] ?? '';
        }
        if (d1 >= 1 && d1 <= groupCount) {
          hasDynamicCapture = true;

          return `${groups?.[d1 - 1] ?? ''}${d2Str ?? ''}`;
        }

        return full;
      }
      if (name !== undefined && namedGroups !== undefined) {
        hasDynamicCapture = true;

        return Object.hasOwn(namedGroups, name)
          ? (namedGroups[name] ?? '')
          : '';
      }

      return full;
    }
  );

  return { hasDynamicCapture, text };
};

/** Expand regex captures (`$&`, `$1`-`$99`, `$01`-`$09`, `$<name>`, `$$`) and/or `preserveCase` on a match replacement. */
export const expandSearchReplacement = (
  match: Pick<SearchMatch, 'groups' | 'namedGroups' | 'text'>,
  replacement: string,
  options?: SearchReplaceOptions & Readonly<{ regexp?: boolean }>
): string => {
  const preserveCase = Boolean(options?.preserveCase);

  if (options?.expandCaptures && options.regexp) {
    const expanded = expandCaptureTemplate(
      replacement,
      match.text,
      match.groups,
      match.namedGroups
    );

    return preserveCase && !expanded.hasDynamicCapture
      ? applyPreserveCase(match.text, expanded.text)
      : expanded.text;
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

const resolveRangeRunMatch = (
  schemaApi: EditorStateSchemaApi,
  children: readonly Descendant[],
  range: Range,
  cache?: Map<string, readonly CachedRunSegment[]>
) => {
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
      cachedSegments = buildCachedRunSegments([
        [[nextNode, start.path.slice(0, depth + 1)]],
      ]);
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

export const isValidRangeInChildren = (
  children: readonly Descendant[],
  range: Range
): boolean => {
  for (const point of [range.anchor, range.focus]) {
    if (point.path.length === 0 || point.offset < 0) return false;
    let current: readonly Descendant[] = children;

    for (let i = 0; i < point.path.length; i += 1) {
      const node = current[point.path[i]];

      if (!node) return false;
      if (i === point.path.length - 1) {
        if (!TextApi.isText(node) || point.offset > node.text.length) {
          return false;
        }
      } else {
        if (!ElementApi.isElement(node)) return false;
        current = node.children;
      }
    }
  }

  return true;
};

const isRangeContentAndNonVoid = (
  children: readonly Descendant[],
  range: Range,
  isContent: (node: Descendant) => boolean,
  isVoid: (element: Descendant) => boolean
): boolean => {
  const [start, end] = RangeApi.edges(range);
  let sawLeaf = false;

  const walk = (nodes: readonly Descendant[], parentPath: Path): boolean => {
    for (let i = 0; i < nodes.length; i += 1) {
      const path = [...parentPath, i];
      const node = nodes[i];

      if (
        PathApi.isBefore(path, start.path) &&
        !PathApi.isAncestor(path, start.path)
      ) {
        continue;
      }
      if (PathApi.isAfter(path, end.path)) return true;

      if (TextApi.isText(node)) {
        const atStart = PathApi.equals(path, start.path);
        const atEnd = PathApi.equals(path, end.path);
        const touchesText =
          !(atStart && start.offset === node.text.length && !atEnd) &&
          !(atEnd && end.offset === 0 && !atStart);

        if (touchesText) {
          sawLeaf = true;
          if (!isContent(node)) return false;
        }
        continue;
      }

      if (
        ElementApi.isElement(node) &&
        (isVoid(node) || !walk(node.children, path))
      ) {
        return false;
      }
    }

    return true;
  };

  return walk(children, []) && sawLeaf;
};

export const checkReplaceableTextRange = (
  editor: Editor,
  root: RootKey,
  children: readonly Descendant[],
  range: Range,
  isContent: (node: Descendant) => boolean,
  isVoid: (node: Descendant) => boolean
): 'invalid' | 'non-content' | 'non-writable' | 'ok' => {
  if (!isValidRangeInChildren(children, range)) return 'invalid';

  return withEditorUpdateRootScope(editor, root, () => {
    if (hasNonWritableAt(editor, range)) return 'non-writable';

    return isRangeContentAndNonVoid(children, range, isContent, isVoid)
      ? 'ok'
      : 'non-content';
  });
};

export const planTextMatchReplacement = (
  editor: Editor,
  schemaApi: EditorStateSchemaApi,
  root: RootKey,
  rootChildren: readonly Descendant[],
  range: Range,
  template: string,
  options: Readonly<{
    expandCaptures?: boolean;
    preserveCase?: boolean;
    regexp?: boolean;
    wholeWord?: boolean;
  }>,
  stickyRegexp: RegExp | null,
  runCache?: Map<string, readonly CachedRunSegment[]>
): Readonly<{ matchedText: string; replacement: string }> | null => {
  const runMatch = withEditorUpdateRootScope(editor, root, () =>
    resolveRangeRunMatch(schemaApi, rootChildren, range, runCache)
  );

  if (!runMatch) return null;

  let resolvedText = template;
  let hasDynamicCapture = false;

  if (options.expandCaptures && options.regexp && stickyRegexp) {
    stickyRegexp.lastIndex = runMatch.runStart;
    const exec = stickyRegexp.exec(runMatch.runText);
    const expectedLength = runMatch.runEnd - runMatch.runStart;

    if (
      !exec ||
      exec.index !== runMatch.runStart ||
      exec[0].length !== expectedLength ||
      (options.wholeWord &&
        !isWholeWordMatch(runMatch.runText, runMatch.runStart, runMatch.runEnd))
    ) {
      return null;
    }
    ({ hasDynamicCapture, text: resolvedText } = expandCaptureTemplate(
      template,
      exec[0] ?? '',
      exec.slice(1),
      exec.groups
    ));
  }

  if (options.preserveCase && !hasDynamicCapture) {
    resolvedText = applyPreserveCase(runMatch.matchedText, resolvedText);
  }

  return { matchedText: runMatch.matchedText, replacement: resolvedText };
};
