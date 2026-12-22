import type { StructuredData } from 'fumadocs-core/mdx-plugins';

export type DocsSearchLocale = 'cn' | 'en';

export type DocsSearchApiAnchorsArtifact = {
  inputSha256: string;
  urls: string[];
};

export const DOCS_SEARCH_LOCALES = ['en', 'cn'] as const;

export const DOCS_SEARCH_INDEX_FILES: Record<DocsSearchLocale, string> = {
  cn: 'docs-search-index-cn.json',
  en: 'docs-search-index-en.json',
};

export const DOCS_SEARCH_API_ANCHORS_FILE = 'docs-search-api-anchors.json';

export function isDocsSearchLocale(value: string): value is DocsSearchLocale {
  return value === 'en' || value === 'cn';
}

const FENCE_OPEN_REGEX = /^\s*(`{3,}|~{3,})/;
const MARKDOWN_HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const MARKDOWN_LINE_BREAK_REGEX = /\r?\n/;
const MDX_ESM_LINE_REGEX = /^\s*(?:import|export)\s+/;
const JSX_TAG_REGEX =
  /<\/?[A-Z][A-Za-z0-9._-]*(?:\s+(?:[^>"'{]|\{[^}]*\}|"[^"]*"|'[^']*')*)?\s*\/?>/g;
const JSX_COMMENT_REGEX = /\{\/\*[\s\S]*?\*\/\}/g;
const EXCESS_NEWLINES_REGEX = /\n{3,}/g;
const INLINE_JSX_TAG_REGEX = /<\/?[A-Z][A-Za-z0-9._-]*(?:\s+[^>]*)?\/?>/g;
const MARKDOWN_TABLE_ROW_REGEX = /^\s*\|(.+)\|\s*$/;
const MARKDOWN_TABLE_SEPARATOR_REGEX =
  /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function parseMarkdownTableCells(line: string): string[] | null {
  const match = MARKDOWN_TABLE_ROW_REGEX.exec(line);
  if (!match) return null;

  const cells: string[] = [];
  let current = '';

  for (let i = 0; i < match[1].length; i += 1) {
    const ch = match[1][i];

    if (ch === '\\' && match[1][i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }

    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  cells.push(current.trim());

  const nonEmpty = cells.filter(Boolean);

  return nonEmpty.length > 0 ? nonEmpty : null;
}

export function sanitizeMdxForSearch(markdown: string): string {
  const lines = markdown.split(MARKDOWN_LINE_BREAK_REGEX);
  const output: string[] = [];
  let activeFenceChar: string | null = null;
  let activeFenceLength = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_OPEN_REGEX.exec(line);

    if (fenceMatch) {
      const marker = fenceMatch[1];

      if (!activeFenceChar) {
        activeFenceChar = marker[0];
        activeFenceLength = marker.length;
      } else if (
        marker.startsWith(activeFenceChar) &&
        marker.length >= activeFenceLength &&
        line.trim().length === marker.length
      ) {
        activeFenceChar = null;
        activeFenceLength = 0;
      }

      output.push(line);
      continue;
    }

    if (activeFenceChar) {
      output.push(line);
      continue;
    }

    if (MDX_ESM_LINE_REGEX.test(line)) {
      continue;
    }

    const cleanedLine = line
      .replace(JSX_COMMENT_REGEX, '')
      .replace(JSX_TAG_REGEX, ' ')
      .trimEnd();

    if (MARKDOWN_TABLE_SEPARATOR_REGEX.test(cleanedLine)) {
      continue;
    }

    const tableCells = parseMarkdownTableCells(cleanedLine);

    if (tableCells) {
      output.push(`- ${tableCells.join(' · ')}`);
      continue;
    }

    output.push(cleanedLine);
  }

  return output.join('\n').replace(EXCESS_NEWLINES_REGEX, '\n\n').trim();
}

export function getMarkdownHeadings(
  markdown: string
): Array<{ depth: number; text: string }> {
  const headings: Array<{ depth: number; text: string }> = [];
  let activeFenceChar: string | null = null;
  let activeFenceLength = 0;

  for (const line of markdown.split(MARKDOWN_LINE_BREAK_REGEX)) {
    const fenceMatch = FENCE_OPEN_REGEX.exec(line);

    if (fenceMatch) {
      const marker = fenceMatch[1];

      if (!activeFenceChar) {
        activeFenceChar = marker[0];
        activeFenceLength = marker.length;
      } else if (
        marker.startsWith(activeFenceChar) &&
        marker.length >= activeFenceLength &&
        line.trim().length === marker.length
      ) {
        activeFenceChar = null;
        activeFenceLength = 0;
      }

      continue;
    }

    if (activeFenceChar) continue;

    const match = MARKDOWN_HEADING_REGEX.exec(line);

    if (match) {
      headings.push({
        depth: match[1].length,
        text: match[2],
      });
    }
  }

  return headings;
}

export function cleanStructuredData(
  data: StructuredData,
  pageTitle?: string
): StructuredData {
  const seenHeadingIds = new Set<string>();
  const seenHeadingTexts = new Set<string>(
    pageTitle ? [pageTitle.trim().toLowerCase()] : []
  );
  const headings: StructuredData['headings'] = [];

  for (const heading of data.headings) {
    const cleaned = heading.content.replace(INLINE_JSX_TAG_REGEX, '').trim();
    const normalizedText = cleaned.toLowerCase();

    if (
      !cleaned ||
      seenHeadingIds.has(heading.id) ||
      seenHeadingTexts.has(normalizedText)
    ) {
      continue;
    }

    seenHeadingIds.add(heading.id);
    seenHeadingTexts.add(normalizedText);
    headings.push({
      ...heading,
      content: cleaned,
    });
  }

  const contents: StructuredData['contents'] = [];

  for (const item of data.contents) {
    const cleaned = item.content.replace(INLINE_JSX_TAG_REGEX, '').trim();

    if (!cleaned) continue;

    contents.push({
      ...item,
      content: cleaned,
    });
  }

  return {
    contents,
    headings,
  };
}
