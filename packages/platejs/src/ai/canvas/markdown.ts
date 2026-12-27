const MAX_CANVAS_REPLY_BLOCKS = 128;

type MarkdownReplyBlockKind =
  | 'blockquote'
  | 'code'
  | 'heading'
  | 'list'
  | 'paragraph'
  | 'table';

/** Parsed section of an assistant Markdown reply addressable by ink steer strokes and inline actions. */
export type MarkdownReplyBlock = Readonly<{
  blockId: string;
  index: number;
  kind: MarkdownReplyBlockKind;
  lineEnd: number;
  lineStart: number;
  text: string;
}>;

export function normalizeNewlines(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

export function isGfmSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = stripped.split('|');
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

export function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inner[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Split an assistant Markdown reply into stable, block-anchored passages so
 * Ink strokes attach to logical blocks (`reply-<kind>-<ordinal>`) rather than
 * fixed viewport coordinates over reflowing prose.
 */
export function extractMarkdownReplyBlocks(
  markdown: string,
  options?: Readonly<{ maxBlocks?: number }>
): readonly MarkdownReplyBlock[] {
  const maxBlocks = Math.max(
    1,
    Math.min(
      MAX_CANVAS_REPLY_BLOCKS,
      options?.maxBlocks ?? MAX_CANVAS_REPLY_BLOCKS
    )
  );
  const lines = normalizeNewlines(markdown).split('\n');
  const blocks: MarkdownReplyBlock[] = [];
  const kindCounts = Object.create(null) as Record<string, number>;

  const pushBlock = (
    kind: MarkdownReplyBlockKind,
    lineStart: number,
    lineEnd: number,
    text: string
  ) => {
    const cleaned = text.trim();
    if (!cleaned || blocks.length >= maxBlocks) return;
    const ordinal = (kindCounts[kind] ?? 0) + 1;
    kindCounts[kind] = ordinal;
    blocks.push({
      blockId: `reply-${kind}-${ordinal}`,
      index: blocks.length,
      kind,
      lineEnd,
      lineStart,
      text: cleaned,
    });
  };

  let i = 0;
  while (i < lines.length && blocks.length < maxBlocks) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? '```';
      const start = i;
      const buf: string[] = [line];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        buf.push(cur);
        if (cur.trim().startsWith(fence)) {
          i += 1;
          break;
        }
        i += 1;
      }
      pushBlock('code', start, i - 1, buf.join('\n'));
      continue;
    }

    if (/^#{1,6}\s+/.test(trimmed)) {
      pushBlock('heading', i, i, trimmed);
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isGfmSeparatorLine(lines[i + 1] ?? '')
    ) {
      const start = i;
      const buf: string[] = [line, lines[i + 1] ?? ''];
      i += 2;
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        if (!cur.trim() || !cur.includes('|')) break;
        buf.push(cur);
        i += 1;
      }
      pushBlock('table', start, i - 1, buf.join('\n'));
      continue;
    }

    if (trimmed.startsWith('>')) {
      const start = i;
      const buf: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        buf.push(lines[i] ?? '');
        i += 1;
      }
      pushBlock('blockquote', start, i - 1, buf.join('\n'));
      continue;
    }

    if (/^(?:[-*+]\s+|\d+\.\s+)/.test(trimmed)) {
      const start = i;
      const buf: string[] = [];
      while (
        i < lines.length &&
        /^(?:[-*+]\s+|\d+\.\s+|\s{2,}\S)/.test(lines[i] ?? '')
      ) {
        buf.push(lines[i] ?? '');
        i += 1;
      }
      pushBlock('list', start, i - 1, buf.join('\n'));
      continue;
    }

    const start = i;
    const buf: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^(`{3,}|~{3,})/.test(curTrim) ||
        /^#{1,6}\s+/.test(curTrim) ||
        curTrim.startsWith('>') ||
        /^(?:[-*+]\s+|\d+\.\s+)/.test(curTrim) ||
        (curTrim.includes('|') &&
          i + 1 < lines.length &&
          isGfmSeparatorLine(lines[i + 1] ?? ''))
      ) {
        break;
      }
      buf.push(cur);
      i += 1;
    }
    pushBlock('paragraph', start, i - 1, buf.join('\n'));
  }

  return blocks;
}
