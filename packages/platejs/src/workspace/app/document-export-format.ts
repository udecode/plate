import { type Editor, isElementNode, valueOf } from '../../core';
import {
  hasDangerousCsvFormulaLead,
  quoteCsvField,
} from '../../internal/edge-csv';
import { nodeText } from '../value-utils.internal';

/** Options configuring filename sanitization helpers. */
export type WorkspaceExportFilenameOptions = Readonly<{
  /** Fallback stem used when the title is empty or strips to nothing (default `'untitled'`). */
  fallback?: string;
}>;

/** Options configuring `serializeWorkspaceCsv`. */
export type WorkspaceCsvSerializeOptions = Readonly<{
  /** Prefix spreadsheet formula-lead cells (`=`, `+`, `-`, `@`, `|`, and bidi/zero-width/unicode-space bypasses) with `'` per OWASP CWE-1236 (default `true`). */
  formulaSafe?: boolean;
}>;

/** Options configuring `buildWorkspaceExportHtmlDocument`. */
export type WorkspaceHtmlDocumentOptions = Readonly<{
  /** CSS `color-scheme` meta value (default `'light'`). */
  colorScheme?: 'dark' | 'light' | 'light dark';
  /** Additional raw `<style>` CSS (escaped against `</style>` breakout). */
  inlineCss?: string;
  /** Document language attribute (default `'en'`). */
  lang?: string;
  /** Optional `http:` / `https:` stylesheet URLs to link in `<head>` (unsafe schemes are dropped). */
  stylesheetUrls?: readonly string[];
  /** Optional HTML `<title>` text (escaped automatically). */
  title?: string;
}>;

const MAX_FILENAME_STEM_LENGTH = 100;
const UNSAFE_FILENAME_CHARS_RE = /[<>:"/\\|?*;]+/gu;
const WHITESPACE_RUN_RE = /\s+/gu;
const EDGE_PUNCTUATION_RE = /^[.\s_-]+|[.\s_-]+$/gu;
const NON_ASCII_RE = /[^\u0020-\u007E]+/gu;
const RFC5987_EXTRA_ENCODE_RE = /[!'()*]/gu;

const stripControlChars = (value: string): string => {
  let out = '';

  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    out += code <= 0x1f || code === 0x7f ? ' ' : ch;
  }

  return out;
};

const escapeRegExp = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const escapeInlineCss = (css: string) =>
  css.replaceAll(/<\/(style)/giu, '<\\/$1');

const parseSafeStylesheetUrl = (href: string): string | null => {
  try {
    const parsed = new URL(href.trim());

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    return parsed.href;
  } catch {
    return null;
  }
};

const normalizeExtension = (extension: string) =>
  extension.replace(/^\.+/u, '').trim().toLowerCase();

const encodeRfc5987Value = (value: string) =>
  encodeURIComponent(value).replaceAll(
    RFC5987_EXTRA_ENCODE_RE,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );

/** Sanitizes a document title into a safe download filename stem. */
export const sanitizeExportStem = (
  title: string | null | undefined,
  options: Readonly<{ extension?: string; fallback?: string }> = {}
): string => {
  let cleaned = (title ?? '').normalize('NFC').trim();

  if (options.extension) {
    const ext = normalizeExtension(options.extension);

    if (ext) {
      cleaned = cleaned.replace(
        new RegExp(`\\.${escapeRegExp(ext)}$`, 'iu'),
        ''
      );
    }
  }

  cleaned = stripControlChars(cleaned)
    .replaceAll(UNSAFE_FILENAME_CHARS_RE, ' ')
    .replaceAll(WHITESPACE_RUN_RE, ' ')
    .trim()
    .replaceAll(EDGE_PUNCTUATION_RE, '');

  const truncated = Array.from(cleaned)
    .slice(0, MAX_FILENAME_STEM_LENGTH)
    .join('')
    .replaceAll(EDGE_PUNCTUATION_RE, '');

  return truncated || options.fallback || 'untitled';
};

/** Sanitizes a document title into a safe filename with the given extension. */
export const sanitizeExportFilename = (
  title: string | null | undefined,
  extension: string,
  options: WorkspaceExportFilenameOptions = {}
): string => {
  const ext = normalizeExtension(extension);
  const stem = sanitizeExportStem(title, {
    extension: ext,
    fallback: options.fallback,
  });

  return ext ? `${stem}.${ext}` : stem;
};

export const sanitizeRawExportFilename = (
  raw: string,
  expectedExtension?: string,
  options: WorkspaceExportFilenameOptions = {}
): string => {
  let leaf = '';

  for (const part of raw.replaceAll('\\', '/').split('/')) {
    if (part) leaf = part;
  }

  const candidate = leaf || raw;

  if (expectedExtension) {
    return sanitizeExportFilename(candidate, expectedExtension, options);
  }

  const dot = candidate.lastIndexOf('.');

  if (dot > 0 && dot < candidate.length - 1) {
    const ext = candidate.slice(dot + 1).replaceAll(/[^a-z0-9]/giu, '');

    if (ext) {
      return sanitizeExportFilename(candidate.slice(0, dot), ext, options);
    }
  }

  return sanitizeExportStem(candidate, options);
};

/** Builds an RFC 6266 / RFC 5987 `Content-Disposition` attachment header. */
export const buildExportContentDisposition = (
  title: string | null | undefined,
  extension: string,
  options: WorkspaceExportFilenameOptions = {}
): string => {
  const ext = normalizeExtension(extension);
  const unicodeFilename = sanitizeExportFilename(title, ext, options);
  const asciiStem = sanitizeExportStem(
    sanitizeExportStem(title, {
      extension: ext,
      fallback: options.fallback,
    }).replaceAll(NON_ASCII_RE, ' '),
    { extension: ext, fallback: options.fallback }
  );
  const asciiFilename = ext ? `${asciiStem}.${ext}` : asciiStem;

  if (asciiFilename === unicodeFilename) {
    return `attachment; filename="${asciiFilename}"`;
  }

  return `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeRfc5987Value(unicodeFilename)}`;
};

/** Extracts and sanitizes a filename from a `Content-Disposition` response header. */
export const parseExportContentDispositionFilename = (
  header: string | null | undefined
): string | null => {
  if (!header) return null;

  let raw: string | null = null;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/iu.exec(header);

  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim());
      if (decoded) raw = decoded;
    } catch {
      // Fall through to plain filename parameter.
    }
  }

  if (!raw) {
    const quotedMatch = /filename\s*=\s*"([^"\r\n]+)"/iu.exec(header);

    if (quotedMatch?.[1]?.trim()) {
      raw = quotedMatch[1].trim();
    } else {
      const unquotedMatch = /filename\s*=\s*([^;\r\n]+)/iu.exec(header);
      raw = unquotedMatch?.[1]?.trim() || null;
    }
  }

  return raw ? sanitizeRawExportFilename(raw) : null;
};

/** Serializes the active editor document and schema identity into JSON. */
export const serializeWorkspaceDocumentJson = (
  editor: Editor,
  options: Readonly<{ pretty?: boolean; title?: string | null }> = {}
): string =>
  JSON.stringify(
    {
      document: valueOf(editor),
      schema: { id: editor.state.schema.id },
      title: options.title ?? null,
    },
    null,
    options.pretty === false ? undefined : 2
  );

/** Extracts CSV rows from top-level editor tables, or falls back to a `Content` column of non-empty blocks. */
export const extractWorkspaceDocumentCsvRows = (editor: Editor): string[][] => {
  const rows: string[][] = [];
  const { children } = valueOf(editor);
  const tableNodes = children.filter(
    (node) => isElementNode(node) && node.type === 'table'
  );

  if (tableNodes.length > 0) {
    for (const table of tableNodes) {
      if (!isElementNode(table)) continue;

      for (const tr of table.children) {
        const cells = isElementNode(tr) ? tr.children : [];
        rows.push(cells.map((cell) => nodeText(cell)));
      }
    }

    return rows;
  }

  rows.push(['Content']);

  for (const node of children) {
    const text = nodeText(node).trim();

    if (text) rows.push([text]);
  }

  return rows;
};

/**
 * Serializes string rows into RFC-4180 CSV backed by Plate's shared OWASP CWE-1236
 * formula-lead guard (`formulaSafe` defaults to `true`).
 */
export const serializeWorkspaceCsv = (
  rows: ReadonlyArray<readonly string[]>,
  options: WorkspaceCsvSerializeOptions = {}
): string => {
  const formulaSafe = options.formulaSafe ?? true;

  return rows
    .map((row) =>
      row
        .map((cell) => {
          const safeCell =
            formulaSafe &&
            hasDangerousCsvFormulaLead(cell, {
              includePipe: true,
              skipBidiAndZeroWidth: true,
              skipUnicodeSpaces: true,
            })
              ? `'${cell}`
              : cell;

          return quoteCsvField(safeCell);
        })
        .join(',')
    )
    .join('\r\n');
};

/** Wraps rendered static editor HTML in a neutral standalone HTML document shell with zero external CDN requests by default. */
export const buildWorkspaceExportHtmlDocument = (
  editorHtml: string,
  options: WorkspaceHtmlDocumentOptions = {}
): string => {
  const lang = options.lang ?? 'en';
  const colorScheme = options.colorScheme ?? 'light';
  const stylesheetLinks = (options.stylesheetUrls ?? [])
    .map(parseSafeStylesheetUrl)
    .filter((href): href is string => href !== null)
    .map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`);
  const titleTag = options.title?.trim()
    ? `<title>${escapeHtml(options.title.trim())}</title>`
    : '';
  const safeInlineCss = options.inlineCss?.trim()
    ? escapeInlineCss(options.inlineCss)
    : '';

  return [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(lang)}">`,
    '  <head>',
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <meta name="color-scheme" content="${escapeHtml(colorScheme)}" />`,
    ...(titleTag ? [`    ${titleTag}`] : []),
    ...(safeInlineCss ? [`    <style>\n${safeInlineCss}\n    </style>`] : []),
    ...stylesheetLinks.map((tag) => `    ${tag}`),
    '  </head>',
    '  <body>',
    `    ${editorHtml}`,
    '  </body>',
    '</html>',
  ].join('\n');
};

/**
 * Sends a JSON POST request to a PDF export endpoint, throws on non-OK HTTP responses,
 * and returns the resulting `Blob` plus any sanitized `Content-Disposition` filename.
 */
export const fetchWorkspacePdfExport = async (
  url: string,
  body: Readonly<Record<string, unknown>>,
  fetchImpl: typeof fetch = fetch
): Promise<Readonly<{ blob: Blob; filename?: string }>> => {
  const res = await fetchImpl(url, {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  });

  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as {
      error?: string;
      message?: string;
    } | null;

    throw new Error(
      payload?.message ?? payload?.error ?? 'Failed to export PDF'
    );
  }

  const filename =
    parseExportContentDispositionFilename(
      res.headers.get('content-disposition')
    ) ?? undefined;

  return {
    blob: await res.blob(),
    ...(filename ? { filename } : {}),
  };
};
