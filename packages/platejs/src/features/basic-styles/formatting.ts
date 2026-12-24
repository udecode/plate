import {
  type Point,
  type Editor,
  type ElementNode,
  type Path,
  getNodeAtDoc,
  isElementNode,
  pathCompare,
  pathEquals,
  type Transaction,
  type Descendant,
  isTextNode,
  definePlugin as _defineCorePlugin,
  nodesBlocks,
  selectionGet,
  textDeleteAt,
  textInsertAt,
} from '../../core';
import { runBlockUpdate } from '../basic/block-utils';
import {
  applyFormattingSnapshot,
  type CapturedFormat,
  captureFormattingSnapshot,
  type FormatOptions,
} from './format-kernel.internal';
import { writableFormatTarget } from './selection';

type CapitalizeWordState = 'apostrophe-after-word' | 'other' | 'word';

/** Capitalization transformation mode supported by `formattingCapitalize`. */
export type FormattingCapitalizeMode =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

/** Options controlling target range and locale for `formattingCapitalize`. */
export type FormattingCapitalizeOptions = Readonly<{
  at?: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  };
  locales?: Intl.LocalesArgument;
}>;

const CAPITALIZE_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function stepCapitalizeWordState(
  char: string,
  state: CapitalizeWordState
): CapitalizeWordState {
  if (CAPITALIZE_WORD_CHAR_RE.test(char)) return 'word';
  if (char === "'" || char === '\u2019') {
    return state === 'word' ? 'apostrophe-after-word' : 'other';
  }
  return 'other';
}

function transformCapitalizationSlice(
  text: string,
  mode: FormattingCapitalizeMode,
  locales: Intl.LocalesArgument | undefined,
  initial: CapitalizeWordState
): Readonly<{ next: string; wordState: CapitalizeWordState }> {
  if (mode === 'none') return { next: text, wordState: initial };
  if (mode === 'lowercase') {
    return { next: text.toLocaleLowerCase(locales), wordState: initial };
  }
  if (mode === 'uppercase') {
    return { next: text.toLocaleUpperCase(locales), wordState: initial };
  }

  let state = initial;
  let next = '';
  for (const char of text) {
    if (CAPITALIZE_WORD_CHAR_RE.test(char)) {
      next +=
        state === 'other'
          ? char.toLocaleUpperCase(locales)
          : mode === 'title'
            ? char.toLocaleLowerCase(locales)
            : char;
    } else {
      next += char;
    }
    state = stepCapitalizeWordState(char, state);
  }
  return { next, wordState: state };
}

function collectCapitalizeEdits(
  block: ElementNode,
  blockPath: Path,
  params: Readonly<{
    blockSelection: boolean;
    isVoid: (type: string) => boolean;
    locales: Intl.LocalesArgument | undefined;
    mode: FormattingCapitalizeMode;
    rangeEnd: Point;
    rangeStart: Point;
  }>
): Array<{ end: number; next: string; path: Path; start: number }> {
  const { blockSelection, isVoid, locales, mode, rangeEnd, rangeStart } =
    params;
  const edits: Array<{ end: number; next: string; path: Path; start: number }> =
    [];
  let wordState: CapitalizeWordState = 'other';
  const advance = (slice: string) => {
    for (const char of slice) {
      wordState = stepCapitalizeWordState(char, wordState);
    }
  };
  const tracksWordStart = mode === 'title' || mode === 'capitalize';

  const visit = (children: readonly Descendant[], parentPath: Path) => {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const path: Path = [...parentPath, i];

      if (isElementNode(child)) {
        if (isVoid(child.type)) wordState = 'other';
        else visit(child.children, path);
        continue;
      }
      if (!isTextNode(child)) continue;

      if (!blockSelection) {
        if (pathCompare(path, rangeStart.path) < 0) {
          if (tracksWordStart) advance(child.text);
          continue;
        }
        if (pathCompare(path, rangeEnd.path) > 0) continue;
      }

      const start =
        !blockSelection && pathEquals(path, rangeStart.path)
          ? Math.max(0, Math.min(rangeStart.offset, child.text.length))
          : 0;
      const end =
        !blockSelection && pathEquals(path, rangeEnd.path)
          ? Math.max(0, Math.min(rangeEnd.offset, child.text.length))
          : child.text.length;

      if (!blockSelection && tracksWordStart && start > 0) {
        advance(child.text.slice(0, start));
      }
      if (start >= end) continue;

      const current = child.text.slice(start, end);
      const { next, wordState: nextState } = transformCapitalizationSlice(
        current,
        mode,
        locales,
        wordState
      );
      wordState = nextState;
      if (next !== current) {
        edits.push({ end, next, path, start });
      }
    }
  };

  visit(block.children, blockPath);
  return edits;
}

function capitalizeInTx(
  tx: Transaction,
  editor: Editor,
  mode: FormattingCapitalizeMode,
  options: Readonly<{
    at?: {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    };
    locales?: Intl.LocalesArgument;
  }> = {}
): boolean {
  if (mode === 'none') return false;
  const rawSel = tx.selection() ?? selectionGet(editor);
  const blockSelection = !options.at && rawSel?.kind === 'node';
  const target = options.at ?? (rawSel?.kind === 'text' ? rawSel : null);
  if (!blockSelection && !target) return false;

  const root = options.at?.root ?? rawSel?.root;
  const isVoid = (type: string) => tx.schema.isVoid(type);
  const dummyPoint: Point = { offset: 0, path: [0] };
  let rangeStart = dummyPoint;
  let rangeEnd = dummyPoint;
  let blocks: Array<readonly [ElementNode, Path]> = [];

  if (blockSelection && rawSel?.kind === 'node') {
    const selectedPaths = [...rawSel.paths].toSorted(pathCompare);
    for (const selectedPath of selectedPaths) {
      const node = getNodeAtDoc(tx.getValue(), selectedPath, root);
      if (node && isElementNode(node) && !isVoid(node.type)) {
        blocks.push([node, selectedPath]);
      }
    }
  } else if (target) {
    const cmp = pathCompare(target.anchor.path, target.focus.path);
    if (cmp === 0 && target.anchor.offset === target.focus.offset) {
      return false;
    }
    const backward =
      cmp > 0 || (cmp === 0 && target.anchor.offset > target.focus.offset);
    rangeStart = backward ? target.focus : target.anchor;
    rangeEnd = backward ? target.anchor : target.focus;
    const rawBlocks = nodesBlocks(editor, {
      at: {
        anchor: rangeStart,
        focus: rangeEnd,
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      },
      mode: 'lowest',
      root,
    });
    blocks = rawBlocks.filter(
      (entry): entry is readonly [ElementNode, Path] =>
        isElementNode(entry[0]) && !isVoid(entry[0].type)
    );
  }

  if (blocks.length === 0) return false;

  const doc = tx.getValue();
  blocks = blocks.filter(([, path]) =>
    writableFormatTarget(editor, doc, path, root)
  );
  const edits = blocks.flatMap(([block, blockPath]) =>
    collectCapitalizeEdits(block, blockPath, {
      blockSelection,
      isVoid,
      locales: options.locales,
      mode,
      rangeEnd,
      rangeStart,
    })
  );
  if (edits.length === 0) return false;

  let anchorOffset = target?.anchor.offset ?? 0;
  let focusOffset = target?.focus.offset ?? 0;

  tx.history.newBatch();
  for (const { end, next, path, start } of edits) {
    // Insert at `end` (> 0) before deleting `[start, end)` so the leaf
    // never empties and keeps its exact marks and inline wrappers.
    textInsertAt(tx, { offset: end, path }, next, root);
    textDeleteAt(tx, { offset: start, path }, end - start, root);

    const delta = next.length - (end - start);
    if (delta === 0 || !target) continue;
    if (pathEquals(target.anchor.path, path) && anchorOffset >= end) {
      anchorOffset += delta;
    }
    if (pathEquals(target.focus.path, path) && focusOffset >= end) {
      focusOffset += delta;
    }
  }

  if (!options.at && !blockSelection && target) {
    tx.setSelection({
      anchor: { ...target.anchor, offset: anchorOffset },
      focus: { ...target.focus, offset: focusOffset },
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  }

  return true;
}

/** Captures the active inline and block formatting snapshot from `editor`. */
export function formattingCapture(
  editor: Editor,
  opts?: FormatOptions
): CapturedFormat | undefined {
  return captureFormattingSnapshot(editor, opts);
}

/** Applies a captured formatting snapshot to `target`. */
export function formattingApply(
  target: Editor | Transaction,
  format: CapturedFormat | undefined,
  opts?: FormatOptions
): boolean {
  if (!format) return false;
  return runBlockUpdate(target, (tx, editor) =>
    applyFormattingSnapshot(tx, editor, format, opts)
  );
}

/** Transforms text capitalization across the selected or targeted range on `target`. */
export function formattingCapitalize(
  target: Editor | Transaction,
  mode: FormattingCapitalizeMode,
  options?: FormattingCapitalizeOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    capitalizeInTx(tx, editor, mode, options)
  );
}

/** Clears inline and block formatting across the selected or targeted range on `target`. */
export function formattingClear(
  target: Editor | Transaction,
  opts?: FormatOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    applyFormattingSnapshot(tx, editor, undefined, opts)
  );
}

/** Core plugin for clearing formatting and transforming text capitalization. */
export const BaseFormattingPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    key: 'formatting',
    read: ({ editor }) => ({
      capture: (opts?: FormatOptions) => formattingCapture(editor, opts),
    }),
    shortcuts: {
      clear: {
        keys: 'mod+\\',
        handler: ({ editor }) => formattingClear(editor),
      },
    },
    update: ({ tx }) => ({
      apply: (format: CapturedFormat | undefined, opts?: FormatOptions) =>
        formattingApply(tx as Transaction, format, opts),
      capitalize: (
        mode: FormattingCapitalizeMode,
        options?: FormattingCapitalizeOptions
      ): boolean => formattingCapitalize(tx as Transaction, mode, options),
      clear: (opts?: FormatOptions): boolean =>
        formattingClear(tx as Transaction, opts),
    }),
  });
