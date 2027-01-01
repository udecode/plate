import {
  type Block,
  type Editor,
  type EditorState,
  type ElementNode,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  isCollapsed,
  isTextNode,
  type NodeJSON,
  pluginOptions,
  point,
  type Point,
  rangeOf,
  selectionOf,
  span,
  type StateStore,
  type Transaction,
  visitBlocks,
  widthOf,
} from '../../core';
import { nodePlainText } from '../../interchange/json-helpers';
import { getLinkHref } from '../../interchange/link-url';
import { type LiveBlock, LiveDoc, OBJECT } from '../grammar/live';

/** Presentation mode for `LiveMarkdownPlugin`. */
export type LiveMarkdownMode = 'live' | 'read' | 'source';

/** Granularity controlling when Markdown syntax delimiters reveal in `'live'` mode. */
type LiveMarkdownReveal = 'always' | 'line' | 'token';

/** Optional dialect toggles for `LiveMarkdownPlugin`. */
type LiveMarkdownSyntaxOptions = Readonly<{
  highlight?: boolean;
  math?: boolean;
  wikilink?: boolean;
}>;

/** Configuration options for `LiveMarkdownPlugin`. */
export type LiveMarkdownOptions = Readonly<{
  commands?: boolean;
  defaultMode?: LiveMarkdownMode;
  reveal?: LiveMarkdownReveal;
  syntax?: LiveMarkdownSyntaxOptions;
}>;

/** View-scoped presentation state stored in `viewStore` for `LiveMarkdownPlugin`. */
export type LiveMarkdownViewState = Readonly<{ mode: LiveMarkdownMode }>;

export const LIVE_KEY = 'live_markdown';
const LIVE_REF = { key: LIVE_KEY } as {
  readonly key: string;
  readonly __viewStore?: LiveMarkdownViewState;
};

export const liveOptions = (editor: Editor): LiveMarkdownOptions =>
  pluginOptions<LiveMarkdownOptions>(editor, LIVE_KEY) ?? {};

export type Live = {
  blocks: Block[];
  readonly doc: LiveDoc;
  nodes: Array<ElementNode | null>;
  readonly settings: string;
  version: number;
};

const DOCUMENTS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, Live>>();

const linkSchemes = (editor: Editor): readonly string[] | undefined => {
  if (!hasPlugin(editor, 'link')) return undefined;
  const state = getPluginStore(editor, 'link').get() as {
    readonly allowedSchemes?: readonly string[];
  };
  return state.allowedSchemes;
};

const createLive = (editor: Editor, settings: string): Live => {
  const { highlight, math, wikilink } = liveOptions(editor).syntax ?? {};
  const allowedSchemes = linkSchemes(editor);
  const isMath = math !== false;
  return {
    blocks: [],
    doc: new LiveDoc(
      {
        footnotes: true,
        highlight: highlight !== false,
        literalStars: true,
        math: isMath,
        singleDollar: isMath,
        strike: true,
        wikilinks: wikilink !== false,
      },
      (url) => getLinkHref(url, { allowedSchemes }) ?? null
    ),
    nodes: [],
    settings,
    version: -1,
  };
};

const sizeOf = (child: NodeJSON): number =>
  isTextNode(child) ? child.text.length : 1;

const sourceOf = (block: ElementNode | null): string =>
  block?.children.map((c) => (isTextNode(c) ? c.text : OBJECT)).join('') ?? '';

export const readLive = (
  editor: Editor,
  root?: string,
  target: Editor | Transaction = editor
): Live => {
  const rootKey = root ?? 'main';
  const docVersion = editor.state.version;
  const { highlight, math, wikilink } = liveOptions(editor).syntax ?? {};
  const settings = String([highlight, math, wikilink, linkSchemes(editor)]);
  const roots = DOCUMENTS.get(editor) ?? new Map<string, Live>();
  const known = roots.get(rootKey);
  const live =
    known?.settings === settings ? known : createLive(editor, settings);
  const { nodes, version } = live;
  if (target === editor && version === docVersion) return live;
  DOCUMENTS.set(editor, roots.set(rootKey, live));
  const nextBlocks: Block[] = [];
  visitBlocks(target, span(0, target.state.doc.size(root), root), (block) => {
    nextBlocks.push(block);
  });
  const count = nextBlocks.length;
  let from = 0;
  let to = count;
  const least = Math.min(count, nodes.length);
  const growth = count - nodes.length;
  while (from < least && nodes[from] === nextBlocks[from]?.node) from += 1;
  while (
    to - growth > from &&
    to > from &&
    nodes[to - growth - 1] === nextBlocks[to - 1]?.node
  ) {
    to -= 1;
  }
  const fresh: Array<ElementNode | null> = [];
  for (let index = from; index < to; index += 1) {
    fresh.push(nextBlocks[index]?.node ?? null);
  }
  const end = to - (count - nodes.length);
  if (fresh.length || end > from) {
    live.doc.splice(from, end, fresh.map(sourceOf));
  }
  if (fresh.length === end - from) {
    for (const [index, node] of fresh.entries()) nodes[from + index] = node;
  } else {
    live.nodes = nodes.slice(0, from).concat(fresh, nodes.slice(end));
  }
  live.blocks = nextBlocks;
  live.version = target === editor ? docVersion : -1;
  return live;
};

export const blockIndexAt = (blocks: readonly Block[], pos: number): number =>
  blocks.findIndex((b) => pos >= b.start && pos <= b.end);

export const positionOf = (
  state: EditorState,
  block: Block,
  at: Point
): number => {
  let docPos = block.start;
  let srcPos = 0;
  for (const child of block.node.children) {
    const w = widthOf(state, child);
    if (isTextNode(child)) {
      if (at.pos <= docPos + w) return srcPos + Math.max(0, at.pos - docPos);
      docPos += w;
      srcPos += w;
    } else {
      if (at.pos < docPos + w) return srcPos;
      docPos += w;
      srcPos += 1;
    }
  }
  return srcPos;
};

export const pointAt = (
  state: EditorState,
  block: Block,
  offset: number
): Point => {
  let docPos = block.start;
  let srcPos = 0;
  for (const child of block.node.children) {
    const w = widthOf(state, child);
    if (isTextNode(child)) {
      if (offset <= srcPos + w) {
        return point(docPos + Math.max(0, offset - srcPos), block.root);
      }
      docPos += w;
      srcPos += w;
    } else {
      if (offset < srcPos + 1) return point(docPos, block.root);
      docPos += w;
      srcPos += 1;
    }
  }
  return point(block.end, block.root);
};

export const textOffset = (block: ElementNode, position: number): number => {
  let left = position;
  let offset = 0;
  for (const child of block.children) {
    const size = sizeOf(child);
    if (left <= size && isTextNode(child)) return offset + left;
    left -= size;
    offset += nodePlainText(child).length;
  }
  return offset;
};

const isInCode = (text: string, at: number): boolean => {
  let open = 0;
  for (let i = 0; i < at;) {
    if (text[i] === '\\' && !open) {
      i += 2;
      continue;
    }
    let size = 0;
    while (text[i + size] === '`') size += 1;
    if (size) open = open === size ? 0 : open || size;
    i += size || 1;
  }
  return open > 0;
};

/** Returns true when `at` (or the collapsed selection anchor) sits inside fenced code or an inline code span. */
export function isLiveMarkdownCodeContext(editor: Editor, at?: Point): boolean {
  const selection = at ? null : selectionOf(editor);
  const range = rangeOf(selection);
  const caret = range && isCollapsed(range) ? range.anchor : null;
  const target = at ?? caret;
  if (!target) return false;
  const { blocks, doc } = readLive(editor, target.root);
  const index = blockIndexAt(blocks, target.pos);
  if (index < 0) return false;
  const block: LiveBlock | undefined = doc.blocks[index];
  const liveBlock = blocks[index];
  if (!block || !liveBlock) return false;
  const offset = positionOf(editor.state, liveBlock, target);
  const row = block.rows.find(({ from, to }) => offset >= from && offset <= to);
  if (!row) return false;
  if (row.kind === 'code-block' || row.kind === 'code-fence') return true;
  const from = Math.max(
    row.from,
    block.source.lastIndexOf(OBJECT, offset - 1) + 1
  );
  const next = block.source.indexOf(OBJECT, offset);
  return isInCode(
    block.source.slice(from, next === -1 ? row.to : Math.min(row.to, next)),
    offset - from
  );
}

/** Returns true when the current text selection lies strictly inside one inline code span. */
export function isLiveMarkdownInlineCode(editor: Editor): boolean {
  const range = rangeOf(selectionOf(editor));
  if (!range) return false;
  const fromPoint =
    range.anchor.pos <= range.focus.pos ? range.anchor : range.focus;
  const toPoint =
    range.anchor.pos <= range.focus.pos ? range.focus : range.anchor;
  if (fromPoint.root !== toPoint.root) return false;
  const { blocks, doc } = readLive(editor, fromPoint.root);
  const index = blockIndexAt(blocks, fromPoint.pos);
  if (index < 0 || index !== blockIndexAt(blocks, toPoint.pos)) {
    return false;
  }
  const block: LiveBlock | undefined = doc.blocks[index];
  const liveBlock = blocks[index];
  if (!block || !liveBlock) return false;
  const selFrom = positionOf(editor.state, liveBlock, fromPoint);
  const selTo = positionOf(editor.state, liveBlock, toPoint);
  const row = block.rows.find(({ from, to }) => selFrom >= from && selTo <= to);
  if (!row || row.kind === 'code-block' || row.kind === 'code-fence') {
    return false;
  }
  return block.texts.some((text) =>
    text.spans.some(
      (s) =>
        s.kind === 'code' &&
        text.at + s.open <= selFrom &&
        selTo <= text.at + s.close
    )
  );
}

const EXPLICIT =
  /*#__PURE__*/
  new WeakSet<Editor>();
const LOCKED =
  /*#__PURE__*/
  new WeakSet<Editor>();
export const hasExplicitMode = (editor: Editor): boolean =>
  EXPLICIT.has(editor);

const viewStoreOf = (
  editor: Editor
): StateStore<LiveMarkdownViewState> | undefined =>
  hasPlugin(editor, LIVE_KEY)
    ? getPluginViewStore(editor, LIVE_REF)
    : undefined;

const viewChain = (editor: Editor): Editor[] => {
  const chain: Editor[] = [];
  let next: Editor | undefined = editor;
  while (next && typeof next === 'object' && !chain.includes(next)) {
    chain.push(next);
    next = (next as { readonly editor?: Editor }).editor;
  }
  return chain;
};

export const isLiveView = (editor: Editor): boolean =>
  viewChain(editor).length > 1;

/** Returns the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownGetMode(editor: Editor): LiveMarkdownMode {
  const owner = viewChain(editor).find(
    (view) => EXPLICIT.has(view) && viewStoreOf(view)
  );
  return (
    viewStoreOf(owner ?? editor)?.get('mode') ??
    liveOptions(editor).defaultMode ??
    'live'
  );
}

/** Updates the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownSetMode(
  editor: Editor,
  mode: LiveMarkdownMode
): LiveMarkdownMode {
  const store = viewStoreOf(editor);
  EXPLICIT.add(editor);
  if (store && store.get('mode') !== mode) store.set({ mode });
  syncReadLock(editor, mode);
  return mode;
}

export const unlock = (editor: Editor): void => {
  if (LOCKED.delete(editor)) {
    editor.readOnly = false;
  }
};

const lock = (editor: Editor): void => {
  if (editor.readOnly) return;
  LOCKED.add(editor);
  editor.readOnly = true;
};

export const syncReadLock = (editor: Editor, mode: LiveMarkdownMode): void => {
  for (const parent of viewChain(editor).slice(1)) unlock(parent);
  if (mode === 'read') lock(editor);
  else unlock(editor);
};

export const observeReadLock = (editor: Editor): (() => void) =>
  editor.onConfigure(() => {
    if (liveMarkdownGetMode(editor) === 'read') lock(editor);
  });

export const syncViewStore = (editor: Editor): LiveMarkdownMode => {
  const mode = liveMarkdownGetMode(editor);
  const store = viewStoreOf(editor);
  if (store && !EXPLICIT.has(editor) && store.get('mode') !== mode) {
    store.set({ mode });
  }
  return mode;
};

export const subscribeMode = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const stops = viewChain(editor).map((view) =>
    viewStoreOf(view)?.subscribe(() => {
      const before = viewStoreOf(editor)?.get('mode');
      if (view !== editor) syncViewStore(editor);
      if (viewStoreOf(editor)?.get('mode') === before) listener();
    })
  );
  return () => {
    for (const stop of stops) stop?.();
  };
};

type Pending = { isDragging: boolean; readonly work: Set<() => void> };
const PENDING =
  /*#__PURE__*/
  new WeakMap<Editor, Pending>();
const pendingOf = (editor: Editor): Pending => {
  const p = PENDING.get(editor) ?? { isDragging: false, work: new Set() };
  PENDING.set(editor, p);
  return p;
};
export const isPointerDragging = (editor: Editor): boolean =>
  !!PENDING.get(editor)?.isDragging;
export const defer = (editor: Editor, work: () => void): (() => void) => {
  const p = pendingOf(editor);
  p.work.add(work);
  return () => {
    p.work.delete(work);
  };
};
export const flushDeferred = (editor: Editor): void => {
  const p = pendingOf(editor);
  if (p.isDragging) return;
  const work = [...p.work];
  p.work.clear();
  for (const run of work) run();
};
export const setPointerDragging = (
  editor: Editor,
  isDragging: boolean
): void => {
  const p = pendingOf(editor);
  if (p.isDragging === isDragging) return;
  p.isDragging = isDragging;
  flushDeferred(editor);
};
