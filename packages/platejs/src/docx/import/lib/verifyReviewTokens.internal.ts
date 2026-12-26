import { type Descendant, isTextNode } from '../../../core';
import { parseCssColorToHex } from '../../internal/colors';
import {
  dequal,
  type EditorStateSchemaApi,
} from '../../internal/plateAdapter.internal';
import { canonicalizeValue } from './verifyReviewShared.internal';

export type TextMarksSig = Readonly<{
  color: string;
  fill: string;
  highlight: boolean;
  other: string;
}>;

export type InlineToken =
  | Readonly<{
      children: readonly InlineToken[];
      detail: string;
      kind: 'inline';
      type: string;
    }>
  | Readonly<{
      kind: 'text';
      marks: TextMarksSig;
      text: string;
    }>;

export const normalizeLatex = (value: string): string =>
  value.replaceAll(/\s+/g, '').replaceAll(/\{([A-Za-z0-9])\}/g, '$1');

export const canonicalColor = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();

  if (trimmed.length === 0) return '';

  return parseCssColorToHex(trimmed) ?? trimmed.toLowerCase();
};

export const canonicalAlign = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  if (value === 'end' || value === 'right') return 'right';
  if (value === 'center' || value === 'justify') return value;

  return '';
};

const INLINE_IGNORED_KEYS = new Set(['authored', 'children', 'id', 'type']);

const isLightHighlightHex = (hex: string): boolean => {
  if (hex.length !== 6 || hex === 'FFFFFF') return false;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);

  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
};

const textMarksOf = (record: Record<string, unknown>): TextMarksSig => {
  const otherParts: string[] = [];

  for (const key of Object.keys(record).sort()) {
    if (
      key === 'text' ||
      key === 'authored' ||
      key === 'color' ||
      key === 'backgroundColor' ||
      key === 'highlight'
    ) {
      continue;
    }
    const value = record[key];

    if (value === undefined || value === false) continue;
    otherParts.push(`${key}=${JSON.stringify(canonicalizeValue(value))}`);
  }

  return {
    color: canonicalColor(record.color),
    fill:
      canonicalColor(record.backgroundColor) ||
      (record.highlight === true ? '' : canonicalColor(record.highlight)),
    highlight: record.highlight === true,
    other: otherParts.join(';'),
  };
};

const textMarksMatch = (
  reviewMarks: TextMarksSig,
  wordMarks: TextMarksSig
): boolean => {
  if (
    reviewMarks.other !== wordMarks.other ||
    reviewMarks.color !== wordMarks.color
  ) {
    return false;
  }
  if (reviewMarks.highlight && reviewMarks.fill === '') {
    return wordMarks.highlight || isLightHighlightHex(wordMarks.fill);
  }

  return (
    reviewMarks.fill === wordMarks.fill &&
    reviewMarks.highlight === wordMarks.highlight
  );
};

export const inlineTokensMatch = (
  reviewTokens: readonly InlineToken[],
  wordTokens: readonly InlineToken[]
): boolean => {
  if (reviewTokens.length !== wordTokens.length) return false;
  for (let i = 0; i < reviewTokens.length; i += 1) {
    const a = reviewTokens[i];
    const b = wordTokens[i];

    if (a.kind !== b.kind) {
      return false;
    }
    if (a.kind === 'text' && b.kind === 'text') {
      if (a.text !== b.text || !textMarksMatch(a.marks, b.marks)) {
        return false;
      }
    } else if (
      a.kind === 'inline' &&
      b.kind === 'inline' &&
      (a.type !== b.type ||
        a.detail !== b.detail ||
        !inlineTokensMatch(a.children, b.children))
    ) {
      return false;
    }
  }

  return true;
};

export const createInlineTokenCollector = (
  editorSchema: EditorStateSchemaApi,
  generatedElementKeys: ReadonlySet<string>
) => {
  const inlinePropsOf = (record: Record<string, unknown>): string => {
    const payload: Record<string, unknown> = {};

    for (const key of Object.keys(record).sort()) {
      if (INLINE_IGNORED_KEYS.has(key) || generatedElementKeys.has(key)) {
        continue;
      }
      const value = record[key];

      if (value !== undefined) {
        payload[key] =
          key === 'latex' && typeof value === 'string'
            ? normalizeLatex(value)
            : canonicalizeValue(value);
      }
    }

    return Object.keys(payload).length > 0 ? JSON.stringify(payload) : '';
  };

  const collectInlines = (
    nodes: readonly Descendant[],
    out: InlineToken[] = []
  ): InlineToken[] => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        if (node.text.length === 0) continue;
        const marks = textMarksOf(node);
        const prev = out.at(-1);

        if (prev?.kind === 'text' && dequal(prev.marks, marks)) {
          out[out.length - 1] = {
            kind: 'text',
            marks,
            text: prev.text + node.text,
          };
        } else {
          out.push({
            kind: 'text',
            marks,
            text: node.text,
          });
        }
      } else if (editorSchema.isInline(node)) {
        out.push({
          children: editorSchema.isVoid(node)
            ? []
            : collectInlines(node.children),
          detail: inlinePropsOf(node),
          kind: 'inline',
          type: node.type,
        });
      }
    }

    return out;
  };

  return collectInlines;
};
