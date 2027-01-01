import {
  countLinesBefore,
  findFencedLines,
  stripCommonMarkCodeSpans,
} from './markdown';
import { findJsxTagClose } from './mdx-scanners';
import { parseGitSourceDocument } from './parse';
import type {
  ExtractedHeading,
  ExtractedLink,
  ExtractedLinksAndHeadings,
  GitSourceUnit,
  ParseGitSourceOptions,
} from './types';

/**
 * GitHub-compatible heading slugger: strips inline Markdown, preserves Unicode letters/digits
 * and consecutive hyphens (`a - b` -> `a---b`), and deduplicates against `usedSlugs`.
 */
export function githubSlug(heading: string, usedSlugs?: Set<string>): string {
  const base = heading
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replaceAll(/`([^`]*)`/g, '$1')
    .replaceAll(/<[^>]+>/g, '')
    .replaceAll(/(^|\s)(__?)([^\s_](?:[^_]*[^\s_])?)\2(?=\s|$)/g, '$1$3')
    .replaceAll(/[*~]/g, '')
    .trim()
    .toLowerCase()
    .replaceAll(' ', '-')
    .replaceAll(/[^\p{L}\p{N}_-]/gu, '');
  let slug = base;
  for (let count = 1; usedSlugs?.has(slug); count += 1) {
    slug = `${base}-${count}`;
  }
  usedSlugs?.add(slug);
  return slug;
}

/** A link in the text of a unit. Its line is counted at `at`. */
type Found = Omit<ExtractedLink, 'line'> & { at: number };
type Closes = ReadonlyMap<number, number>;

/** Where each bracket closes. An escaped one does not count. */
function pairBrackets(text: string): Closes {
  const closes = new Map<number, number>();
  const open: Record<string, number[]> = { ')': [], ']': [] };
  for (const { 0: mark, index } of text.matchAll(/\\[^]|[()[\]]/g)) {
    if (mark === '(') open[')'].push(index);
    else if (mark === '[') open[']'].push(index);
    else {
      const from = open[mark]?.pop();
      if (from !== undefined) closes.set(from, index);
    }
  }
  return closes;
}
/** Reads the `(target "title")` of a link. */
function readTarget(text: string, open: number, closes: Closes) {
  const angled = /\(\s*<([^>]*)>[^)]*\)/y;
  angled.lastIndex = open;
  const [all, target] = angled.exec(text) ?? [];
  const start = text.slice(open + 1).search(/\S/) + open + 1;
  if (all !== undefined && target.trim()) {
    const from = start + 1;
    return { close: open + all.length - 1, from, to: from + target.length };
  }
  const close = closes.get(open);
  if (close === undefined || text[start] === '<') return null;
  let to = start;
  while (to < close && !/\s/.test(text[to])) {
    if (text[to] === '\\') to += 2;
    else to = ((text[to] === '(' && closes.get(to)) || to) + 1;
  }
  return { close, from: start, to };
}
/** Finds `[label](target)`, also over several lines. `prose` is `text` with spaces in place of inline code. */
function findMarkdownLinks(text: string, prose: string): readonly Found[] {
  const found: Found[] = [];
  const closes = pairBrackets(prose);
  const marker = /\\[^]|!?\[/g;
  let match = marker.exec(prose);
  for (; match; match = marker.exec(prose)) {
    const { 0: mark, index: at } = match;
    const open = (closes.get(at + mark.length - 1) ?? Infinity) + 1;
    const target = prose[open] === '(' && readTarget(prose, open, closes);
    if (!target) continue;
    const { close, from, to } = target;
    const destination = text.slice(from, to).trim();
    const kind = mark === '[' ? 'markdown-link' : 'markdown-image';
    const raw = text.slice(at, close + 1);
    if (destination) found.push({ at, destination, kind, raw });
    marker.lastIndex = close + 1;
  }
  return found;
}

const URL_ATTRIBUTE =
  /\b(href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*(?:"([^"]+)"|'([^']+)'|`([^`$\r\n]+)`)\s*\})/g;
const TAG_KINDS: Record<string, ExtractedLink['kind']> = {
  'a href': 'html-a',
  'img src': 'html-img',
};
/** Finds the `href` and `src` of HTML and JSX tags. */
function findTagLinks(text: string, prose: string): readonly Found[] {
  const found: Found[] = [];
  const tag = /<([a-z][\w.:-]*)(?=[\s/>])/gi;
  let match = tag.exec(prose);
  for (; match; match = tag.exec(prose)) {
    const from = tag.lastIndex;
    const close = findJsxTagClose(prose, from);
    if (close < 0) continue;
    for (const attribute of text.slice(from, close).matchAll(URL_ATTRIBUTE)) {
      const { 0: raw, 1: name, index } = attribute;
      const destination = attribute.slice(2).find(Boolean)?.trim();
      const kind = TAG_KINDS[`${match[1]} ${name}`.toLowerCase()] ?? 'mdx-prop';
      if (destination) found.push({ at: from + index, destination, kind, raw });
    }
    tag.lastIndex = close + 1;
  }
  return found;
}

function readReferenceDefs({
  raw: text,
  startLine,
}: GitSourceUnit): readonly ExtractedLink[] {
  return text.split(/\r?\n/).flatMap((raw, index) => {
    const [, angled, plain] =
      /^ {0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|([^\s]+))/.exec(raw) ?? [];
    const destination = angled ?? plain;
    if (!destination) return [];
    const line = startLine + index;
    return {
      destination: destination.trim(),
      kind: 'reference-def',
      line,
      raw,
    };
  });
}

/**
 * Extracts GitHub-slugged headings and Markdown/HTML/MDX links outside fenced and inline code.
 */
export function extractMarkdownLinksAndHeadings(
  source: string,
  options?: ParseGitSourceOptions
): ExtractedLinksAndHeadings {
  const headings: ExtractedHeading[] = [];
  const links: ExtractedLink[] = [];
  const usedSlugs = new Set<string>();
  for (const unit of parseGitSourceDocument(source, options).units) {
    const { headingLevel, headingText, kind, raw, startLine } = unit;
    if (['frontmatter', 'html-comment', 'mdx-esm'].includes(kind)) continue;
    if (headingLevel !== undefined && headingText !== undefined) {
      headings.push({
        level: headingLevel,
        line: startLine,
        slug: githubSlug(headingText, usedSlugs),
        text: headingText,
      });
    }
    if (kind === 'reference-defs') links.push(...readReferenceDefs(unit));
    const isCode = unit.editabilityReason === 'indented-code-block';
    if (isCode || kind === 'reference-defs') continue;
    const lines = raw.split(/\r?\n/);
    const isFenced = findFencedLines(lines, true);
    const text = lines
      .map((line, index) => (isFenced[index] ? '' : line))
      .join('\n');
    const prose = stripCommonMarkCodeSpans(text);
    const found = [
      ...findMarkdownLinks(text, prose),
      ...findTagLinks(text, prose),
    ];
    for (const { at, ...link } of found) {
      links.push({ ...link, line: startLine + countLinesBefore(text, at) });
    }
  }
  return { headings, links };
}
