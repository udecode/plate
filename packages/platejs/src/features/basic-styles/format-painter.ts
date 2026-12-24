import {
  createStateStore,
  definePlugin,
  type Editor,
  type ElementNode,
  isElementNode,
  type Path,
  pathEquals,
  type Point,
  type Range,
  type StateStore,
  type TextNode,
  pointEquals,
  rangeEdges,
  rangeIsCollapsed,
  selectionRoot,
  childrenGet,
  nodeGet,
  selectionGet,
} from '../../core';
import {
  applyFormattingSnapshot,
  type CapturedFormat,
  captureFormattingSnapshot,
  type FormatOptions,
} from './format-kernel.internal';
import { collectBlockTextLeaves } from './selection';

const WORD_CHAR_RE = /[\p{L}\p{N}_'-]/u;

export type { CapturedFormat } from './format-kernel.internal';

/** Anchor tracking the source range a format painter brush copied from. */
export type FormatPainterRangeAnchor = {
  readonly release: () => void;
  readonly resolve: (editor?: unknown) => Range | null;
  readonly [key: string]: unknown;
};

/**
 * One view's format painter. An armed brush always holds the look it copied
 * and an anchor on the range it copied from; `once` puts the brush down after
 * one paint, `sticky` keeps it up until disarmed.
 */
export type FormatPainterViewState =
  | Readonly<{
      armed: 'once' | 'sticky';
      copied: CapturedFormat;
      source: FormatPainterRangeAnchor;
    }>
  | Readonly<{
      armed: 'off';
      copied: CapturedFormat | null;
      source: null;
    }>;

const initialFormatPainterState = (): FormatPainterViewState => ({
  armed: 'off',
  copied: null,
  source: null,
});

function findLowestBlockForPoint(
  editor: Editor,
  point: Point,
  root?: string
): readonly [ElementNode, Path] | null {
  for (let depth = point.path.length - 1; depth >= 1; depth -= 1) {
    const candidate = point.path.slice(0, depth);
    const node = nodeGet(editor, candidate, root);
    if (node && isElementNode(node) && !editor.kit.schema.isInline(node.type)) {
      return [node, candidate];
    }
  }
  return null;
}

function resolveWordRangeAtCaret(
  editor: Editor,
  caret: Point,
  root?: string
): Range | null {
  const blockHit = findLowestBlockForPoint(editor, caret, root);
  if (!blockHit) return null;
  const [block, blockPath] = blockHit;
  const leaves = collectBlockTextLeaves(block, blockPath);
  if (leaves.length === 0) return null;

  let text = '';
  let offset = -1;
  for (const [leaf, path] of leaves) {
    if (pathEquals(path, caret.path)) {
      offset =
        text.length + Math.max(0, Math.min(caret.offset, leaf.text.length));
    }
    text += leaf.text;
  }
  if (offset < 0) return null;
  let start = offset;
  let end = offset;
  while (start && WORD_CHAR_RE.test(text[start - 1])) start -= 1;
  while (end < text.length && WORD_CHAR_RE.test(text[end])) end += 1;
  if (start === end) return null;

  // A boundary belongs to the leaf on the inside of the word.
  let anchor: Point | undefined;
  for (const [leaf, path] of leaves) {
    if (!anchor && start < leaf.text.length) anchor = { offset: start, path };
    if (anchor && end <= leaf.text.length) {
      return { anchor, focus: { offset: end, path } };
    }
    start -= leaf.text.length;
    end -= leaf.text.length;
  }
  return null;
}

function paintFormatInTx(
  editor: Editor,
  copied: CapturedFormat,
  target: Range,
  options: Readonly<{
    keepSelection: 'collapsed-caret' | 'preserve-range';
    root?: string;
  }>
): boolean {
  let applied = false;
  const committed = editor.tx(
    (tx) => {
      applied = applyFormattingSnapshot(tx, editor, copied, {
        at: {
          anchor: target.anchor,
          focus: target.focus,
          ...(options.root !== undefined ? { root: options.root } : {}),
        },
        keepSelection: options.keepSelection,
      });
    },
    { merge: false, origin: 'format-painter:paint' }
  );
  return applied && committed !== null;
}

const FORMAT_PAINTER_VIEW_STORES =
  /*#__PURE__*/
  new WeakMap<Editor, StateStore<FormatPainterViewState>>();

/** Returns the per-view state store backing `FormatPainterPlugin` on `editor`. */
export function getFormatPainterViewStore(
  editor: Editor
): StateStore<FormatPainterViewState> {
  let store = FORMAT_PAINTER_VIEW_STORES.get(editor);
  if (!store) {
    store = createStateStore<FormatPainterViewState>(
      initialFormatPainterState()
    );
    FORMAT_PAINTER_VIEW_STORES.set(editor, store);
  }
  return store;
}

const readFormatPainterState = (
  viewStore: StateStore<FormatPainterViewState>
): FormatPainterViewState =>
  ({
    armed: viewStore.get('armed') ?? 'off',
    copied: viewStore.get('copied') ?? null,
    source: viewStore.get('source') ?? null,
  }) as FormatPainterViewState;

const makeFormatPainterSourceAnchor = (
  editor: Editor,
  range: Range,
  root?: string
): FormatPainterRangeAnchor => {
  const handle = editor.createRangeAnchor(range.anchor, range.focus, root);
  return { release: () => handle.destroy(), resolve: () => handle.read() };
};

const captureFormatPainterSelection = (
  editor: Editor,
  armed?: 'once' | 'sticky'
): boolean => {
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return false;
  const copied = captureFormattingSnapshot(editor, {
    allowCollapsed: true,
    at: {
      anchor: sel.anchor,
      focus: sel.focus,
      ...(sel.root !== undefined ? { root: sel.root } : {}),
    },
  });
  if (!copied) return false;
  const viewStore = getFormatPainterViewStore(editor);
  const previous = readFormatPainterState(viewStore).source;
  previous?.release();
  const range: Range = { anchor: sel.anchor, focus: sel.focus };
  const source =
    armed || previous
      ? makeFormatPainterSourceAnchor(editor, range, sel.root)
      : undefined;
  viewStore.set({
    ...(armed ? { armed } : {}),
    copied,
    ...(source ? { source } : {}),
  });
  return true;
};

/** Captures the active formatting snapshot from `editor` for format painting. */
export function formatPainterCapture(
  editor: Editor,
  opts?: FormatOptions
): CapturedFormat | undefined {
  return captureFormattingSnapshot(editor, opts);
}

/** Arms the format painter brush (`'once'` or `'sticky'`) from the current selection on `editor`. */
export function formatPainterArm(
  editor: Editor,
  { sticky = false }: Readonly<{ sticky?: boolean }> = {}
): boolean {
  return (
    !editor.state.readOnly &&
    captureFormatPainterSelection(editor, sticky ? 'sticky' : 'once')
  );
}

/** Copies the current selection's formatting into the format painter clipboard on `editor`. */
export function formatPainterCopy(editor: Editor): boolean {
  return captureFormatPainterSelection(editor);
}

/** Disarms an active format painter brush and releases its source range anchor on `editor`. */
export function formatPainterDisarm(editor: Editor): boolean {
  const viewStore = getFormatPainterViewStore(editor);
  const { armed, source } = readFormatPainterState(viewStore);
  if (!source && armed === 'off') return false;
  source?.release();
  viewStore.set({ armed: 'off', source: null });
  return true;
}

/** Applies previously copied format painter styles to the current selection on `editor`. */
export function formatPainterPaste(editor: Editor): boolean {
  const viewStore = getFormatPainterViewStore(editor);
  const { copied } = readFormatPainterState(viewStore);
  const sel = !editor.state.readOnly && copied ? selectionGet(editor) : null;
  return copied && sel?.kind === 'text'
    ? paintFormatInTx(
        editor,
        copied,
        { anchor: sel.anchor, focus: sel.focus },
        { keepSelection: 'preserve-range', root: sel.root }
      )
    : false;
}

/** Applies an armed format painter brush following a pointer selection or click on `editor`. */
export function formatPainterPaintFromPointer(
  editor: Editor,
  overrideTarget?: Range | null
): boolean {
  const viewStore = getFormatPainterViewStore(editor);
  const brush = !editor.state.readOnly
    ? readFormatPainterState(viewStore)
    : null;
  if (!brush || brush.armed === 'off' || !brush.copied) return false;

  const sel = selectionGet(editor);
  const activeRoot = selectionRoot(overrideTarget) ?? selectionRoot(sel);
  const range = overrideTarget ?? (sel?.kind === 'text' ? sel : null);
  if (!range) return false;
  const collapsed = rangeIsCollapsed(range);
  const target = collapsed
    ? resolveWordRangeAtCaret(
        editor,
        range.anchor,
        overrideTarget ? activeRoot : sel?.root
      )
    : range;
  if (!target) return false;

  const sourceRange = brush.source?.resolve();
  if (sourceRange) {
    const [sStart, sEnd] = rangeEdges(sourceRange);
    const [tStart, tEnd] = rangeEdges(target);
    if (pointEquals(sStart, tStart) && pointEquals(sEnd, tEnd)) {
      return false;
    }
  }

  if (
    !paintFormatInTx(editor, brush.copied, target, {
      keepSelection: collapsed ? 'collapsed-caret' : 'preserve-range',
      root: activeRoot,
    })
  ) {
    return false;
  }

  if (brush.armed === 'once') {
    brush.source?.release();
    if (readFormatPainterState(viewStore).source === brush.source) {
      viewStore.set({ armed: 'off', source: null });
    }
  }
  return true;
}

const BaseFormatPainterPluginCore = definePlugin({
  initialViewState: initialFormatPainterState,
  key: 'format_painter',
}).extend((extCtx) => {
  const { editor } = extCtx;
  const viewStore = (extCtx.viewStore ??
    extCtx.store) as StateStore<FormatPainterViewState>;
  const prior = FORMAT_PAINTER_VIEW_STORES.get(editor);
  if (prior && prior !== viewStore) {
    const snap = prior.get();
    if (snap.armed !== 'off' || snap.copied !== null || snap.source !== null) {
      viewStore.set(snap);
    }
  }
  FORMAT_PAINTER_VIEW_STORES.set(editor, viewStore);

  return {
    api: () => ({
      arm: (opts?: Readonly<{ sticky?: boolean }>) =>
        formatPainterArm(editor, opts),
      copy: () => formatPainterCopy(editor),
      disarm: () => formatPainterDisarm(editor),
      paintFromPointer: (overrideTarget?: Range | null) =>
        formatPainterPaintFromPointer(editor, overrideTarget),
      paste: () => formatPainterPaste(editor),
    }),
    read: () => ({
      capture: (opts?: FormatOptions) => formatPainterCapture(editor, opts),
    }),
  };
});

/** Copies formatting from a selection and applies it to text by shortcut or pointer. */
export const BaseFormatPainterPlugin = BaseFormatPainterPluginCore.extend({
  shortcuts: {
    copy: {
      handler: ({ editor }) => Boolean(formatPainterCopy(editor)),
      keys: 'mod+alt+keyc',
      readOnly: true,
    },
    disarm: {
      handler: ({ editor }) => Boolean(formatPainterDisarm(editor)),
      keys: 'escape',
      readOnly: true,
    },
    paste: {
      handler: ({ editor }) => Boolean(formatPainterPaste(editor)),
      keys: 'mod+alt+keyv',
    },
  },
});

export function resolveDocumentEdgePoint(
  editor: Editor,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const leaves: Array<readonly [TextNode, Path]> = [];
  childrenGet(editor, root).forEach((child, i) =>
    collectBlockTextLeaves(child, [i], leaves)
  );
  const hit = edge === 'start' ? leaves[0] : leaves.at(-1);
  return hit
    ? { offset: edge === 'start' ? 0 : hit[0].text.length, path: hit[1] }
    : null;
}
