import {
  definePlugin,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  PointApi,
  RangeApi,
  type Range,
  SelectionApi,
  type StateStore,
  type TextNode,
} from '../../core';
import {
  calcFlatOffsetInParent,
  collectBlockTextLeaves,
  mergeAdjacentEqualMarkLeaves,
  resolveFlatOffsetInParent,
} from '../../features/basic-styles/selection';

const WORD_CHAR_RE = /[\p{L}\p{N}_'-]/u;
const BLOCK_STYLE_KEYS = [
  'align',
  'backgroundColor',
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'lineHeight',
  'spaceAfter',
  'spaceBefore',
  'textAlign',
] as const;

interface CapturedBlockFormat {
  readonly identity:
    | Readonly<{ kind: 'heading'; level: number }>
    | Readonly<{ kind: 'paragraph' }>
    | null;
  readonly settings: Readonly<Record<string, unknown>>;
}

interface InternalCapturedFormat extends CapturedFormat {
  readonly __formatPainter: true;
  readonly block: CapturedBlockFormat | null;
  readonly text: Readonly<Record<string, unknown>>;
}

/** Opaque captured formatting snapshot applied by `FormatPainterPlugin`. */
export type CapturedFormat = Readonly<Record<string, unknown>>;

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

function isMetadataMarkKey(key: string): boolean {
  return (
    key === 'text' ||
    key === 'comment' ||
    key.startsWith('comment_') ||
    key === 'suggestion' ||
    key.startsWith('suggestion_') ||
    key === 'authored' ||
    key.startsWith('authored_')
  );
}

function isListBlock(block: ElementNode) {
  return (
    block.listType !== undefined ||
    block.listStyleType !== undefined ||
    block.type === 'list'
  );
}

function* selectedLeaves(
  editor: Editor,
  start: Point,
  end: Point,
  root?: string
) {
  for (const [node, path] of editor.read.nodes({ root })) {
    if (!isTextNode(node) || pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    yield [node, path] as const;
  }
}

function findLowestBlockForPoint(
  editor: Editor,
  point: Point,
  root?: string
): readonly [ElementNode, Path] | null {
  for (let depth = point.path.length - 1; depth >= 1; depth -= 1) {
    const candidate = point.path.slice(0, depth);
    const node = editor.read.node(candidate, root);
    if (node && isElementNode(node) && !editor.kit.schema.isInline(node.type)) {
      return [node, candidate];
    }
  }
  return null;
}

function isRangeCoveringBlock(
  block: ElementNode,
  blockPath: Path,
  start: Point,
  end: Point
): boolean {
  const leaves = collectBlockTextLeaves(block, blockPath);
  if (leaves.length === 0) return false;
  const firstLeaf = leaves[0];
  const lastLeaf = leaves.at(-1);
  if (!lastLeaf) return false;
  const blockStart: Point = { offset: 0, path: firstLeaf[1] };
  const blockEnd: Point = {
    offset: lastLeaf[0].text.length,
    path: lastLeaf[1],
  };
  return (
    PointApi.compare(start, blockStart) <= 0 &&
    PointApi.compare(end, blockEnd) >= 0 &&
    PointApi.compare(blockStart, blockEnd) < 0
  );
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

function captureFormatFromEditor(editor: Editor): {
  readonly copied: InternalCapturedFormat;
  readonly range: Range;
  readonly root?: string;
} | null {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return null;

  const range: Range = { anchor: sel.anchor, focus: sel.focus };
  const [start, end] = RangeApi.edges(range);
  const collapsed = PointApi.equals(start, end);

  let firstLeaf: TextNode | null = null;
  let firstLeafPath: Path | null = null;

  if (collapsed) {
    const node = editor.read.node(start.path, sel.root);
    if (node && isTextNode(node)) {
      firstLeaf = node;
      firstLeafPath = start.path;
    }
  } else {
    for (const [node, path] of selectedLeaves(editor, start, end, sel.root)) {
      if (pathEquals(path, start.path) && start.offset >= node.text.length) {
        continue;
      }
      if (pathEquals(path, end.path) && end.offset === 0) continue;
      firstLeaf = node;
      firstLeafPath = path;
      break;
    }
  }

  if (!firstLeaf || !firstLeafPath) return null;

  const textMarks: Record<string, unknown> = {};
  const marks = collapsed ? (editor.read.marks() ?? firstLeaf) : firstLeaf;
  for (const [k, v] of Object.entries(marks)) {
    if (!isMetadataMarkKey(k) && v !== undefined && v !== false) {
      textMarks[k] = v;
    }
  }

  let blockFormat: CapturedBlockFormat | null = null;
  if (!collapsed) {
    const blockHit = findLowestBlockForPoint(
      editor,
      { offset: 0, path: firstLeafPath },
      sel.root
    );
    if (
      blockHit &&
      isRangeCoveringBlock(blockHit[0], blockHit[1], start, end)
    ) {
      const [block] = blockHit;
      const settings: Record<string, unknown> = {};
      for (const key of BLOCK_STYLE_KEYS) {
        if (block[key] !== undefined) settings[key] = block[key];
      }
      const identity: CapturedBlockFormat['identity'] = isListBlock(block)
        ? null
        : block.type === 'paragraph'
          ? { kind: 'paragraph' }
          : block.type === 'heading' && typeof block.level === 'number'
            ? { kind: 'heading', level: block.level }
            : null;
      blockFormat = { identity, settings };
    }
  }

  return {
    copied: {
      __formatPainter: true,
      block: blockFormat,
      text: textMarks,
    },
    range,
    root: sel.root,
  };
}

function extractCapturedFormat(copied: CapturedFormat): InternalCapturedFormat {
  if (copied?.__formatPainter === true) {
    return copied as InternalCapturedFormat;
  }
  const text: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(copied)) {
    if (!isMetadataMarkKey(k) && v !== undefined) text[k] = v;
  }
  return { __formatPainter: true, block: null, text };
}

function applyCapturedFormatInTx(
  editor: Editor,
  copiedRaw: CapturedFormat,
  target: Range,
  options?: {
    readonly keepSelection?: 'collapsed-caret' | 'preserve-range';
    readonly root?: string;
  }
): boolean {
  const [start, end] = RangeApi.edges(target);
  if (PointApi.equals(start, end)) return false;

  const backward = RangeApi.isBackward(target);
  const root = options?.root;
  const format = extractCapturedFormat(copiedRaw);

  const leafEntries = [...selectedLeaves(editor, start, end, root)];
  if (leafEntries.length === 0) return false;

  const coveredBlocks: Array<readonly [ElementNode, Path]> = [];
  if (format.block) {
    const rawBlocks = editor.read.nodes.blocks({
      at: {
        anchor: start,
        focus: end,
        kind: 'text',
        ...(root ? { root } : {}),
      },
      mode: 'lowest',
      root,
    });
    for (const [block, path] of rawBlocks) {
      if (
        isElementNode(block) &&
        isRangeCoveringBlock(block, path, start, end)
      ) {
        coveredBlocks.push([block, path]);
      }
    }
  }

  const keepSel = options?.keepSelection ?? 'preserve-range';
  const prevCaret = editor.read.selection();

  const committed = editor.tx(
    (tx) => {
      const touchedParents = new Map<string, Path>();
      let firstTargetPath: Path | null = null;
      let lastTargetPath: Path | null = null;
      let lastTargetLen = 0;

      // Track absolute flat character offsets inside start/end blocks so we can
      // restore an exact selection after adjacent equal-mark leaves merge.
      const track = (point: Point, edge: 'start' | 'end') => {
        const path = point.path.slice(0, -1);
        const offset = calcFlatOffsetInParent(tx.getValue(), path, point, root);
        return () =>
          resolveFlatOffsetInParent(tx.getValue(), path, offset, edge, root);
      };
      const restoreCaret =
        keepSel === 'collapsed-caret' && prevCaret?.kind === 'text'
          ? track(prevCaret.anchor, 'end')
          : undefined;
      const restoreStart = track(start, 'start');
      const restoreEnd = track(end, 'end');

      for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
        const [leaf, path] = leafEntries[i];
        const len = leaf.text.length;
        const isStart = pathEquals(path, start.path);
        const isEnd = pathEquals(path, end.path);
        const from = isStart ? Math.max(0, Math.min(start.offset, len)) : 0;
        const to = isEnd ? Math.max(from, Math.min(end.offset, len)) : len;
        if (from === to && len > 0) continue;

        if (to < len) tx.splitLeaf(path, to, root);
        if (from > 0) tx.splitLeaf(path, from, root);

        const targetPath: Path =
          from > 0 ? [...path.slice(0, -1), (path.at(-1) ?? 0) + 1] : path;
        const patch: Record<string, unknown> = {};
        for (const k of Object.keys(leaf)) {
          if (!isMetadataMarkKey(k)) patch[k] = undefined;
        }
        for (const [k, v] of Object.entries(format.text)) {
          if (!isMetadataMarkKey(k) && v !== undefined) patch[k] = v;
        }
        if (Object.keys(patch).length > 0) {
          tx.setLeafMarks(targetPath, patch, root);
        }
        const parent = targetPath.slice(0, -1);
        touchedParents.set(parent.join(','), parent);
        if (lastTargetPath === null) {
          lastTargetPath = targetPath;
          lastTargetLen = to - from;
        }
        firstTargetPath = targetPath;
      }

      if (format.block && coveredBlocks.length > 0) {
        for (const [block, path] of coveredBlocks) {
          const patch: Record<string, unknown> = {};
          for (const key of BLOCK_STYLE_KEYS) {
            if (block[key] !== undefined && !(key in format.block.settings)) {
              patch[key] = undefined;
            }
          }
          Object.assign(patch, format.block.settings);
          if (
            !isListBlock(block) &&
            format.block.identity &&
            (block.type === 'paragraph' || block.type === 'heading')
          ) {
            if (format.block.identity.kind === 'paragraph') {
              patch.type = 'paragraph';
              patch.level = undefined;
            } else {
              patch.type = 'heading';
              patch.level = format.block.identity.level;
            }
          }
          if (Object.keys(patch).length > 0) {
            tx.setNodeProps(path, patch, root);
          }
        }
      }

      for (const parentPath of touchedParents.values()) {
        mergeAdjacentEqualMarkLeaves(tx, parentPath, root);
      }

      if (restoreCaret) {
        const pt = restoreCaret();
        if (pt) {
          tx.setSelection({
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
        }
      } else if (firstTargetPath && lastTargetPath) {
        const nextStart = restoreStart() ?? {
          offset: 0,
          path: firstTargetPath,
        };
        const nextEnd = restoreEnd() ?? {
          offset: lastTargetLen,
          path: lastTargetPath,
        };
        tx.setSelection({
          anchor: backward ? nextEnd : nextStart,
          focus: backward ? nextStart : nextEnd,
          kind: 'text',
          ...(root ? { root } : {}),
        });
      }
    },
    { merge: false, origin: 'format-painter:paint' }
  );

  return committed !== null;
}

const BaseFormatPainterPluginCore = definePlugin({
  initialViewState: initialFormatPainterState,
  key: 'format_painter',
  stateFields: initialFormatPainterState,
}).extend((extCtx) => {
  const { editor } = extCtx;
  const viewStore = (extCtx.viewStore ??
    extCtx.store) as StateStore<FormatPainterViewState>;
  const pluginStore = extCtx.store;

  const syncStores = (patch: Partial<FormatPainterViewState>) => {
    viewStore.set(patch);
    if (pluginStore !== viewStore) {
      pluginStore.set(patch);
    }
  };

  const readState = (): FormatPainterViewState =>
    ({
      armed: viewStore.get('armed') ?? 'off',
      copied: viewStore.get('copied') ?? null,
      source: viewStore.get('source') ?? null,
    }) as FormatPainterViewState;

  const makeSourceAnchor = (
    range: Range,
    root?: string
  ): FormatPainterRangeAnchor => {
    const handle = editor.createRangeAnchor(range.anchor, range.focus, root);
    return {
      release: () => {
        handle.destroy();
      },
      resolve: () => handle.read(),
    };
  };

  const capture = (armed?: 'once' | 'sticky'): boolean => {
    const captured = captureFormatFromEditor(editor);
    if (!captured) return false;
    const previous = readState().source;
    previous?.release();
    const { copied, range, root } = captured;
    if (armed) {
      syncStores({ armed, copied, source: makeSourceAnchor(range, root) });
    } else if (previous) {
      syncStores({ copied, source: makeSourceAnchor(range, root) });
    } else syncStores({ copied });
    return true;
  };

  const arm = ({
    sticky = false,
  }: Readonly<{ sticky?: boolean }> = {}): boolean =>
    !editor.read.view?.isReadOnly?.() && capture(sticky ? 'sticky' : 'once');
  const copy = (): boolean => capture();

  const disarm = (): boolean => {
    const { armed, source } = readState();
    if (!source && armed === 'off') return false;
    source?.release();
    syncStores({ armed: 'off', source: null });
    return true;
  };

  const paste = (): boolean => {
    const { copied } = readState();
    if (!copied || editor.read.view?.isReadOnly?.()) return false;
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return false;
    return applyCapturedFormatInTx(
      editor,
      copied,
      { anchor: sel.anchor, focus: sel.focus },
      { keepSelection: 'preserve-range', root: sel.root }
    );
  };

  const paintFromPointer = (overrideTarget?: Range | null): boolean => {
    if (editor.read.view?.isReadOnly?.()) return false;
    const brush = readState();
    if (brush.armed === 'off' || !brush.copied) return false;

    const sel = editor.read.selection();
    const activeRoot =
      SelectionApi.root(overrideTarget) ?? SelectionApi.root(sel);

    const range = overrideTarget ?? (sel?.kind === 'text' ? sel : null);
    if (!range) return false;
    const collapsed = RangeApi.isCollapsed(range);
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
      const [sStart, sEnd] = RangeApi.edges(sourceRange);
      const [tStart, tEnd] = RangeApi.edges(target);
      if (PointApi.equals(sStart, tStart) && PointApi.equals(sEnd, tEnd)) {
        return false;
      }
    }

    const painted = applyCapturedFormatInTx(editor, brush.copied, target, {
      keepSelection: collapsed ? 'collapsed-caret' : 'preserve-range',
      root: activeRoot,
    });
    if (!painted) return false;

    if (brush.armed === 'once') {
      brush.source?.release();
      if (readState().source === brush.source) {
        syncStores({ armed: 'off', source: null });
      }
    }
    return true;
  };

  return {
    api: () => ({
      arm,
      copy,
      disarm,
      paintFromPointer,
      paste,
    }),
  };
});

/** Copies formatting from a selection and applies it to text by shortcut or pointer. */
export const BaseFormatPainterPlugin = BaseFormatPainterPluginCore.extend({
  shortcuts: {
    copy: {
      handler: ({ editor }) =>
        Boolean(editor.plugin(BaseFormatPainterPluginCore).api?.copy?.()),
      keys: 'mod+alt+keyc',
    },
    disarm: {
      handler: ({ editor }) =>
        Boolean(editor.plugin(BaseFormatPainterPluginCore).api?.disarm?.()),
      keys: 'escape',
    },
    paste: {
      handler: ({ editor }) =>
        Boolean(editor.plugin(BaseFormatPainterPluginCore).api?.paste?.()),
      keys: 'mod+alt+keyv',
    },
  },
});

export function resolveDocumentEdgePoint(
  editor: Editor,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const children = editor.read.children(root);
  if (children.length === 0) return null;
  const leaves: Array<readonly [TextNode, Path]> = [];
  for (let i = 0; i < children.length; i += 1) {
    collectBlockTextLeaves(children[i], [i], leaves);
  }
  if (leaves.length === 0) return null;
  if (edge === 'start') {
    return { offset: 0, path: leaves[0][1] };
  }
  const last = leaves.at(-1);
  return last ? { offset: last[0].text.length, path: last[1] } : null;
}
