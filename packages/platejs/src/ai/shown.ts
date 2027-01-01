import {
  type AgentBlock,
  allowsTransfer,
  type Doc,
  type DocumentJSON,
  type Editor,
  type EditorState,
  type ElementNode,
  facet,
  isElementNode,
  markdownReadFacet,
  type NodeJSON,
  type NodeKey,
  span,
  widthOf,
} from '../core';
import { sameJson } from '../core/json';
import { recall } from '../core/recall';
import { COMMENT_MARK, COMMENT_RECORDS } from '../core/retired-comments';
import { addNode, flat } from '../core/rewrite';
import { composeLenses, type EditorLens, lensesOf } from '../lens';
import {
  hoistedIndex,
  type LensImage,
  lensImageOf,
  rootImageOf,
  rowsOf,
} from '../lens/image';
import { placedAt } from '../lens/moves';
import {
  blockHasMaskedText,
  isNodeExposed,
  protectionOf,
} from '../lens/write-check';
import { stripHiddenFormat } from '../safety/untrusted';
import type { AIVisibilityLens } from './types';

type Rows = readonly NodeJSON[];

export const MAIN = 'main';

/** A lens and all that it was composed of. */
export const lensesIn = (lens: EditorLens): readonly EditorLens[] => [
  lens,
  ...(lens.members?.flatMap(lensesIn) ?? []),
];

interface Scope {
  readonly from: readonly EditorLens[];
  readonly lens: EditorLens | null;
}
const scopes =
  /*#__PURE__*/
  new WeakMap<Editor, Map<AIVisibilityLens, Scope>>();
/** The lens that counts for an agent: its own, with those that the editor has for everybody. Null without any. */
export function lensOf(
  editor: Editor,
  option: AIVisibilityLens
): EditorLens | null {
  const from = [
    ...new Set([
      ...lensesOf(editor),
      ...(option === 'allow-all' ? [] : [option]),
    ]),
  ].filter(({ isIdentity }) => !isIdentity);
  const known = recall(scopes, editor, () => new Map());
  const last = known.get(option);
  if (
    last?.from.length === from.length &&
    last.from.every((lens, i) => lens === from[i])
  ) {
    return last.lens;
  }
  const lens = from.length > 1 ? composeLenses('ai', from) : (from[0] ?? null);
  known.set(option, { from, lens });
  return lens;
}

/** One part of the document as an agent sees it. */
interface Part {
  /** The id of each shown block. A block without one gets a name that holds until the next edit. */
  readonly names: readonly string[];
  readonly places: ReadonlyMap<string, number>;
  readonly shown: Rows;
}
/**
 * What a lens shows of a document: enough to find a block and to tell whether it can be changed. Copilot reads no more
 * than this. What suggestions add is in `View`.
 */
export interface Shown {
  readonly image: LensImage | null;
  readonly state: EditorState;
  /** The document that has what is shown of a stored block. Without a key it is the one that the keys are from. */
  docAt(key: NodeKey | null): Doc;
  /** The key of a block of the document that is shown, by its index there. */
  keyAt(root: string, index: number): NodeKey | null;
  part(root: string): Part | null;
}

/** Keeps the shown blocks of each part with their names. */
export function partsOf(value: DocumentJSON): Shown['part'] {
  const parts = new Map<string, Part | null>();
  return (root) =>
    recall(parts, root, () => {
      const shown = rowsOf(value, root);
      if (!shown) return null;
      const taken = new Set(shown.map(({ id }) => id));
      const places = new Map<string, number>();
      const names = shown.map((node, i) => {
        if (!isElementNode(node)) return '';
        let name = typeof node.id === 'string' ? node.id : `@${i}`;
        while (node.id !== name && taken.has(name)) name = `@${name}`;
        if (!places.has(name)) places.set(name, i);
        return name;
      });
      return { names, places, shown };
    });
}

/** The key of a stored block, from its index in what a lens starts from. */
export const keyIn =
  (doc: Doc, image: LensImage | null): Shown['keyAt'] =>
  (root, index) => {
    const parent =
      image && hoistedIndex(image.lens, root, rowsOf(image.raw, root) ?? []);
    return (
      placedAt(
        doc,
        parent == null ? [index] : [parent, index],
        root === MAIN ? undefined : root
      )?.key ?? null
    );
  };

/** A document through a lens: the one of the state, or one with suggestions in it. */
export function shownIn(
  state: EditorState,
  lens: EditorLens | null,
  doc: Doc = state.doc
): Shown {
  const raw = doc.toJSON();
  const image = lens && lensImageOf(lens, raw);
  return {
    docAt: () => doc,
    image,
    keyAt: keyIn(doc, image),
    part: partsOf(image?.value ?? raw),
    state,
  };
}

/** A node without the comment marks of earlier versions. Texts that only such a mark kept apart are one again. */
export function withoutCommentMarks<T extends NodeJSON>(node: T): T {
  if (!isElementNode(node)) {
    if (!Object.hasOwn(node, COMMENT_MARK)) return node;
    const { [COMMENT_MARK]: _, ...rest } = node;
    return rest as T;
  }
  const { children } = node;
  const kept = children.map(withoutCommentMarks);
  if (kept.every((child, i) => child === children[i])) return node;
  const joined: NodeJSON[] = [];
  for (const child of kept) addNode(joined, child);
  return { ...node, children: joined };
}
/**
 * A document without the comments that earlier versions kept in it. They quote text that a lens can hide, and they say which
 * text has one. Agents read comments with their own tools, which look at what the lens shows.
 */
export function withoutComments(
  { schema }: EditorState,
  value: DocumentJSON
): DocumentJSON {
  const { children, records, roots } = value;
  const names = Object.keys(records ?? {});
  const retired = new Set<string>(Object.values(COMMENT_RECORDS));
  const isMarked = Object.hasOwn(schema.marks, COMMENT_MARK);
  if (!isMarked && !names.some((name) => retired.has(name))) return value;
  const clean = (rows: Rows) => rows.map(withoutCommentMarks);
  const entries = <T>(of: Readonly<Record<string, T>> | undefined) =>
    Object.entries(of ?? {});
  return {
    ...value,
    children: clean(children),
    ...(roots && {
      roots: Object.fromEntries(
        entries(roots).map(([name, rows]) => [name, clean(rows)])
      ),
    }),
    ...(records && {
      records: Object.fromEntries(
        entries(records).filter(([name]) => !retired.has(name))
      ),
    }),
  };
}

/** A shown block, with the place it is stored at. */
export interface Target extends Omit<AgentBlock, 'revision'> {
  /** The index of the shown top-level block that it is or that it is in. */
  readonly index: number;
  readonly root: string;
}
const search = (nodes: Rows, id: string): ElementNode | null => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const hit = node.id === id ? node : search(node.children, id);
    if (hit) return hit;
  }
  return null;
};
/** The stored index of a shown top-level block. */
const sourceOf = (
  { image }: Shown,
  root: string,
  index: number
): number | undefined =>
  image ? rootImageOf(image, root).sources[index] : index;

/** A shown top-level block, by its index. */
export function topOf(view: Shown, root: string, index: number): Target | null {
  const part = view.part(root);
  const node = part?.shown[index];
  if (!part || !node || !isElementNode(node)) return null;
  const id = part.names[index];
  const source = sourceOf(view, root, index);
  const key =
    source !== undefined &&
    (!view.image || isNodeExposed(view.image, source, root))
      ? view.keyAt(root, source)
      : null;
  return { id, index, key, node, root };
}
/** Finds a block that the view shows, at any depth. Its key is null unless the lens shows it as it is stored. */
export function blockIn(view: Shown, id: string, root = MAIN): Target | null {
  const part = view.part(root);
  if (!part) return null;
  const place = part.places.get(id);
  if (place !== undefined) return topOf(view, root, place);
  const index = part.shown.findIndex(
    ({ children }) => children && search(children, id)
  );
  const node = search(part.shown[index]?.children ?? [], id);
  const top = node && topOf(view, root, index);
  if (!node || !top) return null;
  const doc = view.docAt(top.key);
  const key = doc.byId(id, root === MAIN ? undefined : root);
  const stored = key && doc.node(key)?.value;
  // A block can be shown whole when what is around it is not.
  const isExposed =
    !!stored &&
    (top.key !== null ||
      (!!view.image &&
        sameJson(stored, node) &&
        lensesIn(view.image.lens).every(
          ({ definition }) => !blockHasMaskedText(definition, stored)
        )));
  return { ...top, id, key: isExposed ? key : null, node };
}
/** The shown top-level block for a stored block, or for what is around it. */
export function blockAround(view: Shown, key: NodeKey): Target | null {
  const { doc } = view.state;
  const at = doc.node(key)?.at;
  if (!at) return null;
  const top = doc.resolve(at)[0]?.key ?? key;
  const node = doc.node(top)?.value;
  const root = at.root ?? MAIN;
  const part = view.part(root);
  if (!node || !part) return null;
  const place =
    typeof node.id === 'string'
      ? part.places.get(node.id)
      : part.shown.findIndex((_, i) => {
          const source = sourceOf(view, root, i);
          return source !== undefined && view.keyAt(root, source) === top;
        });
  return place === undefined || place === -1 ? null : topOf(view, root, place);
}

/** Whether a block or something in it says that it is locked. */
export const isLocked = (node: NodeJSON): boolean =>
  node.locked === true || !!node.children?.some(isLocked);
/** Whether a block of a document or something in it is locked, or something around it. */
export function lockIn(
  doc: Doc,
  key: NodeKey | null,
  node: NodeJSON
): 'around' | 'self' | null {
  const at = key && doc.node(key)?.at;
  if (
    at &&
    doc
      .resolve(at)
      .some((around) => doc.node(around.key)?.value.locked === true)
  ) {
    return 'around';
  }
  return isLocked(node) ? 'self' : null;
}
export const lockOf = (view: Shown, { key, node }: Target) =>
  lockIn(view.docAt(null), key, node);
/** The key of the top-level block that a shown block is or that it is in. */
export function topKeyOf(view: Shown, { index, root }: Target): NodeKey | null {
  const source = sourceOf(view, root, index);
  return source === undefined ? null : view.keyAt(root, source);
}
/** Whether plugins let content into a block. They can lock more than what says so itself, such as a whole part. */
function takesContent({ state }: Shown, { key }: Target): boolean {
  const stored = key && state.doc.node(key);
  if (!stored) return true;
  const { pos, root } = stored.at;
  const place = span(pos, pos + widthOf(state, stored.value), root);
  return allowsTransfer(state, 'paste', place);
}
/** Whether a lens, or one that it was composed of, lets no block be changed. */
export const isReadOnly = (lens: EditorLens): boolean =>
  lensesIn(lens).some(
    ({ definition: { blocks }, readOnly }) =>
      readOnly || (typeof blocks === 'object' && !!blocks.readOnly)
  );
/** Whether the lens and the locks let a block be changed. */
export function isWritable(
  editor: Editor,
  view: Shown,
  block: Target
): boolean {
  const { image } = view;
  if (editor.readOnly || !block.key || lockOf(view, block)) return false;
  if (!takesContent(view, block)) return false;
  if (!image) return true;
  const source = sourceOf(view, block.root, block.index);
  if (source === undefined || isReadOnly(image.lens)) return false;
  return lensesIn(image.lens).every((lens, i) => {
    // The parts of a composed lens look at the whole document, and the composed one at what it hoists.
    if (i > 0 && image.lens.blockParent) return true;
    const own = i === 0 ? image : lensImageOf(lens, image.raw);
    return protectionOf(own, source, block.root) === null;
  });
}

/** Blocks as Markdown for a model. Without the Markdown plugin it is their text. */
export function markdownOf(editor: Editor, nodes: Rows): string {
  const [port] = facet(editor, markdownReadFacet);
  if (!port) return stripHiddenFormat(nodes.map(flat).join('\n\n'));
  // Keep &#x20; intact so CommonMark round-trips edge spaces and Copilot decodes them after trimEnd.
  return stripHiddenFormat(port.encode(editor, nodes))
    .replace(/^\u200B$/gm, '')
    .trimEnd();
}
