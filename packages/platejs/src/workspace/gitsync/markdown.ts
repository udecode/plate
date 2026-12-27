import type {
  GitDialect,
  GitFrontmatterBlock,
  GitFrontmatterFormat,
  GitMarkdownConventions,
  ParseGitSourceOptions,
} from './types';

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

type SplitLine = Readonly<{
  eol: string;
  lineNumber: number;
  startOffset: number;
  text: string;
}>;

export function splitLinesPreservingOffsets(text: string): SplitLine[] {
  const lines: SplitLine[] = [];
  let offset = 0;
  let lineNumber = 1;
  while (offset < text.length) {
    const lf = text.indexOf('\n', offset);
    if (lf === -1) {
      lines.push({
        eol: '',
        lineNumber,
        startOffset: offset,
        text: text.slice(offset),
      });
      break;
    }
    const isCrlf = lf > offset && text[lf - 1] === '\r';
    const endText = isCrlf ? lf - 1 : lf;
    lines.push({
      eol: isCrlf ? '\r\n' : '\n',
      lineNumber,
      startOffset: offset,
      text: text.slice(offset, endText),
    });
    offset = lf + 1;
    lineNumber += 1;
  }
  return lines;
}

export function inferDialect(options?: ParseGitSourceOptions): GitDialect {
  if (options?.dialect) return options.dialect;
  if (options?.filePath?.toLowerCase().endsWith('.mdx')) return 'mdx';
  return 'md';
}

function isYamlSettingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  if (trimmed.startsWith('{') || /^\?(?:\s|$)/.test(trimmed)) return true;
  return /^(?:"(?:\\.|[^"\n])+"|'(?:''|[^'\n])+'|[^\s#][^#\n]*?)\s*:(?:\s|$)/.test(
    trimmed
  );
}

function isTomlSettingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  if (/^\[[^\]]+\]$/.test(trimmed)) return true;
  return /^(?:"(?:\\.|[^"\n])+"|'[^'\n]+'|[A-Za-z0-9_.-]+)\s*=/.test(trimmed);
}

export function parseLeadingFrontmatter(lines: readonly SplitLine[]): {
  block: GitFrontmatterBlock;
  nextIndex: number;
} | null {
  if (lines.length < 3) return null;
  const first = lines[0];
  const openTrimmed = first.text.trimEnd();
  let format: GitFrontmatterFormat | null = null;
  if (openTrimmed === '---') {
    format = 'yaml';
  } else if (openTrimmed === '+++') {
    format = 'toml';
  } else {
    return null;
  }

  let firstMeaningfulChecked = false;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.text.trimEnd();
    const isClose =
      format === 'yaml'
        ? trimmed === '---' || trimmed === '...'
        : trimmed === '+++';

    if (isClose) {
      if (!firstMeaningfulChecked) return null;
      const rawParts: string[] = [];
      const innerParts: string[] = [];
      for (let j = 0; j <= i; j += 1) {
        const cur = lines[j];
        rawParts.push(j < i ? cur.text + cur.eol : cur.text);
        if (j > 0 && j < i) {
          innerParts.push(cur.text);
        }
      }
      const raw = rawParts.join('');
      return {
        block: {
          closeFence: trimmed,
          endLine: line.lineNumber,
          endOffset: first.startOffset + raw.length,
          format,
          openFence: openTrimmed,
          raw,
          startLine: first.lineNumber,
          startOffset: first.startOffset,
          value: innerParts.join('\n'),
        },
        nextIndex: i + 1,
      };
    }

    if (!firstMeaningfulChecked) {
      const stripped = line.text.trim();
      if (stripped.length === 0 || stripped.startsWith('#')) {
        continue;
      }
      const ok =
        format === 'yaml'
          ? isYamlSettingLine(line.text)
          : isTomlSettingLine(line.text);
      if (!ok) return null;
      firstMeaningfulChecked = true;
    }
  }
  return null;
}

export function matchFenceOpen(
  line: string
): { char: '`' | '~'; length: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const fence = match[1];
  const rest = match[2] ?? '';
  if (fence.startsWith('`') && rest.includes('`')) return null;
  return { char: fence[0] as '`' | '~', length: fence.length };
}

export function matchFenceClose(
  line: string,
  fence: { char: '`' | '~'; length: number }
): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const run = match[1];
  return run.startsWith(fence.char) && run.length >= fence.length;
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
    const closeIdx = lines[i].text.indexOf('*/}');
    if (closeIdx !== -1) {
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

  // Scan attributes respecting quotes and {...} JSX expressions so `title="a > b"` and `show={x > 0}` work.
  let i = startOffset + 1 + tagName.length;
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;
  while (i < line.length) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      continue;
    }
    if (braceDepth === 0 && ch === '>') {
      const selfClosing = i > startOffset && line[i - 1] === '/';
      const trailing = line.slice(i + 1).trim();
      // If trailing text is ordinary prose (not a closing tag for this same tag), treat as markdown paragraph!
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
        endOffsetInLine: i + 1,
        isFragment: false,
        selfClosing: selfClosing || HTML_VOID_TAGS.has(tagName.toLowerCase()),
        tagName,
      };
    }
    i += 1;
  }

  // Multiline opening tag header (no `>` on first line)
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

  // Handle single-line `<Callout>text</Callout>` or `<>text</>`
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
          // Check if self-closing on this line
          let j = i + 1 + targetName.length;
          let q: '"' | "'" | null = null;
          let b = 0;
          let selfClose = false;
          while (j < text.length) {
            const c = text[j];
            if (q) {
              if (c === '\\') {
                j += 2;
                continue;
              }
              if (c === q) q = null;
            } else if (c === '"' || c === "'") {
              q = c;
            } else if (c === '{') {
              b += 1;
            } else if (c === '}') {
              b = Math.max(0, b - 1);
            } else if (b === 0 && c === '>') {
              selfClose = text[j - 1] === '/';
              break;
            }
            j += 1;
          }
          if (!selfClose && !HTML_VOID_TAGS.has(targetName.toLowerCase())) {
            depth += 1;
          }
        }
      }
    }
  }

  return { endIndex: lines.length - 1, unbalanced: true };
}

export function isReferenceDefLine(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return /^ {0,3}\[[^\]]+\]:\s*\S/.test(line);
}

export function isAtxHeading(
  line: string
): { level: number; text: string } | null {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/.exec(line);
  if (!match) return null;
  return { level: match[1].length, text: (match[2] ?? '').trim() };
}

export function isSetextUnderline(line: string): 1 | 2 | null {
  if (/^ {0,3}=+[ \t]*$/.test(line)) return 1;
  if (/^ {0,3}-+[ \t]*$/.test(line)) return 2;
  return null;
}

export function isThematicBreak(line: string): boolean {
  return /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line);
}

export function isListStart(line: string): boolean {
  return /^ {0,3}(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+)/.test(line);
}

export function isTableRow(line: string): boolean {
  return line.includes('|') && !/^(?: {4}|\t)/.test(line);
}

export function isTableSeparator(line: string): boolean {
  return /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/.test(
    line
  );
}

export function stripCommonMarkCodeSpans(text: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      out.push(ch, text[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === '`') {
        tickLen += 1;
      }
      let j = i + tickLen;
      let closeStart = -1;
      while (j < text.length) {
        if (text[j] === '`') {
          let run = 1;
          while (j + run < text.length && text[j + run] === '`') {
            run += 1;
          }
          if (run === tickLen) {
            closeStart = j;
            break;
          }
          j += run;
          continue;
        }
        j += 1;
      }
      if (closeStart !== -1) {
        const spanEnd = closeStart + tickLen;
        for (let k = i; k < spanEnd; k += 1) {
          out.push(text[k] === '\n' ? '\n' : ' ');
        }
        i = spanEnd;
        continue;
      }
      out.push(text.slice(i, i + tickLen));
      i += tickLen;
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

export function hasInlineUnsafeSyntax(
  raw: string,
  dialect: GitDialect
): string | undefined {
  // Strip fenced code blocks and CommonMark inline code spans before inspecting prose for inline HTML/comments/MDX expressions.
  const lines = raw.split(/\r?\n/);
  let fence: { char: '`' | '~'; length: number } | null = null;
  const proseLines: string[] = [];
  for (const line of lines) {
    if (fence) {
      if (matchFenceClose(line, fence)) fence = null;
      proseLines.push('');
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      fence = opened;
      proseLines.push('');
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) {
      proseLines.push('');
      continue;
    }
    proseLines.push(line);
  }

  const strippedWhole = stripCommonMarkCodeSpans(proseLines.join('\n'));
  const strippedLines = strippedWhole.split('\n');
  let mdxBraceDepth = 0;
  for (const stripped of strippedLines) {
    if (stripped.includes('<!--') || stripped.includes('-->')) {
      return 'inline-html-comment';
    }
    if (/<\/?[A-Za-z][A-Za-z0-9._:-]*(?:[\s/>]|$)/.test(stripped)) {
      return 'inline-html-or-jsx';
    }
    if (dialect === 'mdx') {
      if (/(?<!\\)\{[^}]*\}/.test(stripped)) {
        return 'inline-mdx-expression';
      }
      for (let i = 0; i < stripped.length; i += 1) {
        if (stripped[i] === '\\') {
          i += 1;
          continue;
        }
        if (stripped[i] === '{') mdxBraceDepth += 1;
        else if (stripped[i] === '}' && mdxBraceDepth > 0) {
          return 'inline-mdx-expression';
        }
      }
    }
  }
  if (dialect === 'mdx' && mdxBraceDepth > 0) {
    return 'inline-mdx-expression';
  }
  return undefined;
}

export function detectConventions(
  lines: readonly SplitLine[],
  eol: '\n' | '\r\n'
): GitMarkdownConventions {
  let bulletChar: '*' | '+' | '-' = '-';
  let emphasisChar: '*' | '_' = '*';
  let strongChar: '*' | '_' = '*';
  let ruleChar: '*' | '-' | '_' = '-';
  let fenceChar: '`' | '~' = '`';
  let sawBullet = false;
  let sawEmphasis = false;
  let sawStrong = false;
  let sawRule = false;
  let sawFence = false;

  let fence: { char: '`' | '~'; length: number } | null = null;
  for (const { text } of lines) {
    if (fence) {
      if (matchFenceClose(text, fence)) fence = null;
      continue;
    }
    const opened = matchFenceOpen(text);
    if (opened) {
      if (!sawFence) {
        fenceChar = opened.char;
        sawFence = true;
      }
      fence = opened;
      continue;
    }
    if (!sawBullet) {
      const b = /^ {0,3}([-*+])[ \t]+/.exec(text);
      if (b) {
        bulletChar = b[1] as '*' | '+' | '-';
        sawBullet = true;
      }
    }
    if (!sawRule && isThematicBreak(text)) {
      const trimmed = text.trim();
      ruleChar = trimmed[0] as '*' | '-' | '_';
      sawRule = true;
    }
    if (!sawStrong) {
      if (/__[^\s_][^_]*__/.test(text)) {
        strongChar = '_';
        sawStrong = true;
      } else if (/\*\*[^\s*][^*]*\*\*/.test(text)) {
        strongChar = '*';
        sawStrong = true;
      }
    }
    if (!sawEmphasis) {
      if (/(?:^|[^\w_])_[^\s_][^_]*_(?:$|[^\w_])/.test(text)) {
        emphasisChar = '_';
        sawEmphasis = true;
      } else if (/(?:^|[^*])\*[^\s*][^*]*\*(?:$|[^*])/.test(text)) {
        emphasisChar = '*';
        sawEmphasis = true;
      }
    }
  }

  return {
    bulletChar,
    emphasisChar,
    eol,
    fenceChar,
    ruleChar,
    strongChar,
  };
}
