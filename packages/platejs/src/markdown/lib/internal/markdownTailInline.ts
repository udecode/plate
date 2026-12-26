import {
  BLANK_RE,
  countTrailingBackslashes,
  type MarkdownTailHealOptions,
  MAX_HELD_MARKERS,
  THEMATIC_BREAK_LINE_RE,
} from './markdownTailBlocks';
import {
  type DelimiterEntry,
  isPunctuation,
  isStreamingUrlPrefix,
  isWhitespace,
  scanInlineRegion,
} from './markdownTailInlineScan';

export const healInlineRegion = (
  region: string,
  options: MarkdownTailHealOptions
): Readonly<{ healed: string; heldSuffix: string }> => {
  if (!region) return { healed: region, heldSuffix: '' };

  const { grammar, incompleteLinks } = options;
  const scanned = scanInlineRegion(region, grammar);

  if (scanned.inUnclosedHtml) return { healed: region, heldSuffix: '' };

  const {
    codeSpan,
    delimiters,
    lastMatchedCloserEnd,
    linkOpen,
    mathIsCurrency,
    mathStart,
  } = scanned;
  let working = region;
  let { hasTrailingBackslash } = scanned;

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

      if (countTrailingBackslashes(working, runStart) % 2 === 1) break;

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
  const coreEndsWithEscape =
    countTrailingBackslashes(core, core.length) % 2 === 1;

  // Complete partial 2-char closers blocked by CommonMark rule-of-3 at EOF (e.g. `foo __*_` -> `foo __*__`).
  const partialClosingMatch =
    !heldMarkers &&
    !trailingSpaces &&
    working.length > lastMatchedCloserEnd &&
    countTrailingBackslashes(core, core.length - 1) % 2 === 0 &&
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
      if (opener.initialCount > 3) continue;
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
