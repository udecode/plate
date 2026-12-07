import { sha256HexSync } from '../../internal/edge-crypto';
import {
  type GitFrontmatterBlock,
  type GitSourceDiagnostic,
  type GitSourceDocument,
  type GitSourceUnit,
  type GitSourceUnitKind,
  type ParseGitSourceOptions,
  inferDialect,
  isMdxEsmStart,
  matchFenceClose,
  matchFenceOpen,
  parseLeadingFrontmatter,
  splitLinesPreservingOffsets,
} from './gitsync-01';
import {
  detectConventions,
  hasInlineUnsafeSyntax,
  isAtxHeading,
  isListStart,
  isMdxCommentStart,
  isReferenceDefLine,
  isSetextUnderline,
  isStandaloneHtmlCommentStart,
  isTableRow,
  isTableSeparator,
  isThematicBreak,
  parseTopLevelJsxOpenLine,
  scanHtmlCommentBlock,
  scanMdxCommentBlock,
  scanMdxEsmBlock,
  scanMdxJsxBlock,
} from './gitsync-02';

/**
 * Partitions a `.md` or `.mdx` file into ordered top-level source units preserving exact raw spans,
 * BOM, EOLs, frontmatter, MDX ESM/JSX islands, HTML comments, reference definitions, and heading paths.
 */
export function parseGitSourceDocument(
  source: string,
  options?: ParseGitSourceOptions
): GitSourceDocument {
  const dialect = inferDialect(options);
  const bom = source.startsWith('\uFEFF');
  const body = bom ? source.slice(1) : source;
  const eol: '\n' | '\r\n' = body.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = body.endsWith('\n');
  const baseSourceSha256 = sha256HexSync(source);

  const lines = splitLinesPreservingOffsets(body);
  const conventions = detectConventions(lines, eol);
  const diagnostics: GitSourceDiagnostic[] = [];
  const units: GitSourceUnit[] = [];

  let frontmatter: GitFrontmatterBlock | null = null;
  let idx = 0;

  const fm = parseLeadingFrontmatter(lines);
  if (fm) {
    frontmatter = fm.block;
    const sepLines: string[] = [];
    let sepIdx = fm.nextIndex;
    // Separator starts with the EOL of the frontmatter closing fence line
    sepLines.push(lines[fm.nextIndex - 1].eol);
    while (sepIdx < lines.length && lines[sepIdx].text.trim() === '') {
      sepLines.push(lines[sepIdx].text + lines[sepIdx].eol);
      sepIdx += 1;
    }
    units.push({
      editable: false,
      editabilityReason: 'frontmatter-uses-structured-patch',
      endLine: fm.block.endLine,
      endOffset: fm.block.endOffset,
      id: 'u_frontmatter',
      kind: 'frontmatter',
      raw: fm.block.raw,
      rawDigest: sha256HexSync(fm.block.raw),
      sectionPath: [],
      separatorAfter: sepLines.join(''),
      startLine: fm.block.startLine,
      startOffset: fm.block.startOffset,
    });
    idx = sepIdx;
  }

  const headingStack: Array<{ level: number; text: string }> = [];
  const idCounts = new Map<string, number>();

  const makeUnitId = (kind: GitSourceUnitKind, rawDigest: string): string => {
    const base = `u_${kind.replace('-', '_')}_${rawDigest.slice(0, 8)}`;
    const count = idCounts.get(base) ?? 0;
    idCounts.set(base, count + 1);
    return count === 0 ? base : `${base}_${count}`;
  };

  const pushUnit = (
    kind: GitSourceUnitKind,
    startIdx: number,
    endIdx: number,
    opts?: {
      editable?: boolean;
      editabilityReason?: string;
      headingLevel?: number;
      headingText?: string;
    }
  ): number => {
    const rawParts: string[] = [];
    for (let j = startIdx; j <= endIdx; j += 1) {
      const cur = lines[j];
      rawParts.push(j < endIdx ? cur.text + cur.eol : cur.text);
    }
    const raw = rawParts.join('');
    const sepParts: string[] = [lines[endIdx].eol];
    let nextIdx = endIdx + 1;
    while (nextIdx < lines.length && lines[nextIdx].text.trim() === '') {
      sepParts.push(lines[nextIdx].text + lines[nextIdx].eol);
      nextIdx += 1;
    }
    const rawDigest = sha256HexSync(raw);
    const id = makeUnitId(kind, rawDigest);
    const sectionPath = headingStack.map((h) => h.text);
    const startLineObj = lines[startIdx];
    const endLineObj = lines[endIdx];
    const computedEditable =
      opts?.editable !== undefined
        ? opts.editable
        : kind === 'markdown' &&
          hasInlineUnsafeSyntax(raw, dialect) === undefined;
    const editabilityReason =
      opts?.editabilityReason ??
      (kind === 'markdown'
        ? hasInlineUnsafeSyntax(raw, dialect)
        : `opaque-${kind}`);

    units.push({
      editable: computedEditable,
      ...(editabilityReason ? { editabilityReason } : {}),
      endLine: endLineObj.lineNumber,
      endOffset: startLineObj.startOffset + raw.length,
      ...(opts?.headingLevel !== undefined
        ? { headingLevel: opts.headingLevel }
        : {}),
      ...(opts?.headingText !== undefined
        ? { headingText: opts.headingText }
        : {}),
      id,
      kind,
      raw,
      rawDigest,
      sectionPath,
      separatorAfter: sepParts.join(''),
      startLine: startLineObj.lineNumber,
      startOffset: startLineObj.startOffset,
    });
    return nextIdx;
  };

  // Preserve leading blank lines verbatim before the first unit when no frontmatter exists
  let leadingPrefix = '';
  if (!frontmatter) {
    while (idx < lines.length && lines[idx].text.trim() === '') {
      leadingPrefix += lines[idx].text + lines[idx].eol;
      idx += 1;
    }
  }

  while (idx < lines.length) {
    const cur = lines[idx];
    if (cur.text.trim() === '') {
      idx += 1;
      continue;
    }

    // 1. Fenced code block (must be checked BEFORE JSX/ESM/comments!)
    const fence = matchFenceOpen(cur.text);
    if (fence) {
      let endIdx = idx + 1;
      let closed = false;
      while (endIdx < lines.length) {
        if (matchFenceClose(lines[endIdx].text, fence)) {
          closed = true;
          break;
        }
        endIdx += 1;
      }
      if (!closed) {
        endIdx = lines.length - 1;
        diagnostics.push({
          code: 'unclosed-fence',
          line: cur.lineNumber,
          message: `Unclosed ${fence.char.repeat(fence.length)} code fence starting at line ${cur.lineNumber}`,
        });
      }
      idx = pushUnit('markdown', idx, endIdx, { editable: true });
      continue;
    }

    // 2. Standalone HTML comment
    if (isStandaloneHtmlCommentStart(cur.text)) {
      const res = scanHtmlCommentBlock(lines, idx);
      if (res.unbalanced) {
        diagnostics.push({
          code: 'unbalanced-html-comment',
          line: cur.lineNumber,
          message: `Unbalanced HTML comment starting at line ${cur.lineNumber}`,
        });
      }
      idx = pushUnit('html-comment', idx, res.endIndex, { editable: false });
      continue;
    }

    // 3. MDX ESM (`import` / `export`) and MDX JSX / comment islands (only in `mdx` dialect)
    if (dialect === 'mdx') {
      if (isMdxEsmStart(cur.text)) {
        const res = scanMdxEsmBlock(lines, idx);
        if (res.unbalanced) {
          diagnostics.push({
            code: 'unbalanced-mdx-esm',
            line: cur.lineNumber,
            message: `Unbalanced MDX import/export statement at line ${cur.lineNumber}`,
          });
        }
        idx = pushUnit('mdx-esm', idx, res.endIndex, { editable: false });
        continue;
      }
      if (isMdxCommentStart(cur.text)) {
        const res = scanMdxCommentBlock(lines, idx);
        if (res.unbalanced) {
          diagnostics.push({
            code: 'unbalanced-mdx-jsx',
            line: cur.lineNumber,
            message: `Unbalanced MDX comment starting at line ${cur.lineNumber}`,
          });
        }
        idx = pushUnit('mdx-jsx', idx, res.endIndex, { editable: false });
        continue;
      }
      const jsxOpen = parseTopLevelJsxOpenLine(cur.text);
      if (jsxOpen) {
        const res = scanMdxJsxBlock(lines, idx, jsxOpen);
        if (res.unbalanced) {
          diagnostics.push({
            code: 'unbalanced-mdx-jsx',
            line: cur.lineNumber,
            message: `Unbalanced MDX JSX block <${jsxOpen.tagName || 'Fragment'}> at line ${cur.lineNumber}`,
          });
        }
        idx = pushUnit('mdx-jsx', idx, res.endIndex, { editable: false });
        continue;
      }
    }

    // 4. Reference / footnote definitions
    if (isReferenceDefLine(cur.text)) {
      let endIdx = idx;
      while (endIdx + 1 < lines.length) {
        const nextLine = lines[endIdx + 1].text;
        if (isReferenceDefLine(nextLine) || /^(?: {2,}|\t)/.test(nextLine)) {
          endIdx += 1;
          continue;
        }
        break;
      }
      idx = pushUnit('reference-defs', idx, endIdx, { editable: false });
      continue;
    }

    // 5. ATX Heading
    const atx = isAtxHeading(cur.text);
    if (atx) {
      while (
        headingStack.length > 0 &&
        (headingStack.at(-1)?.level ?? 0) >= atx.level
      ) {
        headingStack.pop();
      }
      headingStack.push({ level: atx.level, text: atx.text });
      idx = pushUnit('markdown', idx, idx, {
        headingLevel: atx.level,
        headingText: atx.text,
      });
      continue;
    }

    // 6. Thematic break
    if (isThematicBreak(cur.text)) {
      idx = pushUnit('markdown', idx, idx);
      continue;
    }

    // 7. Blockquote
    if (/^ {0,3}>/.test(cur.text)) {
      let endIdx = idx;
      while (endIdx + 1 < lines.length) {
        const nextText = lines[endIdx + 1].text;
        if (nextText.trim() === '') break;
        if (
          /^ {0,3}>/.test(nextText) ||
          (!isListStart(nextText) && !isAtxHeading(nextText))
        ) {
          endIdx += 1;
          continue;
        }
        break;
      }
      idx = pushUnit('markdown', idx, endIdx);
      continue;
    }

    // 8. List / Task list (keeps loose lists and indented nested fences together in one unit)
    if (isListStart(cur.text)) {
      let endIdx = idx;
      let innerFence: { char: '`' | '~'; length: number } | null = null;
      let scan = idx + 1;
      while (scan < lines.length) {
        const t = lines[scan].text;
        if (innerFence) {
          endIdx = scan;
          if (matchFenceClose(t.trimStart(), innerFence)) innerFence = null;
          scan += 1;
          continue;
        }
        if (t.trim() === '') {
          // Peek ahead for loose list continuation
          let peek = scan + 1;
          while (peek < lines.length && lines[peek].text.trim() === '') {
            peek += 1;
          }
          if (
            peek < lines.length &&
            (isListStart(lines[peek].text) ||
              /^(?: {2,}|\t)/.test(lines[peek].text))
          ) {
            scan = peek;
            continue;
          }
          break;
        }
        const nestedFenceMatch = /^ {2,}(`{3,}|~{3,})/.exec(t);
        if (nestedFenceMatch) {
          innerFence = {
            char: nestedFenceMatch[1][0] as '`' | '~',
            length: nestedFenceMatch[1].length,
          };
          endIdx = scan;
          scan += 1;
          continue;
        }
        if (isListStart(t) || /^(?: {2,}|\t)/.test(t)) {
          endIdx = scan;
          scan += 1;
          continue;
        }
        // Lazy list continuation line if not starting another block
        if (
          !isAtxHeading(t) &&
          !isThematicBreak(t) &&
          !matchFenceOpen(t) &&
          !/^ {0,3}>/.test(t) &&
          !(
            dialect === 'mdx' &&
            (isMdxEsmStart(t) || parseTopLevelJsxOpenLine(t))
          )
        ) {
          endIdx = scan;
          scan += 1;
          continue;
        }
        break;
      }
      idx = pushUnit('markdown', idx, endIdx);
      continue;
    }

    // 9. GFM Table
    if (
      idx + 1 < lines.length &&
      isTableRow(cur.text) &&
      isTableSeparator(lines[idx + 1].text)
    ) {
      let endIdx = idx + 1;
      while (
        endIdx + 1 < lines.length &&
        lines[endIdx + 1].text.trim() !== '' &&
        isTableRow(lines[endIdx + 1].text)
      ) {
        endIdx += 1;
      }
      idx = pushUnit('markdown', idx, endIdx);
      continue;
    }

    // 10. 4-space indented code block
    if (/^(?: {4}|\t)/.test(cur.text)) {
      let endIdx = idx;
      let scan = idx + 1;
      while (scan < lines.length) {
        const t = lines[scan].text;
        if (/^(?: {4}|\t)/.test(t)) {
          endIdx = scan;
          scan += 1;
          continue;
        }
        if (t.trim() === '') {
          let peek = scan + 1;
          while (peek < lines.length && lines[peek].text.trim() === '') {
            peek += 1;
          }
          if (peek < lines.length && /^(?: {4}|\t)/.test(lines[peek].text)) {
            scan = peek;
            continue;
          }
          break;
        }
        break;
      }
      idx = pushUnit('markdown', idx, endIdx, {
        editable: false,
        editabilityReason: 'indented-code-block',
      });
      continue;
    }

    // 11. Paragraph or Setext heading
    let endIdx = idx;
    while (endIdx + 1 < lines.length) {
      const nextText = lines[endIdx + 1].text;
      if (nextText.trim() === '') break;
      const setext = isSetextUnderline(nextText);
      if (setext) {
        const headingText = lines
          .slice(idx, endIdx + 1)
          .map((l) => l.text.trim())
          .join(' ');
        while (
          headingStack.length > 0 &&
          (headingStack.at(-1)?.level ?? 0) >= setext
        ) {
          headingStack.pop();
        }
        headingStack.push({ level: setext, text: headingText });
        endIdx += 1;
        idx = pushUnit('markdown', idx, endIdx, {
          editable: false,
          editabilityReason: 'setext-heading',
          headingLevel: setext,
          headingText,
        });
        endIdx = -1;
        break;
      }
      if (
        matchFenceOpen(nextText) ||
        isAtxHeading(nextText) ||
        isThematicBreak(nextText) ||
        isListStart(nextText) ||
        /^ {0,3}>/.test(nextText) ||
        isStandaloneHtmlCommentStart(nextText) ||
        isReferenceDefLine(nextText) ||
        (dialect === 'mdx' &&
          (isMdxEsmStart(nextText) ||
            isMdxCommentStart(nextText) ||
            parseTopLevelJsxOpenLine(nextText) !== null))
      ) {
        break;
      }
      endIdx += 1;
    }
    if (endIdx !== -1) {
      idx = pushUnit('markdown', idx, endIdx);
    }
  }

  return {
    baseSourceSha256,
    bom,
    conventions,
    dialect,
    diagnostics,
    eol,
    frontmatter,
    leadingPrefix,
    source,
    trailingNewline,
    units,
  };
}

export function splitCommentOutsideQuotes(valuePart: string): {
  comment: string | undefined;
  rawValue: string;
} {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < valuePart.length; i += 1) {
    const ch = valuePart[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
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
    if (ch === '#' && (i === 0 || /\s/.test(valuePart[i - 1]))) {
      return {
        comment: valuePart.slice(i),
        rawValue: valuePart.slice(0, i).trimEnd(),
      };
    }
  }
  return { comment: undefined, rawValue: valuePart.trimEnd() };
}

export function unquoteScalar(raw: string): {
  quoteStyle: 'double' | 'none' | 'single';
  unclosed: boolean;
  value: string;
} {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    if (trimmed.length >= 2 && trimmed.endsWith('"')) {
      const inner = trimmed.slice(1, -1);
      const decoded = inner.replace(
        /\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([nrt"\\]))/g,
        (
          full,
          u4: string | undefined,
          x2: string | undefined,
          ch: string | undefined
        ) => {
          if (u4) return String.fromCharCode(Number.parseInt(u4, 16));
          if (x2) return String.fromCharCode(Number.parseInt(x2, 16));
          if (ch === 'n') return '\n';
          if (ch === 'r') return '\r';
          if (ch === 't') return '\t';
          if (ch === '"' || ch === '\\') return ch;
          return full;
        }
      );
      return {
        quoteStyle: 'double',
        unclosed: false,
        value: decoded,
      };
    }
    return { quoteStyle: 'double', unclosed: true, value: trimmed };
  }
  if (trimmed.startsWith("'")) {
    if (trimmed.length >= 2 && trimmed.endsWith("'")) {
      return {
        quoteStyle: 'single',
        unclosed: false,
        value: trimmed.slice(1, -1).replace(/''/g, "'"),
      };
    }
    return { quoteStyle: 'single', unclosed: true, value: trimmed };
  }
  return { quoteStyle: 'none', unclosed: false, value: trimmed };
}
