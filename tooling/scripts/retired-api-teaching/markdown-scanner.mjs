import {
  CODE_FENCE_LANGS,
  hasLegacyFirstLineComment,
  isLegacyCodeFence,
  parseFenceMeta,
} from '../doc-fence-meta.mjs';
import { scanCodeFenceAst } from './ast-scanner.mjs';
import {
  makeFinding,
  RETIRED_SYMBOL_WORD_RE,
  scanTextPatterns,
} from './patterns.mjs';

export function splitMarkdownDocument(source) {
  const rawLines = source.split(/\r?\n/u);
  const frontmatterLines = [];
  let startIndex = 0;
  if (rawLines[0] === '---') {
    const closeIndex = rawLines.indexOf('---', 1);
    if (closeIndex !== -1) {
      for (let i = 1; i < closeIndex; i += 1) {
        frontmatterLines.push({ line: i + 1, text: rawLines[i] });
      }
      startIndex = closeIndex + 1;
    }
  }

  const fences = [];
  const proseLines = [];
  let open = null;

  const pushFence = (entry) => {
    const code = entry.lines.join('\n');
    const isDiff = entry.lang === 'diff';
    const metaInfo = parseFenceMeta(entry.meta);
    const isLegacy =
      !isDiff &&
      CODE_FENCE_LANGS.has(entry.lang) &&
      isLegacyCodeFence(entry.meta, code);
    fences.push({
      code,
      exempt: isDiff || isLegacy,
      isDiff,
      isLegacy,
      isLegacyByComment:
        isLegacy && !metaInfo.isLegacy && hasLegacyFirstLineComment(code),
      lang: entry.lang,
      meta: entry.meta,
      openLine: entry.openLine,
      startLine: entry.startLine,
    });
  };

  for (let i = startIndex; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (open) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
      if (
        closeMatch &&
        closeMatch[1].startsWith(open.char) &&
        closeMatch[1].length >= open.len
      ) {
        pushFence(open);
        open = null;
      } else {
        open.lines.push(line);
      }
      continue;
    }

    const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
    if (
      openMatch &&
      (!openMatch[1].startsWith('`') || !openMatch[2].includes('`'))
    ) {
      const info = openMatch[2].trim();
      const firstSpace = info.search(/\s/u);
      const lang = (
        firstSpace === -1 ? info : info.slice(0, firstSpace)
      ).toLowerCase();
      const meta = firstSpace === -1 ? '' : info.slice(firstSpace + 1).trim();
      open = {
        char: openMatch[1][0],
        lang,
        len: openMatch[1].length,
        lines: [],
        meta,
        openLine: i + 1,
        startLine: i + 2,
      };
      continue;
    }

    proseLines.push({ line: i + 1, text: line });
  }

  if (open) pushFence(open);

  return { fences, frontmatterLines, proseLines, rawLines };
}

function maskComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/gu, (m) => m.replace(/[^\n]/gu, ' '))
    .replace(/\{\/\*[\s\S]*?\*\/\}/gu, (m) => m.replace(/[^\n]/gu, ' '));
}

function extractInlineCodeSpans(lineText) {
  const spans = [];
  let i = 0;
  while (i < lineText.length) {
    if (lineText[i] !== '`') {
      i += 1;
      continue;
    }
    let ticks = 0;
    while (i + ticks < lineText.length && lineText[i + ticks] === '`') {
      ticks += 1;
    }
    const contentStart = i + ticks;
    let j = contentStart;
    let foundClose = -1;
    while (j < lineText.length) {
      if (lineText[j] === '`') {
        let closeTicks = 0;
        while (
          j + closeTicks < lineText.length &&
          lineText[j + closeTicks] === '`'
        ) {
          closeTicks += 1;
        }
        if (closeTicks === ticks) {
          foundClose = j;
          break;
        }
        j += closeTicks;
        continue;
      }
      j += 1;
    }
    if (foundClose !== -1) {
      spans.push(lineText.slice(contentStart, foundClose).trim());
      i = foundClose + ticks;
    } else {
      i = contentStart;
    }
  }
  return spans;
}

function scanProseInlineBackticks(file, proseLines, rawLines) {
  const findings = [];
  const seen = new Set();
  const maskedText = maskComments(rawLines.join('\n'));
  const maskedLines = maskedText.split('\n');

  const pushUnique = (rule, lineNum, pattern) => {
    const key = `${rule}:${lineNum}:${pattern}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(
      makeFinding(rule, file, lineNum, pattern, rawLines[lineNum - 1] ?? '')
    );
  };

  for (const { line } of proseLines) {
    const maskedLine = maskedLines[line - 1] ?? '';
    scanTextPatterns(maskedLine, line, pushUnique, {
      getter: 'inline-retired-api',
      member: 'inline-retired-api',
    });
    const spans = extractInlineCodeSpans(maskedLine);
    for (const span of spans) {
      for (const match of span.matchAll(RETIRED_SYMBOL_WORD_RE)) {
        pushUnique('inline-retired-api', line, match[1]);
      }
    }
  }

  return findings;
}

function scanPlainLinesForRetiredSymbols(
  file,
  entries,
  rawLines,
  rule = 'inline-retired-api'
) {
  const findings = [];
  const seen = new Set();
  const pushUnique = (r, lineNum, pattern) => {
    const key = `${r}:${lineNum}:${pattern}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(
      makeFinding(r, file, lineNum, pattern, rawLines[lineNum - 1] ?? '')
    );
  };

  for (const { line, text } of entries) {
    scanTextPatterns(text, line, pushUnique, {
      getter: rule,
      member: rule,
    });
    for (const match of text.matchAll(RETIRED_SYMBOL_WORD_RE)) {
      pushUnique(rule, line, match[1]);
    }
  }
  return findings;
}

function scanDiffAfterSide(file, fence, rawLines) {
  const diffLines = fence.code.split(/\r?\n/u);
  const addedEntries = [];
  for (let i = 0; i < diffLines.length; i += 1) {
    const lineText = diffLines[i];
    if (!lineText.startsWith('+') || lineText.startsWith('+++')) continue;
    addedEntries.push({
      line: fence.startLine + i,
      text: lineText.slice(1),
    });
  }
  if (addedEntries.length === 0) return [];
  return scanPlainLinesForRetiredSymbols(
    file,
    addedEntries,
    rawLines,
    'inline-retired-api'
  );
}

export function scanCodeSourceForRetiredApi(file, source) {
  const rawLines = source.split(/\r?\n/u);
  const entries = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    entries.push({ line: i + 1, text: line });
  }
  return scanPlainLinesForRetiredSymbols(
    file,
    entries,
    rawLines,
    'inline-retired-api'
  );
}

export function scanDocumentForRetiredApi(
  file,
  source,
  { includeLegacyFences = false } = {}
) {
  const { fences, frontmatterLines, proseLines, rawLines } =
    splitMarkdownDocument(source);
  const findings = [];

  if (frontmatterLines.length > 0) {
    findings.push(
      ...scanPlainLinesForRetiredSymbols(
        file,
        frontmatterLines,
        rawLines,
        'inline-retired-api'
      )
    );
  }

  for (const fence of fences) {
    if (fence.isDiff) {
      findings.push(...scanDiffAfterSide(file, fence, rawLines));
      continue;
    }
    if (!CODE_FENCE_LANGS.has(fence.lang)) continue;
    if (fence.isLegacy) {
      if (includeLegacyFences) {
        const openLineText = rawLines[fence.openLine - 1] ?? '';
        const firstCodeLine = fence.code
          .split(/\r?\n/u)
          .find((l) => l.trim().length > 0);
        const identity =
          fence.isLegacyByComment && firstCodeLine
            ? `${openLineText.trim()} | ${firstCodeLine.trim()}`
            : openLineText.trim();
        findings.push({
          file,
          identity,
          line: fence.openLine,
          pattern: 'legacy-fence',
          rule: 'legacy-fence',
        });
      }
      continue;
    }
    findings.push(...scanCodeFenceAst(file, fence, rawLines));
  }

  findings.push(...scanProseInlineBackticks(file, proseLines, rawLines));
  return findings;
}
