import {
  matchFenceClose,
  matchFenceOpen,
  stripCommonMarkCodeSpans,
} from './markdown';
import { parseGitSourceDocument } from './parse';
import type {
  ExtractedHeading,
  ExtractedLink,
  ExtractedLinksAndHeadings,
  ParseGitSourceOptions,
  RepoLinkIssue,
  RepoLinkValidationResult,
  ValidateRepoLinksInput,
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

    // Extract single-line and multiline balanced Markdown links `[label](\n./target\n)` after CommonMark code-span stripping
    {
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
    }

    // Extract single-line and multiline HTML / MDX href & src attributes (including JSX string expressions) strictly inside each opening tag
    const withoutInlineCode = codeStripped;
    {
      let pos = 0;
      while (pos < withoutInlineCode.length) {
        const openIdx = withoutInlineCode.indexOf('<', pos);
        if (openIdx === -1) break;
        const tagMatch = /^<([A-Za-z][A-Za-z0-9._:-]*)(?=[\s/>])/.exec(
          withoutInlineCode.slice(openIdx)
        );
        if (!tagMatch) {
          pos = openIdx + 1;
          continue;
        }
        const tag = tagMatch[1].toLowerCase();
        // Scan to the matching `>` of this opening tag, respecting quotes and JSX `{...}`
        let cur = openIdx + tagMatch[0].length;
        let quote: '"' | "'" | null = null;
        let braceDepth = 0;
        let closeIdx = -1;
        while (cur < withoutInlineCode.length) {
          const ch = withoutInlineCode[cur];
          if (quote) {
            if (ch === '\\') {
              cur += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'") {
            quote = ch;
          } else if (ch === '{') {
            braceDepth += 1;
          } else if (ch === '}' && braceDepth > 0) {
            braceDepth -= 1;
          } else if (ch === '>' && braceDepth === 0) {
            closeIdx = cur;
            break;
          }
          cur += 1;
        }
        if (closeIdx === -1) {
          pos = openIdx + 1;
          continue;
        }
        const tagText = withoutInlineCode.slice(openIdx, closeIdx + 1);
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
  }

  return { headings, links };
}

function normalizePosixPath(pathStr: string): string | null {
  if (pathStr.includes('\0') || pathStr.includes('\\')) return null;
  const parts = pathStr.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function safeDecodeUriSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Deterministic offline validator for relative links, image assets, `#anchor` heading slugs,
 * unsafe schemes, `.mdx` extension leaks, and `../` repo-root traversal.
 */
export function validateRepoLinks(
  input: ValidateRepoLinksInput
): RepoLinkValidationResult {
  const { content, dialect, filePath, forbidExtensionLinks, repoFiles } = input;
  const normalizedSelf = normalizePosixPath(filePath);
  const currentDir =
    normalizedSelf && normalizedSelf.includes('/')
      ? normalizedSelf.slice(0, normalizedSelf.lastIndexOf('/'))
      : '';

  const extracted = extractMarkdownLinksAndHeadings(content, {
    dialect,
    filePath,
  });

  const normalizedRepo = new Map<string, string>();
  for (const [k, v] of Object.entries(repoFiles)) {
    const nk = normalizePosixPath(k);
    if (nk !== null) normalizedRepo.set(nk, v);
  }
  if (normalizedSelf !== null) {
    normalizedRepo.set(normalizedSelf, content);
  }

  const headingsCache = new Map<string, Set<string>>();
  const getHeadingSlugs = (targetPath: string): Set<string> => {
    const cached = headingsCache.get(targetPath);
    if (cached) return cached;
    const targetContent = normalizedRepo.get(targetPath);
    if (targetContent === undefined) return new Set();
    const res = extractMarkdownLinksAndHeadings(targetContent, {
      filePath: targetPath,
    });
    const set = new Set(res.headings.map((h) => h.slug));
    headingsCache.set(targetPath, set);
    return set;
  };

  const issues: RepoLinkIssue[] = [];
  let checkedLinks = 0;

  for (const link of extracted.links) {
    const dest = link.destination.trim();
    if (!dest) continue;

    // External safe schemes skipped offline
    if (/^(?:https?|mailto|tel):/i.test(dest)) continue;
    checkedLinks += 1;

    // Reject dangerous URI schemes
    if (/^(?:javascript|data|vbscript|file):/i.test(dest)) {
      issues.push({
        code: 'unsafe-scheme',
        destination: dest,
        line: link.line,
        message: `Unsafe link scheme in "${dest}"`,
      });
      continue;
    }

    // Check URL-encoded traversal or backslashes/nulls
    const decoded = safeDecodeUriSegment(dest);
    if (
      decoded.includes('\0') ||
      decoded.includes('\\') ||
      (/(?:^|\/)\.\.(?:\/|$)/.test(decoded) &&
        normalizePosixPath(
          dest.startsWith('/')
            ? decoded.slice(1).split(/[?#]/)[0]
            : `${currentDir ? `${currentDir}/` : ''}${decoded.split(/[?#]/)[0]}`
        ) === null)
    ) {
      issues.push({
        code: 'path-traversal',
        destination: dest,
        line: link.line,
        message: `Link "${dest}" escapes repository root`,
      });
      continue;
    }

    const hashIdx = dest.indexOf('#');
    const pathAndQuery = hashIdx === -1 ? dest : dest.slice(0, hashIdx);
    const rawAnchor = hashIdx === -1 ? null : dest.slice(hashIdx + 1);
    const anchor =
      rawAnchor !== null ? safeDecodeUriSegment(rawAnchor).toLowerCase() : null;
    const rawPathPart = pathAndQuery.split('?')[0];
    const pathPart = safeDecodeUriSegment(rawPathPart);

    // Same-file anchor
    if (!pathPart) {
      if (anchor !== null && normalizedSelf !== null) {
        const slugs = getHeadingSlugs(normalizedSelf);
        if (!slugs.has(anchor)) {
          issues.push({
            code: 'broken-anchor',
            destination: dest,
            line: link.line,
            message: `Heading anchor "#${anchor}" not found in ${filePath}`,
          });
        }
      }
      continue;
    }

    const joined = pathPart.startsWith('/')
      ? pathPart.slice(1)
      : currentDir
        ? `${currentDir}/${pathPart}`
        : pathPart;
    const resolved = normalizePosixPath(joined);
    if (resolved === null) {
      issues.push({
        code: 'path-traversal',
        destination: dest,
        line: link.line,
        message: `Link "${dest}" escapes repository root`,
      });
      continue;
    }

    if (
      forbidExtensionLinks &&
      (resolved.endsWith('.mdx') || resolved.endsWith('.md'))
    ) {
      issues.push({
        code: 'extension-leak',
        destination: dest,
        line: link.line,
        message: `Clean-URL docs link "${dest}" leaks raw file extension`,
      });
    }

    const candidates = [
      resolved,
      `${resolved}.mdx`,
      `${resolved}.md`,
      `${resolved}/index.mdx`,
      `${resolved}/index.md`,
    ];
    const matchedPath = candidates.find((c) => normalizedRepo.has(c));
    if (!matchedPath) {
      issues.push({
        code: 'broken-file',
        destination: dest,
        line: link.line,
        message: `Target file "${resolved}" not found in repository`,
      });
      continue;
    }

    if (
      anchor !== null &&
      (matchedPath.endsWith('.md') || matchedPath.endsWith('.mdx'))
    ) {
      const slugs = getHeadingSlugs(matchedPath);
      if (!slugs.has(anchor)) {
        issues.push({
          code: 'broken-anchor',
          destination: dest,
          line: link.line,
          message: `Heading anchor "#${anchor}" not found in ${matchedPath}`,
        });
      }
    }
  }

  return {
    checkedLinks,
    issues,
    ok: issues.length === 0,
  };
}
