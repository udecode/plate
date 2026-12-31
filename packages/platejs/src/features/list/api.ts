import {
  type Block,
  blocksIn,
  defineCommand,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  getPluginStore,
  isElementNode,
  type Json,
  type NodeKey,
  pluginOptions,
  selectionOf,
  type Span,
  type Transaction,
  valueOf,
} from '../../core';
import {
  type BlockUpsertOptions,
  isTransactionTarget,
  runBlockUpdate,
} from '../basic/block-utils';
import { createIndentTxActions } from './indent-commands';
import { createListUpdateActions } from './list-update';
import {
  type DefaultListStyleScheme,
  type ListMarker,
  normalizeElementListKind,
} from './markers';
import { readListMarker, readListMarkerInDoc } from './numbering';

/** Options for querying whether the active selection is inside a list item. */
export interface ListActiveOptions {
  readonly style?: string;
  readonly type?: string;
}

/** Options for clearing list metadata from targeted blocks. */
export interface ListClearOptions {
  readonly at?: NodeKey | Span;
  readonly preserveProps?: boolean;
}

/** Options for continuing a numbered list from its preceding sibling run. */
export interface ListContinueOptions {
  readonly at?: NodeKey | Span;
}

/** Node properties accepted when inserting a new list block. */
export interface ListInsertProps {
  readonly checked?: boolean;
  readonly indent?: number;
  readonly type?: string;
  readonly [key: string]: Json | undefined;
}

/** Node properties accepted when upserting a list block. */
export interface ListUpsertProps {
  readonly checked?: boolean;
  readonly indent?: number;
  readonly listType?: 'bulleted' | 'numbered' | 'task' | (string & {});
  readonly type?: 'bulleted' | 'numbered' | 'task' | (string & {});
  readonly [key: string]: Json | undefined;
}

/** Placement options for inserting or upserting a list block. */
export interface ListInsertOptions extends BlockUpsertOptions {}

/** Options for restarting numbering on targeted ordered list blocks. */
export interface ListRestartOptions {
  readonly at?: NodeKey | Span;
  readonly start?: number;
}

/** Properties accepted when updating list formatting on targeted blocks. */
export interface ListSetProps {
  readonly at?: NodeKey | Span;
  readonly checked?: boolean;
  readonly indent?: number;
  readonly levels?: unknown;
  readonly style?: string | null;
  readonly type?: string;
  readonly [key: string]: unknown;
}

/** Options for toggling list membership on targeted blocks. */
export interface ListToggleOptions {
  readonly at?: NodeKey | Span;
  readonly type?: string;
}

type ListStoreSnapshot = Readonly<{
  defaultLevelStyles?: DefaultListStyleScheme;
}>;

const LIST_STORE_GETTERS =
  /*#__PURE__*/
  new WeakMap<Editor, () => ListStoreSnapshot | undefined>();

const INDENT_STORE_GETTERS =
  /*#__PURE__*/
  new WeakMap<Editor, () => unknown>();

/** Registers a live list store getter for `editor` during plugin activation. */
export function registerListStoreGetter(
  editor: Editor,
  getter: () => ListStoreSnapshot | undefined
): () => void {
  LIST_STORE_GETTERS.set(editor, getter);
  return () => {
    if (LIST_STORE_GETTERS.get(editor) === getter) {
      LIST_STORE_GETTERS.delete(editor);
    }
  };
}

/** Registers a live indent store getter for `editor` during plugin activation. */
export function registerIndentStoreGetter(
  editor: Editor,
  getter: () => unknown
): () => void {
  INDENT_STORE_GETTERS.set(editor, getter);
  return () => {
    if (INDENT_STORE_GETTERS.get(editor) === getter) {
      INDENT_STORE_GETTERS.delete(editor);
    }
  };
}

/** Resolves the active indent store/options snapshot for `editor`. */
export function getIndentStoreOptions(editor: Editor): unknown {
  const fromStore = INDENT_STORE_GETTERS.get(editor)?.();
  if (fromStore !== undefined) return fromStore;
  const liveStore = getPluginStore(editor, 'indent').get();
  const opts = pluginOptions(editor, 'indent');
  return {
    ...opts,
    ...liveStore,
  };
}

/** Decreases indentation on the current selection or target block in `target`. */
export function indentDecrease(
  target: Editor | Transaction,
  opts?: Readonly<{ at?: NodeKey | Span; root?: string }>
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    createIndentTxActions(tx, () => getIndentStoreOptions(editor)).decrease(
      opts
    )
  );
}

function resolveListDefaultLevelStyles(
  editor: Editor
): DefaultListStyleScheme | undefined {
  const fromStore =
    LIST_STORE_GETTERS.get(editor)?.() ?? getPluginStore(editor, 'list').get();
  if (fromStore && 'defaultLevelStyles' in fromStore) {
    return fromStore.defaultLevelStyles as DefaultListStyleScheme | undefined;
  }
  const opts = pluginOptions<
    Readonly<{ defaultLevelStyles?: DefaultListStyleScheme }>
  >(editor, 'list');
  return opts?.defaultLevelStyles;
}

function buildListTxActions(tx: Transaction, editor: Editor) {
  return createListUpdateActions({
    editor,
    store: {
      get: () => ({
        defaultLevelStyles: resolveListDefaultLevelStyles(editor),
      }),
    },
    tx,
  });
}

function runListTxOp(
  target: Editor | Transaction,
  op: (actions: ReturnType<typeof createListUpdateActions>) => boolean
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    op(buildListTxActions(tx, editor))
  );
}

/** Command applying list formatting properties to targeted blocks. */
const ListSet =
  /*#__PURE__*/
  defineCommand<ListSetProps | undefined>('list.set', (tx, props) =>
    buildListTxActions(tx, editorOf(tx)).set(props)
  );

/** Resolves the computed list marker (label, ordinal, CSS style) for a list block in `target`. */
export function listMarker(
  target: Editor | Transaction,
  at: NodeKey | ElementNode,
  root?: string,
  defaultLevelStylesOverride?: DefaultListStyleScheme
): ListMarker | undefined {
  const editor = isTransactionTarget(target) ? editorOf(target) : target;
  const defaultLevelStyles =
    defaultLevelStylesOverride ?? resolveListDefaultLevelStyles(editor);
  const direct = readListMarkerInDoc(
    target.state.doc,
    at,
    root,
    defaultLevelStyles
  );
  if (direct) return direct;

  const targetEl =
    typeof at === 'string'
      ? (elementOf(target, at)?.node ?? null)
      : isElementNode(at)
        ? at
        : null;
  if (!targetEl) return undefined;
  const kind = normalizeElementListKind(targetEl);
  if (!kind) return undefined;

  const doc = valueOf(target);
  const children =
    root && doc.roots && Object.hasOwn(doc.roots, root)
      ? (doc.roots[root] ?? [])
      : root
        ? []
        : doc.children;
  return readListMarker(children, targetEl, defaultLevelStyles);
}

/** Returns the 1-based list ordinal for a list block in `target`, if numbered. */
export function listOrdinal(
  target: Editor | Transaction,
  at: NodeKey | ElementNode,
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
  const sel = selectionOf(editor);
  const nodeBlocks: Block[] =
    sel?.kind === 'node'
      ? sel.keys
          .map((key) => elementOf(editor, key))
          .filter((b): b is Block => b !== null)
      : [];
  const blocks = [...nodeBlocks, ...blocksIn(editor)];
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
    const el = block.node;
    const kind = normalizeElementListKind(el);
    if (!kind) return false;
    if (wantedType) {
      if (
        wantedType === 'task' ||
        wantedType === 'bulleted' ||
        wantedType === 'numbered'
      ) {
        if (kind !== wantedType) return false;
      } else if ((el.listStyleType ?? el.listType) !== wantedType) {
        return false;
      }
    }
    if (opts?.style !== undefined) {
      const marker = listMarker(
        editor,
        el,
        block.root,
        defaultLevelStylesOverride
      );
      if (
        marker?.style !== opts.style &&
        el.listStyle !== opts.style &&
        el.listStyleType !== opts.style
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
): boolean => runBlockUpdate(target, (tx) => tx.run(ListSet, props));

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
): boolean => {
  if (isTransactionTarget(target)) {
    return buildListTxActions(target, editorOf(target)).upsert(props, opts);
  }
  const res = target.updateResult((tx) =>
    buildListTxActions(tx, target).upsert(props, opts)
  );
  return res.status !== 'refused' && res.value;
};
