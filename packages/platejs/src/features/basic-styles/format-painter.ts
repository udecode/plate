import {
  definePlugin,
  type Editor,
  type ElementNode,
  isElementNode,
  type Path,
  pathEquals,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  type StateStore,
  type TextNode,
} from '../../core';
import {
  applyFormattingSnapshot,
  type CapturedFormat,
  captureFormattingSnapshot,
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
    const node = editor.read.node(candidate, root);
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

const BaseFormatPainterPluginCore = definePlugin({
  initialViewState: initialFormatPainterState,
  key: 'format_painter',
}).extend((extCtx) => {
  const { editor } = extCtx;
  const viewStore = (extCtx.viewStore ??
    extCtx.store) as StateStore<FormatPainterViewState>;

  const setViewState = (patch: Partial<FormatPainterViewState>) => {
    viewStore.set(patch);
  };
  const isReadOnly = () => Boolean(editor.read.view?.isReadOnly?.());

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
    return { release: () => handle.destroy(), resolve: () => handle.read() };
  };

  const capture = (armed?: 'once' | 'sticky'): boolean => {
    const sel = editor.read.selection();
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
    const previous = readState().source;
    previous?.release();
    const range: Range = { anchor: sel.anchor, focus: sel.focus };
    const source =
      armed || previous ? makeSourceAnchor(range, sel.root) : undefined;
    setViewState({
      ...(armed ? { armed } : {}),
      copied,
      ...(source ? { source } : {}),
    });
    return true;
  };

  const arm = ({ sticky = false }: Readonly<{ sticky?: boolean }> = {}) =>
    !isReadOnly() && capture(sticky ? 'sticky' : 'once');
  const copy = () => capture();

  const disarm = (): boolean => {
    const { armed, source } = readState();
    if (!source && armed === 'off') return false;
    source?.release();
    setViewState({ armed: 'off', source: null });
    return true;
  };

  const paste = (): boolean => {
    const { copied } = readState();
    const sel = !isReadOnly() && copied ? editor.read.selection() : null;
    return copied && sel?.kind === 'text'
      ? paintFormatInTx(
          editor,
          copied,
          { anchor: sel.anchor, focus: sel.focus },
          { keepSelection: 'preserve-range', root: sel.root }
        )
      : false;
  };

  const paintFromPointer = (overrideTarget?: Range | null): boolean => {
    const brush = !isReadOnly() ? readState() : null;
    if (!brush || brush.armed === 'off' || !brush.copied) return false;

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
      if (readState().source === brush.source) {
        setViewState({ armed: 'off', source: null });
      }
    }
    return true;
  };

  return { api: () => ({ arm, copy, disarm, paintFromPointer, paste }) };
});

/** Copies formatting from a selection and applies it to text by shortcut or pointer. */
export const BaseFormatPainterPlugin = BaseFormatPainterPluginCore.extend({
  shortcuts: {
    copy: {
      handler: ({ editor }) =>
        Boolean(editor.plugin(BaseFormatPainterPluginCore).api?.copy?.()),
      keys: 'mod+alt+keyc',
      readOnly: true,
    },
    disarm: {
      handler: ({ editor }) =>
        Boolean(editor.plugin(BaseFormatPainterPluginCore).api?.disarm?.()),
      keys: 'escape',
      readOnly: true,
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
  const leaves: Array<readonly [TextNode, Path]> = [];
  editor.read
    .children(root)
    .forEach((child, i) => collectBlockTextLeaves(child, [i], leaves));
  const hit = edge === 'start' ? leaves[0] : leaves.at(-1);
  return hit
    ? { offset: edge === 'start' ? 0 : hit[0].text.length, path: hit[1] }
    : null;
}
