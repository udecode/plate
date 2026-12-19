import {
  type Descendant,
  type Editor,
  getNodeAt,
  getProjectedNodeOrigin,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type Path,
  type Point,
} from '../core';

/** Text match result pairing anchor and focus points with the matched string. */
export interface SearchMatch {
  readonly anchor: Point;
  readonly focus: Point;
  readonly groups?: ReadonlyArray<string | undefined>;
  readonly namedGroups?: Readonly<Record<string, string | undefined>>;
  readonly text: string;
}

/** Options controlling case sensitivity, whole-word, regex, and match limits. */
export interface SearchOptions {
  readonly caseSensitive?: boolean;
  readonly expandCaptures?: boolean;
  readonly maxMatches?: number;
  readonly preserveCase?: boolean;
  readonly regexp?: boolean;
  readonly wholeWord?: boolean;
}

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
 * Applies locale-insensitive capitalization matching from `matchedText` onto
 * `replacement` (`ALL CAPS`, `lowercase`, `Title Case`, `Capitalized`, or
 * lower-leading mixed case).
 */
export function applyPreserveCase(
  matchedText: string,
  replacement: string
): string {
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
  if (lowerCount === casedCount) {
    return replacement.toLowerCase();
  }
  const words = matchedText.split(/\s+/).filter(Boolean);
  if (
    words.length >= 2 &&
    words.every((w) => {
      let seen = false;
      for (const ch of w) {
        if (!isCasedChar(ch)) continue;
        if (!seen) {
          seen = true;
          if (ch !== ch.toUpperCase()) return false;
        } else if (ch !== ch.toLowerCase()) {
          return false;
        }
      }
      return seen;
    })
  ) {
    return replacement.replace(/\S+/g, (word) =>
      transformFirstCased(word.toLowerCase(), 'upper')
    );
  }
  if (firstCasedUpper && upperCount === 1) {
    return transformFirstCased(replacement.toLowerCase(), 'upper');
  }
  if (firstCasedUpper) {
    return transformFirstCased(replacement, 'upper');
  }
  return transformFirstCased(replacement, 'lower');
}

function expandCaptureTemplate(
  template: string,
  matchedText: string,
  groups?: ReadonlyArray<string | undefined>,
  namedGroups?: Readonly<Record<string, string | undefined>>
): { readonly hasDynamicCapture: boolean; readonly text: string } {
  let hasDynamicCapture = false;
  let out = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch !== '$' || i + 1 >= template.length) {
      out += ch;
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
      hasDynamicCapture = true;
      out += matchedText;
      i += 2;
      continue;
    }
    if (next === '<') {
      const close = template.indexOf('>', i + 2);
      if (close !== -1) {
        const name = template.slice(i + 2, close);
        if (
          name.length > 0 &&
          namedGroups &&
          Object.hasOwn(namedGroups, name)
        ) {
          hasDynamicCapture = true;
          out += namedGroups[name] ?? '';
          i = close + 1;
          continue;
        }
      }
    }
    if (next >= '0' && next <= '9') {
      const digits = next;
      if (
        i + 2 < template.length &&
        template[i + 2] >= '0' &&
        template[i + 2] <= '9'
      ) {
        const twoDigit = Number.parseInt(template.slice(i + 1, i + 3), 10);
        if (groups && twoDigit >= 1 && twoDigit <= groups.length) {
          hasDynamicCapture = true;
          out += groups[twoDigit - 1] ?? '';
          i += 3;
          continue;
        }
      }
      const oneDigit = Number.parseInt(digits, 10);
      if (groups && oneDigit >= 1 && oneDigit <= groups.length) {
        hasDynamicCapture = true;
        out += groups[oneDigit - 1] ?? '';
        i += 2;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return { hasDynamicCapture, text: out };
}

/** Expands regex capture references and/or preserves match casing on a replacement string. */
export function expandSearchReplacement(
  match: Pick<SearchMatch, 'groups' | 'namedGroups' | 'text'>,
  replacement: string,
  options?: Readonly<{
    expandCaptures?: boolean;
    preserveCase?: boolean;
    regexp?: boolean;
  }>
): string {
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
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const MAX_REGEX_PATTERN_LENGTH = 256;
const MAX_REGEX_GROUP_DEPTH = 10;
const MAX_REGEX_QUANTIFIER_BOUND = 100;

interface RegexQuantifierInfo {
  readonly endIndex: number;
  readonly repeating: boolean;
  readonly unbounded: boolean;
}

function parseRegexQuantifierAt(
  pattern: string,
  index: number
): RegexQuantifierInfo | null {
  const ch = pattern[index];
  if (ch === '+' || ch === '*') {
    const endIndex = pattern[index + 1] === '?' ? index + 2 : index + 1;
    return { endIndex, repeating: true, unbounded: true };
  }
  if (ch === '?') {
    const endIndex = pattern[index + 1] === '?' ? index + 2 : index + 1;
    return { endIndex, repeating: false, unbounded: false };
  }
  if (ch === '{') {
    const close = pattern.indexOf('}', index + 1);
    if (close === -1) return null;
    const body = pattern.slice(index + 1, close);
    const m = /^(\d+)(?:,(\d*))?$/.exec(body);
    if (!m) return null;
    const min = Number.parseInt(m[1], 10);
    const hasComma = m[2] !== undefined;
    const unbounded = hasComma && m[2].length === 0;
    const max = unbounded
      ? Number.POSITIVE_INFINITY
      : hasComma
        ? Number.parseInt(m[2], 10)
        : min;
    if (
      min > MAX_REGEX_QUANTIFIER_BOUND ||
      (!unbounded && max > MAX_REGEX_QUANTIFIER_BOUND)
    ) {
      throw new RangeError(
        `Unsafe search regex pattern: quantifier bound exceeds ${MAX_REGEX_QUANTIFIER_BOUND}.`
      );
    }
    const endIndex = pattern[close + 1] === '?' ? close + 2 : close + 1;
    return {
      endIndex,
      repeating: unbounded || max >= 2,
      unbounded,
    };
  }
  return null;
}

/**
 * Static ReDoS guard rejecting overly long patterns, backreferences, nested quantifiers
 * (`(a+)+`, `(.*)*`), quantified alternations (`(a|aa)+`), quantified lookarounds, and
 * adjacent unbounded wildcard quantifiers (`.*.*`).
 */
function assertSafeSearchRegex(pattern: string): void {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new RangeError(
      `Unsafe search regex pattern: length (${pattern.length}) exceeds ${MAX_REGEX_PATTERN_LENGTH}.`
    );
  }

  interface GroupFrame {
    hasAlternation: boolean;
    hasLookaround: boolean;
    hasRepeatingQuantifier: boolean;
    isLookaround: boolean;
  }

  const stack: GroupFrame[] = [
    {
      hasAlternation: false,
      hasLookaround: false,
      hasRepeatingQuantifier: false,
      isLookaround: false,
    },
  ];
  let inCharClass = false;
  let prevWasUnboundedWildcard = false;
  const n = pattern.length;
  let i = 0;

  while (i < n) {
    const ch = pattern[i];

    if (ch === '\\') {
      if (i + 1 >= n) break;
      const next = pattern[i + 1];
      if (!inCharClass && next >= '1' && next <= '9') {
        throw new Error(
          'Unsafe search regex pattern: backreferences are not permitted.'
        );
      }
      if (!inCharClass && next === 'k' && pattern[i + 2] === '<') {
        throw new Error(
          'Unsafe search regex pattern: named backreferences are not permitted.'
        );
      }
      i += 2;
      if (!inCharClass) {
        const q = parseRegexQuantifierAt(pattern, i);
        if (q) {
          const topFrame = stack.at(-1);
          if (q.repeating && topFrame) {
            topFrame.hasRepeatingQuantifier = true;
          }
          const isWildcardEscape =
            next === 's' ||
            next === 'S' ||
            next === 'w' ||
            next === 'W' ||
            next === 'd' ||
            next === 'D';
          if (isWildcardEscape && q.unbounded) {
            if (prevWasUnboundedWildcard) {
              throw new Error(
                'Unsafe search regex pattern: adjacent unbounded wildcard quantifiers.'
              );
            }
            prevWasUnboundedWildcard = true;
          } else {
            prevWasUnboundedWildcard = false;
          }
          i = q.endIndex;
        } else {
          prevWasUnboundedWildcard = false;
        }
      }
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
        i += 1;
        const q = parseRegexQuantifierAt(pattern, i);
        if (q) {
          const topFrame = stack.at(-1);
          if (q.repeating && topFrame) {
            topFrame.hasRepeatingQuantifier = true;
          }
          prevWasUnboundedWildcard = false;
          i = q.endIndex;
        } else {
          prevWasUnboundedWildcard = false;
        }
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      prevWasUnboundedWildcard = false;
      i += 1;
      continue;
    }

    if (ch === '(') {
      if (stack.length > MAX_REGEX_GROUP_DEPTH) {
        throw new RangeError(
          `Unsafe search regex pattern: group nesting exceeds ${MAX_REGEX_GROUP_DEPTH}.`
        );
      }
      const isLookaround =
        pattern.startsWith('(?=', i) ||
        pattern.startsWith('(?!', i) ||
        pattern.startsWith('(?<=', i) ||
        pattern.startsWith('(?<!', i);
      stack.push({
        hasAlternation: false,
        hasLookaround: isLookaround,
        hasRepeatingQuantifier: false,
        isLookaround,
      });
      prevWasUnboundedWildcard = false;
      if (pattern.startsWith('(?<=', i) || pattern.startsWith('(?<!', i)) {
        i += 4;
      } else if (
        pattern.startsWith('(?:', i) ||
        pattern.startsWith('(?=', i) ||
        pattern.startsWith('(?!', i)
      ) {
        i += 3;
      } else {
        i += 1;
      }
      continue;
    }

    if (ch === ')') {
      if (stack.length <= 1) {
        i += 1;
        continue;
      }
      const closed = stack.pop();
      const parent = stack.at(-1);
      if (!closed || !parent) {
        i += 1;
        continue;
      }
      i += 1;
      const q = parseRegexQuantifierAt(pattern, i);
      if (q) {
        if (q.repeating) {
          if (closed.hasRepeatingQuantifier) {
            throw new Error(
              'Unsafe search regex pattern: nested quantifiers are not permitted.'
            );
          }
          if (closed.hasAlternation) {
            throw new Error(
              'Unsafe search regex pattern: quantified alternation is not permitted.'
            );
          }
          if (closed.hasLookaround || closed.isLookaround) {
            throw new Error(
              'Unsafe search regex pattern: quantified lookaround is not permitted.'
            );
          }
          parent.hasRepeatingQuantifier = true;
        }
        i = q.endIndex;
      }
      if (closed.hasRepeatingQuantifier) parent.hasRepeatingQuantifier = true;
      if (closed.hasLookaround) parent.hasLookaround = true;
      prevWasUnboundedWildcard = false;
      continue;
    }

    if (ch === '|') {
      const topFrame = stack.at(-1);
      if (topFrame) topFrame.hasAlternation = true;
      prevWasUnboundedWildcard = false;
      i += 1;
      continue;
    }

    if (ch === '.') {
      i += 1;
      const q = parseRegexQuantifierAt(pattern, i);
      if (q) {
        const topFrame = stack.at(-1);
        if (q.repeating && topFrame) {
          topFrame.hasRepeatingQuantifier = true;
        }
        if (q.unbounded) {
          if (prevWasUnboundedWildcard) {
            throw new Error(
              'Unsafe search regex pattern: adjacent unbounded wildcard quantifiers.'
            );
          }
          prevWasUnboundedWildcard = true;
        } else {
          prevWasUnboundedWildcard = false;
        }
        i = q.endIndex;
      } else {
        prevWasUnboundedWildcard = false;
      }
      continue;
    }

    i += 1;
    const q = parseRegexQuantifierAt(pattern, i);
    if (q) {
      const topFrame = stack.at(-1);
      if (q.repeating && topFrame) {
        topFrame.hasRepeatingQuantifier = true;
      }
      i = q.endIndex;
    }
    prevWasUnboundedWildcard = false;
  }
}

function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  return (
    (before === '' || !WORD_CHAR_RE.test(before)) &&
    (after === '' || !WORD_CHAR_RE.test(after))
  );
}

// Maps case-folded character indices back to original UTF-16 code unit indices
// so characters whose toLowerCase() expands length (e.g. U+0130 'İ' -> 'i\u0307') never skew offsets.
function buildCaseFoldedWithMap(raw: string): {
  readonly folded: string;
  readonly origEnd: number[];
  readonly origStart: number[];
} {
  let folded = '';
  const origStart: number[] = [];
  const origEnd: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const lower = ch.toLowerCase();
    for (const _ of lower) {
      origStart.push(i);
      origEnd.push(i + 1);
    }
    folded += lower;
  }
  return { folded, origEnd, origStart };
}

/** Finds all text matches for a query across a document node tree. */
export function findTextMatches(
  nodes: readonly Descendant[],
  query: string,
  options: SearchOptions = {}
): SearchMatch[] {
  if (!query) return [];
  const maxMatches = options.maxMatches ?? 500;
  const wholeWord = options.wholeWord === true;
  let compiledRegex: RegExp | null = null;
  if (options.regexp) {
    assertSafeSearchRegex(query);
    compiledRegex = new RegExp(query, options.caseSensitive ? 'gu' : 'giu');
  }
  const needle = options.caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];

  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      if (matches.length >= maxMatches) return;
      const node = list[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        if (compiledRegex) {
          compiledRegex.lastIndex = 0;
          while (matches.length < maxMatches) {
            const m = compiledRegex.exec(node.text);
            if (!m) break;
            const startOff = m.index;
            const endOff = startOff + m[0].length;
            if (
              endOff > startOff &&
              (!wholeWord || isWordBoundary(node.text, startOff, endOff))
            ) {
              matches.push({
                anchor: { offset: startOff, path },
                focus: { offset: endOff, path },
                ...(m.length > 1 ? { groups: m.slice(1) } : {}),
                ...(m.groups ? { namedGroups: m.groups } : {}),
                text: m[0],
              });
            }
            if (m[0].length === 0) {
              compiledRegex.lastIndex += 1;
              if (compiledRegex.lastIndex > node.text.length) break;
            }
          }
        } else if (options.caseSensitive) {
          let from = 0;
          while (matches.length < maxMatches) {
            const idx = node.text.indexOf(needle, from);
            if (idx === -1) break;
            const endOff = idx + needle.length;
            if (!wholeWord || isWordBoundary(node.text, idx, endOff)) {
              matches.push({
                anchor: { offset: idx, path },
                focus: { offset: endOff, path },
                text: node.text.slice(idx, endOff),
              });
            }
            from = idx + Math.max(1, needle.length);
          }
        } else {
          const { folded, origEnd, origStart } = buildCaseFoldedWithMap(
            node.text
          );
          let from = 0;
          while (matches.length < maxMatches) {
            const idx = folded.indexOf(needle, from);
            if (idx === -1) break;
            const startOff = origStart[idx] ?? idx;
            const endOff =
              origEnd[idx + needle.length - 1] ?? startOff + query.length;
            if (!wholeWord || isWordBoundary(node.text, startOff, endOff)) {
              matches.push({
                anchor: { offset: startOff, path },
                focus: { offset: endOff, path },
                text: node.text.slice(startOff, endOff),
              });
            }
            from = idx + Math.max(1, needle.length);
          }
        }
      } else if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };

  walk(nodes, []);
  return matches;
}

interface SessionWithLiveRef {
  readonly getNodeKey?: (node: Descendant) => unknown;
  readonly value: () => { readonly children: readonly Descendant[] };
  readonly valueRef?: { readonly children: readonly Descendant[] };
}

function resolveAuthoritativePath(
  editor: Editor,
  session: SessionWithLiveRef,
  visibleChildren: readonly Descendant[],
  rawChildren: readonly Descendant[],
  visiblePath: Path
): Path | null {
  if (visiblePath.length === 0) return null;
  const topVisible = visibleChildren[visiblePath[0]];
  if (!topVisible) return null;

  const origin = (getProjectedNodeOrigin(topVisible) ??
    topVisible) as Descendant;
  const directIdx = rawChildren.indexOf(origin);
  if (directIdx !== -1) {
    return [directIdx, ...visiblePath.slice(1)];
  }

  const visibleKey = editor.read.key(topVisible);
  if (visibleKey !== null && typeof session.getNodeKey === 'function') {
    for (let i = 0; i < rawChildren.length; i += 1) {
      if (session.getNodeKey(rawChildren[i]) === visibleKey) {
        return [i, ...visiblePath.slice(1)];
      }
    }
  }

  return visiblePath[0] < rawChildren.length ? visiblePath : null;
}

/** Replaces every matching text occurrence in an editor and returns the replacement count. */
export function replaceAllMatches(
  editor: Editor,
  query: string,
  replacement: string,
  options: SearchOptions = {},
  activeTx?: import('../core').Transaction
): number {
  const visibleChildren = editor.read.value().children;
  const matches = findTextMatches(visibleChildren, query, options);
  if (matches.length === 0) return 0;

  const session = editor.getSession() as unknown as SessionWithLiveRef;
  const rawChildren = session.valueRef?.children ?? session.value().children;
  const lockPort = editor.getPort(LockPolicyPort);
  const resolved: Array<{
    readonly length: number;
    readonly offset: number;
    readonly path: Path;
    readonly text: string;
  }> = [];

  for (const m of matches) {
    const targetPath = resolveAuthoritativePath(
      editor,
      session,
      visibleChildren,
      rawChildren,
      m.anchor.path
    );
    if (!targetPath) continue;
    if (lockPort?.isPathLocked(targetPath, undefined)) continue;
    const rawLeaf = getNodeAt(rawChildren, targetPath);
    if (!rawLeaf || !isTextNode(rawLeaf)) continue;
    const len = m.focus.offset - m.anchor.offset;
    if (rawLeaf.text.slice(m.anchor.offset, m.anchor.offset + len) !== m.text) {
      continue;
    }
    const nextText = expandSearchReplacement(m, replacement, options);
    if (nextText === m.text) continue;
    resolved.push({
      length: len,
      offset: m.anchor.offset,
      path: targetPath,
      text: nextText,
    });
  }

  if (resolved.length === 0) return 0;
  const applyReplacements = (tx: import('../core').Transaction) => {
    for (let i = resolved.length - 1; i >= 0; i -= 1) {
      const item = resolved[i];
      tx.deleteText(item.path, item.offset, item.length);
      if (item.text.length > 0) {
        tx.insertText(item.path, item.offset, item.text);
      }
    }
  };
  if (activeTx) {
    applyReplacements(activeTx);
    return resolved.length;
  }
  const commit = editor.tx(applyReplacements, {
    merge: false,
    origin: 'search:replace-all',
  });
  return commit ? resolved.length : 0;
}

/** Immutable search query bundled with its matching options. */
export interface CompiledSearchQuery {
  readonly options: SearchOptions;
  readonly query: string;
}

/** Compiles a query string and options into a reusable `CompiledSearchQuery`. */
export function compileSearchQuery(
  query: string,
  options: SearchOptions = {}
): CompiledSearchQuery {
  return Object.freeze({ options: { ...options }, query });
}

/** Matches a plain or compiled search query against a document node list. */
export function matchNodes(
  nodes: readonly Descendant[],
  query: CompiledSearchQuery | string,
  options?: SearchOptions
): readonly SearchMatch[] {
  const q = typeof query === 'string' ? query : query.query;
  const opts = typeof query === 'string' ? options : query.options;
  return findTextMatches(nodes, q, opts);
}

/** Creates a stateful cursor for stepping forward and backward through search matches. */
export function createSearchCursor(
  nodes: readonly Descendant[],
  query: CompiledSearchQuery | string,
  options?: SearchOptions
) {
  const matches = matchNodes(nodes, query, options);
  let index = -1;
  return {
    current: (): SearchMatch | null =>
      index >= 0 && index < matches.length ? matches[index] : null,
    matches: () => matches,
    next: (): SearchMatch | null => {
      if (matches.length === 0) return null;
      index = (index + 1) % matches.length;
      return matches[index];
    },
    previous: (): SearchMatch | null => {
      if (matches.length === 0) return null;
      index = index <= 0 ? matches.length - 1 : index - 1;
      return matches[index];
    },
  };
}

/** Moves the editor selection to reveal a specific search match. */
export function revealSearchMatch(editor: Editor, match: SearchMatch): void {
  editor.tx(
    (tx) => {
      tx.setSelection({ anchor: match.anchor, focus: match.focus });
    },
    { merge: false, origin: 'search:reveal', save: false }
  );
}

/** Creates a reactive search controller tracking query, matches, and active index. */
export function createSearchController(editor: Editor) {
  let query = '';
  let options: SearchOptions = {};
  let matches: readonly SearchMatch[] = [];
  let activeIndex = -1;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  const recompute = () => {
    matches = query
      ? findTextMatches(editor.read.value().children, query, options)
      : [];
    if (matches.length === 0) activeIndex = -1;
    else if (activeIndex < 0 || activeIndex >= matches.length) activeIndex = 0;
    notify();
  };
  return {
    clear: () => {
      query = '';
      matches = [];
      activeIndex = -1;
      notify();
    },
    getSnapshot: () => ({ activeIndex, matches, options, query }),
    next: () => {
      if (matches.length === 0) return null;
      activeIndex = (activeIndex + 1) % matches.length;
      const m = matches[activeIndex];
      revealSearchMatch(editor, m);
      notify();
      return m;
    },
    previous: () => {
      if (matches.length === 0) return null;
      activeIndex = activeIndex <= 0 ? matches.length - 1 : activeIndex - 1;
      const m = matches[activeIndex];
      revealSearchMatch(editor, m);
      notify();
      return m;
    },
    setQuery: (nextQuery: string, nextOptions?: SearchOptions) => {
      query = nextQuery;
      if (nextOptions) options = nextOptions;
      recompute();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Creates a decoration source highlighting search matches from a search controller. */
export function createSearchDecorationSource(
  controller: ReturnType<typeof createSearchController>,
  id = 'search-matches'
) {
  const getDecorations = () => {
    const { activeIndex, matches } = controller.getSnapshot();
    return matches.map((m, i) => ({
      active: i === activeIndex,
      anchor: m.anchor,
      focus: m.focus,
    }));
  };
  return Object.freeze({
    getDecorations,
    id,
    observe: ({ refresh }: { readonly refresh: (arg?: unknown) => void }) =>
      controller.subscribe(() => refresh({ nodeKeys: 'all' })),
    read: getDecorations,
  });
}
