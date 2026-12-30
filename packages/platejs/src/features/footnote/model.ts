import {
  type Editor,
  editorOf,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  pluginOptions,
  span,
  type Transaction,
} from '../../core';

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

/** Configurable plugin store state for `FootnotePlugin`. */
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

export function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

/** Indexed footnote reference or definition entry with its assigned ordinal. */
export interface FootnoteIndexEntry<T extends ElementNode> {
  readonly key: NodeKey;
  readonly node: T;
  readonly pos: number;
  readonly root?: string;
}

/** Document-wide index of ordered footnote references, definitions, and lookup maps. */
export interface FootnoteIndex {
  readonly definitions: ReadonlyArray<
    FootnoteIndexEntry<FootnoteDefinitionElement>
  >;
  readonly orderedRefs: readonly string[];
  readonly references: ReadonlyArray<FootnoteIndexEntry<FootnoteElement>>;
  readonly used: Set<string>;
}

export function collectFootnoteIndex(
  target: Editor | Transaction,
  root?: string
): FootnoteIndex {
  const editor = editorOf(target);
  const referenceType =
    pluginOptions<{ readonly type?: string }>(editor, 'footnote')?.type ??
    'footnoteReference';
  const definitions: Array<FootnoteIndexEntry<FootnoteDefinitionElement>> = [];
  const references: Array<FootnoteIndexEntry<FootnoteElement>> = [];
  const orderedRefs: string[] = [];
  const used = new Set<string>();
  const seenRefs = new Set<string>();

  const { doc } = target.state;
  const normRoot = root === 'main' ? undefined : root;
  const size = doc.size(normRoot);
  if (size > 0) {
    for (const [key, at, node] of doc.nodes(span(0, size, normRoot))) {
      if (!isElementNode(node)) continue;
      const ref = extractFootnoteRef(node);
      if (ref) used.add(ref);
      if (
        node.type === referenceType ||
        (referenceType === 'footnoteReference' && node.type === 'footnote')
      ) {
        references.push({
          key,
          node: node as FootnoteElement,
          pos: at.pos,
          ...(normRoot !== undefined ? { root: normRoot } : {}),
        });
        if (ref && !seenRefs.has(ref)) {
          seenRefs.add(ref);
          orderedRefs.push(ref);
        }
      } else if (isFootnoteDefinitionType(node.type)) {
        definitions.push({
          key,
          node: node as FootnoteDefinitionElement,
          pos: at.pos,
          ...(normRoot !== undefined ? { root: normRoot } : {}),
        });
      }
    }
  }

  for (const def of definitions) {
    const ref = extractFootnoteRef(def.node);
    if (ref && !seenRefs.has(ref)) {
      seenRefs.add(ref);
      orderedRefs.push(ref);
    }
  }

  return { definitions, orderedRefs, references, used };
}

export function collectFootnoteRefsFromNodes(
  nodes: readonly NodeJSON[],
  referenceType = 'footnoteReference'
): Set<string> {
  const refs = new Set<string>();
  const walk = (list: readonly NodeJSON[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      if (
        node.type === referenceType ||
        (referenceType === 'footnoteReference' && node.type === 'footnote')
      ) {
        const ref = extractFootnoteRef(node);
        if (ref) refs.add(ref);
      }
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return refs;
}
