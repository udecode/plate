import {
  type Command,
  COMMAND_NORMALIZE,
  type CommandOverrideMap,
  normalizeInsertData,
  runCommand,
} from './command';
import { runNormalizedCommandMiddleware } from './command-middleware';
import {
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { BUILTIN_CMD, BUILTIN_CMD_RUNNER } from './extension-core';
import {
  armRevert,
  dispatchInput,
  isInputRuleActive,
  revertInput,
  runKitInputRules,
} from './input-rules';
import { findInTxDraft } from './node-index';
import { isObj, isString } from './plugin-utils';
import { getTxScope, RAW_ROOT_PATH } from './scope-coords';
import {
  explicitRootOf,
  resolveSelectionRoot,
  trySelectionRoot,
} from './selection-root';
import { normalizeRoot } from './step-validate';
import type { Range } from './tree-api';
import { isPointLike, isRangeExpanded, isRangeLike } from './tx-delete';
import { getTxDraft, TX_SURFACE_EDITOR } from './tx-internal';
import {
  findEdgeTextPoint,
  getRootChildren,
  isSetContentRoot,
} from './tx-operations';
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

/** Input payload for the built-in overridable `InsertText` command. */
export interface InsertTextInput {
  readonly at?: CommandLocation;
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
  readonly at?: CommandLocation;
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
  readonly at?: CommandLocation;
  readonly direction?: 'backward' | 'forward';
  readonly root?: string;
}

/** Input payload for the built-in overridable `ReplaceSlice` command. */
export interface ReplaceSliceInput {
  readonly at?: CommandLocation;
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

/** Shared target and filter options for overridable node mutation commands. */
export interface NodeCommandOptions {
  readonly at?: CommandLocation;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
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

const TX_CMD_HANDLER = Symbol.for('platejs.txCommand');
const BLOCKED_CMD = Symbol('blockedCmd');

const txEditor = (tx: Transaction, d = getTxDraft(tx)): Editor | undefined =>
  getTxScope(tx)?.txEditor ??
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (d?.params.editor as Editor | undefined);

const lowerTextCmdInput = (
  ed: Editor,
  rt: EditorSurfaceRuntime | undefined,
  tx: Transaction,
  raw: unknown
): unknown => {
  const scope = getTxScope(tx);
  const sr = scope?.defaultRoot ?? ed.state.root;
  if (isObj(raw) && raw.at !== undefined) {
    const { at } = raw;
    if (Array.isArray(at) || isRangeLike(at) || isPointLike(at)) return raw;
    if (!isObj(at) && !isString(at)) return BLOCKED_CMD;
    const r =
      explicitRootOf(raw) ??
      explicitRootOf(at) ??
      trySelectionRoot(at as any) ??
      (sr === 'main' ? undefined : sr);
    const hit = scope?.isProjected
      ? scope.findViewEntry(at, r, true)
      : findInTxDraft(getTxDraft(tx), at, r);
    if (!hit) return BLOCKED_CMD;
    const path = 'entry' in hit ? hit.entry[1] : hit[1];
    const effRoot = 'entry' in hit ? (hit.root ?? r) : hit[2];
    return {
      ...raw,
      at: path,
      ...optRoot(effRoot === 'main' ? undefined : effRoot),
    };
  }
  const sel = rt?.isProjected() ? tx.selection() : 0;
  return sel === 0 ||
    (sel && (resolveSelectionRoot(sel) ?? 'main') === (sr ?? 'main'))
    ? raw
    : BLOCKED_CMD;
};

const lowerNodeCmdInput = (ed: Editor, tx: Transaction, raw: any) => {
  const o = { ...raw?.options };
  const r = getTxScope(tx)?.defaultRoot ?? ed.state.root;
  const res = (t: any) =>
    isObj(t) && isString(t.key)
      ? (ed.kit.pluginsByKey.get(t.key)?.elementType ?? t.key)
      : t;
  if (
    r &&
    r !== 'main' &&
    !o.root &&
    !explicitRootOf(o.at) &&
    !trySelectionRoot(o.at)
  ) {
    o.root = r;
  }
  if (o.type !== undefined) o.type = res(o.type);
  if (isObj(o.split) && 'type' in o.split) {
    o.split = { ...o.split, type: res(o.split.type) };
  }
  return { ...raw, options: o };
};

const runBuiltinTxCommand = <In, Out>(
  targetTx: Transaction,
  d: TxDraft,
  command: Command<In, Out>,
  raw: In,
  ov: CommandOverrideMap | undefined
): Out => {
  const name = (command as { readonly [BUILTIN_CMD]?: string })[BUILTIN_CMD];
  const ed = name ? txEditor(targetTx, d) : undefined;
  if (!name || !ed) {
    return runCommand(targetTx, command, raw, ov);
  }
  const surfaceRt = getSurfaceRuntime(ed);
  const delegatesClipboardMw =
    name === 'insertData' &&
    isObj(raw) &&
    typeof raw.getData === 'function' &&
    Boolean(surfaceRt && ed.kit.surfaces.editor?.getClipboard?.(surfaceRt));
  const rt = name !== 'toggleMark' && !delegatesClipboardMw && surfaceRt;
  const normalizedRaw =
    name === 'insertText' || name === 'delete'
      ? lowerTextCmdInput(ed, rt || undefined, targetTx, raw)
      : name.endsWith('Nodes')
        ? lowerNodeCmdInput(ed, targetTx, raw)
        : raw;
  if (normalizedRaw === BLOCKED_CMD) {
    return false as Out;
  }
  const isSemantic = name !== 'moveSelection' && name !== 'initializeSelection';
  if (isSemantic) targetTx.tags.add('semantic-command');
  if (
    rt &&
    name === 'delete' &&
    (normalizedRaw as Record<string, unknown> | undefined)?.at === undefined &&
    (normalizedRaw as Record<string, unknown> | undefined)?.direction ===
      'backward' &&
    revertInput(rt, targetTx)
  ) {
    return true as Out;
  }
  const wasSealed = d.sealed;
  const runBase = (v: unknown, tx = targetTx): Out => {
    if (tx === targetTx && d.sealed && !wasSealed) {
      let out = false as Out;
      ed.tx((t) => {
        if (isSemantic) t.tags.add('semantic-command');
        out = runBase(v, t);
      });
      return out;
    }
    const h =
      name !== 'insertData' && ed.kit?.pluginsByKey.has('table')
        ? (
            surfaceRt?.resolveInstalledPluginApi(['table']) as
              | Record<symbol, ((...a: any[]) => unknown) | undefined>
              | undefined
          )?.[TX_CMD_HANDLER]
        : 0;
    if (h) {
      const r = h(tx, name, v);
      if (r !== undefined) return r as Out;
    }
    return runCommand(
      tx,
      command,
      (name === 'insertText' && typeof v === 'string'
        ? { ...(raw as any), text: v }
        : v) as In,
      ov
    );
  };
  return rt
    ? runNormalizedCommandMiddleware(
        rt.runWithCommandMiddleware,
        name,
        normalizedRaw,
        runBase,
        ed
      )
    : runBase(normalizedRaw);
};

const builtinCmd = <In, Out>(
  name: string,
  run: (tx: Transaction, input: In) => Out,
  normalize?: (next: In, prev: In) => In
): Command<In, Out> =>
  Object.freeze({
    [BUILTIN_CMD]: name,
    [BUILTIN_CMD_RUNNER]: runBuiltinTxCommand,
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
  const ed = txEditor(tx);
  const rt = getSurfaceRuntime(ed);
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
      textInsert(tx, lines[0], { at, ...optRoot(normRoot) });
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
        if (line) textInsert(tx, line, rootOpts);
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
    { at: [getRootChildren(draft, normRoot).length], root: normRoot }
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
      textInsert(tx, i.text, opts, undefined, i.root);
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
        textInsert(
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
      const obj = isObj(i) ? i : undefined;
      const getData =
        typeof obj?.getData === 'function'
          ? (obj.getData as (type: string) => unknown)
          : undefined;
      if (getData) {
        const ctx = txSurface(tx);
        const cb = ctx?.ed.kit.surfaces.editor?.getClipboard?.(ctx.rt);
        if (cb) {
          tx.tags.add('paste');
          return Boolean(cb.insertData(obj));
        }
      }
      const plain = getData ? getData.call(obj, 'text/plain') : obj?.text;
      return isString(plain) && plain.length > 0
        ? insertPlainPasteText(
            tx,
            plain,
            isString(obj?.root) ? obj.root : undefined
          )
        : false;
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
      if (!(sel?.kind === 'text' && isRangeExpanded(sel.anchor, sel.focus))) {
        (i?.direction === 'forward' || i?.reverse === false
          ? textDeleteForward
          : textDeleteBackward)(tx, i as any);
        return;
      }
    } else if (
      Array.isArray(i.at) &&
      (i.offset !== undefined || i.length !== undefined)
    ) {
      textDelete(tx, i.at, i.offset, i.length, i.root);
      return;
    }
    textDelete(
      tx,
      (i?.direction !== undefined && i.reverse === undefined
        ? { ...i, reverse: i.direction === 'backward' }
        : i) as Record<string, unknown> | undefined,
      undefined,
      undefined,
      i?.root
    );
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

/** Built-in overridable command for inserting nodes through plugin middleware. */
export const InsertNodes: Command<InsertNodesInput> =
  /*#__PURE__*/
  boolCmd('insertNodes', (tx, i) => nodesInsert(tx, i.nodes, i.options));

/** Built-in overridable command for setting node properties through plugin middleware. */
export const SetNodes: Command<SetNodesInput> =
  /*#__PURE__*/
  boolCmd('setNodes', (tx, i) => nodesSet(tx, i.props, i.options as any));

/** Built-in overridable command for removing nodes through plugin middleware. */
export const RemoveNodes: Command<RemoveNodesInput | undefined> =
  /*#__PURE__*/
  boolCmd('removeNodes', (tx, i) => nodesRemove(tx, i?.options));
