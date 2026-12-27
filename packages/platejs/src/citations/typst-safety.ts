import type { UnsafeTypstDirectiveMatch } from './citation-model';

const FORBIDDEN_TYPST_DIRECTIVES = new Set([
  'bibliography',
  'bytes',
  'cbor',
  'context',
  'csv',
  'eval',
  'for',
  'if',
  'image',
  'import',
  'include',
  'json',
  'let',
  'plugin',
  'read',
  'show',
  'std',
  'sys',
  'toml',
  'while',
  'xml',
  'yaml',
]);

const DANGEROUS_TYPST_CODE_CALL_REGEX =
  /\b(?:read|eval|plugin|image|json|csv|yaml|xml|toml|cbor|bytes|bibliography|import|include|std)\s*\(|\b(?:sys|std)\s*\./g;

/**
 * Scan compiled Typst source with markup-vs-code-mode awareness for unescaped
 * code-execution, code-block, control-flow, stdlib, or filesystem-read directives
 * (`#read`, `#eval`, `#import`, `#include`, `#plugin`, `#sys`, `#std`, `#image`,
 * `#json`/`#csv`/`#yaml`/`#xml`/`#toml`/`#cbor`/`#bytes`, `#bibliography`, `#let`,
 * `#if`/`#for`/`#while`/`#show`/`#context`, `#{`, `#(`, or nested code-mode calls
 * inside `#fn(...)` / `#set ...(...)`). Smart quotes `"` in markup mode do NOT
 * mask directives; only real code-mode string literals and raw backticks are skipped.
 */
export function findUnsafeTypstDirectives(
  typstSource: string
): readonly UnsafeTypstDirectiveMatch[] {
  const matches: UnsafeTypstDirectiveMatch[] = [];
  const len = typstSource.length;

  const skipComment = (pos: number): number => {
    if (typstSource.startsWith('//', pos)) {
      const nl = typstSource.indexOf('\n', pos + 2);
      return nl === -1 ? len : nl + 1;
    }
    if (typstSource.startsWith('/*', pos)) {
      let depth = 1;
      let i = pos + 2;
      while (i < len && depth > 0) {
        if (typstSource.startsWith('/*', i)) {
          depth += 1;
          i += 2;
        } else if (typstSource.startsWith('*/', i)) {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      return i;
    }
    return pos;
  };

  const skipRawBackticks = (pos: number): number => {
    let ticks = 0;
    while (pos + ticks < len && typstSource.charAt(pos + ticks) === '`') {
      ticks += 1;
    }
    const closing = '`'.repeat(ticks);
    const endIdx = typstSource.indexOf(closing, pos + ticks);
    return endIdx === -1 ? len : endIdx + ticks;
  };

  const scanCodeArguments = (openParenPos: number): number => {
    let i = openParenPos + 1;
    let depth = 1;
    let codeBuf = '';
    const codeBufStart = openParenPos + 1;

    while (i < len && depth > 0) {
      const ch = typstSource.charAt(i);
      if (typstSource.startsWith('//', i) || typstSource.startsWith('/*', i)) {
        const next = skipComment(i);
        codeBuf += ' '.repeat(next - i);
        i = next;
        continue;
      }
      if (ch === '"') {
        const strStart = i;
        codeBuf += '"';
        i += 1;
        let closed = false;
        while (i < len) {
          const sc = typstSource.charAt(i);
          if (sc === '\\' && i + 1 < len) {
            codeBuf += '  ';
            i += 2;
            continue;
          }
          if (sc === '"') {
            codeBuf += '"';
            i += 1;
            closed = true;
            break;
          }
          codeBuf += ' ';
          i += 1;
        }
        if (!closed) {
          matches.push({ directive: 'unclosed-string', index: strStart });
        }
        continue;
      }
      if (ch === '`') {
        const next = skipRawBackticks(i);
        codeBuf += ' '.repeat(next - i);
        i = next;
        continue;
      }
      if (ch === '[') {
        // Nested content block inside code arguments: scan its interior as markup
        const contentStart = i + 1;
        let contentDepth = 1;
        let j = contentStart;
        while (j < len && contentDepth > 0) {
          const cc = typstSource.charAt(j);
          if (cc === '\\' && j + 1 < len) {
            j += 2;
            continue;
          }
          if (cc === '`') {
            j = skipRawBackticks(j);
            continue;
          }
          if (cc === '[') contentDepth += 1;
          else if (cc === ']') contentDepth -= 1;
          j += 1;
        }
        scanMarkupRange(contentStart, Math.max(contentStart, j - 1));
        codeBuf += ' '.repeat(j - i);
        i = j;
        continue;
      }
      if (ch === '{') {
        matches.push({ directive: '{', index: i });
        codeBuf += ch;
        i += 1;
        continue;
      }
      if (ch === '(') {
        depth += 1;
        codeBuf += ch;
        i += 1;
        continue;
      }
      if (ch === ')') {
        depth -= 1;
        if (depth > 0) codeBuf += ch;
        i += 1;
        continue;
      }
      codeBuf += ch;
      i += 1;
    }

    DANGEROUS_TYPST_CODE_CALL_REGEX.lastIndex = 0;
    let codeMatch = DANGEROUS_TYPST_CODE_CALL_REGEX.exec(codeBuf);
    while (codeMatch !== null) {
      matches.push({
        directive: codeMatch[0].trim(),
        index: codeBufStart + codeMatch.index,
      });
      codeMatch = DANGEROUS_TYPST_CODE_CALL_REGEX.exec(codeBuf);
    }

    return i;
  };

  const scanMarkupRange = (start: number, end: number): void => {
    let i = start;
    while (i < end) {
      const ch = typstSource.charAt(i);
      if (ch === '\\' && i + 1 < end) {
        i += 2;
        continue;
      }
      if (typstSource.startsWith('//', i) || typstSource.startsWith('/*', i)) {
        i = Math.min(end, skipComment(i));
        continue;
      }
      if (ch === '`') {
        i = Math.min(end, skipRawBackticks(i));
        continue;
      }
      if (ch !== '#') {
        i += 1;
        continue;
      }

      const hashPos = i;
      const nextCh = i + 1 < end ? typstSource.charAt(i + 1) : '';
      if (nextCh === '{' || nextCh === '(') {
        matches.push({ directive: `#${nextCh}`, index: hashPos });
        if (nextCh === '(') {
          i = Math.min(end, scanCodeArguments(i + 1));
        } else {
          i += 2;
        }
        continue;
      }

      // Parse `#ident` or dotted `#a.b.c`
      let nameEnd = i + 1;
      while (
        nameEnd < end &&
        /[A-Za-z0-9_.-]/.test(typstSource.charAt(nameEnd))
      ) {
        nameEnd += 1;
      }
      const rawName = typstSource.slice(i + 1, nameEnd);
      if (rawName.length === 0) {
        i += 1;
        continue;
      }

      const segments = rawName.split('.').filter(Boolean);
      const forbiddenSegment = segments.find((seg) =>
        FORBIDDEN_TYPST_DIRECTIVES.has(seg)
      );
      if (forbiddenSegment) {
        matches.push({ directive: `#${rawName}`, index: hashPos });
        i = nameEnd;
        continue;
      }

      // `#set target(...)`: scan the code-mode target & its parenthesized arguments
      if (rawName === 'set') {
        let cursor = nameEnd;
        while (cursor < end && /[ \t]/.test(typstSource.charAt(cursor))) {
          cursor += 1;
        }
        const targetStart = cursor;
        while (
          cursor < end &&
          /[A-Za-z0-9_.-]/.test(typstSource.charAt(cursor))
        ) {
          cursor += 1;
        }
        const targetName = typstSource.slice(targetStart, cursor);
        if (
          targetName
            .split('.')
            .some((seg) => FORBIDDEN_TYPST_DIRECTIVES.has(seg))
        ) {
          matches.push({ directive: `#set ${targetName}`, index: hashPos });
        }
        if (cursor < end && typstSource.charAt(cursor) === '(') {
          i = Math.min(end, scanCodeArguments(cursor));
          continue;
        }
        i = cursor;
        continue;
      }

      // Allowed call `#fn(...)` — scan its code-mode arguments
      if (nameEnd < end && typstSource.charAt(nameEnd) === '(') {
        i = Math.min(end, scanCodeArguments(nameEnd));
        continue;
      }

      i = nameEnd;
    }
  };

  scanMarkupRange(0, len);
  return matches;
}
