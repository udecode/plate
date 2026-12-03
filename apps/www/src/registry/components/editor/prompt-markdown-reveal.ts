export type PromptMarkdownTokenKind =
  | 'blockquote'
  | 'bold'
  | 'code'
  | 'code-fence'
  | 'heading'
  | 'italic'
  | 'link'
  | 'list'
  | 'strike'
  | 'task';

export type PromptMarkdownSpan = Readonly<{
  closeEnd: number;
  closeStart: number;
  contentEnd: number;
  contentStart: number;
  end: number;
  kind: PromptMarkdownTokenKind;
  level?: number;
  openEnd: number;
  openStart: number;
  start: number;
}>;

export type PromptMarkdownBlockResult = Readonly<{
  closesFence: boolean;
  opensFence: boolean;
  spans: readonly PromptMarkdownSpan[];
}>;

const SAFE_LINK_SCHEME = /^(?:https?:\/\/|mailto:|\/|#)/i;

const isWhitespace = (code: number) =>
  code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;

const isWordChar = (code: number) =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x5f;

const isPathChar = (code: number) =>
  code === 0x2f || code === 0x5c || code === 0x2e || isWordChar(code);

const canOpenFlank = (text: string, openStart: number, delimLen: number) => {
  const afterIdx = openStart + delimLen;

  if (afterIdx >= text.length) return false;

  const after = text.charCodeAt(afterIdx);

  if (isWhitespace(after)) return false;

  if (openStart === 0) return true;

  const before = text.charCodeAt(openStart - 1);

  if (isWordChar(before) || before === 0x2f || before === 0x5c) {
    return false;
  }

  return true;
};

const canCloseFlank = (text: string, closeStart: number, delimLen: number) => {
  if (closeStart === 0) return false;

  const before = text.charCodeAt(closeStart - 1);

  if (isWhitespace(before)) return false;

  const afterIdx = closeStart + delimLen;

  if (afterIdx >= text.length) return true;

  const after = text.charCodeAt(afterIdx);

  if (isWordChar(after) || after === 0x2f || after === 0x5c) {
    return false;
  }

  return true;
};

const isFenceLine = (text: string): { fence: boolean; markerEnd: number } => {
  let i = 0;

  while (i < text.length && i < 3 && text.charCodeAt(i) === 0x20) i += 1;

  if (
    text.charCodeAt(i) !== 0x60 ||
    text.charCodeAt(i + 1) !== 0x60 ||
    text.charCodeAt(i + 2) !== 0x60
  ) {
    return { fence: false, markerEnd: 0 };
  }

  let end = i + 3;

  while (end < text.length && text.charCodeAt(end) === 0x60) end += 1;

  return { fence: true, markerEnd: end };
};

const scanBlockPrefix = (
  text: string
): { offset: number; span: PromptMarkdownSpan | null } => {
  if (text.length === 0) return { offset: 0, span: null };

  // Heading: # .. ###### followed by space
  if (text.charCodeAt(0) === 0x23) {
    let hashes = 0;

    while (
      hashes < 6 &&
      hashes < text.length &&
      text.charCodeAt(hashes) === 0x23
    ) {
      hashes += 1;
    }

    if (
      hashes > 0 &&
      hashes < text.length &&
      text.charCodeAt(hashes) === 0x20
    ) {
      return {
        offset: hashes + 1,
        span: Object.freeze({
          closeEnd: text.length,
          closeStart: text.length,
          contentEnd: text.length,
          contentStart: hashes + 1,
          end: text.length,
          kind: 'heading',
          level: hashes,
          openEnd: hashes + 1,
          openStart: 0,
          start: 0,
        }),
      };
    }
  }

  // Blockquote: > followed by space
  if (text.charCodeAt(0) === 0x3e && text.charCodeAt(1) === 0x20) {
    return {
      offset: 2,
      span: Object.freeze({
        closeEnd: text.length,
        closeStart: text.length,
        contentEnd: text.length,
        contentStart: 2,
        end: text.length,
        kind: 'blockquote',
        openEnd: 2,
        openStart: 0,
        start: 0,
      }),
    };
  }

  // Optional leading indentation for lists / tasks
  let indent = 0;

  while (
    indent < text.length &&
    indent < 8 &&
    text.charCodeAt(indent) === 0x20
  ) {
    indent += 1;
  }

  const ch = text.charCodeAt(indent);

  // Task list: - [ ]  or - [x]  or - [X]
  if (
    (ch === 0x2d || ch === 0x2a || ch === 0x2b) &&
    text.charCodeAt(indent + 1) === 0x20 &&
    text.charCodeAt(indent + 2) === 0x5b &&
    (text.charCodeAt(indent + 3) === 0x20 ||
      text.charCodeAt(indent + 3) === 0x78 ||
      text.charCodeAt(indent + 3) === 0x58) &&
    text.charCodeAt(indent + 4) === 0x5d &&
    text.charCodeAt(indent + 5) === 0x20
  ) {
    const markerEnd = indent + 6;

    return {
      offset: markerEnd,
      span: Object.freeze({
        closeEnd: text.length,
        closeStart: text.length,
        contentEnd: text.length,
        contentStart: markerEnd,
        end: text.length,
        kind: 'task',
        level: text.charCodeAt(indent + 3) === 0x20 ? 0 : 1,
        openEnd: markerEnd,
        openStart: indent,
        start: indent,
      }),
    };
  }

  // Bullet list: - / * / + followed by space
  if (
    (ch === 0x2d || ch === 0x2a || ch === 0x2b) &&
    text.charCodeAt(indent + 1) === 0x20
  ) {
    const markerEnd = indent + 2;

    return {
      offset: markerEnd,
      span: Object.freeze({
        closeEnd: text.length,
        closeStart: text.length,
        contentEnd: text.length,
        contentStart: markerEnd,
        end: text.length,
        kind: 'list',
        openEnd: markerEnd,
        openStart: indent,
        start: indent,
      }),
    };
  }

  // Ordered list: 1.  (up to 4 digits)
  if (ch >= 0x30 && ch <= 0x39) {
    let digitEnd = indent;

    while (
      digitEnd < text.length &&
      digitEnd - indent < 4 &&
      text.charCodeAt(digitEnd) >= 0x30 &&
      text.charCodeAt(digitEnd) <= 0x39
    ) {
      digitEnd += 1;
    }

    if (
      text.charCodeAt(digitEnd) === 0x2e &&
      text.charCodeAt(digitEnd + 1) === 0x20
    ) {
      const markerEnd = digitEnd + 2;

      return {
        offset: markerEnd,
        span: Object.freeze({
          closeEnd: text.length,
          closeStart: text.length,
          contentEnd: text.length,
          contentStart: markerEnd,
          end: text.length,
          kind: 'list',
          openEnd: markerEnd,
          openStart: indent,
          start: indent,
        }),
      };
    }
  }

  return { offset: 0, span: null };
};

const findClosingDelimiter = (
  text: string,
  from: number,
  delim: string,
  excludeGlob: boolean
): number => {
  const len = delim.length;
  let i = from;

  while (i + len <= text.length) {
    if (text.charCodeAt(i) === 0x5c) {
      i += 2;
      continue;
    }

    if (text.charCodeAt(i) === 0x60) {
      // Skip inline code spans while searching for outer delimiters
      const closeTick = text.indexOf('`', i + 1);

      if (closeTick === -1) return -1;

      i = closeTick + 1;
      continue;
    }

    if (text.startsWith(delim, i)) {
      if (
        len === 1 &&
        delim === '*' &&
        (text.charCodeAt(i + 1) === 0x2a || text.charCodeAt(i - 1) === 0x2a)
      ) {
        i += 1;
        continue;
      }

      if (excludeGlob && text.charCodeAt(i - 1) === 0x2f) {
        i += len;
        continue;
      }

      if (i > from && canCloseFlank(text, i, len)) {
        return i;
      }
    }

    i += 1;
  }

  return -1;
};

const scanBalancedLink = (
  text: string,
  start: number
): PromptMarkdownSpan | null => {
  const len = text.length;
  let i = start + 1;

  while (i < len) {
    const c = text.charCodeAt(i);

    if (c === 0x5c) {
      i += 2;
      continue;
    }
    if (c === 0x5b || c === 0x0a) return null;
    if (c === 0x5d) break;
    i += 1;
  }

  if (
    i >= len ||
    text.charCodeAt(i) !== 0x5d ||
    text.charCodeAt(i + 1) !== 0x28
  ) {
    return null;
  }

  const labelEnd = i;

  if (labelEnd === start + 1) return null;

  const urlStart = i + 2;
  let depth = 1;
  let cursor = urlStart;

  while (cursor < len && depth > 0) {
    const c = text.charCodeAt(cursor);

    if (c === 0x5c) {
      cursor += 2;
      continue;
    }
    if (isWhitespace(c)) return null;
    if (c === 0x28) {
      depth += 1;
    } else if (c === 0x29) {
      depth -= 1;
      if (depth === 0) break;
    }
    cursor += 1;
  }

  if (depth !== 0 || cursor === urlStart) return null;

  const url = text.slice(urlStart, cursor);

  if (!SAFE_LINK_SCHEME.test(url)) return null;

  return Object.freeze({
    closeEnd: cursor + 1,
    closeStart: labelEnd,
    contentEnd: labelEnd,
    contentStart: start + 1,
    end: cursor + 1,
    kind: 'link',
    openEnd: start + 1,
    openStart: start,
    start,
  });
};

/**
 * Linear-time Markdown syntax scanner over a single text leaf segment.
 *
 * Inline `<mention>` voids split a paragraph into independent text segments so
 * spans never cross chips. Uses strict flanking rules so arithmetic (`2*3*4`),
 * identifiers (`node_modules`, `__init__`), and globs (`src/**\/*.ts`) stay
 * literal. Syntax delimiters stay visible (styled dimmed) so layout and caret
 * geometry never shift.
 */
export function scanPromptMarkdownSegment(
  text: string,
  options?: Readonly<{
    inCodeFence?: boolean;
    isLineStart?: boolean;
  }>
): PromptMarkdownBlockResult {
  const inCodeFence = options?.inCodeFence === true;
  const isLineStart = options?.isLineStart === true;

  if (isLineStart) {
    const fence = isFenceLine(text);

    if (fence.fence) {
      const span: PromptMarkdownSpan = Object.freeze({
        closeEnd: text.length,
        closeStart: text.length,
        contentEnd: text.length,
        contentStart: fence.markerEnd,
        end: text.length,
        kind: 'code-fence',
        openEnd: fence.markerEnd,
        openStart: 0,
        start: 0,
      });

      return Object.freeze({
        closesFence: inCodeFence,
        opensFence: !inCodeFence,
        spans: Object.freeze([span]),
      });
    }
  }

  if (inCodeFence) {
    if (text.length === 0) {
      return Object.freeze({
        closesFence: false,
        opensFence: false,
        spans: Object.freeze([]),
      });
    }

    return Object.freeze({
      closesFence: false,
      opensFence: false,
      spans: Object.freeze([
        Object.freeze({
          closeEnd: text.length,
          closeStart: text.length,
          contentEnd: text.length,
          contentStart: 0,
          end: text.length,
          kind: 'code-fence',
          openEnd: 0,
          openStart: 0,
          start: 0,
        }),
      ]),
    });
  }

  const spans: PromptMarkdownSpan[] = [];
  let cursor = 0;

  if (isLineStart) {
    const prefix = scanBlockPrefix(text);

    if (prefix.span) {
      spans.push(prefix.span);
      cursor = prefix.offset;
    }
  }

  const len = text.length;

  while (cursor < len) {
    const ch = text.charCodeAt(cursor);

    if (ch === 0x5c) {
      cursor += 2;
      continue;
    }

    // Inline code: `...`
    if (ch === 0x60) {
      let tickEnd = cursor + 1;

      while (tickEnd < len && text.charCodeAt(tickEnd) === 0x60) tickEnd += 1;

      const tickLen = tickEnd - cursor;
      const closeDelim = '`'.repeat(tickLen);
      const closeIdx = text.indexOf(closeDelim, tickEnd);

      if (closeIdx > tickEnd) {
        spans.push(
          Object.freeze({
            closeEnd: closeIdx + tickLen,
            closeStart: closeIdx,
            contentEnd: closeIdx,
            contentStart: tickEnd,
            end: closeIdx + tickLen,
            kind: 'code',
            openEnd: tickEnd,
            openStart: cursor,
            start: cursor,
          })
        );
        cursor = closeIdx + tickLen;
        continue;
      }

      cursor = tickEnd;
      continue;
    }

    // Bold: **...** (strict flanking + exclude glob **/)
    if (ch === 0x2a && text.charCodeAt(cursor + 1) === 0x2a) {
      const nextAfter = text.charCodeAt(cursor + 2);
      const prevBefore = cursor > 0 ? text.charCodeAt(cursor - 1) : 0;
      const looksLikeGlob =
        nextAfter === 0x2f ||
        prevBefore === 0x2f ||
        (prevBefore > 0 && isPathChar(prevBefore));

      if (
        !looksLikeGlob &&
        nextAfter !== 0x2a &&
        canOpenFlank(text, cursor, 2)
      ) {
        const closeIdx = findClosingDelimiter(text, cursor + 2, '**', true);

        if (
          closeIdx !== -1 &&
          text.charCodeAt(closeIdx - 1) !== 0x2a &&
          text.charCodeAt(closeIdx + 2) !== 0x2a
        ) {
          spans.push(
            Object.freeze({
              closeEnd: closeIdx + 2,
              closeStart: closeIdx,
              contentEnd: closeIdx,
              contentStart: cursor + 2,
              end: closeIdx + 2,
              kind: 'bold',
              openEnd: cursor + 2,
              openStart: cursor,
              start: cursor,
            })
          );
          cursor = closeIdx + 2;
          continue;
        }
      }

      cursor += 2;
      continue;
    }

    // Italic: *...* (never `_`, strict flanking so `2*3*4` and `*.ts` stay literal)
    if (ch === 0x2a && text.charCodeAt(cursor + 1) !== 0x2a) {
      const nextAfter = text.charCodeAt(cursor + 1);
      const prevBefore = cursor > 0 ? text.charCodeAt(cursor - 1) : 0;
      const looksLikeGlob =
        nextAfter === 0x2e ||
        nextAfter === 0x2f ||
        prevBefore === 0x2f ||
        (prevBefore > 0 && isWordChar(prevBefore));

      if (!looksLikeGlob && canOpenFlank(text, cursor, 1)) {
        const closeIdx = findClosingDelimiter(text, cursor + 1, '*', true);

        if (closeIdx !== -1) {
          spans.push(
            Object.freeze({
              closeEnd: closeIdx + 1,
              closeStart: closeIdx,
              contentEnd: closeIdx,
              contentStart: cursor + 1,
              end: closeIdx + 1,
              kind: 'italic',
              openEnd: cursor + 1,
              openStart: cursor,
              start: cursor,
            })
          );
          cursor = closeIdx + 1;
          continue;
        }
      }

      cursor += 1;
      continue;
    }

    // Strikethrough: ~~...~~
    if (ch === 0x7e && text.charCodeAt(cursor + 1) === 0x7e) {
      if (canOpenFlank(text, cursor, 2)) {
        const closeIdx = findClosingDelimiter(text, cursor + 2, '~~', false);

        if (closeIdx !== -1) {
          spans.push(
            Object.freeze({
              closeEnd: closeIdx + 2,
              closeStart: closeIdx,
              contentEnd: closeIdx,
              contentStart: cursor + 2,
              end: closeIdx + 2,
              kind: 'strike',
              openEnd: cursor + 2,
              openStart: cursor,
              start: cursor,
            })
          );
          cursor = closeIdx + 2;
          continue;
        }
      }

      cursor += 2;
      continue;
    }

    // Markdown link: [label](url) with balanced parentheses
    if (ch === 0x5b) {
      const linkSpan = scanBalancedLink(text, cursor);

      if (linkSpan) {
        spans.push(linkSpan);
        cursor = linkSpan.end;
        continue;
      }
    }

    cursor += 1;
  }

  return Object.freeze({
    closesFence: false,
    opensFence: false,
    spans: Object.freeze(spans),
  });
}

/**
 * Returns true when `(lineIndex, offset)` sits inside a fenced code block or
 * inline backtick span, so combobox triggers (`@`, `/`, `$`, `#`) stay quiet
 * while writing code.
 */
export function isOffsetInCodeContext(
  lines: readonly string[],
  lineIndex: number,
  offset: number
): boolean {
  if (lineIndex < 0 || lineIndex >= lines.length) return false;

  let inFence = false;

  for (let i = 0; i < lineIndex; i += 1) {
    if (isFenceLine(lines[i]).fence) {
      inFence = !inFence;
    }
  }

  const line = lines[lineIndex];

  if (inFence || isFenceLine(line).fence) return true;

  let openTicks = 0;
  let i = 0;
  const limit = Math.min(offset, line.length);

  while (i < limit) {
    if (line.charCodeAt(i) === 0x5c) {
      i += 2;
      continue;
    }

    if (line.charCodeAt(i) === 0x60) {
      let run = 1;

      while (i + run < line.length && line.charCodeAt(i + run) === 0x60) {
        run += 1;
      }

      if (openTicks === 0) {
        openTicks = run;
      } else if (openTicks === run) {
        openTicks = 0;
      }

      i += run;
      continue;
    }

    i += 1;
  }

  return openTicks > 0;
}
