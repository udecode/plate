import {
  matchFenceClose,
  matchFenceOpen,
  stripCommonMarkCodeSpans,
} from './markdown';
import { findJsxTagClose } from './mdx-scanners';
import { parseGitSourceDocument } from './parse';
import type {
  ExtractedHeading,
  ExtractedLink,
  ExtractedLinksAndHeadings,
  ParseGitSourceOptions,
} from './types';

/**
 * GitHub-compatible heading slugger: strips inline Markdown, preserves Unicode letters/digits
 * and consecutive hyphens (`a - b` -> `a---b`), and deduplicates against `usedSlugs`.
 */
export function githubSlug(heading: string, usedSlugs?: Set<string>): string {
  const plain = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(^|\s)__([^\s_](?:[^_]*[^\s_])?)__(?=\s|$)/g, '$1$2')
    .replace(/(^|\s)_([^\s_](?:[^_]*[^\s_])?)_(?=\s|$)/g, '$1$2')
    .replace(/(?:^|\s)[*~]+|[*~]+(?=\s|$)/g, (m) =>
      m.startsWith(' ') || m.startsWith('\t') ? m[0] : ''
    )
    .replace(/[*~]/g, '')
    .trim()
    .toLowerCase();

  let base = '';
  for (const ch of plain) {
    if (ch === ' ' || ch === '-') {
      base += '-';
    } else if (/[\p{L}\p{N}_]/u.test(ch)) {
      base += ch;
    }
  }

  if (!usedSlugs) return base;
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  let suffix = 1;
  while (usedSlugs.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  usedSlugs.add(unique);
  return unique;
}

/**
 * Extracts GitHub-slugged headings and Markdown/HTML/MDX links outside fenced and inline code.
 */
export function extractMarkdownLinksAndHeadings(
  source: string,
  options?: ParseGitSourceOptions
): ExtractedLinksAndHeadings {
  const parsed = parseGitSourceDocument(source, options);
  const headings: ExtractedHeading[] = [];
  const links: ExtractedLink[] = [];
  const usedSlugs = new Set<string>();

  for (const unit of parsed.units) {
    if (
      unit.kind === 'frontmatter' ||
      unit.kind === 'html-comment' ||
      unit.kind === 'mdx-esm'
    ) {
      continue;
    }

    if (unit.headingLevel !== undefined && unit.headingText !== undefined) {
      headings.push({
        level: unit.headingLevel,
        line: unit.startLine,
        slug: githubSlug(unit.headingText, usedSlugs),
        text: unit.headingText,
      });
    }

    if (unit.kind === 'reference-defs') {
      const refLines = unit.raw.split(/\r?\n/);
      for (let i = 0; i < refLines.length; i += 1) {
        const m = /^ {0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|([^\s]+))/.exec(
          refLines[i]
        );
        if (m) {
          links.push({
            destination: (m[1] ?? m[2] ?? '').trim(),
            kind: 'reference-def',
            line: unit.startLine + i,
            raw: refLines[i],
          });
        }
      }
      continue;
    }

    const unitLines = unit.raw.split(/\r?\n/);
    let fence: { char: '`' | '~'; length: number } | null = null;
    const nonFencedLines: string[] = [];
    for (const line of unitLines) {
      if (fence) {
        if (matchFenceClose(line.trimStart(), fence)) fence = null;
        nonFencedLines.push('');
        continue;
      }
      const opened = matchFenceOpen(line.trimStart());
      if (opened) {
        fence = opened;
        nonFencedLines.push('');
        continue;
      }
      if (unit.editabilityReason === 'indented-code-block') {
        nonFencedLines.push('');
        continue;
      }
      nonFencedLines.push(line);
    }

    const joined = nonFencedLines.join('\n');
    const codeStripped = stripCommonMarkCodeSpans(joined);
    const lineAtOffset = (offset: number): number => {
      let count = 0;
      for (let k = 0; k < offset && k < joined.length; k += 1) {
        if (joined[k] === '\n') count += 1;
      }
      return unit.startLine + count;
    };

    // Single-line and multiline balanced Markdown links `[label](\n./target\n)` after code-span stripping.
    let i = 0;
    while (i < codeStripped.length) {
      const ch = codeStripped[i];
      if (ch === '\\' && i + 1 < codeStripped.length) {
        i += 2;
        continue;
      }
      const isImage = ch === '!' && codeStripped[i + 1] === '[';
      if (ch === '[' || isImage) {
        const start = i;
        const bracketStart = isImage ? i + 1 : i;
        let j = bracketStart + 1;
        let depth = 1;
        while (j < codeStripped.length && depth > 0) {
          if (codeStripped[j] === '\\') {
            j += 2;
            continue;
          }
          if (codeStripped[j] === '[') depth += 1;
          else if (codeStripped[j] === ']') depth -= 1;
          j += 1;
        }
        if (depth === 0 && codeStripped[j] === '(') {
          let k = j + 1;
          while (
            k < codeStripped.length &&
            (codeStripped[k] === ' ' ||
              codeStripped[k] === '\t' ||
              codeStripped[k] === '\n' ||
              codeStripped[k] === '\r')
          ) {
            k += 1;
          }
          if (codeStripped[k] === '<') {
            const closeAngle = codeStripped.indexOf('>', k + 1);
            if (closeAngle !== -1) {
              const destination = joined.slice(k + 1, closeAngle).trim();
              const closeParen = codeStripped.indexOf(')', closeAngle + 1);
              if (closeParen !== -1 && destination.length > 0) {
                links.push({
                  destination,
                  kind: isImage ? 'markdown-image' : 'markdown-link',
                  line: lineAtOffset(start),
                  raw: joined.slice(start, closeParen + 1),
                });
                i = closeParen + 1;
                continue;
              }
            }
          } else {
            let parenDepth = 1;
            const destStart = k;
            let destEnd = -1;
            while (k < codeStripped.length && parenDepth > 0) {
              const c = codeStripped[k];
              if (c === '\\') {
                k += 2;
                continue;
              }
              if (c === '(') parenDepth += 1;
              else if (c === ')') {
                parenDepth -= 1;
                if (parenDepth === 0) {
                  if (destEnd === -1) destEnd = k;
                  break;
                }
              } else if (
                (c === ' ' || c === '\t' || c === '\n' || c === '\r') &&
                parenDepth === 1 &&
                destEnd === -1
              ) {
                destEnd = k;
              }
              k += 1;
            }
            if (parenDepth === 0 && destEnd !== -1) {
              const destination = joined.slice(destStart, destEnd).trim();
              if (destination.length > 0) {
                links.push({
                  destination,
                  kind: isImage ? 'markdown-image' : 'markdown-link',
                  line: lineAtOffset(start),
                  raw: joined.slice(start, k + 1),
                });
              }
              i = k + 1;
              continue;
            }
          }
        }
      }
      i += 1;
    }

    // HTML / MDX href & src attributes (including JSX string expressions) strictly inside each opening tag.
    let pos = 0;
    while (pos < codeStripped.length) {
      const openIdx = codeStripped.indexOf('<', pos);
      if (openIdx === -1) break;
      const tagMatch = /^<([A-Za-z][A-Za-z0-9._:-]*)(?=[\s/>])/.exec(
        codeStripped.slice(openIdx)
      );
      if (!tagMatch) {
        pos = openIdx + 1;
        continue;
      }
      const tag = tagMatch[1].toLowerCase();
      const closeIdx = findJsxTagClose(
        codeStripped,
        openIdx + tagMatch[0].length
      );
      if (closeIdx === -1) {
        pos = openIdx + 1;
        continue;
      }
      const tagText = codeStripped.slice(openIdx, closeIdx + 1);
      for (const attrMatch of tagText.matchAll(
        /\b(href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*(?:"([^"]+)"|'([^']+)'|`([^`$\r\n]+)`)\s*\})/g
      )) {
        const attr = attrMatch[1];
        const dest = (
          attrMatch[2] ??
          attrMatch[3] ??
          attrMatch[4] ??
          attrMatch[5] ??
          attrMatch[6] ??
          ''
        ).trim();
        if (!dest) continue;
        const kind: ExtractedLink['kind'] =
          tag === 'a' && attr === 'href'
            ? 'html-a'
            : tag === 'img' && attr === 'src'
              ? 'html-img'
              : 'mdx-prop';
        links.push({
          destination: dest,
          kind,
          line: lineAtOffset(openIdx + (attrMatch.index ?? 0)),
          raw: attrMatch[0],
        });
      }
      pos = closeIdx + 1;
    }
  }

  return { headings, links };
}
