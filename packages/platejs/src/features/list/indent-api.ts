import type { Editor, Transaction } from '../../core';
import { runBlockUpdate } from '../basic/block-utils';
import {
  createIndentTxActions,
  type IndentChangeOptions,
  type ParagraphIndentInput,
} from './indent-commands';

export type { IndentChangeOptions, ParagraphIndentInput };

const resolveIndentPluginOptions = (editor: Editor): unknown => {
  const entry = editor.kit.pluginsByKey.get('indent');
  const opts = entry?.options;
  const initialState = opts?.initialState;
  const storeState = entry
    ? (editor._resolvePlugin('indent', entry.handle).state.get() as
        | Record<string, unknown>
        | undefined)
    : undefined;
  const baseOpts =
    opts && typeof opts === 'object'
      ? { ...opts, initialState: undefined }
      : undefined;
  return {
    ...baseOpts,
    ...(initialState && typeof initialState === 'object'
      ? initialState
      : undefined),
    ...(storeState && typeof storeState === 'object' ? storeState : undefined),
  };
};

/** Clears block indentation and first-line indent properties on `target`. */
export function indentClear(
  target: Editor | Transaction,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    createIndentTxActions(tx, resolveIndentPluginOptions(editor)).clear(opts)
  );
}

/** Decreases block indentation level by one step on `target`. */
export function indentDecrease(
  target: Editor | Transaction,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    createIndentTxActions(tx, resolveIndentPluginOptions(editor)).decrease(opts)
  );
}

/** Increases block indentation level by one step on `target`. */
export function indentIncrease(
  target: Editor | Transaction,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    createIndentTxActions(tx, resolveIndentPluginOptions(editor)).increase(opts)
  );
}

/** Sets an explicit block indentation level on `target`. */
export function indentSet(
  target: Editor | Transaction,
  level: number,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    createIndentTxActions(tx, resolveIndentPluginOptions(editor)).set(
      level,
      opts
    )
  );
}

/** Sets paragraph start, end, and first-line indentation measurements on `target`. */
export function indentSetParagraphIndent(
  target: Editor | Transaction,
  patch: ParagraphIndentInput,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    createIndentTxActions(
      tx,
      resolveIndentPluginOptions(editor)
    ).setParagraphIndent(patch, opts)
  );
}

/** Sets normalized paragraph tab stops on `target`. */
export function indentSetTabStops(
  target: Editor | Transaction,
  stops: unknown,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    createIndentTxActions(tx, resolveIndentPluginOptions(editor)).setTabStops(
      stops,
      opts
    )
  );
}
