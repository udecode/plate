const STRUCTURAL_NEWLINE_AFTER_RE =
  /^(?:\\r\\n|\\n|\r|\n|[-*+]\s|\d+[.)]\s|#{1,6}\s|>\s|\||```|~~~|---)/;

/**
 * Unescapes double-escaped `\n` / `\r\n` sequences that LLMs sometimes emit in
 * tool-call JSON strings while preserving fenced code blocks, inline code
 * spans, math spans, double backslashes, and Windows paths.
 */
export const normalizeEscapedAIEditNewlines = (
  text: string,
  options?: Readonly<{ structuralOnly?: boolean }>
): string => {
  if (!text.includes('\\n') && !text.includes('\\r\\n')) return text;

  const hasRealNewline = text.includes('\n');
  const structuralOnly = options?.structuralOnly === true;
  let out = '';
  let i = 0;
  let prevConvertedNewline = false;

  while (i < text.length) {
    // Preserve real fenced code blocks verbatim when the string already uses real newlines.
    if (hasRealNewline && (i === 0 || text[i - 1] === '\n')) {
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(text.slice(i));

      if (fenceMatch?.[1]) {
        const fence = fenceMatch[1];
        const fenceChar = fence[0];
        const closeRe = new RegExp(
          `\\n {0,3}${fenceChar}{${fence.length},}[ \\t]*(?=\\n|$)`
        );
        const closeMatch = closeRe.exec(text.slice(i + fence.length));

        if (closeMatch) {
          const end =
            i + fence.length + closeMatch.index + closeMatch[0].length;

          out += text.slice(i, end);
          i = end;
          prevConvertedNewline = false;
          continue;
        }
      }
    }

    // Preserve inline backtick code spans verbatim (skip double-escaped fences at line start).
    if (text[i] === '`') {
      let ticks = 0;

      while (text[i + ticks] === '`') ticks += 1;

      const atLineStart = out.length === 0 || out.endsWith('\n');
      const isEscapedFence = !hasRealNewline && atLineStart && ticks >= 3;

      if (!isEscapedFence) {
        const closing = '`'.repeat(ticks);
        let closeIdx = text.indexOf(closing, i + ticks);

        while (
          closeIdx !== -1 &&
          (text[closeIdx - 1] === '`' || text[closeIdx + ticks] === '`')
        ) {
          closeIdx = text.indexOf(closing, closeIdx + 1);
        }

        if (closeIdx !== -1) {
          const inner = text.slice(i + ticks, closeIdx);

          if (!inner.includes('\n')) {
            out += text.slice(i, closeIdx + ticks);
            i = closeIdx + ticks;
            prevConvertedNewline = false;
            continue;
          }
        }
      }

      out += text.slice(i, i + ticks);
      i += ticks;
      prevConvertedNewline = false;
      continue;
    }

    // Preserve inline/block math spans (`$...$` / `$$...$$`) so LaTeX like `\neq` stays intact.
    if (text[i] === '$' && (i === 0 || text[i - 1] !== '\\')) {
      const delim = text[i + 1] === '$' ? '$$' : '$';
      const closeIdx = text.indexOf(delim, i + delim.length);

      if (closeIdx !== -1) {
        const inner = text.slice(i + delim.length, closeIdx);

        if (!inner.includes('\n') && !STRUCTURAL_NEWLINE_AFTER_RE.test(inner)) {
          out += text.slice(i, closeIdx + delim.length);
          i = closeIdx + delim.length;
          prevConvertedNewline = false;
          continue;
        }
      }
    }

    if (text[i] === '\\') {
      let run = 0;

      while (text[i + run] === '\\') run += 1;

      if (run % 2 === 0) {
        out += text.slice(i, i + run);
        i += run;
        prevConvertedNewline = false;
        continue;
      }

      if (run > 1) {
        out += text.slice(i, i + run - 1);
        i += run - 1;
        prevConvertedNewline = false;
      }

      const seqLen = text.startsWith('\\r\\n', i)
        ? 4
        : text.startsWith('\\n', i)
          ? 2
          : 0;

      if (seqLen > 0) {
        const after = text.slice(i + seqLen);
        const prevOut = out.at(-1) ?? '';
        const isDriveColon =
          prevOut === ':' &&
          out.length >= 2 &&
          /[a-zA-Z]/.test(out.at(-2) ?? '') &&
          (out.length === 2 || !/[a-zA-Z0-9_]/.test(out.at(-3) ?? ''));
        const lineStartIdx = out.lastIndexOf('\n') + 1;
        const currentLine = out.slice(lineStartIdx);
        const isStructural =
          seqLen === 4 ||
          prevConvertedNewline ||
          after.length === 0 ||
          STRUCTURAL_NEWLINE_AFTER_RE.test(after);
        const isDoubleEscapedProseBreak =
          !structuralOnly &&
          !hasRealNewline &&
          !isDriveColon &&
          (/^ {0,3}(?:`{3,}|~{3,})/.test(currentLine) ||
            !/^[a-z]/.test(after) ||
            /[\s.!?:;)\]}'"`]/.test(prevOut));

        if (isStructural || isDoubleEscapedProseBreak) {
          out += '\n';
          i += seqLen;
          prevConvertedNewline = true;
          continue;
        }
      }
    }

    out += text[i];
    i += 1;
    prevConvertedNewline = false;
  }

  return out;
};
