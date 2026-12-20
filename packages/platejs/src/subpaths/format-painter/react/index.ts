import { useEffect, useLayoutEffect } from 'react';

import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  SelectionApi,
  type StateStore,
  type TextNode,
  type Transaction,
} from '../../../core';
import {
  type EditableSiblingProps,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useViewStore,
} from '../../react';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const FORMAT_PAINTER_ATTRIBUTE = 'data-editor-format-painter';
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

interface InternalCapturedFormat {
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

function comparePoints(a: Point, b: Point): number {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0 ? cmp : a.offset - b.offset;
}

function pointEquals(a: Point, b: Point): boolean {
  return a.offset === b.offset && pathEquals(a.path, b.path);
}

function rangeEdges(range: Range): readonly [Point, Point] {
  return comparePoints(range.anchor, range.focus) <= 0
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];
}

function sameLeafMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

function mergeAdjacentEqualMarkLeavesInParent(
  tx: Transaction,
  parentPath: Path,
  root?: string
): void {
  if (parentPath.length === 0) return;
  const initial = getNodeAtDoc(tx.getValue(), parentPath, root);
  if (!initial || !isElementNode(initial) || initial.children.length <= 1) {
    return;
  }
  for (let i = initial.children.length - 1; i >= 1; i -= 1) {
    const live = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (!live || !isElementNode(live) || i >= live.children.length) continue;
    const left = live.children[i - 1];
    const right = live.children[i];
    if (isTextNode(left) && isTextNode(right) && sameLeafMarks(left, right)) {
      tx.joinNodes([...parentPath, i], root);
    }
  }
}

function collectTextLeavesInBlock(
  node: Descendant,
  prefix: Path,
  out: Array<readonly [TextNode, Path]> = []
): Array<readonly [TextNode, Path]> {
  if (isTextNode(node)) {
    out.push([node, prefix]);
    return out;
  }
  if (isElementNode(node)) {
    for (let i = 0; i < node.children.length; i += 1) {
      collectTextLeavesInBlock(node.children[i], [...prefix, i], out);
    }
  }
  return out;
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
  const leaves = collectTextLeavesInBlock(block, blockPath);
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
    comparePoints(start, blockStart) <= 0 &&
    comparePoints(end, blockEnd) >= 0 &&
    comparePoints(blockStart, blockEnd) < 0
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
  const leaves = collectTextLeavesInBlock(block, blockPath);
  if (leaves.length === 0) return null;

  let flatText = '';
  let caretFlat = -1;
  const segments: Array<{
    readonly end: number;
    readonly path: Path;
    readonly start: number;
  }> = [];

  for (const [leaf, path] of leaves) {
    const start = flatText.length;
    if (pathEquals(path, caret.path)) {
      caretFlat = start + Math.max(0, Math.min(caret.offset, leaf.text.length));
    }
    flatText += leaf.text;
    segments.push({ end: flatText.length, path, start });
  }

  if (caretFlat < 0 || flatText.length === 0) return null;

  let probe = caretFlat;
  if (
    (probe >= flatText.length || !WORD_CHAR_RE.test(flatText[probe])) &&
    probe > 0 &&
    WORD_CHAR_RE.test(flatText[probe - 1])
  ) {
    probe -= 1;
  }
  if (probe >= flatText.length || !WORD_CHAR_RE.test(flatText[probe])) {
    return null;
  }

  let wordStart = probe;
  while (wordStart > 0 && WORD_CHAR_RE.test(flatText[wordStart - 1])) {
    wordStart -= 1;
  }
  let wordEnd = probe + 1;
  while (wordEnd < flatText.length && WORD_CHAR_RE.test(flatText[wordEnd])) {
    wordEnd += 1;
  }
  if (wordEnd <= wordStart) return null;

  const pointForFlat = (flatOffset: number, edge: 'end' | 'start'): Point => {
    for (const seg of segments) {
      if (
        edge === 'start'
          ? flatOffset >= seg.start && flatOffset < seg.end
          : flatOffset > seg.start && flatOffset <= seg.end
      ) {
        return { offset: flatOffset - seg.start, path: seg.path };
      }
    }
    const last = segments.at(-1);
    return last ? { offset: last.end - last.start, path: last.path } : caret;
  };

  return {
    anchor: pointForFlat(wordStart, 'start'),
    focus: pointForFlat(wordEnd, 'end'),
  };
}

function captureFormatFromEditor(editor: Editor): {
  readonly copied: InternalCapturedFormat;
  readonly range: Range;
  readonly root?: string;
} | null {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return null;

  const range: Range = { anchor: sel.anchor, focus: sel.focus };
  const [start, end] = rangeEdges(range);
  const collapsed = pointEquals(start, end);

  let firstLeaf: TextNode | null = null;
  let firstLeafPath: Path | null = null;

  if (collapsed) {
    const node = editor.read.node(start.path, sel.root);
    if (node && isTextNode(node)) {
      firstLeaf = node;
      firstLeafPath = start.path;
    }
  } else {
    for (const [node, path] of editor.read.nodes({ root: sel.root })) {
      if (!isTextNode(node)) continue;
      if (pathCompare(path, start.path) < 0) continue;
      if (pathCompare(path, end.path) > 0) break;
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
  if (collapsed) {
    const activeMarks = editor.read.marks();
    const sourceObj = activeMarks ?? firstLeaf;
    for (const [k, v] of Object.entries(sourceObj)) {
      if (!isMetadataMarkKey(k) && v !== undefined && v !== false) {
        textMarks[k] = v;
      }
    }
  } else {
    for (const [k, v] of Object.entries(firstLeaf)) {
      if (!isMetadataMarkKey(k) && v !== undefined && v !== false) {
        textMarks[k] = v;
      }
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
      const hasList =
        block.listType !== undefined ||
        block.listStyleType !== undefined ||
        block.type === 'list';
      const identity: CapturedBlockFormat['identity'] = hasList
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
  if (
    copied &&
    typeof copied === 'object' &&
    '__formatPainter' in copied &&
    (copied as { readonly __formatPainter?: unknown }).__formatPainter === true
  ) {
    return copied as unknown as InternalCapturedFormat;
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
  const [start, end] = rangeEdges(target);
  if (pointEquals(start, end)) return false;

  const backward = comparePoints(target.anchor, target.focus) > 0;
  const root = options?.root;
  const format = extractCapturedFormat(copiedRaw);

  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const [node, path] of editor.read.nodes({ root })) {
    if (!isTextNode(node)) continue;
    if (pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    leafEntries.push([node, path]);
  }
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
      const startBlockPath = start.path.slice(0, -1);
      const endBlockPath = end.path.slice(0, -1);
      const calcFlatOffset = (blockPath: Path, point: Point): number => {
        const blk = getNodeAtDoc(tx.getValue(), blockPath, root);
        if (!blk || !isElementNode(blk)) return 0;
        let offset = 0;
        for (const [leaf, p] of collectTextLeavesInBlock(blk, blockPath)) {
          if (pathEquals(p, point.path)) {
            return (
              offset + Math.max(0, Math.min(point.offset, leaf.text.length))
            );
          }
          offset += leaf.text.length;
        }
        return offset;
      };
      const startFlat = calcFlatOffset(startBlockPath, start);
      const endFlat = calcFlatOffset(endBlockPath, end);
      const caretFlat =
        keepSel === 'collapsed-caret' && prevCaret?.kind === 'text'
          ? calcFlatOffset(prevCaret.anchor.path.slice(0, -1), prevCaret.anchor)
          : -1;
      const caretBlockPath =
        keepSel === 'collapsed-caret' && prevCaret?.kind === 'text'
          ? prevCaret.anchor.path.slice(0, -1)
          : null;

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
          for (const [key, value] of Object.entries(format.block.settings)) {
            patch[key] = value;
          }
          const hasList =
            block.listType !== undefined ||
            block.listStyleType !== undefined ||
            block.type === 'list';
          if (
            !hasList &&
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
        mergeAdjacentEqualMarkLeavesInParent(tx, parentPath, root);
      }

      const resolveFlatPoint = (
        blockPath: Path,
        flatOffset: number,
        edge: 'end' | 'start'
      ): Point | null => {
        const blk = getNodeAtDoc(tx.getValue(), blockPath, root);
        if (!blk || !isElementNode(blk)) return null;
        const leaves = collectTextLeavesInBlock(blk, blockPath);
        if (leaves.length === 0) return null;
        let acc = 0;
        for (const [leaf, p] of leaves) {
          const nextAcc = acc + leaf.text.length;
          if (
            edge === 'start'
              ? flatOffset >= acc && flatOffset < nextAcc
              : flatOffset >= acc && flatOffset <= nextAcc
          ) {
            return { offset: flatOffset - acc, path: p };
          }
          acc = nextAcc;
        }
        const last = leaves.at(-1);
        return last ? { offset: last[0].text.length, path: last[1] } : null;
      };

      if (keepSel === 'collapsed-caret' && caretBlockPath && caretFlat >= 0) {
        const pt = resolveFlatPoint(caretBlockPath, caretFlat, 'end');
        if (pt) {
          tx.setSelection({
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
        }
      } else if (firstTargetPath && lastTargetPath) {
        const nextStart = resolveFlatPoint(
          startBlockPath,
          startFlat,
          'start'
        ) ?? {
          offset: 0,
          path: firstTargetPath,
        };
        const nextEnd = resolveFlatPoint(endBlockPath, endFlat, 'end') ?? {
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

  const arm = ({
    sticky = false,
  }: Readonly<{ sticky?: boolean }> = {}): boolean => {
    if (editor.read.view?.isReadOnly?.()) return false;
    const captured = captureFormatFromEditor(editor);
    if (!captured) return false;
    readState().source?.release();
    syncStores({
      armed: sticky ? 'sticky' : 'once',
      copied: captured.copied as unknown as CapturedFormat,
      source: makeSourceAnchor(captured.range, captured.root),
    });
    return true;
  };

  const copy = (): boolean => {
    const captured = captureFormatFromEditor(editor);
    if (!captured) return false;
    const prevSource = readState().source;
    if (prevSource) {
      prevSource.release();
      syncStores({
        copied: captured.copied as unknown as CapturedFormat,
        source: makeSourceAnchor(captured.range, captured.root),
      });
    } else {
      syncStores({
        copied: captured.copied as unknown as CapturedFormat,
      });
    }
    return true;
  };

  const disarm = (): boolean => {
    const prevSource = readState().source;
    if (!prevSource && readState().armed === 'off') return false;
    prevSource?.release();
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

    let target: Range | null = null;
    let collapsed = false;

    if (overrideTarget) {
      collapsed = pointEquals(overrideTarget.anchor, overrideTarget.focus);
      target = collapsed
        ? resolveWordRangeAtCaret(editor, overrideTarget.anchor, activeRoot)
        : overrideTarget;
    } else {
      if (!sel || sel.kind !== 'text') return false;
      collapsed = pointEquals(sel.anchor, sel.focus);
      target = collapsed
        ? resolveWordRangeAtCaret(editor, sel.anchor, sel.root)
        : { anchor: sel.anchor, focus: sel.focus };
    }
    if (!target) return false;

    const sourceRange = brush.source?.resolve();
    if (sourceRange) {
      const [sStart, sEnd] = rangeEdges(sourceRange);
      const [tStart, tEnd] = rangeEdges(target);
      if (pointEquals(sStart, tStart) && pointEquals(sEnd, tEnd)) {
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

const BaseFormatPainterPlugin = BaseFormatPainterPluginCore.extend({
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

function resolveDocumentEdgePoint(
  editor: Editor,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const children = editor.read.children(root);
  if (children.length === 0) return null;
  const leaves: Array<readonly [TextNode, Path]> = [];
  for (let i = 0; i < children.length; i += 1) {
    collectTextLeavesInBlock(children[i], [i], leaves);
  }
  if (leaves.length === 0) return null;
  if (edge === 'start') {
    return { offset: 0, path: leaves[0][1] };
  }
  const last = leaves.at(-1);
  return last ? { offset: last[0].text.length, path: last[1] } : null;
}

const mountedHosts = new WeakMap<Editor, number>();

function FormatPainterHostAttribute({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const armed = useViewStore(FormatPainterPlugin, (state) => state.armed);
  const readOnly = useEditorReadOnly();

  useIsomorphicLayoutEffect(() => {
    mountedHosts.set(editor, (mountedHosts.get(editor) ?? 0) + 1);
    return () => {
      const remaining = (mountedHosts.get(editor) ?? 1) - 1;
      if (remaining > 0) {
        mountedHosts.set(editor, remaining);
      } else {
        mountedHosts.delete(editor);
        editor.plugin(FormatPainterPlugin).api.disarm();
      }
    };
  }, [editor]);

  useIsomorphicLayoutEffect(() => {
    const host = editableRef.current;
    if (!host) return undefined;
    if (readOnly || armed === 'off') {
      host.removeAttribute(FORMAT_PAINTER_ATTRIBUTE);
      return undefined;
    }

    host.setAttribute(FORMAT_PAINTER_ATTRIBUTE, armed);

    const ownerDoc = host.ownerDocument;
    const ownerWin = ownerDoc.defaultView ?? window;
    let pointerActive = false;
    const selectedText = () => {
      const selection = ownerDoc.getSelection();
      if (
        !selection ||
        selection.isCollapsed ||
        !host.contains(selection.anchorNode) ||
        !host.contains(selection.focusNode)
      ) {
        return null;
      }
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      return { anchorNode, anchorOffset, focusNode, focusOffset };
    };
    let touchSelection: ReturnType<typeof selectedText> = null;
    let paintTimer: ReturnType<typeof setTimeout> | null = null;

    const detachWindowListeners = () => {
      touchSelection = null;
      ownerWin.removeEventListener('pointerup', onPointerUp, false);
      ownerWin.removeEventListener('pointercancel', onPointerCancel, false);
      ownerWin.removeEventListener('mouseup', onMouseUp, false);
    };

    const finishPaint = () => {
      if (!pointerActive) return;
      pointerActive = false;
      detachWindowListeners();

      if (paintTimer !== null) {
        clearTimeout(paintTimer);
      }

      // Wait for mouseup default selection collapse / browser selectionchange
      // to settle before syncing and painting.
      paintTimer = setTimeout(() => {
        paintTimer = null;
        if (!host.isConnected) return;
        const domSel = ownerDoc.getSelection?.();
        let overrideRange: Range | null = null;

        if (domSel && domSel.anchorNode && domSel.focusNode) {
          const anchorInHost = host.contains(domSel.anchorNode);
          const focusInHost = host.contains(domSel.focusNode);
          if (anchorInHost && focusInHost) {
            ownerDoc.dispatchEvent(new Event('selectionchange'));
          } else if (anchorInHost && !focusInHost) {
            ownerDoc.dispatchEvent(new Event('selectionchange'));
            const curSel = editor.read.selection();
            if (curSel?.kind === 'text') {
              const pos = host.compareDocumentPosition(domSel.focusNode);
              const edgePt =
                pos & host.DOCUMENT_POSITION_FOLLOWING
                  ? resolveDocumentEdgePoint(editor, 'end', curSel.root)
                  : pos & host.DOCUMENT_POSITION_PRECEDING
                    ? resolveDocumentEdgePoint(editor, 'start', curSel.root)
                    : null;
              if (edgePt) {
                overrideRange = {
                  anchor: curSel.anchor,
                  focus: edgePt,
                };
              }
            }
          }
        }

        const api = editor.plugin(FormatPainterPlugin).api as {
          readonly paintFromPointer?: (target?: Range | null) => boolean;
        };
        api.paintFromPointer?.(overrideRange);
      }, 0);
    };

    const onPointerUp = () => finishPaint();
    const onMouseUp = () => finishPaint();
    const onPointerCancel = (event: PointerEvent) => {
      const selection = event.pointerType === 'touch' ? selectedText() : null;
      // Android cancels the pointer when a long press selects a word.
      if (
        selection &&
        (!touchSelection ||
          selection.anchorNode !== touchSelection.anchorNode ||
          selection.focusNode !== touchSelection.focusNode ||
          selection.anchorOffset !== touchSelection.anchorOffset ||
          selection.focusOffset !== touchSelection.focusOffset)
      ) {
        finishPaint();
        return;
      }
      pointerActive = false;
      detachWindowListeners();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || readOnly) return;
      if (
        event.target instanceof ownerWin.Element &&
        event.target.closest(
          '[contenteditable="false"], input, button, select, textarea'
        )
      ) {
        return;
      }
      touchSelection = event.pointerType === 'touch' ? selectedText() : null;
      pointerActive = true;
      // For mouse input, wait for mouseup (which runs after click-collapse of
      // an existing selection); for touch/pen, listen to pointerup.
      if (event.pointerType === 'mouse') {
        ownerWin.addEventListener('mouseup', onMouseUp, false);
      } else {
        ownerWin.addEventListener('pointerup', onPointerUp, false);
      }
      ownerWin.addEventListener('pointercancel', onPointerCancel, false);
    };

    const onEscapeKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      const api = editor.plugin(FormatPainterPlugin).api as {
        readonly disarm?: () => boolean;
      };
      if (api.disarm?.()) {
        // native-override: consume Escape when disarming the active format painter brush
        event.preventDefault();
      }
    };

    host.addEventListener('pointerdown', onPointerDown, true);
    ownerDoc.addEventListener('keydown', onEscapeKeyDown, false);

    return () => {
      if (paintTimer !== null) {
        clearTimeout(paintTimer);
        paintTimer = null;
      }
      host.removeAttribute(FORMAT_PAINTER_ATTRIBUTE);
      host.removeEventListener('pointerdown', onPointerDown, true);
      ownerDoc.removeEventListener('keydown', onEscapeKeyDown, false);
      detachWindowListeners();
    };
  }, [armed, editableRef, editor, readOnly]);

  return null;
}

/**
 * Copy the look of one piece of text onto another. Arm the brush on a
 * selection, then make a pointer selection: the brush paints it, or the word
 * under a click or tap, and a once brush goes down.
 */
export const FormatPainterPlugin = toReactPlugin(
  BaseFormatPainterPlugin.extend({
    slots: {
      afterEditable: FormatPainterHostAttribute,
    },
  })
);
