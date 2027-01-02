import {
  blocksIn,
  covered,
  definePlugin,
  type Editor,
  ends,
  isCollapsed,
  keymap,
  rangeOf,
  replace,
  runsIn,
  select,
  type Span,
  span,
  type Transaction,
} from '../../core';
import { runBlockUpdate } from '../basic/block-utils';
import {
  applyFormattingSnapshot,
  type CapturedFormat,
  captureFormattingSnapshot,
  type FormatOptions,
} from './format-kernel.internal';
import { isBlockWritable } from './selection';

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
  at?: Span;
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

function capitalizeInTx(
  tx: Transaction,
  editor: Editor,
  mode: FormattingCapitalizeMode,
  options: FormattingCapitalizeOptions = {}
): boolean {
  if (mode === 'none') return false;
  const sel = tx.state.selection;
  const originalRange = options.at ?? rangeOf(sel);
  const ranges: readonly Span[] = options.at ? [options.at] : covered(tx.state);
  if (!ranges.length) return false;
  if (
    originalRange &&
    isCollapsed(originalRange) &&
    !options.at &&
    sel?.kind === 'text'
  ) {
    return false;
  }

  const edits: Array<{
    readonly from: number;
    readonly marks: Readonly<Record<string, unknown>>;
    readonly next: string;
    readonly root: string | undefined;
    readonly to: number;
  }> = [];

  for (const range of ranges) {
    const { from, to, root } = ends(range);
    for (const block of blocksIn(tx, range)) {
      if (!isBlockWritable(block, editor)) continue;
      let wordState: CapitalizeWordState = 'other';
      const tracksWordStart = mode === 'title' || mode === 'capitalize';
      const blockRange = span(block.start, block.end, block.root);
      for (const run of runsIn(tx.state.doc, blockRange)) {
        if (run.to <= from) {
          if (tracksWordStart) {
            for (const ch of run.text) {
              wordState = stepCapitalizeWordState(ch, wordState);
            }
          }
          continue;
        }
        if (run.from >= to) break;
        const sliceStart = Math.max(from, run.from) - run.from;
        const sliceEnd = Math.min(to, run.to) - run.from;
        if (tracksWordStart && sliceStart > 0) {
          for (const ch of run.text.slice(0, sliceStart)) {
            wordState = stepCapitalizeWordState(ch, wordState);
          }
        }
        const current = run.text.slice(sliceStart, sliceEnd);
        const { next, wordState: nextState } = transformCapitalizationSlice(
          current,
          mode,
          options.locales,
          wordState
        );
        wordState = nextState;
        if (next !== current) {
          edits.push({
            from: run.from + sliceStart,
            marks: run.marks,
            next,
            root,
            to: run.from + sliceEnd,
          });
        }
      }
    }
  }

  if (edits.length === 0) return false;

  for (const edit of edits.reverse()) {
    replace(tx, edit.from, edit.to, edit.root, [
      { ...edit.marks, text: edit.next },
    ]);
  }
  if (!options.at && originalRange) {
    select(tx, originalRange);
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
export const FormattingPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      keymap('formatting', {
        clear: {
          handler: ({ editor }) => formattingClear(editor),
          keys: 'mod+\\',
        },
      }),
    ],
    key: 'formatting',
  });
