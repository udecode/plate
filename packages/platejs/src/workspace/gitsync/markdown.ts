import type {
  GitDialect,
  GitFrontmatterBlock,
  GitFrontmatterFormat,
  GitMarkdownConventions,
  ParseGitSourceOptions,
} from './types';

export type SplitLine = Readonly<{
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
