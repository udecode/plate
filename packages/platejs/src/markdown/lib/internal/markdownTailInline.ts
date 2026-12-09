import {
  BLANK_RE,
  MAX_HELD_MARKERS,
  type MarkdownTailHealOptions,
  THEMATIC_BREAK_LINE_RE,
} from './markdownTailBlocks';

const UNICODE_WS = /[\s\u00A0]/u;
const UNICODE_PUNCT = /[\p{P}\p{S}]/u;
const CJK_CHAR =
  /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u;

const isWhitespace = (ch: string | undefined) => !ch || UNICODE_WS.test(ch);
const isPunctuation = (ch: string | undefined) =>
  !!ch && UNICODE_PUNCT.test(ch);
const isCjkOrCjkPunct = (ch: string | undefined) => !!ch && CJK_CHAR.test(ch);

const STREAMING_URL_SCHEMES = ['https://', 'http://'] as const;

const isStreamingUrlPrefix = (dest: string): boolean => {
  if (!dest || /[\s<>]/.test(dest)) return false;

  let parenDepth = 0;

  for (const ch of dest) {
    if (ch === '(') {
      parenDepth += 1;
      if (parenDepth > 4) return false;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) return false;
    }
  }

  if (
    dest.startsWith('/') ||
    dest.startsWith('./') ||
    dest.startsWith('../') ||
    dest.startsWith('#') ||
    dest.startsWith('www.') ||
    dest.toLowerCase().startsWith('mailto:')
  ) {
    return true;
  }

  const lower = dest.toLowerCase();

  return STREAMING_URL_SCHEMES.some(
    (scheme) => lower.startsWith(scheme) || scheme.startsWith(lower)
  );
};

type DelimiterEntry = {
  canClose: boolean;
  canOpen: boolean;
  char: '*' | '_' | '~';
  count: number;
  index: number;
  initialCount: number;
};

const classifyFlanking = (
  char: '*' | '_' | '~',
  before: string | undefined,
  after: string | undefined,
  cjkFriendly: boolean
): Readonly<{ canClose: boolean; canOpen: boolean }> => {
  const beforeWs = isWhitespace(before);
  const afterWs = isWhitespace(after);
  const beforePunct = isPunctuation(before);
  const afterPunct = isPunctuation(after);

  let leftFlanking = !afterWs && (!afterPunct || beforeWs || beforePunct);
  let rightFlanking = !beforeWs && (!beforePunct || afterWs || afterPunct);

  if (cjkFriendly && char !== '_') {
    if (!afterWs && isCjkOrCjkPunct(before)) leftFlanking = true;
    if (!beforeWs && isCjkOrCjkPunct(after)) rightFlanking = true;
  }

  if (char === '_') {
    return {
      canClose: rightFlanking && (!leftFlanking || afterPunct),
      canOpen: leftFlanking && (!rightFlanking || beforePunct),
    };
  }

  return {
    canClose: rightFlanking,
    canOpen: leftFlanking,
  };
};

export const healInlineRegion = (
  region: string,
  options: MarkdownTailHealOptions
): Readonly<{ healed: string; heldSuffix: string }> => {
  if (!region) return { healed: region, heldSuffix: '' };

  const { grammar, incompleteLinks } = options;
  let working = region;

  // Scan raw input before trimming a trailing backslash because backslashes
  // inside code spans are literal.
  let codeSpan: { start: number; ticks: number } | null = null;
  let mathStart = -1;
  let mathIsCurrency = false;
  let linkOpen: {
    bracket: number;
    destStart: number;
    isImage: boolean;
    labelEnd: number;
    parenDepth: number;
  } | null = null;
  const openBrackets: Array<{ index: number; isImage: boolean }> = [];
  let inUnclosedHtml = false;
  let inUnclosedAutolink = false;
  let lastMatchedCloserEnd = -1;
  const delimiters: DelimiterEntry[] = [];

  let trailingBackslashes = 0;
  for (let i = region.length - 1; i >= 0 && region[i] === '\\'; i--) {
    trailingBackslashes += 1;
  }
  let hasTrailingBackslash = trailingBackslashes % 2 === 1;

  for (let i = 0; i < working.length; i++) {
    const ch = working[i];

    if (codeSpan) {
      if (ch === '`') {
        let end = i;

        while (end < working.length && working[end] === '`') end += 1;
        if (end - i === codeSpan.ticks) {
          codeSpan = null;
        }
        i = end - 1;
      }
      continue;
    }

    if (ch === '\\') {
      i += 1;
      continue;
    }

    if (linkOpen) {
      if (ch === '(') {
        linkOpen.parenDepth += 1;
      } else if (ch === ')') {
        if (linkOpen.parenDepth > 0) {
          linkOpen.parenDepth -= 1;
        } else {
          for (const d of delimiters) {
            if (d.index > linkOpen.bracket) d.count = 0;
          }
          linkOpen = null;
        }
      } else if (ch === '\n') {
        linkOpen = null;
      }
      continue;
    }

    if (ch === '`' && !inUnclosedAutolink) {
      let end = i;

      while (end < working.length && working[end] === '`') end += 1;
      codeSpan = { start: i, ticks: end - i };
      i = end - 1;
      continue;
    }

    if (ch === '<') {
      if (working.startsWith('<!--', i)) {
        const closeIdx = working.indexOf('-->', i + 4);

        if (closeIdx === -1) {
          inUnclosedHtml = true;
          break;
        }
        i = closeIdx + 2;
        continue;
      }
      if (working.startsWith('<?', i)) {
        const closeIdx = working.indexOf('?>', i + 2);

        if (closeIdx === -1) {
          inUnclosedHtml = true;
          break;
        }
        i = closeIdx + 1;
        continue;
      }
      if (working.startsWith('<![CDATA[', i)) {
        const closeIdx = working.indexOf(']]>', i + 9);

        if (closeIdx === -1) {
          inUnclosedHtml = true;
          break;
        }
        i = closeIdx + 2;
        continue;
      }
      if (/^<(?:https?:\/\/|mailto:)/i.test(working.slice(i))) {
        let end = i + 1;

        while (end < working.length) {
          const code = working.charCodeAt(end);

          if (code <= 0x20 || code === 0x7f || code === 0x3c || code === 0x3e) {
            break;
          }
          end += 1;
        }
        if (end < working.length && working[end] === '>') {
          i = end;
          continue;
        }
        if (end === working.length) {
          inUnclosedAutolink = true;
        }
        continue;
      }
      if (/^<\/?[A-Za-z!]/.test(working.slice(i))) {
        let quote: '"' | "'" | null = null;
        let closeIdx = -1;

        for (let j = i + 1; j < working.length; j++) {
          const c = working[j];

          if (quote) {
            if (c === quote) quote = null;
            continue;
          }
          if (c === '"' || c === "'") {
            quote = c;
            continue;
          }
          if (c === '>') {
            closeIdx = j;
            break;
          }
          if (c === '\n' && working[j + 1] === '\n') break;
        }
        if (closeIdx !== -1) {
          i = closeIdx;
          continue;
        }
      }
    }

    if (
      grammar.math &&
      ch === '$' &&
      working[i + 1] !== '$' &&
      working[i - 1] !== '$'
    ) {
      if (mathStart === -1) {
        if (inUnclosedAutolink) continue;
        const next = working[i + 1];
        const prev = working[i - 1];
        const closesEmphasisAroundDollar =
          prev !== undefined &&
          (prev === '*' || prev === '_' || prev === '~') &&
          next === prev;

        if (!closesEmphasisAroundDollar) {
          // Track every unescaped single `$` toggle to match micromark's
          // parity, while marking currency-like openers so they neither skip
          // emphasis healing nor inject a synthetic closing `$`.
          mathStart = i;
          mathIsCurrency =
            !next ||
            isWhitespace(next) ||
            /^\d[\d,]*(?:\.\d+)?(?:[kKmMbBtT%]|(?:\s*(?:[-–]|\/)\s*\d[\d,]*(?:\.\d+)?[kKmMbBtT%]?))?(?=\s|[.,;:!?)/-]|$)/.test(
              working.slice(i + 1)
            );
        }
      } else {
        mathStart = -1;
        mathIsCurrency = false;
      }
      continue;
    }

    if (mathStart !== -1 && !mathIsCurrency) continue;

    if (ch === '!' && working[i + 1] === '[' && !inUnclosedAutolink) {
      openBrackets.push({ index: i, isImage: true });
      i += 1;
      continue;
    }

    if (ch === '[' && !inUnclosedAutolink) {
      openBrackets.push({ index: i, isImage: false });
      continue;
    }

    if (ch === ']') {
      const matched = openBrackets.pop();

      if (matched && working[i + 1] === '(') {
        linkOpen = {
          bracket: matched.index,
          destStart: i + 2,
          isImage: matched.isImage,
          labelEnd: i,
          parenDepth: 0,
        };
        i += 1;
        continue;
      }
      if (matched) continue;
    }

    if (
      (ch === '*' && grammar.attention !== null) ||
      (ch === '_' && grammar.attention !== null) ||
      (ch === '~' && grammar.strikethrough !== null)
    ) {
      let end = i;

      while (end < working.length && working[end] === ch) end += 1;
      const count = end - i;
      const before = i > 0 ? working[i - 1] : undefined;
      const after = end < working.length ? working[end] : undefined;
      const cjk =
        ch === '~'
          ? grammar.strikethrough === 'cjkFriendly'
          : grammar.attention === 'cjkFriendly';

      if (ch === '~' && count !== 2 && count !== 1) {
        i = end - 1;
        continue;
      }

      const flanking = classifyFlanking(ch, before, after, cjk);
      const openingPunctAtEof =
        end === working.length &&
        before !== undefined &&
        /[([{]/.test(before) &&
        !delimiters.some(
          (d) => d.char === ch && d.count === count && d.canOpen
        );
      const { canOpen } = flanking;
      const canClose = openingPunctAtEof ? false : flanking.canClose;
      let remaining = count;

      if (canClose) {
        for (let d = delimiters.length - 1; d >= 0 && remaining > 0; d--) {
          const opener = delimiters[d];

          if (opener.char !== ch || !opener.canOpen || opener.count === 0) {
            continue;
          }
          if (ch === '~' && opener.count !== remaining) continue;
          if (
            ch !== '~' &&
            (opener.canClose || canOpen) &&
            (opener.count + remaining) % 3 === 0 &&
            (opener.count % 3 !== 0 || remaining % 3 !== 0)
          ) {
            continue;
          }
          const used =
            ch === '~'
              ? opener.count
              : remaining >= 2 && opener.count >= 2
                ? 2
                : 1;

          opener.count -= used;
          remaining -= used;
          lastMatchedCloserEnd = end - remaining;
          for (let inner = d + 1; inner < delimiters.length; inner++) {
            delimiters[inner].count = 0;
          }
          if (opener.count > 0 && remaining > 0) d += 1;
        }
      }

      if (remaining > 0 && canOpen && !inUnclosedAutolink) {
        delimiters.push({
          canClose,
          canOpen,
          char: ch,
          count: remaining,
          index: end - remaining,
          initialCount: count,
        });
      }

      i = end - 1;
    }
  }

  if (inUnclosedHtml) return { healed: region, heldSuffix: '' };

  if (codeSpan) {
    hasTrailingBackslash = false;
  } else if (hasTrailingBackslash) {
    working = working.slice(0, -1);
  }

  // Skip space-padded spans: CommonMark strips spaces only once both ends have space.
  let closedInlineSpan = false;
  let heldBackticks = '';

  if (codeSpan && codeSpan.ticks === 1) {
    const body = working.slice(codeSpan.start + 1);
    const charBeforeTick =
      codeSpan.start > 0 ? working[codeSpan.start - 1] : undefined;
    const allowsMultiline =
      charBeforeTick === undefined || !/[A-Za-z0-9]/.test(charBeforeTick);

    if (body.length === 0) {
      heldBackticks = '`';
    } else if (
      !body.includes('`') &&
      !body.startsWith(' ') &&
      (!body.includes('\n') ||
        (allowsMultiline && body.length <= 200 && !/\n {0,3}-/.test(body)))
    ) {
      let codeEnd = working.length;

      while (
        codeEnd > codeSpan.start + 1 &&
        (working[codeEnd - 1] === ' ' || working[codeEnd - 1] === '\n')
      ) {
        codeEnd -= 1;
      }
      if (codeEnd > codeSpan.start + 1) {
        working = `${working.slice(0, codeEnd)}\`${working.slice(codeEnd)}`;
        closedInlineSpan = true;
      }
    }
  }

  // Require math-like start and an ASCII letter or backslash so currency
  // (`$50`) and punctuation (`$.;'`) stay literal.
  if (!codeSpan && mathStart !== -1 && !mathIsCurrency && grammar.math) {
    const body = working.slice(mathStart + 1);

    if (
      body.length > 0 &&
      !body.includes('\n') &&
      /^[A-Za-z0-9(\\[{-]/.test(body) &&
      !/\s$/.test(body) &&
      /[A-Za-z\\]/.test(body)
    ) {
      working = `${working}$`;
      closedInlineSpan = true;
    }
  }

  let suffix = '';
  let linkHealed = false;
  let linkLabelHasMarkers = false;

  if (linkOpen) {
    const dest = working.slice(linkOpen.destStart);
    const label = working.slice(linkOpen.bracket + 1, linkOpen.labelEnd);

    if (isStreamingUrlPrefix(dest) && (linkOpen.isImage || label.length > 0)) {
      const labelHasUnclosedMarker = delimiters.some(
        (d) => d.index > linkOpen.bracket && d.count > 0
      );

      for (const d of delimiters) {
        if (d.index > linkOpen.bracket) d.count = 0;
      }
      if (linkOpen.isImage) {
        // Hold unclosed streaming images until `)` closes so renderers never
        // issue live HTTP fetches for truncated URLs.
        working = working.slice(0, linkOpen.bracket);
      } else if (incompleteLinks === 'text') {
        linkLabelHasMarkers = labelHasUnclosedMarker;
        working = `${working.slice(0, linkOpen.bracket)}${label}`;
      } else {
        working = `${working.slice(0, linkOpen.destStart)}#)`;
      }
      linkHealed = true;
    }
  }

  // Hold trailing bare markers for post-parse trimming so `Use **`, `  Foo *`,
  // `- [ ] *`, and `- a\n**` hide markers without stripping preceding spaces.
  const activeDelims = delimiters.filter((d) => d.count > 0 && d.canOpen);
  const lastNlIdx = working.lastIndexOf('\n');
  const lastLine = lastNlIdx === -1 ? working : working.slice(lastNlIdx + 1);
  const isThematicLine = THEMATIC_BREAK_LINE_RE.test(lastLine);
  let heldCount = (hasTrailingBackslash ? 1 : 0) + heldBackticks.length;
  let heldMarkers = '';

  const openHiddenCount = activeDelims.reduce(
    (sum, d) =>
      sum + (d.char === '~' ? (d.count === 2 ? 2 : 0) : Math.min(d.count, 3)),
    0
  );

  if (!isThematicLine && !closedInlineSpan && !heldBackticks) {
    let cursor = working.length;
    let remainingOpenHidden = openHiddenCount;

    while (cursor > lastMatchedCloserEnd) {
      const tailChar = working[cursor - 1];
      const allowed =
        (tailChar === '*' && grammar.attention !== null) ||
        (tailChar === '_' && grammar.attention !== null) ||
        (tailChar === '~' && grammar.strikethrough !== null);

      if (!allowed) break;

      let runStart = cursor - 1;

      while (
        runStart > lastMatchedCloserEnd &&
        working[runStart - 1] === tailChar
      ) {
        runStart -= 1;
      }
      const runLen = cursor - runStart;
      let bs = 0;
      for (let j = runStart - 1; j >= 0 && working[j] === '\\'; j--) {
        bs += 1;
      }
      if (bs % 2 === 1) break;

      const before = runStart > 0 ? working[runStart - 1] : undefined;
      const midWordUnderscore =
        tailChar === '_' &&
        before !== undefined &&
        !isWhitespace(before) &&
        !isPunctuation(before);

      if (midWordUnderscore) break;

      const top = activeDelims.at(-1);
      const onStack = top && top.index === runStart && top.count === runLen;
      const isPartialDoubleCloser =
        !onStack &&
        runLen === 1 &&
        (tailChar === '_' || tailChar === '*') &&
        before !== undefined &&
        !isWhitespace(before) &&
        activeDelims.some(
          (d) =>
            d.char === tailChar &&
            d.count === 2 &&
            d.initialCount === 2 &&
            runStart > d.index + 2
        );

      if (isPartialDoubleCloser) break;

      const otherOpenHidden = onStack
        ? remainingOpenHidden -
          (top.char === '~'
            ? top.count === 2
              ? 2
              : 0
            : Math.min(top.count, 3))
        : remainingOpenHidden;

      if (runLen + heldCount + otherOpenHidden > MAX_HELD_MARKERS) break;

      heldMarkers = working.slice(runStart, cursor) + heldMarkers;
      heldCount += runLen;
      remainingOpenHidden = otherOpenHidden;
      if (onStack) activeDelims.pop();
      cursor = runStart;
    }
  }

  // Place closers before trailing whitespace and before unheld space-preceded
  // marker runs like `**foo bar **\n` so `"foo bar "` stays a prefix without
  // flashing raw `**` at the opener.
  const heldTailLen = heldBackticks.length + heldMarkers.length;
  const scanForClosers =
    heldTailLen > 0 ? working.slice(0, working.length - heldTailLen) : working;
  let outerWsStart = scanForClosers.length;
  while (outerWsStart > 0 && isWhitespace(scanForClosers[outerWsStart - 1])) {
    outerWsStart -= 1;
  }
  let closeRegion = scanForClosers.slice(0, outerWsStart);
  const outerTrailingWs = scanForClosers.slice(outerWsStart);
  let unheldTail = '';
  let markerEnd = closeRegion.length;

  while (
    markerEnd > 0 &&
    (closeRegion[markerEnd - 1] === '*' ||
      closeRegion[markerEnd - 1] === '_' ||
      closeRegion[markerEnd - 1] === '~')
  ) {
    markerEnd -= 1;
  }
  if (markerEnd < closeRegion.length) {
    let wsBeforeMarker = markerEnd;

    while (
      wsBeforeMarker > 0 &&
      isWhitespace(closeRegion[wsBeforeMarker - 1])
    ) {
      wsBeforeMarker -= 1;
    }
    if (
      wsBeforeMarker < markerEnd &&
      activeDelims.some(
        (d) => d.char === closeRegion[markerEnd] && wsBeforeMarker > d.index
      )
    ) {
      unheldTail = closeRegion.slice(wsBeforeMarker);
      closeRegion = closeRegion.slice(0, wsBeforeMarker);
    }
  }

  // Never inject a closer directly after `[label]:` (even inside blockquotes or
  // lists; doing so synthesizes a fake link definition whose URL is the closer).
  let colonTail = '';
  if (
    /(?:^|\n)(?:[ \t>]|[*+-][ \t]|\d{1,9}[.)][ \t])*\[(?:[^[\]\\]|\\[\s\S])+\]:$/.test(
      closeRegion
    )
  ) {
    colonTail = ':';
    closeRegion = closeRegion.slice(0, -1);
  }

  let wsStart = closeRegion.length;
  while (wsStart > 0 && isWhitespace(closeRegion[wsStart - 1])) {
    wsStart -= 1;
  }
  let core = closeRegion.slice(0, wsStart);
  const trailingSpaces = `${closeRegion.slice(wsStart)}${colonTail}${unheldTail}${outerTrailingWs}`;

  // If `core` ends with an unescaped trailing backslash before whitespace/newline
  // (e.g. `*foo\\\n`), drop that backslash before injecting emphasis closers so
  // `\` does not escape the injected closer (`*foo\*`).
  let coreEndBackslashes = 0;
  for (let i = core.length - 1; i >= 0 && core[i] === '\\'; i--) {
    coreEndBackslashes += 1;
  }
  const coreEndsWithEscape = coreEndBackslashes % 2 === 1;

  // Complete partial 2-char closers blocked by CommonMark rule-of-3 at EOF (e.g. `foo __*_` -> `foo __*__`).
  let trailingCoreBs = 0;
  for (let i = core.length - 2; i >= 0 && core[i] === '\\'; i--) {
    trailingCoreBs += 1;
  }
  const partialClosingMatch =
    !heldMarkers &&
    !trailingSpaces &&
    working.length > lastMatchedCloserEnd &&
    trailingCoreBs % 2 === 0 &&
    activeDelims.length > 0 &&
    (core.endsWith('_') || core.endsWith('*'));
  let partialCloserChar: '*' | '_' | null = null;

  if (partialClosingMatch) {
    const ch = core.at(-1) as '*' | '_';
    const matching = activeDelims.findLast(
      (d) => d.char === ch && d.count === 2 && d.initialCount === 2
    );

    if (
      matching &&
      !core.endsWith(ch + ch) &&
      core.length > matching.index + 2
    ) {
      partialCloserChar = ch;
    }
  }

  let closedMarkers = heldCount;
  let escapedCloserPrefix = '';

  if (partialCloserChar) {
    suffix = partialCloserChar;
    closedMarkers += 1;
  } else if (!linkLabelHasMarkers) {
    // Pick delimiters outermost-first within MAX_HELD_MARKERS so earlier closed
    // spans do not un-close when a deeper nested delimiter arrives, then emit
    // their closers in LIFO order.
    let closeCore = coreEndsWithEscape ? core.slice(0, -1) : core;
    let escapeWs = '';

    if (coreEndsWithEscape) {
      let wsBeforeEscape = closeCore.length;

      while (
        wsBeforeEscape > 0 &&
        isWhitespace(closeCore[wsBeforeEscape - 1])
      ) {
        wsBeforeEscape -= 1;
      }
      escapeWs = closeCore.slice(wsBeforeEscape);
      closeCore = closeCore.slice(0, wsBeforeEscape);
    }
    const chosen: DelimiterEntry[] = [];

    for (const opener of activeDelims) {
      if (opener.initialCount > 3) {
        continue;
      }
      const afterOpener = closeCore.slice(opener.index + opener.count);

      if (!afterOpener || BLANK_RE.test(afterOpener)) continue;
      const addLen =
        opener.char === '~' ? (opener.count === 2 ? 2 : 0) : opener.count;

      if (addLen === 0 || closedMarkers + addLen > MAX_HELD_MARKERS) continue;
      chosen.push(opener);
      closedMarkers += addLen;
    }
    if (chosen.length > 0) {
      for (let i = chosen.length - 1; i >= 0; i--) {
        suffix += chosen[i].char.repeat(chosen[i].count);
      }
      if (coreEndsWithEscape) {
        core = closeCore;
        escapedCloserPrefix = `${escapeWs}\\`;
      }
    }
  }

  // If we injected a closer (emphasis, code, math, or link), keep any trailing
  // held markers or backslash after `trailingSpaces` and trim them post-parse
  // so preceding spaces (e.g. `__foo _` or `**a \\`) survive CommonMark trimming.
  const heldSuffix = `${heldBackticks}${heldMarkers}${hasTrailingBackslash ? '\\' : ''}`;

  if (suffix || closedInlineSpan || linkHealed) {
    if (heldSuffix && trailingSpaces) {
      return {
        healed: `${core}${suffix}${escapedCloserPrefix}${trailingSpaces}${heldSuffix}`,
        heldSuffix,
      };
    }

    return {
      healed: `${core}${suffix}${escapedCloserPrefix}${trailingSpaces}`,
      heldSuffix: '',
    };
  }

  return {
    healed: region,
    heldSuffix,
  };
};
