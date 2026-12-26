import { getSurfaceClipboard } from './clipboard';
import * as Cmd from './command';
import type { Command, CommandOverrideMap } from './command';
import { EDITOR_INTERNALS, getSurfaceRuntime } from './commit-pipeline';
import type { Editor } from './editor-types';
import { facet } from './facet';
import { inputRuleFacet } from './facets';
import * as IR from './input-rules';
import { findInTxDraft } from './node-index';
import { BUILTIN_CMD, BUILTIN_CMD_RUNNER } from './plugin-core';
import * as U from './plugin-utils';
import { pluginElementType } from './queries/editor';
import { getTxScope, RAW_ROOT_PATH } from './scope-coords';
import * as SR from './selection-root';
import { normalizeRoot } from './step-validate';
import { pointEquals, type Range } from './tree';
import * as TD from './tx-delete';
import { getTxDraft, TX_SURFACE_EDITOR } from './tx-internal';
import * as TO from './tx-operations';
import type { Transaction, TxDraft } from './tx-types';
import { optRoot } from './tx-utils';
import type { Descendant, NodeKey, Path, Point, Selection } from './types';
import { breakInsert } from './verbs/break';
import {
  textDelete,
  textDeleteBackward,
  textDeleteForward,
} from './verbs/delete';
import { nodesInsert } from './verbs/insert';
import { toggleMark } from './verbs/marks';
import { nodesRemove } from './verbs/remove';
import { selectionMove, selectionSet } from './verbs/selection';
import { nodesSet } from './verbs/set';
import { sliceDelete, sliceReplace } from './verbs/slice';
import { textInsert } from './verbs/text';

export { normalizeInsertData } from './command';

/** Target location accepted by built-in text, slice, break, and node commands. */
export type CommandLocation =
  | Descendant
  | NodeKey
  | Path
  | Point
  | Range
  | Selection
  | string
  | null;
interface RootAt {
  readonly at?: CommandLocation;
  readonly root?: string;
}
/** Input payload for the built-in overridable `InsertText` command. */
export interface InsertTextInput extends RootAt {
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
export interface DeleteInput extends RootAt {
  readonly direction?: 'backward' | 'forward';
  readonly distance?: number;
  readonly length?: number;
  readonly offset?: number;
  readonly reverse?: boolean;
  readonly unit?: 'block' | 'character' | 'line' | 'word';
}
/** Input payload for the built-in overridable `DeleteSlice` command. */
export interface DeleteSliceInput extends RootAt {
  readonly direction?: 'backward' | 'forward';
}
/** Input payload for the built-in overridable `ReplaceSlice` command. */
export interface ReplaceSliceInput extends RootAt {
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
/** Shared target and filter options for overridable node mutation commands. */
export interface NodeCommandOptions extends RootAt {
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly select?: boolean;
  readonly split?: unknown;
  readonly type?: unknown;
  readonly voids?: boolean;
  readonly [key: string]: unknown;
}
/** Input payload for the built-in overridable `InsertNodes` command. */
export interface InsertNodesInput {
  readonly nodes: Descendant | readonly Descendant[];
  readonly options?: NodeCommandOptions;
}
/** Input payload for the built-in overridable `SetNodes` command. */
export interface SetNodesInput {
  readonly options?: NodeCommandOptions;
  readonly props: Readonly<Record<string, unknown>>;
}
/** Input payload for the built-in overridable `RemoveNodes` command. */
export interface RemoveNodesInput {
  readonly options?: NodeCommandOptions;
}

type Tx = Transaction;
type Rec = Record<string, unknown>;
const { isArray } = Array;
const { freeze, keys } = Object;
const BLOCKED = Symbol('blockedCmd');
const CRLF_RE = /\r\n?/g;

const txEditor = (tx: Tx, d = getTxDraft(tx)): Editor | undefined =>
  getTxScope(tx)?.txEditor ??
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (d?.params.editor as Editor | undefined);

const txSurface = (tx: Tx) => {
  const ed = txEditor(tx);
  const rt = getSurfaceRuntime(ed);
  return ed && rt ? ({ ed, rt } as const) : undefined;
};

const lowerText = (
  ed: Editor,
  tx: Tx,
  raw: unknown,
  name?: string
): unknown => {
  const scope = getTxScope(tx);
  const sr = scope?.defaultRoot ?? ed.state.root;
  if (U.isObj(raw) && raw.at !== undefined) {
    const { at } = raw;
    if (
      name === 'delete' &&
      raw.hanging === undefined &&
      raw.offset === undefined &&
      raw.length === undefined &&
      (raw.direction !== undefined || raw.reverse !== undefined) &&
      TD.isRangeLike(at)
    ) {
      const sel = tx.selection();
      const atR = SR.trySelectionRoot(at);
      if (
        sel?.kind === 'text' &&
        (atR === undefined || normalizeRoot(atR) === normalizeRoot(sel.root)) &&
        pointEquals(at.anchor, sel.anchor) &&
        pointEquals(at.focus, sel.focus)
      ) {
        const { at: _ignored, ...rest } = raw;
        return rest;
      }
    }
    if (isArray(at) || TD.isRangeLike(at) || TD.isPointLike(at)) return raw;
    if (!U.isObj(at) && !U.isString(at)) return BLOCKED;
    const r =
      SR.explicitRootOf(raw) ??
      SR.getRootOpt(at) ??
      (sr === 'main' ? undefined : sr);
    const hit = scope?.isProjected
      ? scope.findViewEntry(at, r, true)
      : findInTxDraft(getTxDraft(tx), at, r);
    if (!hit) return BLOCKED;
    const eff = 'entry' in hit ? (hit.root ?? r) : hit[2];
    return {
      ...raw,
      at: 'entry' in hit ? hit.entry[1] : hit[1],
      ...optRoot(eff === 'main' ? undefined : eff),
    };
  }
  const isView = Boolean(
    EDITOR_INTERNALS.get(ed)?.getViewScopeChain?.()?.length
  );
  if (!isView && (!sr || sr === 'main')) return raw;
  const sel = tx.selection();
  return sel && (SR.resolveSelectionRoot(sel) ?? 'main') === (sr ?? 'main')
    ? raw
    : BLOCKED;
};

const lowerNode = (ed: Editor, tx: Tx, raw: any) => {
  const o = { ...raw?.options };
  const r = getTxScope(tx)?.defaultRoot ?? ed.state.root;
  const res = (t: any) =>
    U.isObj(t) && U.isString(t.key)
      ? (pluginElementType(ed, t as { readonly key: string }) ?? t.key)
      : t;
  if (r && r !== 'main' && !o.root && !SR.getRootOpt(o.at)) o.root = r;
  if (o.type !== undefined) o.type = res(o.type);
  if (U.isObj(o.split) && 'type' in o.split) {
    o.split = { ...o.split, type: res(o.split.type) };
  }
  return { ...raw, options: o };
};

const runBuiltin = <I, O>(
  tx0: Tx,
  d: TxDraft,
  cmd: Command<I, O>,
  raw: I,
  ov?: CommandOverrideMap
): O => {
  const name = (cmd as { readonly [BUILTIN_CMD]?: string })[BUILTIN_CMD];
  const ed = name ? txEditor(tx0, d) : undefined;
  if (!name || !ed) return Cmd.runCommand(tx0, cmd, raw, ov);
  const rt = name !== 'toggleMark' ? getSurfaceRuntime(ed) : undefined;
  const norm =
    name === 'insertText' || name === 'delete'
      ? lowerText(ed, tx0, raw, name)
      : name.endsWith('Nodes')
        ? lowerNode(ed, tx0, raw)
        : raw;
  if (norm === BLOCKED) return false as O;
  const sem = name !== 'moveSelection' && name !== 'initializeSelection';
  if (sem) tx0.tags.add('semantic-command');
  const rec = U.isObj(norm) ? norm : undefined;
  if (
    rt &&
    name === 'delete' &&
    rec?.at === undefined &&
    rec?.direction === 'backward' &&
    IR.revertInput(rt, tx0)
  ) {
    return true as O;
  }
  const wasSealed = d.sealed;
  const go = (v: unknown, tx = tx0): O => {
    if (tx === tx0 && d.sealed && !wasSealed) {
      let out = false as O;
      ed.tx((t) => {
        if (sem) t.tags.add('semantic-command');
        out = go(v, t);
      });
      return out;
    }
    return Cmd.runCommand(
      tx,
      cmd,
      (name === 'insertText' && U.isString(v)
        ? { ...(raw as any), text: v }
        : v) as I,
      ov
    );
  };
  return go(norm);
};

const mkCmd = <I, O>(
  name: string,
  run: (tx: Tx, i: I) => O,
  norm?: (n: I, p: I) => I
): Command<I, O> =>
  freeze({
    [BUILTIN_CMD]: name,
    [BUILTIN_CMD_RUNNER]: runBuiltin,
    ...(norm ? { [Cmd.COMMAND_NORMALIZE]: norm } : {}),
    name,
    run,
  });
const boolCmd = <I>(name: string, fn: (tx: Tx, i: I) => void) =>
  mkCmd<I, boolean>(name, (tx, i) => {
    fn(tx, i);
    return true;
  });
const noopCmd = <I = void>(name: string) =>
  Cmd.defineCommand<I>(name, () => false);
const ruleCtx = (tx: Tx) => {
  const c = txSurface(tx);
  return c &&
    facet(c.ed, inputRuleFacet).length > 0 &&
    !IR.isInputRuleActive(c.ed)
    ? c
    : undefined;
};

/** Shared plain-text paste insertion (line-splitting, marks, and root handling) used by `InsertData` and `clipboard.insertData`. */
export function insertPlainPasteText(
  tx: Tx,
  text: string,
  scopedRoot?: string,
  marks?: Readonly<Rec> | null
): boolean {
  const sel = tx.selection();
  const draft = getTxDraft(tx);
  const nr = normalizeRoot(scopedRoot);
  const isSet = TO.isSetContentRoot(draft, nr);
  if (!text || sel?.kind === 'node' || (sel?.kind !== 'text' && isSet)) {
    return false;
  }
  const m = marks !== undefined ? marks : draft.curStoredMarks;
  const lines = text.replace(CRLF_RE, '\n').split('\n');
  tx.tags.add('paste');
  if (!sel && lines.length === 1) {
    const at = TO.findEdgeTextPoint(draft, RAW_ROOT_PATH, true, nr);
    if (at) {
      textInsert(tx, lines[0], { at, ...optRoot(nr) });
      return true;
    }
  }
  if (sel?.kind === 'text') {
    if (TD.isRangeExpanded(sel.anchor, sel.focus)) sliceDelete(tx);
    const cur = tx.selection();
    if (cur?.kind === 'text') {
      const ro = optRoot(cur.root ?? nr);
      lines.forEach((line, idx) => {
        if (idx) breakInsert(tx, ro);
        if (m !== null) tx.setStoredMarks(m);
        if (line) textInsert(tx, line, ro);
      });
      return true;
    }
  }
  if (isSet) return false;
  nodesInsert(
    tx,
    lines.map((line) => ({
      children: [{ ...m, text: line }],
      type: 'paragraph',
    })),
    {
      at: [TO.getRootChildren(draft, nr).length],
      root: nr,
    }
  );
  return true;
}

/** Built-in overridable command for text insertion. */
export const InsertText =
  /*#__PURE__*/
  boolCmd<InsertTextInput>('insertText', (tx, i) => {
    const opts =
      i.at !== undefined || i.root !== undefined || keys(i).length > 1
        ? i
        : undefined;
    const ctx = ruleCtx(tx);
    if (!ctx) {
      textInsert(tx, i.text, opts, undefined, i.root);
      return;
    }
    const first = !tx.steps.length;
    IR.dispatchInput(
      ctx.rt,
      tx,
      'insertText',
      i.text,
      (rep) => {
        textInsert(
          tx,
          U.isString(rep) ? rep : i.text,
          rep !== undefined ? undefined : opts,
          undefined,
          i.root
        );
        const sel = tx.selection();
        if (sel?.kind !== 'text' || i.at !== undefined || rep !== undefined) {
          return;
        }
        const cr = sel.root ?? SR.resolveSelectionRoot(sel);
        if (
          i.root !== undefined &&
          normalizeRoot(i.root) !== normalizeRoot(cr)
        ) {
          return;
        }
        const start = tx.steps.length;
        if (
          IR.runKitInputRules(
            ctx.ed,
            'insert',
            sel.focus,
            cr ?? i.root,
            undefined,
            tx
          ) &&
          first
        ) {
          IR.armRevert(ctx.rt, tx, start);
        }
      },
      undefined,
      i.at,
      i.root
    );
  });

/** Built-in overridable command for inserting a block/line break. */
export const InsertBreak =
  /*#__PURE__*/
  boolCmd<InsertBreakInput | undefined>('insertBreak', (tx, i) => {
    const ctx = ruleCtx(tx);
    if (ctx) {
      IR.dispatchInput(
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

/** Built-in overridable command for inserting pasted/dropped transfer data. */
export const InsertData =
  /*#__PURE__*/
  mkCmd<InsertDataInput, boolean>(
    'insertData',
    (tx, i) => {
      const obj = U.isObj(i) ? i : undefined;
      const getData = U.isFunction(obj?.getData)
        ? (obj.getData as (t: string) => unknown)
        : undefined;
      if (getData) {
        const s = txSurface(tx);
        const cb = s ? getSurfaceClipboard(s.ed) : undefined;
        if (cb) {
          tx.tags.add('paste');
          return Boolean(cb.insertData(obj));
        }
      }
      const plain = getData ? getData.call(obj, 'text/plain') : obj?.text;
      return U.isString(plain) && plain.length > 0
        ? insertPlainPasteText(
            tx,
            plain,
            U.isString(obj?.root) ? obj.root : undefined
          )
        : false;
    },
    Cmd.normalizeInsertData
  );

/** Built-in overridable command for text/character/word/line deletion. */
export const Delete =
  /*#__PURE__*/
  boolCmd<DeleteInput | undefined>('delete', (tx, i) => {
    if (!i || i.at === undefined) {
      const sel =
        i?.direction === undefined && i?.reverse === undefined
          ? tx.selection()
          : null;
      if (
        !(sel?.kind === 'text' && TD.isRangeExpanded(sel.anchor, sel.focus))
      ) {
        (i?.direction === 'forward' || i?.reverse === false
          ? textDeleteForward
          : textDeleteBackward)(tx, i as any);
        return;
      }
    } else if (
      isArray(i.at) &&
      (i.offset !== undefined || i.length !== undefined)
    ) {
      textDelete(tx, i.at, i.offset, i.length, i.root);
      return;
    }
    const arg =
      i?.direction !== undefined && i.reverse === undefined
        ? { ...i, reverse: i.direction === 'backward' }
        : i;
    textDelete(tx, arg as Rec | undefined, undefined, undefined, i?.root);
  });

/** Built-in overridable command for deleting the selected slice. */
export const DeleteSlice =
  /*#__PURE__*/
  boolCmd<DeleteSliceInput | undefined>('deleteSlice', (tx, i) =>
    sliceDelete(tx, i as Rec | undefined)
  );
/** Built-in overridable command for replacing the active selection with a content slice. */
export const ReplaceSlice =
  /*#__PURE__*/
  mkCmd<ReplaceSliceInput, boolean>('replaceSlice', (tx, i) =>
    sliceReplace(tx, i.slice, i as unknown as Rec)
  );
/** Built-in overridable command for moving the text selection. */
export const MoveSelection =
  /*#__PURE__*/
  boolCmd<MoveSelectionInput | undefined>('moveSelection', selectionMove);
/** Built-in overridable command for toggling a leaf mark. */
export const ToggleMark =
  /*#__PURE__*/
  boolCmd<ToggleMarkInput>('toggleMark', (tx, i) =>
    toggleMark(tx, i.key, i.value)
  );
/** Built-in overridable command for initializing selection on editor boot. */
export const InitializeSelection =
  /*#__PURE__*/
  boolCmd<InitializeSelectionInput>('initializeSelection', selectionSet);
/** Built-in overridable command for inserting nodes through plugin middleware. */
export const InsertNodes =
  /*#__PURE__*/
  boolCmd<InsertNodesInput>('insertNodes', (tx, i) =>
    nodesInsert(tx, i.nodes, i.options)
  );
/** Built-in overridable command for setting node properties through plugin middleware. */
export const SetNodes =
  /*#__PURE__*/
  boolCmd<SetNodesInput>('setNodes', (tx, i) =>
    nodesSet(tx, i.props, i.options as any)
  );
/** Built-in overridable command for removing nodes through plugin middleware. */
export const RemoveNodes =
  /*#__PURE__*/
  boolCmd<RemoveNodesInput | undefined>('removeNodes', (tx, i) =>
    nodesRemove(tx, i?.options)
  );
/** Overridable command token toggling blockquote wrapping around selected blocks. */
export const BlockquoteToggle =
  /*#__PURE__*/
  noopCmd('blockquote.toggle');
/** Overridable command token toggling selected blocks between code blocks and paragraphs. */
export const CodeBlockToggle =
  /*#__PURE__*/
  noopCmd('codeBlock.toggle');
/** Overridable command token applying list type, indent, style, or checked state to targeted blocks. */
export const ListSet =
  /*#__PURE__*/
  noopCmd<any>('list.set');
