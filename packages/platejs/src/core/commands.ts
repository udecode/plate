import {
  type Command,
  COMMAND_NORMALIZE,
  normalizeInsertData,
} from './command';
import { SURFACE_RUNTIMES } from './commit-pipeline';
import type { Editor } from './editor-types';
import { BUILTIN_CMD } from './extension-core';
import {
  armRevert,
  dispatchInput,
  isInputRuleActive,
  runKitInputRules,
} from './input-rules';
import { isObj, isString } from './plugin-utils';
import { getTxScope, RAW_ROOT_PATH } from './scope-coords';
import { resolveSelectionRoot } from './selection-root';
import { normalizeRoot } from './step-validate';
import { isRangeExpanded } from './tx-delete';
import { getTxDraft, TX_SURFACE_EDITOR } from './tx-internal';
import {
  findEdgeTextPoint,
  getRootChildren,
  isSetContentRoot,
} from './tx-operations';
import type { Transaction } from './tx-types';
import { optRoot } from './tx-utils';
import type { Path, Point, Selection } from './types';
import { breakInsert } from './verbs/break';
import {
  textDelete,
  textDeleteBackward,
  textDeleteForward,
} from './verbs/delete';
import { toggleMark } from './verbs/marks';
import { selectionMove, selectionSet } from './verbs/selection';
import { sliceDelete, sliceReplace } from './verbs/slice';
import { insertText } from './verbs/text';

/** Input payload for the built-in overridable `InsertText` command. */
export interface InsertTextInput {
  readonly at?: Path | Point | Selection | null;
  readonly root?: string;
  readonly text: string;
}

/** Input payload for the built-in overridable `InsertBreak` command. */
export interface InsertBreakInput {
  readonly at?: Path | Point | Selection | null;
  readonly root?: string;
  readonly splitReset?: { readonly unset?: readonly string[] };
}

/** Minimal clipboard/transfer payload accepted by the built-in overridable `InsertData` command. */
export interface InsertDataInput {
  readonly files?: unknown;
  readonly getData?: (type: string) => string;
  readonly root?: string;
  readonly text?: string;
  readonly types?: readonly string[];
}

/** Input payload for the built-in overridable `Delete` command. */
export interface DeleteInput {
  readonly at?: Path | Point | Selection | null;
  readonly direction?: 'backward' | 'forward';
  readonly distance?: number;
  readonly length?: number;
  readonly offset?: number;
  readonly reverse?: boolean;
  readonly root?: string;
  readonly unit?: 'block' | 'character' | 'line' | 'word';
}

/** Input payload for the built-in overridable `DeleteSlice` command. */
export interface DeleteSliceInput {
  readonly at?: Path | Point | Selection | null;
  readonly root?: string;
}

/** Input payload for the built-in overridable `ReplaceSlice` command. */
export interface ReplaceSliceInput {
  readonly at?: Path | Point | Selection | null;
  readonly root?: string;
  readonly slice: unknown;
}

/** Input payload for the built-in overridable `MoveSelection` command. */
export interface MoveSelectionInput {
  readonly distance?: number;
  readonly edge?: 'anchor' | 'focus';
  readonly reverse?: boolean;
  readonly unit?: 'character' | 'line' | 'offset' | 'word';
}

/** Input payload for the built-in overridable `ToggleMark` command. */
export interface ToggleMarkInput {
  readonly key: string;
  readonly value?: unknown;
}

/** Input payload for the built-in overridable `InitializeSelection` command. */
export type InitializeSelectionInput = Selection | null;

const builtinCmd = <In, Out>(
  name: string,
  run: (tx: Transaction, input: In) => Out,
  normalize?: (next: In, prev: In) => In
): Command<In, Out> =>
  Object.freeze({
    [BUILTIN_CMD]: name,
    ...(normalize ? { [COMMAND_NORMALIZE]: normalize } : {}),
    name,
    run,
  });

const boolCmd = <In>(
  name: string,
  fn: (tx: Transaction, input: In) => void
): Command<In> =>
  builtinCmd(name, (tx, input) => {
    fn(tx, input);
    return true;
  });

const CRLF_RE = /\r\n?/g;

const txSurface = (tx: Transaction) => {
  const ed =
    getTxScope(tx)?.txEditor ??
    (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
    (getTxDraft(tx)?.params.editor as Editor | undefined);
  const rt = ed ? SURFACE_RUNTIMES.get(ed.read) : undefined;
  return ed && rt ? ({ ed, rt } as const) : undefined;
};

/** Shared plain-text paste insertion (line-splitting, marks, and root handling) used by `InsertData` and `clipboard.insertData`. */
export function insertPlainPasteText(
  tx: Transaction,
  text: string,
  scopedRoot?: string,
  marks?: Readonly<Record<string, unknown>> | null
): boolean {
  const sel = tx.selection();
  const draft = getTxDraft(tx);
  const normRoot = normalizeRoot(scopedRoot);
  const isSet = isSetContentRoot(draft, normRoot);
  if (!text || sel?.kind === 'node' || (sel?.kind !== 'text' && isSet)) {
    return false;
  }
  const m = marks !== undefined ? marks : draft.curStoredMarks;
  const lines = text.replace(CRLF_RE, '\n').split('\n');
  tx.tags.add('paste');
  if (!sel && lines.length === 1) {
    const at = findEdgeTextPoint(draft, RAW_ROOT_PATH, true, normRoot);
    if (at) {
      insertText(tx, lines[0], { at, ...optRoot(normRoot) });
      return true;
    }
  }
  if (sel?.kind === 'text') {
    if (isRangeExpanded(sel.anchor, sel.focus)) sliceDelete(tx);
    const cur = tx.selection();
    if (cur?.kind === 'text') {
      const rootOpts = optRoot(cur.root ?? normRoot);
      lines.forEach((line, idx) => {
        if (idx) breakInsert(tx, rootOpts);
        if (m !== null) tx.setStoredMarks(m);
        if (line) insertText(tx, line, rootOpts);
      });
      return true;
    }
  }
  if (isSet) return false;
  tx.insertNodes(
    [],
    getRootChildren(draft, normRoot).length,
    lines.map((line) => ({
      children: [{ ...m, text: line }],
      type: 'paragraph',
    })),
    normRoot
  );
  return true;
}

const activeRuleCtx = (tx: Transaction) => {
  const c = txSurface(tx);
  return c && c.ed.kit.inputRules.length && !isInputRuleActive(c.ed)
    ? c
    : undefined;
};

/** Built-in overridable command for text insertion. */
export const InsertText: Command<InsertTextInput> =
  /*#__PURE__*/
  boolCmd('insertText', (tx, i) => {
    const opts =
      i.at !== undefined || i.root !== undefined || Object.keys(i).length > 1
        ? i
        : undefined;
    const ctx = activeRuleCtx(tx);
    if (!ctx) {
      insertText(tx, i.text, opts, undefined, i.root);
      return;
    }
    const { ed, rt } = ctx;
    const first = tx.steps.length === 0;
    dispatchInput(
      rt,
      tx,
      'insertText',
      i.text,
      (rep) => {
        insertText(
          tx,
          isString(rep) ? rep : i.text,
          rep !== undefined ? undefined : opts,
          undefined,
          i.root
        );
        const sel = tx.selection();
        if (sel?.kind !== 'text' || i.at !== undefined || rep !== undefined) {
          return;
        }
        const caretRoot = sel.root ?? resolveSelectionRoot(sel);
        if (
          i.root !== undefined &&
          normalizeRoot(i.root) !== normalizeRoot(caretRoot)
        ) {
          return;
        }
        const start = tx.steps.length;
        if (
          runKitInputRules(
            ed,
            ed.read,
            'insert',
            sel.focus,
            caretRoot ?? i.root,
            undefined,
            tx
          ) &&
          first
        ) {
          armRevert(rt, tx, start);
        }
      },
      undefined,
      i.at,
      i.root
    );
  });

/** Built-in overridable command for inserting a block/line break. */
export const InsertBreak: Command<InsertBreakInput | undefined> =
  /*#__PURE__*/
  boolCmd('insertBreak', (tx, i) => {
    const ctx = activeRuleCtx(tx);
    if (ctx) {
      dispatchInput(
        ctx.rt,
        tx,
        'insertBreak',
        '',
        () => breakInsert(tx, i),
        undefined,
        i?.at,
        i?.root
      );
    } else breakInsert(tx, i);
  });

export { normalizeInsertData };

/** Built-in overridable command for inserting pasted/dropped transfer data. */
export const InsertData: Command<InsertDataInput> =
  /*#__PURE__*/
  builtinCmd(
    'insertData',
    (tx, i) => {
      const plain = isObj(i)
        ? typeof i.getData === 'function'
          ? i.getData('text/plain')
          : i.text
        : undefined;
      if (!isString(plain) || !plain.length) return false;
      return insertPlainPasteText(
        tx,
        plain,
        isObj(i) && isString(i.root) ? i.root : undefined
      );
    },
    normalizeInsertData
  );

/** Built-in overridable command for text/character/word/line deletion. */
export const Delete: Command<DeleteInput | undefined> =
  /*#__PURE__*/
  boolCmd('delete', (tx, i) => {
    if (!i || i.at === undefined) {
      const sel =
        i?.direction === undefined && i?.reverse === undefined
          ? tx.selection()
          : null;
      if (sel?.kind === 'text' && isRangeExpanded(sel.anchor, sel.focus)) {
        textDelete(
          tx,
          i as Record<string, unknown> | undefined,
          undefined,
          undefined,
          i?.root
        );
      } else {
        (i?.direction === 'forward' || i?.reverse === false
          ? textDeleteForward
          : textDeleteBackward)(tx, i as any);
      }
    } else if (
      Array.isArray(i.at) &&
      (i.offset !== undefined || i.length !== undefined)
    ) {
      textDelete(tx, i.at, i.offset, i.length, i.root);
    } else {
      textDelete(
        tx,
        i.direction !== undefined && i.reverse === undefined
          ? { ...i, reverse: i.direction === 'backward' }
          : (i as Record<string, unknown>),
        undefined,
        undefined,
        i.root
      );
    }
  });

/** Built-in overridable command for deleting the selected slice. */
export const DeleteSlice: Command<DeleteSliceInput | undefined> =
  /*#__PURE__*/
  boolCmd('deleteSlice', (tx, i) =>
    sliceDelete(tx, i as Record<string, unknown> | undefined)
  );

/** Built-in overridable command for replacing the active selection with a content slice. */
export const ReplaceSlice: Command<ReplaceSliceInput> =
  /*#__PURE__*/
  builtinCmd('replaceSlice', (tx, i) =>
    sliceReplace(tx, i.slice, i as unknown as Record<string, unknown>)
  );

/** Built-in overridable command for moving the text selection. */
export const MoveSelection: Command<MoveSelectionInput | undefined> =
  /*#__PURE__*/
  boolCmd('moveSelection', selectionMove);

/** Built-in overridable command for toggling a leaf mark. */
export const ToggleMark: Command<ToggleMarkInput> =
  /*#__PURE__*/
  boolCmd('toggleMark', (tx, i) => toggleMark(tx, i.key, i.value));

/** Built-in overridable command for initializing selection on editor boot. */
export const InitializeSelection: Command<InitializeSelectionInput> =
  /*#__PURE__*/
  boolCmd('initializeSelection', selectionSet);
