import { type SplitLine, matchFenceClose, matchFenceOpen } from './markdown';

const HTML_VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

export function findJsxTagClose(text: string, startIndex: number): number {
  let i = startIndex;
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (braceDepth === 0 && ch === '>') {
      return i;
    }
    i += 1;
  }
  return -1;
}

export function isMdxEsmStart(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return (
    /^import\s+(?:type\s+)?(?:['"`*{(]|[A-Za-z_$][\w$]*)/.test(line) ||
    /^export\s+(?:default\b|const\b|let\b|var\b|function\b|async\s+function\b|class\b|type\b|interface\b|\*|\{)/.test(
      line
    )
  );
}

export function scanMdxEsmBlock(
  lines: readonly SplitLine[],
  startIndex: number
): { endIndex: number; unbalanced: boolean } {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote: '"' | "'" | '`' | null = null;
  let idx = startIndex;

  while (idx < lines.length) {
    const { text } = lines[idx];
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '/' && text[i + 1] === '/') break;
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '(') paren += 1;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '{') brace += 1;
      else if (ch === '}') brace = Math.max(0, brace - 1);
      else if (ch === '[') bracket += 1;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
    }

    const balanced =
      paren === 0 && brace === 0 && bracket === 0 && quote === null;
    if (balanced) {
      const trimmedCur = text.replace(/\/\/.*$/, '').trimEnd();
      const continuesNext =
        /(?:[=,:?+\-*/&|]|=>|\b(?:from|extends|implements|return))$/.test(
          trimmedCur
        );
      const next = lines[idx + 1]?.text ?? '';
      if (!continuesNext && (next.trim() === '' || !/^\s+/.test(next))) {
        return { endIndex: idx, unbalanced: false };
      }
    }
    idx += 1;
  }

  return { endIndex: lines.length - 1, unbalanced: true };
}

export function isStandaloneHtmlCommentStart(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return /^ {0,3}<!--/.test(line);
}

export function scanHtmlCommentBlock(
  lines: readonly SplitLine[],
  startIndex: number
): { endIndex: number; unbalanced: boolean } {
  for (let i = startIndex; i < lines.length; i += 1) {
    if (lines[i].text.includes('-->')) {
      return { endIndex: i, unbalanced: false };
    }
  }
  return { endIndex: lines.length - 1, unbalanced: true };
}

export function isMdxCommentStart(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return /^ {0,3}\{\/\*/.test(line);
}

export function scanMdxCommentBlock(
  lines: readonly SplitLine[],
  startIndex: number
): { endIndex: number; unbalanced: boolean } {
  for (let i = startIndex; i < lines.length; i += 1) {
    if (lines[i].text.includes('*/}')) {
      return { endIndex: i, unbalanced: false };
    }
  }
  return { endIndex: lines.length - 1, unbalanced: true };
}

interface ParsedOpeningTag {
  endOffsetInLine: number;
  isFragment: boolean;
  selfClosing: boolean;
  tagName: string;
}

export function parseTopLevelJsxOpenLine(
  line: string
): ParsedOpeningTag | null {
  if (/^(?: {4}|\t)/.test(line)) return null;
  const trimmedStart = line.trimStart();
  if (!trimmedStart.startsWith('<')) return null;
  if (trimmedStart.startsWith('<!--') || trimmedStart.startsWith('</')) {
    return null;
  }
  if (/^<https?:\/\//i.test(trimmedStart) || /^<mailto:/i.test(trimmedStart)) {
    return null;
  }

  const startOffset = line.length - trimmedStart.length;
  if (trimmedStart.startsWith('<>')) {
    const rest = trimmedStart.slice(2).trim();
    if (rest.length === 0 || rest.startsWith('</>')) {
      return {
        endOffsetInLine: startOffset + 2,
        isFragment: true,
        selfClosing: rest.startsWith('</>'),
        tagName: '',
      };
    }
    return null;
  }

  const nameMatch = /^<([A-Za-z][A-Za-z0-9._:-]*)(?=[\s/>]|$)/.exec(
    trimmedStart
  );
  if (!nameMatch) return null;
  const tagName = nameMatch[1];

  const closeIdx = findJsxTagClose(line, startOffset + 1 + tagName.length);
  if (closeIdx !== -1) {
    const selfClosing = closeIdx > startOffset && line[closeIdx - 1] === '/';
    const trailing = line.slice(closeIdx + 1).trim();
    if (
      trailing.length > 0 &&
      !trailing.startsWith(`</${tagName}>`) &&
      !selfClosing
    ) {
      return null;
    }
    if (selfClosing && trailing.length > 0) {
      return null;
    }
    return {
      endOffsetInLine: closeIdx + 1,
      isFragment: false,
      selfClosing: selfClosing || HTML_VOID_TAGS.has(tagName.toLowerCase()),
      tagName,
    };
  }

  return {
    endOffsetInLine: -1,
    isFragment: false,
    selfClosing: false,
    tagName,
  };
}

export function scanMdxJsxBlock(
  lines: readonly SplitLine[],
  startIndex: number,
  openInfo: ParsedOpeningTag
): { endIndex: number; unbalanced: boolean } {
  const targetName = openInfo.tagName;
  if (openInfo.selfClosing) {
    return { endIndex: startIndex, unbalanced: false };
  }

  if (openInfo.endOffsetInLine !== -1) {
    const afterOpen = lines[startIndex].text.slice(openInfo.endOffsetInLine);
    const closeToken = openInfo.isFragment ? '</>' : `</${targetName}>`;
    if (afterOpen.includes(closeToken)) {
      return { endIndex: startIndex, unbalanced: false };
    }
  }

  let depth = 1;
  let inOpenTagHeader = openInfo.endOffsetInLine === -1;
  let fence: { char: '`' | '~'; length: number } | null = null;
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;

  for (let idx = startIndex + 1; idx < lines.length; idx += 1) {
    const { text } = lines[idx];
    if (!inOpenTagHeader) {
      if (fence) {
        if (matchFenceClose(text, fence)) fence = null;
        continue;
      }
      const openedFence = matchFenceOpen(text);
      if (openedFence) {
        fence = openedFence;
        continue;
      }
    }

    let inInlineCode = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (inOpenTagHeader) {
        if (quote) {
          if (ch === '\\') {
            i += 1;
            continue;
          }
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          continue;
        }
        if (ch === '{') {
          braceDepth += 1;
          continue;
        }
        if (ch === '}') {
          braceDepth = Math.max(0, braceDepth - 1);
          continue;
        }
        if (braceDepth === 0 && ch === '>') {
          const selfClose = i > 0 && text[i - 1] === '/';
          inOpenTagHeader = false;
          if (selfClose || HTML_VOID_TAGS.has(targetName.toLowerCase())) {
            return { endIndex: idx, unbalanced: false };
          }
        }
        continue;
      }

      if (ch === '`') {
        inInlineCode = !inInlineCode;
        continue;
      }
      if (inInlineCode) continue;

      if (openInfo.isFragment) {
        if (text.startsWith('<>', i)) {
          depth += 1;
          i += 1;
        } else if (text.startsWith('</>', i)) {
          depth -= 1;
          i += 2;
          if (depth === 0) return { endIndex: idx, unbalanced: false };
        }
        continue;
      }

      if (text.startsWith(`</${targetName}`, i)) {
        const nextCh = text[i + 2 + targetName.length];
        if (nextCh === '>' || nextCh === ' ' || nextCh === '\t') {
          depth -= 1;
          if (depth === 0) return { endIndex: idx, unbalanced: false };
        }
      } else if (text.startsWith(`<${targetName}`, i)) {
        const nextCh = text[i + 1 + targetName.length];
        if (
          nextCh === '>' ||
          nextCh === '/' ||
          nextCh === ' ' ||
          nextCh === '\t' ||
          nextCh === undefined
        ) {
          const closeIdx = findJsxTagClose(text, i + 1 + targetName.length);
          const selfClose = closeIdx !== -1 && text[closeIdx - 1] === '/';
          if (!selfClose && !HTML_VOID_TAGS.has(targetName.toLowerCase())) {
            depth += 1;
          }
        }
      }
    }
  }

  return { endIndex: lines.length - 1, unbalanced: true };
}
