import type { DOMElementSpecHint, DOMLeafSpecHint } from './facets';
import * as RV from './render-values';
import type { ElementNode, Path, TextNode } from './types';

/** Default semantic HTML tag mapping for built-in boolean leaf marks. */
export const LEAF_MARK_TAGS: ReadonlyArray<readonly [string, string]> =
  /*#__PURE__*/
  Object.entries({
    code: 'code',
    bold: 'strong',
    italic: 'em',
    underline: 'u',
    strikethrough: 's',
    superscript: 'sup',
    subscript: 'sub',
    highlight: 'mark',
  });

const SIMPLE_LEAF_MARK_KEYS =
  /*#__PURE__*/
  new Set(LEAF_MARK_TAGS.map(([k]) => k));

/** Returns true when a text leaf has no active marks (or only simple boolean marks when `allowMarks` is true). */
export function isPlainTextLeaf(
  leaf: Readonly<Record<string, unknown>>,
  allowMarks = false
): boolean {
  for (const key in leaf) {
    if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
    const value = leaf[key];
    if (value === undefined || value === false) continue;
    if (!allowMarks || value !== true || !SIMPLE_LEAF_MARK_KEYS.has(key)) {
      return false;
    }
  }
  return true;
}

/** Block phrasing tags whose children are serialized in inline context. */
export const BLOCK_PHRASING_TAGS =
  /*#__PURE__*/
  RV.words('p h1 h2 h3 h4 h5 h6');

/** Text-leaf decoration span describing a mark, inline replace, or inline widget. */
export interface LeafDecorationSpan {
  readonly anchorOffset: number;
  readonly atomic?: boolean;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
  readonly key?: string;
  readonly kind?: 'mark' | 'replace' | 'widget';
  readonly render?: () => unknown;
  readonly side?: number;
}

/** First-writer non-overlapping arbitration for inline replace intervals, sorted by start offset. */
export function resolveInlineReplaceWinners<
  T extends { readonly end: number; readonly start: number },
>(replaces: readonly T[]): T[] {
  const winners: T[] = [];
  for (const item of replaces) {
    if (item.end <= item.start) continue;
    let overlaps = false;
    for (const prev of winners) {
      if (item.start < prev.end && item.end > prev.start) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) winners.push(item);
  }
  winners.sort((a, b) => a.start - b.start || a.end - b.end);
  return winners;
}

/** Custom element, leaf, and text decoration callbacks for HTML serialization. */
export interface HtmlRenderSpec {
  readonly decorateTextLeaf?: ((
    text: TextNode,
    path: Path
  ) => readonly LeafDecorationSpan[]) & {
    readonly isActive?: () => boolean;
  };
  readonly element?: (
    element: ElementNode,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path,
    readOnly?: boolean
  ) => DOMLeafSpecHint;
  readonly renderText?: (
    rawText: string,
    spans: readonly LeafDecorationSpan[],
    commentIds: Set<string>
  ) => string;
}
