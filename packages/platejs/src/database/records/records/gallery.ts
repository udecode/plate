import { hasControlCharacter } from '../../../internal/engine-kit';
import type { BasesEvaluatedRow, BasesGalleryConfig } from './bases-types';
import { fieldOf, readProjectedRowField, resolveRowLabel } from './projection';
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

const LOCAL = 'https://local.invalid';
/** A browser reads `//` and `/\\` at the start as another host. */
const OTHER_HOST = /^\/[/\\]/;
/**
 * Validates Gallery cover URLs via `new URL`, permitting only safe `http:`,
 * `https:`, or clean same-origin root-relative paths while rejecting
 * `javascript:`, `data:`, `vbscript:`, protocol-relative `//`, `/\`, and
 * ASCII control characters.
 */
export function sanitizeGalleryUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || hasControlCharacter(raw)) return null;
  const text = raw.trim();
  const isLocal = text.startsWith('/');
  if (OTHER_HOST.test(text)) return null;
  try {
    const url = new URL(text, isLocal ? LOCAL : undefined);
    if (!isLocal) return /^https?:$/.test(url.protocol) ? url.href : null;
    const path = `${url.pathname}${url.search}${url.hash}`;
    return url.origin !== LOCAL || OTHER_HOST.test(path) ? null : path;
  } catch {
    return null;
  }
}

/** Projects gallery view from `rows`, `config` into a view-ready structure for the records formula and workbook engine. */
export function projectGalleryView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesGalleryConfig = {}
): GalleryProjection {
  const { aspectRatio = '16:9', fit = 'cover' } = config;
  const coverField = fieldOf(rows, 'gallery', 'coverField', config.coverField);
  const cards = rows.map((row) => {
    const cover = formatFormulaScalar(readProjectedRowField(row, coverField));
    return {
      coverUrl: sanitizeGalleryUrl(cover),
      fields: Object.entries(row.values).flatMap(([key, raw]) => {
        const value = formatFormulaScalar(raw);
        const isShown = value && key !== coverField && key !== 'file.name';
        return isShown ? [{ key, value }] : [];
      }),
      id: row.id,
      row,
      title: resolveRowLabel(row),
    };
  });
  return { aspectRatio, cards, fit };
}
