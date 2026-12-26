import {
  childrenGet,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type Path,
  pluginOptions,
  type Transaction,
  valueGet,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';

/** Controls how footnote references and definitions derive their displayed label. */
export type FootnoteNumbering = 'document' | 'literal' | 'page';

/** Formatting style applied to derived sequential footnote ordinals. */
export type FootnoteNumberingFormat =
  | 'decimal'
  | 'lower-alpha'
  | 'lower-roman'
  | 'symbol'
  | 'upper-alpha'
  | 'upper-roman';

/** Configurable plugin store state for `BaseFootnotePlugin`. */
export type FootnotePluginState = {
  numbering: FootnoteNumbering;
  numberingFormat: FootnoteNumberingFormat;
};

/** Options for renumbering footnotes. */
export type RenumberFootnotesOptions = {
  allowSynced?: boolean;
  preserveNamed?: boolean;
  reorderDefinitions?: boolean;
};

/** Configuration options for the inline footnote plugin. */
export interface FootnotePluginOptions {
  readonly component?: unknown;
  readonly dataTransferFormats?: ReadonlyArray<
    Readonly<Record<string, unknown>>
  >;
  readonly initialState?: Partial<FootnotePluginState>;
  readonly numbering?: FootnoteNumbering;
  readonly numberingFormat?: FootnoteNumberingFormat;
  readonly render?: Readonly<
    { readonly readsDocument?: boolean } & Record<string, unknown>
  >;
  readonly slots?: Readonly<Record<string, unknown>>;
  readonly type?: string;
}

/** Configuration options for the footnote definition block plugin. */
export interface FootnoteDefinitionPluginOptions {
  readonly component?: unknown;
  readonly initialState?: Readonly<Record<string, unknown>>;
  readonly slots?: Readonly<Record<string, unknown>>;
}

/** Anchor identifier linking a footnote reference to its definition. */
export type FootnoteAnchor = Readonly<{
  id: string;
  target?: string;
}>;

/** Input options for inserting a new footnote reference and definition. */
export type FootnoteInsertInput = Readonly<{
  focusDefinition?: boolean;
  ref?: string;
}>;

/** Inline void element node referencing a footnote definition by ref or ID. */
export type FootnoteElement = ElementNode & {
  readonly footnoteId?: string;
  readonly ref?: string;
  readonly type: 'footnote' | 'footnoteReference';
};

/** End-matter block element node holding the body of a footnote definition. */
export type FootnoteDefinitionElement = ElementNode & {
  readonly footnoteId?: string;
  readonly ref?: string;
  readonly type: 'footnote_definition' | 'footnoteDefinition';
};

const FOOTNOTE_SYMBOLS = ['*', '†', '‡', '§', '‖', '¶'] as const;

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

function formatAlphaOrdinal(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  let remaining = ordinal;
  let result = '';
  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCharCode(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }
  return result;
}

function formatRomanOrdinal(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }
  let remaining = ordinal;
  let result = '';
  for (const [value, numeral] of ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }
  return result;
}

/** Format a 1-based footnote ordinal using the configured typographic format. */
export function formatFootnoteOrdinal(
  ordinal: number,
  format: FootnoteNumberingFormat
): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  switch (format) {
    case 'lower-alpha': {
      return formatAlphaOrdinal(ordinal);
    }
    case 'upper-alpha': {
      return formatAlphaOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanOrdinal(ordinal).toUpperCase();
    }
    case 'symbol': {
      const idx = (ordinal - 1) % FOOTNOTE_SYMBOLS.length;
      const repeat = Math.floor((ordinal - 1) / FOOTNOTE_SYMBOLS.length) + 1;
      return FOOTNOTE_SYMBOLS[idx].repeat(repeat);
    }
    default: {
      return String(ordinal);
    }
  }
}

export function isFootnoteDefinitionType(type: string): boolean {
  return type === 'footnoteDefinition' || type === 'footnote_definition';
}

export function isNonBlankFootnoteRef(
  ref: string | null | undefined
): ref is string {
  return typeof ref === 'string' && ref.trim().length > 0;
}

export function extractFootnoteRef(node: ElementNode): string {
  if (typeof node.ref === 'string' && node.ref.length > 0) return node.ref;
  if (typeof node.footnoteId === 'string' && node.footnoteId.length > 0) {
    return node.footnoteId;
  }
  return '';
}

export function nextFootnoteRef(used: ReadonlySet<string>): string {
  let n = 1;
  while (used.has(String(n))) n += 1;
  return String(n);
}

export const resolveFootnoteTxEditor = (tx: Transaction): Editor | undefined =>
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (getTxDraft(tx)?.params.editor as Editor | undefined);

export function collectFootnoteIndexFromNodes(
  nodes: readonly Descendant[],
  editor?: Editor,
  includeDeleted = false
): {
  used: Set<string>;
  readonly definitions: Array<readonly [FootnoteDefinitionElement, Path]>;
  readonly orderedRefs: string[];
  readonly references: Array<readonly [FootnoteElement, Path]>;
} {
  const definitions: Array<readonly [FootnoteDefinitionElement, Path]> = [];
  const references: Array<readonly [FootnoteElement, Path]> = [];
  const orderedRefs: string[] = [];
  const used = new Set<string>();
  const seenRefs = new Set<string>();
  const records =
    editor &&
    (EDITOR_INTERNALS.get(editor)?.getActiveTransaction?.()?.getValue()
      .records ??
      valueGet(editor).records);
  const verdicts = Object.values(records?.['authored-verdicts'] ?? {});

  const referenceType =
    (editor &&
      pluginOptions<{ readonly type?: string }>(editor, 'footnote')?.type) ??
    'footnoteReference';
  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      const key = extractFootnoteRef(node);
      if (key) used.add(key);
      if (
        !includeDeleted &&
        Array.isArray(node.authored) &&
        node.authored.some(
          (mark) =>
            mark.kind === 'delete' &&
            !verdicts.some(
              (v) => v.change === mark.change && v.verdict === 'reject'
            )
        )
      ) {
        walk(node.children, path);
        continue;
      }
      if (
        node.type === referenceType ||
        (referenceType === 'footnoteReference' && node.type === 'footnote')
      ) {
        references.push([node as FootnoteElement, path]);
        const ref = extractFootnoteRef(node);
        if (ref && !seenRefs.has(ref)) {
          seenRefs.add(ref);
          orderedRefs.push(ref);
        }
      } else if (isFootnoteDefinitionType(node.type)) {
        definitions.push([node as FootnoteDefinitionElement, path]);
      }
      walk(node.children, path);
    }
  };

  walk(nodes, []);
  for (const [def] of definitions) {
    const ref = extractFootnoteRef(def);
    if (ref && !seenRefs.has(ref)) {
      seenRefs.add(ref);
      orderedRefs.push(ref);
    }
  }

  return { definitions, orderedRefs, references, used };
}

export function collectFootnoteIndex(
  editor: Editor,
  root?: string
): {
  readonly definitions: Array<readonly [FootnoteDefinitionElement, Path]>;
  readonly orderedRefs: string[];
  readonly references: Array<readonly [FootnoteElement, Path]>;
} {
  return collectFootnoteIndexFromNodes(childrenGet(editor, root), editor);
}
