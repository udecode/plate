import {
  childrenGet,
  type Editor,
  type ElementNode,
  getPluginStore,
  isElementNode,
  ListSet,
  lastCommitGet,
  type Location,
  nodeGet,
  type NodeKey,
  nodesBlocks,
  type Path,
  pluginOptions,
  type Selection as CoreSelection,
  selectionGet,
  type Transaction,
} from '../../core';
import { runCommandWithBase } from '../../core/command';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import { getSelectionRoot } from '../basic-styles/selection';
import { createIndentTxActions } from './indent-commands';
import { createListUpdateActions } from './list-update';
import {
  type DefaultListStyleScheme,
  type ListMarker,
  normalizeElementListKind,
} from './markers';
import { advanceListIndex, listMarkerCache, readListMarker } from './numbering';

/** Options for querying whether the active selection is inside a list item. */
export interface ListActiveOptions {
  readonly style?: string;
  readonly type?: string;
}

/** Options for clearing list metadata from targeted blocks. */
export interface ListClearOptions {
  readonly at?: unknown;
  readonly preserveProps?: boolean;
}

/** Options for continuing a numbered list from its preceding sibling run. */
export interface ListContinueOptions {
  readonly at?: unknown;
}

/** Node properties accepted when inserting a new list block. */
export interface ListInsertProps {
  readonly checked?: boolean;
  readonly indent?: number;
  readonly type?: string;
  readonly [key: string]: unknown;
}

/** Node properties accepted when upserting a list block. */
export interface ListUpsertProps {
  readonly checked?: boolean;
  readonly indent?: number;
  readonly listType?: 'bulleted' | 'numbered' | 'task' | (string & {});
  readonly type?: 'bulleted' | 'numbered' | 'task' | (string & {});
  readonly [key: string]: unknown;
}

/** Placement options for inserting or upserting a list block. */
export interface ListInsertOptions {
  readonly after?: Location | NodeKey;
  readonly at?: Location | NodeKey;
  readonly before?: Location | NodeKey;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

/** Options for restarting numbering on targeted ordered list blocks. */
export interface ListRestartOptions {
  readonly at?: unknown;
  readonly start?: number;
}

/** Properties accepted when updating list formatting on targeted blocks. */
export interface ListSetProps {
  readonly checked?: boolean;
  readonly indent?: number;
  readonly levels?: unknown;
  readonly style?: string | null;
  readonly type?: string;
  readonly [key: string]: unknown;
}

/** Options for toggling list membership on targeted blocks. */
export interface ListToggleOptions {
  readonly at?: Path | CoreSelection;
  readonly type?: string;
}

type ListStoreSnapshot = Readonly<{
  defaultLevelStyles?: DefaultListStyleScheme;
}>;

const LIST_STORE_GETTERS =
  /*#__PURE__*/
  new WeakMap<object, () => ListStoreSnapshot | undefined>();

const INDENT_STORE_GETTERS =
  /*#__PURE__*/
  new WeakMap<object, () => unknown>();

/** Registers a live list store getter for `editor` during plugin activation. */
export function registerListStoreGetter(
  editor: Editor,
  getter: () => ListStoreSnapshot | undefined
): () => void {
  const session = getRawSession(editor);
  LIST_STORE_GETTERS.set(session, getter);
  return () => {
    if (LIST_STORE_GETTERS.get(session) === getter) {
      LIST_STORE_GETTERS.delete(session);
    }
  };
}

/** Registers a live indent store getter for `editor` during plugin activation. */
export function registerIndentStoreGetter(
  editor: Editor,
  getter: () => unknown
): () => void {
  const session = getRawSession(editor);
  INDENT_STORE_GETTERS.set(session, getter);
  return () => {
    if (INDENT_STORE_GETTERS.get(session) === getter) {
      INDENT_STORE_GETTERS.delete(session);
    }
  };
}

/** Resolves the active indent store/options snapshot for `editor`. */
export function getIndentStoreOptions(editor: Editor): unknown {
  const fromStore = INDENT_STORE_GETTERS.get(getRawSession(editor))?.();
  if (fromStore !== undefined) return fromStore;
  const liveStore = getPluginStore<Record<string, unknown>>(
    editor,
    'indent'
  ).get();
  const opts = pluginOptions<Record<string, unknown>>(editor, 'indent');
  return {
    ...opts,
    ...(opts?.initialState && typeof opts.initialState === 'object'
      ? opts.initialState
      : {}),
    ...liveStore,
  };
}

/** Decreases indentation on the current selection or target block in `target`. */
export function indentDecrease(
  target: Editor | Transaction,
  opts?: Readonly<{ at?: unknown; root?: string }>
): boolean {
  const decreaseArg = opts;
  if (!('tx' in target)) {
    const editor = resolveListTxEditor(target);
    if (!editor) return false;
    return createIndentTxActions(target, () =>
      getIndentStoreOptions(editor)
    ).decrease(decreaseArg);
  }
  let ok = false;
  const committed = target.tx((tx) => {
    ok = createIndentTxActions(tx, () =>
      getIndentStoreOptions(target)
    ).decrease(decreaseArg);
  });
  return committed !== null && ok;
}

function resolveListDefaultLevelStyles(
  editor: Editor
): DefaultListStyleScheme | undefined {
  const fromStore =
    LIST_STORE_GETTERS.get(getRawSession(editor))?.() ??
    getPluginStore<ListStoreSnapshot>(editor, 'list').get();
  if (fromStore && 'defaultLevelStyles' in fromStore) {
    return fromStore.defaultLevelStyles;
  }
  const opts = pluginOptions<
    Readonly<{
      defaultLevelStyles?: DefaultListStyleScheme;
      initialState?: ListStoreSnapshot;
    }>
  >(editor, 'list');
  return opts?.initialState?.defaultLevelStyles ?? opts?.defaultLevelStyles;
}

const resolveListTxEditor = (tx: Transaction): Editor | undefined =>
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (getTxDraft(tx)?.params.editor as Editor | undefined);

function buildListTxActions(tx: Transaction, editor: Editor) {
  const storeShim = {
    get: (): ListStoreSnapshot => ({
      defaultLevelStyles: resolveListDefaultLevelStyles(editor),
    }),
  };
  return createListUpdateActions({ editor, store: storeShim, tx });
}

function runListTxOp(
  target: Editor | Transaction,
  op: (actions: ReturnType<typeof createListUpdateActions>) => boolean
): boolean {
  if (!('tx' in target)) {
    const editor = resolveListTxEditor(target);
    if (!editor) return false;
    return op(buildListTxActions(target, editor));
  }
  let result = false;
  const commit = target.tx((tx) => {
    result = op(buildListTxActions(tx, target));
  });
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return false;
  }
  return result;
}

/** Resolves the computed list marker (label, ordinal, CSS style) for a list block in `target`. */
export function listMarker(
  target: Editor | Transaction,
  at: unknown,
  root?: string,
  defaultLevelStylesOverride?: DefaultListStyleScheme
): ListMarker | undefined {
  let targetEl: ElementNode | null = null;
  if (Array.isArray(at)) {
    const n = nodeGet(target, at as Path, root);
    if (n && isElementNode(n)) targetEl = n;
  } else if (at && typeof at === 'object' && isElementNode(at)) {
    targetEl = at;
  }
  if (!targetEl) return undefined;
  const kind = normalizeElementListKind(targetEl);
  if (!kind) return undefined;

  const editor =
    typeof (target as Transaction).setNodeProps === 'function'
      ? ((target as unknown as Record<symbol, Editor | undefined>)[
          TX_SURFACE_EDITOR
        ] ?? (getTxDraft(target as Transaction).params.editor as Editor))
      : (target as Editor);
  const children = childrenGet(target, root);
  if (!listMarkerCache.has(children)) {
    const commit = lastCommitGet(editor);
    if (commit?.after.children === children) advanceListIndex(commit);
  }
  const defaultLevelStyles =
    defaultLevelStylesOverride ?? resolveListDefaultLevelStyles(editor);
  return readListMarker(children, targetEl, defaultLevelStyles);
}

/** Returns the 1-based list ordinal for a list block in `target`, if numbered. */
export function listOrdinal(
  target: Editor | Transaction,
  at: unknown,
  root?: string
): number | undefined {
  return listMarker(target, at, root)?.ordinal;
}

/** Returns whether the active selection in `editor` is inside a list block matching `opts?.type`. */
export function listIsActive(
  editor: Editor,
  opts?: ListActiveOptions,
  defaultLevelStylesOverride?: DefaultListStyleScheme
): boolean {
  const sel = selectionGet(editor);
  if (!sel) return false;
  const root = getSelectionRoot(sel);
  const blocks: readonly ElementNode[] =
    sel.kind === 'node'
      ? sel.paths
          .map((p) => nodeGet(editor, p, root))
          .filter((n): n is ElementNode => Boolean(n && isElementNode(n)))
      : nodesBlocks(editor, {
          at: sel,
          mode: 'lowest',
          root,
        })
          .map(([block]) => block)
          .filter((n): n is ElementNode => isElementNode(n));
  if (blocks.length === 0) return false;
  const wantedType = opts?.type
    ? opts.type === 'task' || opts.type === 'todo'
      ? 'task'
      : opts.type === 'numbered' || opts.type === 'decimal'
        ? 'numbered'
        : opts.type === 'bulleted' || opts.type === 'disc'
          ? 'bulleted'
          : opts.type
    : undefined;
  return blocks.some((block) => {
    const kind = normalizeElementListKind(block);
    if (!kind) return false;
    if (wantedType) {
      if (
        wantedType === 'task' ||
        wantedType === 'bulleted' ||
        wantedType === 'numbered'
      ) {
        if (kind !== wantedType) return false;
      } else if ((block.listStyleType ?? block.listType) !== wantedType) {
        return false;
      }
    }
    if (opts?.style !== undefined) {
      const marker = listMarker(
        editor,
        block,
        root,
        defaultLevelStylesOverride
      );
      if (
        marker?.style !== opts.style &&
        block.listStyle !== opts.style &&
        block.listStyleType !== opts.style
      ) {
        return false;
      }
    }
    return true;
  });
}

/** Clears list properties from the targeted blocks in `target`. */
export const listClear = (
  target: Editor | Transaction,
  options?: ListClearOptions
): boolean => runListTxOp(target, (actions) => actions.clear(options));

/** Continues numbering of the targeted ordered list items from the preceding sibling list in `target`. */
export const listContinue = (
  target: Editor | Transaction,
  opts?: ListContinueOptions
): boolean => runListTxOp(target, (actions) => actions.continue(opts));

/** Inserts a new list item block in `target`. */
export const listInsert = (
  target: Editor | Transaction,
  props?: ListInsertProps,
  opts?: ListInsertOptions
): boolean => runListTxOp(target, (actions) => actions.insert(props, opts));

/** Sets a numbering restart value on targeted ordered list items in `target`. */
export const listRestart = (
  target: Editor | Transaction,
  opts?: ListRestartOptions
): boolean => runListTxOp(target, (actions) => actions.restart(opts));

/** Applies list type, indent, style, level scheme, or checked state to targeted blocks in `target`. */
export const listSet = (
  target: Editor | Transaction,
  props?: ListSetProps
): boolean => {
  const runBase = (tx: Transaction) =>
    runCommandWithBase(
      tx,
      ListSet,
      props,
      getTxDraft(tx)?.params.plugins?.commandOverrides,
      () => {
        const editor = resolveListTxEditor(tx);
        return editor ? buildListTxActions(tx, editor).set(props) : false;
      }
    );
  if (!('tx' in target)) {
    return runBase(target);
  }
  let result = false;
  const commit = target.tx((tx) => {
    result = runBase(tx);
  });
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return false;
  }
  return result;
};

/** Toggles list formatting on the targeted blocks in `target`. */
export const listToggle = (
  target: Editor | Transaction,
  opts?: ListToggleOptions
): boolean => runListTxOp(target, (actions) => actions.toggle(opts));

/** Inserts or replaces an empty block with a list item in `target`. */
export const listUpsert = (
  target: Editor | Transaction,
  props?: ListUpsertProps,
  opts?: ListInsertOptions
): boolean => runListTxOp(target, (actions) => actions.upsert(props, opts));
