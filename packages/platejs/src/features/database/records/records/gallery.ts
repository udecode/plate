import type { BasesEvaluatedRow, BasesGalleryConfig } from './bases-types';
import {
  firstPresentField,
  readProjectedRowField,
  resolveRowLabel,
} from './projection';
import { formatFormulaScalar } from './scalars';

/** Structured payload carrying `coverUrl`, `fields`, `id`, `row`, `title` for the records formula and workbook engine. */
export type GalleryCardItem = Readonly<{
  coverUrl: string | null;
  fields: ReadonlyArray<Readonly<{ key: string; value: string }>>;
  id: string;
  row: BasesEvaluatedRow;
  title: string;
}>;

/** Structured payload carrying `aspectRatio`, `cards`, `fit` for the records formula and workbook engine. */
export type GalleryProjection = Readonly<{
  aspectRatio: '1:1' | '16:9' | '4:3';
  cards: readonly GalleryCardItem[];
  fit: 'contain' | 'cover';
}>;

/**
 * Validates Gallery cover URLs via `new URL`, permitting only safe `http:`,
 * `https:`, or clean same-origin root-relative paths while rejecting
 * `javascript:`, `data:`, `vbscript:`, protocol-relative `//`, `/\`, and
 * ASCII control characters.
 */
export function sanitizeGalleryUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
  if (trimmed.startsWith('/')) {
    try {
      const parsed = new URL(trimmed, 'https://local.invalid');
      if (parsed.origin !== 'https://local.invalid') return null;
      const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (normalized.startsWith('//') || normalized.startsWith('/\\')) {
        return null;
      }
      return normalized;
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/** Projects gallery view from `rows`, `config` into a view-ready structure for the records formula and workbook engine. */
export function projectGalleryView(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesGalleryConfig
): GalleryProjection {
  const aspectRatio = config?.aspectRatio ?? '16:9';
  const fit = config?.fit ?? 'cover';
  const coverField =
    config?.coverField ??
    firstPresentField(rows, ['cover', 'image', 'thumbnail', 'avatar']);

  const cards: GalleryCardItem[] = rows.map((row) => {
    const coverRaw = readProjectedRowField(row, coverField);
    const coverUrl = sanitizeGalleryUrl(formatFormulaScalar(coverRaw));
    const fields: Array<{ key: string; value: string }> = [];
    for (const [k, v] of Object.entries(row.values)) {
      if (k === coverField || k === 'file.name') continue;
      const text = formatFormulaScalar(v);
      if (text) fields.push({ key: k, value: text });
    }
    return {
      coverUrl,
      fields,
      id: row.id,
      row,
      title: resolveRowLabel(row),
    };
  });

  return {
    aspectRatio,
    cards,
    fit,
  };
}
