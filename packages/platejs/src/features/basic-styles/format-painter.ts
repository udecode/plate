import {
  blockOf,
  definePlugin,
  type Editor,
  ends,
  getPluginViewStore,
  isCollapsed,
  keymap,
  pluginStoreFacet,
  provide,
  rangeOf,
  selectionOf,
  type Span,
  span,
  type StateStore,
  textOf,
} from '../../core';
import {
  applyFormattingSnapshot,
  type CapturedFormat,
  captureFormattingSnapshot,
  type FormatOptions,
} from './format-kernel.internal';

const WORD_CHAR_RE = /[\p{L}\p{N}_'-]/u;

export type { CapturedFormat } from './format-kernel.internal';

/** Anchor tracking the source range a format painter brush copied from. */
export type FormatPainterRangeAnchor = {
  readonly release: () => void;
  readonly resolve: (editor?: Editor) => Span | null;
};

/**
 * One view's format painter. An armed brush holds the look it copied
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

function resolveWordSpanAtCaret(editor: Editor, at: Span): Span | null {
  const block = blockOf(editor, at.anchor);
  if (!block) return null;
  const text = textOf(editor, block.key);
  const offset = Math.max(
    0,
    Math.min(at.anchor.pos - block.start, text.length)
  );
  let start = offset;
  let end = offset;
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && WORD_CHAR_RE.test(text[end] ?? '')) end += 1;
  if (start === end) return null;
  return span(block.start + start, block.start + end, block.root);
}

function paintFormatInTx(
  editor: Editor,
  copied: CapturedFormat,
  target: Span,
  keepSelection: 'collapsed-caret' | 'preserve-range'
): boolean {
  let applied = false;
  const committed = editor.update(
    (tx) => {
      applied = applyFormattingSnapshot(tx, editor, copied, {
        at: target,
        keepSelection,
      });
    },
    { merge: false, tags: ['format-painter:paint'] }
  );
  return applied && committed !== null;
}

/** Returns the per-view state store backing `FormatPainterPlugin` on `editor`. */
export function getFormatPainterViewStore(
  editor: Editor
): StateStore<FormatPainterViewState> {
  return getPluginViewStore(editor, FormatPainterPlugin);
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
  range: Span
): FormatPainterRangeAnchor => {
  let active = true;
  const anchor = editor.doc.anchor(range);
  return {
    release: () => {
      active = false;
    },
    resolve: (ed = editor) => {
      if (!active) return null;
      const located = ed.doc.locate(anchor);
      return located.pieces[0] ?? null;
    },
  };
};

const captureFormatPainterSelection = (
  editor: Editor,
  armed?: 'once' | 'sticky'
): boolean => {
  const range = rangeOf(selectionOf(editor));
  if (!range) return false;
  const copied = captureFormattingSnapshot(editor, {
    allowCollapsed: true,
    at: range,
  });
  if (!copied) return false;
  const viewStore = getFormatPainterViewStore(editor);
  const previous = readFormatPainterState(viewStore).source;
  previous?.release();
  const source =
    armed || previous
      ? makeFormatPainterSourceAnchor(editor, range)
      : undefined;
  viewStore.set({
    ...(armed ? { armed } : {}),
    copied,
    ...(source ? { source } : {}),
  } as Partial<FormatPainterViewState>);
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
    !editor.readOnly &&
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
  viewStore.set({
    armed: 'off',
    source: null,
  } as Partial<FormatPainterViewState>);
  return true;
}

/** Applies previously copied format painter styles to the current selection on `editor`. */
export function formatPainterPaste(editor: Editor): boolean {
  const viewStore = getFormatPainterViewStore(editor);
  const { copied } = readFormatPainterState(viewStore);
  const range =
    !editor.readOnly && copied ? rangeOf(selectionOf(editor)) : null;
  return copied && range
    ? paintFormatInTx(editor, copied, range, 'preserve-range')
    : false;
}

/** Applies an armed format painter brush following a pointer selection or click on `editor`. */
export function formatPainterPaintFromPointer(
  editor: Editor,
  overrideTarget?: Span | null
): boolean {
  const viewStore = getFormatPainterViewStore(editor);
  const brush = !editor.readOnly ? readFormatPainterState(viewStore) : null;
  if (!brush || brush.armed === 'off' || !brush.copied) return false;

  const range = overrideTarget ?? rangeOf(selectionOf(editor));
  if (!range) return false;
  const collapsed = isCollapsed(range);
  const target = collapsed ? resolveWordSpanAtCaret(editor, range) : range;
  if (!target) return false;

  const sourceRange = brush.source?.resolve(editor);
  if (sourceRange) {
    const s = ends(sourceRange);
    const t = ends(target);
    if (s.from === t.from && s.to === t.to && s.root === t.root) {
      return false;
    }
  }

  if (
    !paintFormatInTx(
      editor,
      brush.copied,
      target,
      collapsed ? 'collapsed-caret' : 'preserve-range'
    )
  ) {
    return false;
  }

  if (brush.armed === 'once') {
    brush.source?.release();
    if (readFormatPainterState(viewStore).source === brush.source) {
      viewStore.set({
        armed: 'off',
        source: null,
      } as Partial<FormatPainterViewState>);
    }
  }
  return true;
}

/** Copies formatting from a selection and applies it to text by shortcut or pointer. */
export const FormatPainterPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(pluginStoreFacet, {
        initialViewState: initialFormatPainterState,
        key: 'format_painter',
      }),
      keymap('format_painter', {
        copy: {
          handler: ({ editor }) => formatPainterCopy(editor),
          keys: 'mod+alt+keyc',
          readOnly: true,
        },
        disarm: {
          handler: ({ editor }) => formatPainterDisarm(editor),
          keys: 'escape',
          readOnly: true,
        },
        paste: {
          handler: ({ editor }) => formatPainterPaste(editor),
          keys: 'mod+alt+keyv',
        },
      }),
    ],
    key: 'format_painter',
  });
