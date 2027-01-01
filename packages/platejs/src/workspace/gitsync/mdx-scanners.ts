import {
  type Fence,
  isIndentedCode,
  matchFenceClose,
  matchFenceOpen,
  type SplitLine,
} from './markdown';

const TAG_PART = /"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|["'{}>]/g;
/** Where the `>` of a tag is, or -1. One inside of quotes or braces does not count. */
export function findJsxTagClose(source: string, from: number): number {
  let depth = 0;
  for (const { 0: part, index } of source.slice(from).matchAll(TAG_PART)) {
    if (part === '>' && depth === 0) return from + index;
    // A quote without an end.
    if (part === '"' || part === "'") return -1;
    if (part === '{') depth += 1;
    if (part === '}') depth = Math.max(0, depth - 1);
  }
  return -1;
}

export const isMdxEsmStart = (line: string): boolean =>
  /^import\s+(?:type\s+)?['"`*{(A-Za-z_$]/.test(line) ||
  /^export\s+(?:(?:default|const|let|var|function|async\s+function|class|type|interface)\b|[*{])/.test(
    line
  );
/** The end of a line that the next one completes. */
const GOES_ON = /(?:[=,:?+\-*/&|]|=>|\b(?:from|extends|implements|return))$/;
/** The line where an `import` or `export` ends, or null when a bracket or quote stays open. */
export function findEsmEnd(
  lines: readonly SplitLine[],
  start: number
): number | null {
  let depth = 0;
  let quote = '';
  for (let at = start; at < lines.length; at += 1) {
    const { text } = lines[at];
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (quote) {
        if (char === '\\') index += 1;
        if (char === quote) quote = '';
      } else if (text.startsWith('//', index)) break;
      else if (/["'`]/.test(char)) quote = char;
      else if (/[([{]/.test(char)) depth += 1;
      else if (/[)\]}]/.test(char)) depth = Math.max(0, depth - 1);
    }
    if (depth || quote) continue;
    const code = text.replace(/\/\/.*$/, '').trimEnd();
    const isNextIndented = /^\s+\S/.test(lines[at + 1]?.text ?? '');
    if (!isNextIndented && !GOES_ON.test(code)) return at;
  }
  return null;
}

export const isHtmlCommentStart = (line: string): boolean =>
  /^ {0,3}<!--/.test(line);
export const isMdxCommentStart = (line: string): boolean =>
  /^ {0,3}\{\/\*/.test(line);

/** HTML tags without content. */
const VOID_TAG =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
/** The name of the element that has this line for itself. A fragment has an empty one. */
export function matchJsxStart(line: string): string | null {
  const open =
    /^\s*<(?!https?:\/\/)(?:([a-z][\w.:-]*)(?=[\s/>]|$)|(?=>))/i.exec(line);
  if (!open || isIndentedCode(line)) return null;
  const [{ length }, name = ''] = open;
  const close = findJsxTagClose(line, length);
  const rest = close < 0 ? '' : line.slice(close + 1).trim();
  const isClosed = line[close - 1] !== '/' && rest.startsWith(`</${name}>`);
  return !rest || isClosed ? name : null;
}
/** The line where that element ends, or null when it does not. */
export function findJsxEnd(
  source: string,
  lines: readonly SplitLine[],
  start: number,
  name: string
): number | null {
  const safeName = name.replaceAll('.', '\\.');
  const behind = name ? '[\\s/>]|$' : '>';
  const tag = new RegExp(
    `\`[^\`]*(?:\`|$)|</${safeName}[ \\t>]|<${safeName}(?=${behind})`,
    'g'
  );
  let fence: Fence | null = null;
  let depth = 0;
  for (let at = start; at < lines.length; at += 1) {
    const { text } = lines[at];
    if (fence) {
      if (matchFenceClose(text, fence)) fence = null;
      continue;
    }
    fence = matchFenceOpen(text);
    if (fence) continue;
    tag.lastIndex = 0;
    let part = tag.exec(text)?.[0];
    while (part) {
      if (part.startsWith('</')) depth -= 1;
      else if (part.startsWith('<')) {
        const close = findJsxTagClose(
          source,
          lines[at].startOffset + tag.lastIndex
        );
        if (close < 0) return null;
        if (source[close - 1] !== '/' && !VOID_TAG.test(name)) depth += 1;
        // The tag can go on for some lines.
        while ((lines[at + 1]?.startOffset ?? Infinity) <= close) at += 1;
        tag.lastIndex = close + 1 - lines[at].startOffset;
      }
      if (depth === 0 && !part.startsWith('`')) return at;
      part = tag.exec(lines[at].text)?.[0];
    }
  }
  return null;
}
