import {
  type Block,
  blocksIn,
  chainAt,
  correctionFacet,
  covered,
  type Doc,
  type Editor,
  editorOf,
  type EditorState,
  elementOf,
  type ElementNode,
  ends,
  type FacetNode,
  inputFacet,
  isElementNode,
  lifecycleFacet,
  type NodeJSON,
  type NodeKey,
  pluginOptions,
  type Point,
  point,
  provide,
  rangeOf,
  type Reader,
  select,
  type Selection,
  type SlotComponent,
  type Span,
  span,
  type Transaction,
} from '../../core';
import { hostOf } from '../../core/reader';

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
  readonly slots?: Readonly<Record<string, SlotComponent>>;
  readonly type?: string;
}

/** Configuration options for the footnote definition block plugin. */
export interface FootnoteDefinitionPluginOptions {
  readonly component?: unknown;
  readonly initialState?: Readonly<Record<string, unknown>>;
  readonly slots?: Readonly<Record<string, SlotComponent>>;
}

/** Anchor identifier linking a footnote reference to its definition. */
export type FootnoteAnchor = Readonly<{ id: string; target?: string }>;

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
const ROMAN_SPEC =
  '1000:m 900:cm 500:d 400:cd 100:c 90:xc 50:l 40:xl 10:x 9:ix 5:v 4:iv 1:i';

function formatAlpha(n: number): string {
  let res = '';
  for (let r = n; r > 0; r = Math.floor((r - 1) / 26)) {
    res = String.fromCharCode(97 + ((r - 1) % 26)) + res;
  }
  return res;
}

function formatRoman(n: number): string {
  if (n >= 4000) return String(n);
  let res = '';
  let r = n;
  for (const part of ROMAN_SPEC.split(' ')) {
    const [val, num] = part.split(':');
    const step = Number(val);
    while (r >= step) {
      res += num;
      r -= step;
    }
  }
  return res;
}

/** Format a 1-based footnote ordinal using the configured typographic format. */
export function formatFootnoteOrdinal(
  ordinal: number,
  format: FootnoteNumberingFormat
): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  if (format === 'lower-alpha') return formatAlpha(ordinal);
  if (format === 'upper-alpha') return formatAlpha(ordinal).toUpperCase();
  if (format === 'lower-roman') return formatRoman(ordinal);
  if (format === 'upper-roman') return formatRoman(ordinal).toUpperCase();
  if (format === 'symbol') {
    const idx = (ordinal - 1) % FOOTNOTE_SYMBOLS.length;
    return FOOTNOTE_SYMBOLS[idx].repeat(
      Math.floor((ordinal - 1) / FOOTNOTE_SYMBOLS.length) + 1
    );
  }
  return String(ordinal);
}

export const isFootnoteDefinitionType = (type: string): boolean =>
  type === 'footnoteDefinition' || type === 'footnote_definition';

export const isNonBlankFootnoteRef = (
  ref: string | null | undefined
): ref is string => typeof ref === 'string' && ref.trim().length > 0;

export const extractFootnoteRef = (node: ElementNode): string =>
  typeof node.ref === 'string' && node.ref.length > 0
    ? node.ref
    : typeof node.footnoteId === 'string' && node.footnoteId.length > 0
      ? node.footnoteId
      : '';

export function nextFootnoteRef(used: ReadonlySet<string>): string {
  let n = 1;
  while (used.has(String(n))) n += 1;
  return String(n);
}

export const isTx = (target: Editor | Transaction): target is Transaction =>
  'step' in target && 'start' in target;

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
  const referenceType =
    pluginOptions<{ readonly type?: string }>(editorOf(target), 'footnote')
      ?.type ?? 'footnoteReference';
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
      const base = {
        key,
        pos: at.pos,
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      };
      if (
        node.type === referenceType ||
        (referenceType === 'footnoteReference' && node.type === 'footnote')
      ) {
        references.push({ ...base, node: node as FootnoteElement });
        if (ref && !seenRefs.has(ref)) {
          seenRefs.add(ref);
          orderedRefs.push(ref);
        }
      } else if (isFootnoteDefinitionType(node.type)) {
        definitions.push({ ...base, node: node as FootnoteDefinitionElement });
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

/** A view that draws some footnotes at the top of a document and hides all other blocks. */
export interface FootnoteBand {
  readonly active: NodeKey | null;
  readonly editor: Editor;
  readonly keys: ReadonlySet<NodeKey>;
  focus(): void;
  hasFocus(): boolean;
}

type TopFootnote = Readonly<{ key: NodeKey; node: ElementNode }>;

const bands =
  /*#__PURE__*/
  new WeakMap<object, Set<FootnoteBand>>();
const readTop =
  /*#__PURE__*/
  new WeakMap<Doc, readonly TopFootnote[]>();

function bandsOf(reader: Reader): Set<FootnoteBand> {
  const { stores } = hostOf(reader);
  let all = bands.get(stores);
  if (!all) bands.set(stores, (all = new Set()));
  return all;
}

export function addFootnoteBand(band: FootnoteBand): () => void {
  const all = bandsOf(band.editor).add(band);
  return () => void all.delete(band);
}

export const footnoteBandWith = (editor: Editor, key: NodeKey) =>
  [...bandsOf(editor)].find((b) => b.editor === editor && b.keys.has(key));

const focusedBand = (reader: Reader) =>
  [...bandsOf(reader)].find((b) => b.hasFocus());

export function topFootnotes(doc: Doc): readonly TopFootnote[] {
  const known = readTop.get(doc);
  if (known) return known;
  const notes: TopFootnote[] = [];
  const blocks: Iterator<
    readonly [NodeKey, Point, NodeJSON],
    unknown,
    boolean
  > = doc.nodes(span(0, doc.size()))[Symbol.iterator]();
  for (let step = blocks.next(true); !step.done; step = blocks.next(true)) {
    const [key, , node] = step.value;
    if (isElementNode(node) && isFootnoteDefinitionType(node.type)) {
      notes.push({ key, node });
    }
  }
  readTop.set(doc, notes);
  return notes;
}

export function topFootnote(
  state: EditorState,
  key: string
): TopFootnote | null {
  const block = elementOf(state, key as NodeKey);
  return block &&
    isFootnoteDefinitionType(block.node.type) &&
    block.root === undefined &&
    !state.doc.resolve(point(block.at)).length
    ? block
    : null;
}

export function selectedTopBlock(state: EditorState): Block | null {
  const [range] = covered(state);
  if (!range) return null;
  const { from, root } = ends(range);
  return (
    chainAt(
      state,
      point(rangeOf(state.selection) ? from : from + 1, root)
    )[0] ?? null
  );
}

function noteIn(
  { active, keys }: FootnoteBand,
  state: EditorState
): Block | null {
  const ranges = covered(state).map(ends);
  if (ranges.some(({ root }) => root !== undefined)) return null;
  const { anchor, focus } = rangeOf(state.selection) ?? {};
  const near = [anchor, focus].flatMap(
    (at) => (at && chainAt(state, at)[0]?.key) ?? []
  );
  for (const key of new Set([active, ...near, ...keys])) {
    const note = key && keys.has(key) ? elementOf(state, key) : null;
    if (
      note &&
      ranges.some(({ from, to }) => from <= note.end && to >= note.start)
    ) {
      return note;
    }
  }
  return null;
}

export function confineToNote(
  band: FootnoteBand,
  state: EditorState
): Selection | Span | null {
  const note = noteIn(band, state);
  if (!note) return null;
  const { selection } = state;
  if (selection?.kind === 'node') {
    const keys = selection.keys.filter((key) => {
      const b = elementOf(state, key);
      return b && b.at >= note.at && b.end <= note.end;
    });
    return keys.length === selection.keys.length
      ? null
      : { ...selection, keys };
  }
  const ranges = covered(state);
  if (
    ranges.every((range) => {
      const { from, to } = ends(range);
      return from >= note.start && to <= note.end;
    })
  ) {
    return null;
  }
  const blocks = blocksIn(state, span(note.start, note.end));
  const low = blocks[0]?.start ?? note.start;
  const high = blocks.at(-1)?.end ?? note.end;
  const clamp = (at: Point): Point => ({
    ...at,
    pos: Math.min(Math.max(at.pos, low), high),
  });
  const range = rangeOf(selection) ?? ranges[0];
  return range
    ? { anchor: clamp(range.anchor), focus: clamp(range.focus) }
    : null;
}

interface Guard {
  readonly before: EditorState;
  readonly isExact: boolean;
  readonly key: NodeKey;
  readonly tx: Transaction;
}

const guards =
  /*#__PURE__*/
  new WeakMap<Doc, Guard>();

function checkGuard(start: Doc): void {
  const guard = guards.get(start);
  if (!guard) return;
  guards.delete(start);
  const { before, isExact, key, tx } = guard;
  const was = elementOf(before, key);
  const now = elementOf(tx.state, key);
  const grown =
    was &&
    now &&
    tx.state.doc.size() -
      before.doc.size() -
      (now.end - now.start) +
      (was.end - was.start);
  if (grown === null || grown < 0 || (isExact && grown > 0)) {
    tx.refuse('footnote-edge');
  }
}

export const footnoteBandRules: readonly FacetNode[] = [
  /*#__PURE__*/
  provide(lifecycleFacet, {
    before(tx) {
      guards.delete(tx.start.doc);
      const band = focusedBand(tx);
      const next = band && confineToNote(band, tx.state);
      if (next) select(tx, next);
    },
    key: 'footnoteBand',
  }),
  /*#__PURE__*/
  provide(
    inputFacet,
    ({ kind }, tx) => {
      const band = focusedBand(tx);
      if (!band) return false;
      const start = tx.start.doc;
      checkGuard(start);
      const next = confineToNote(band, tx.state);
      if (next) select(tx, next);
      const note = noteIn(band, tx.state);
      if (note) {
        guards.set(start, {
          before: tx.state,
          isExact: kind === 'delete' || kind === 'break',
          key: note.key,
          tx,
        });
      }
      return false;
    },
    { precedence: 'highest' }
  ),
  /*#__PURE__*/
  provide(
    correctionFacet,
    {
      check(start) {
        checkGuard(start);
        return [];
      },
      id: 'footnote-edge',
      // Deleting an empty paragraph after the note leaves no element that differs.
      scope: 'document',
      type: 'footnoteDefinition',
    },
    { precedence: 'highest' }
  ),
];
