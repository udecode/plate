import {
  blockAt,
  blockCount,
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  getEditorReadOnlyState,
  getEditorViewingState,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  isElementNode,
  isTextNode,
  nodeText,
  pluginOptions,
  type Point,
  rangeIsCollapsed,
  selectionGet,
  setEditorViewing,
  type StateStore,
  subscribeEditorViewState,
  type Transaction,
} from '../../core';
import { getLinkHref } from '../../interchange/link-url';
import { type LiveBlock, LiveDoc, OBJECT } from '../grammar/live';

/** Presentation mode for `LiveMarkdownPlugin`. */
export type LiveMarkdownMode = 'live' | 'read' | 'source';

/** Granularity controlling when Markdown syntax delimiters reveal in `'live'` mode. */
export type LiveMarkdownReveal = 'always' | 'line' | 'token';

/** Optional dialect toggles for `LiveMarkdownPlugin`. */
export type LiveMarkdownSyntaxOptions = Readonly<{
  /** Enable `==highlight==` inline syntax. Defaults to `true`. */
  highlight?: boolean;
  /** Enable `$inline$` and `$$block$$` math syntax. Defaults to `true`. */
  math?: boolean;
  /** Enable `[[wikilink]]` and `[[target|alias]]` syntax. Defaults to `true`. */
  wikilink?: boolean;
}>;

/** Configuration options for `LiveMarkdownPlugin`. */
export type LiveMarkdownOptions = Readonly<{
  /** Enable Tab/Shift+Tab, InsertBreak, and Delete Markdown list/block commands. Defaults to `true`. */
  commands?: boolean;
  /** Initial view-local mode when a view mounts. Defaults to `'live'`. */
  defaultMode?: LiveMarkdownMode;
  /** Syntax reveal granularity in `'live'` mode. Defaults to `'token'`. */
  reveal?: LiveMarkdownReveal;
  /** Optional Markdown dialect toggles. */
  syntax?: LiveMarkdownSyntaxOptions;
}>;

/** View-scoped presentation state stored in `viewStore` for `LiveMarkdownPlugin`. */
export type LiveMarkdownViewState = Readonly<{
  mode: LiveMarkdownMode;
}>;

export const LIVE_KEY = 'live_markdown';

export const liveOptions = (editor: Editor): LiveMarkdownOptions =>
  pluginOptions<LiveMarkdownOptions>(editor, LIVE_KEY) ?? {};

type Block = ElementNode | null;
/** A document as the grammar reads it, next to the nodes it was read from. */
export type Live = {
  readonly doc: LiveDoc;
  nodes: Block[];
  /** Nodes that read differently since the last refresh, although they are the same. */
  readonly stale: Set<Block>;
  readonly settings: string;
  /** The version of the document in `nodes`, or -1 for one that may not last. */
  version: number;
};

const DOCUMENTS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, Live>>();

/** The schemes that links may have, or none for the usual ones. */
const linkSchemes = (editor: Editor): readonly string[] | undefined =>
  hasPlugin(editor, 'link')
    ? getPluginStore<{ allowedSchemes?: readonly string[] }>(
        editor,
        'link'
      ).get().allowedSchemes
    : undefined;

const createLive = (editor: Editor, settings: string): Live => {
  const { highlight, math, wikilink } = liveOptions(editor).syntax ?? {};
  const allowedSchemes = linkSchemes(editor);
  const isMath = math !== false;

  return {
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
    stale: new Set(),
    settings,
    version: -1,
  };
};

export const blockElementAt = (
  target: Editor | Transaction,
  index: number,
  root?: string
): ElementNode | null => {
  const block = blockAt(target, index, root);

  return block && isElementNode(block) ? block : null;
};

/** The blocks between which a commit changed a root, if it moved none of them. */
const touchedBlocks = (commit: Commit | null, root: string) => {
  let from = Number.POSITIVE_INFINITY;
  let to = 0;
  let isKnown = false;

  for (const step of commit?.steps ?? []) {
    if (step.kind === 'setSelection') continue;
    if (
      step.kind !== 'spliceText' &&
      step.kind !== 'setLeafMarks' &&
      step.kind !== 'setProps'
    ) {
      return null;
    }
    isKnown = true;
    if ((step.root ?? 'main') !== root) continue;
    const [index = 0] = step.path;

    from = Math.min(from, index);
    to = Math.max(to, index + 1);
  }

  return isKnown ? { from: Math.min(from, to), to } : null;
};

/**
 * Reads a document again as far as it changed. A transaction may still fail, so
 * the next call after one compares every node.
 */
export const readLive = (
  editor: Editor,
  root: string = editor.state.root ?? 'main',
  target: Editor | Transaction = editor
): Live => {
  const { docVersion, isProjected } = editor.state;
  const { highlight, math, wikilink } = liveOptions(editor).syntax ?? {};
  const settings = String([highlight, math, wikilink, linkSchemes(editor)]);
  const roots = DOCUMENTS.get(editor) ?? new Map<string, Live>();
  const known = roots.get(root);
  const live =
    known?.settings === settings ? known : createLive(editor, settings);
  const { nodes, version } = live;

  if (target === editor && version === docVersion) return live;
  DOCUMENTS.set(editor, roots.set(root, live));
  const count = blockCount(target, root);
  // The steps of a projected view may count other blocks than it shows.
  const isNext = version >= 0 && version + 1 === docVersion && !isProjected;
  const touched =
    isNext && target === editor && nodes.length === count
      ? touchedBlocks(editor.lastCommit(), root)
      : null;
  let { from, to } = touched ?? { from: 0, to: count };
  const read = (index: number) => blockElementAt(target, index, root);

  if (!touched) {
    const least = Math.min(count, nodes.length);
    const growth = count - nodes.length;

    while (from < least && nodes[from] === read(from)) from += 1;
    while (
      to - growth > from &&
      to > from &&
      nodes[to - growth - 1] === read(to - 1)
    ) {
      to -= 1;
    }
  }
  const fresh: Block[] = [];

  for (let index = from; index < to; index += 1) fresh.push(read(index));
  const end = to - (count - nodes.length);
  const others =
    fresh.length || end > from
      ? live.doc.splice(from, end, fresh.map(sourceOf))
      : [];

  if (fresh.length === end - from) {
    for (const [index, node] of fresh.entries()) nodes[from + index] = node;
  } else {
    live.nodes = nodes.slice(0, from).concat(fresh, nodes.slice(end));
  }
  for (const index of others) live.stale.add(live.nodes[index] ?? null);
  live.version = target === editor ? docVersion : -1;

  return live;
};

const sizeOf = (child: Descendant): number =>
  isTextNode(child) ? child.text.length : 1;

/** The text of a block, with one mark for each inline element. */
const sourceOf = (block: Block): string =>
  block?.children
    .map((child) => (isTextNode(child) ? child.text : OBJECT))
    .join('') ?? '';

/** Where the child at `index` starts in the source of its block. */
export const childStart = (block: ElementNode, index: number): number => {
  let at = 0;

  for (const child of block.children.slice(0, index)) at += sizeOf(child);

  return at;
};

/** Where a point stands in the source of its block. */
export const positionOf = (block: ElementNode, { offset, path }: Point) =>
  childStart(block, path[1] ?? 0) + (path.length > 2 ? 0 : offset);

/** The point at a position in the source of the block at `index`. */
export const pointAt = (
  block: Block,
  index: number,
  position: number
): Point => {
  let offset = position;

  for (const [child, node] of block?.children.entries() ?? []) {
    const size = sizeOf(node);

    if (isTextNode(node) && offset <= size) {
      return { offset, path: [index, child] };
    }
    offset -= size;
  }

  return { offset: position, path: [index, 0] };
};

/** Where a position stands in the text of a block, as `nodeText` returns it. */
export const textOffset = (block: ElementNode, position: number): number => {
  let left = position;
  let offset = 0;

  for (const child of block.children) {
    const size = sizeOf(child);

    if (left <= size && isTextNode(child)) return offset + left;
    left -= size;
    offset += nodeText(child).length;
  }

  return offset;
};

/** Whether a backtick in front of `at` starts code that nothing there ends. */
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

/**
 * Returns true when `point` (or the collapsed selection anchor) sits inside a
 * fenced code block (```` ``` ```` or `~~~`), on a fence delimiter line, or
 * inside an inline backtick code span. Backed by the incremental document scan
 * cache so cross-block fence state stays O(1) amortized on edits.
 */
export function isLiveMarkdownCodeContext(
  editor: Editor,
  point?: Point
): boolean {
  const selection = point ? null : selectionGet(editor);
  const caret =
    selection?.kind === 'text' && rangeIsCollapsed(selection)
      ? selection
      : null;
  const target = point ?? caret?.anchor;
  const [index] = target?.path ?? [];

  if (!target || index === undefined) return false;
  const { doc, nodes } = readLive(editor, caret?.root);
  const block: LiveBlock | undefined = doc.blocks[index];
  const node = nodes[index];

  if (!block || !node) return false;
  const at = positionOf(node, target);
  const row = block.rows.find(({ from, to }) => at >= from && at <= to);

  if (!row) return false;
  if (row.kind === 'code-block' || row.kind === 'code-fence') return true;
  const from = Math.max(row.from, block.source.lastIndexOf(OBJECT, at - 1) + 1);
  const next = block.source.indexOf(OBJECT, at);

  return isInCode(
    block.source.slice(from, next === -1 ? row.to : Math.min(row.to, next)),
    at - from
  );
}

/** Editors whose mode was set, not inherited from an editor around them. */
const EXPLICIT =
  /*#__PURE__*/
  new WeakSet<Editor>();
/** Editors that only read mode keeps from being edited. */
const LOCKED =
  /*#__PURE__*/
  new WeakSet<Editor>();

export const hasExplicitMode = (editor: Editor): boolean =>
  EXPLICIT.has(editor);

const viewStoreOf = (
  editor: Editor
): StateStore<LiveMarkdownViewState> | undefined =>
  hasPlugin(editor, LIVE_KEY)
    ? getPluginViewStore<LiveMarkdownViewState>(editor, LIVE_KEY)
    : undefined;

/** An editor, then the editors that it is a view of. */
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
  if (LOCKED.delete(editor) && !getEditorReadOnlyState(editor)) {
    setEditorViewing(editor, false);
  }
};

const lock = (editor: Editor): void => {
  if (getEditorViewingState(editor)) return;
  LOCKED.add(editor);
  setEditorViewing(editor, true);
};

/** Read mode locks its own view. A lock on an editor around it would reach every view. */
export const syncReadLock = (editor: Editor, mode: LiveMarkdownMode): void => {
  for (const parent of viewChain(editor).slice(1)) unlock(parent);
  if (mode === 'read') lock(editor);
  else unlock(editor);
};

/** Keeps the lock when the host turns its own read-only state off. */
export const observeReadLock = (editor: Editor): (() => void) =>
  subscribeEditorViewState(editor, () => {
    if (liveMarkdownGetMode(editor) === 'read') lock(editor);
  });

/** Copies an inherited mode into the store of the view, where components read it. */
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
      // A change of the own store has called the listener already.
      if (viewStoreOf(editor)?.get('mode') === before) listener();
    })
  );

  return () => {
    for (const stop of stops) stop?.();
  };
};

/** Work that waits until a pointer drag or a composition ends. */
type Pending = { isDragging: boolean; readonly work: Set<() => void> };

const PENDING =
  /*#__PURE__*/
  new WeakMap<Editor, Pending>();

const pendingOf = (editor: Editor): Pending => {
  const pending = PENDING.get(editor) ?? { isDragging: false, work: new Set() };

  PENDING.set(editor, pending);

  return pending;
};

export const isPointerDragging = (editor: Editor): boolean =>
  !!PENDING.get(editor)?.isDragging;

export const defer = (editor: Editor, work: () => void): (() => void) => {
  const pending = pendingOf(editor);

  pending.work.add(work);

  return () => {
    pending.work.delete(work);
  };
};

export const flushDeferred = (editor: Editor): void => {
  const pending = pendingOf(editor);

  if (pending.isDragging) return;
  const work = [...pending.work];

  pending.work.clear();
  for (const run of work) run();
};

export const setPointerDragging = (
  editor: Editor,
  isDragging: boolean
): void => {
  const pending = pendingOf(editor);

  if (pending.isDragging === isDragging) return;
  pending.isDragging = isDragging;
  flushDeferred(editor);
};
