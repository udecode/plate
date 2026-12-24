import {
  AuthoredPolicyPort,
  definePlugin,
  type Editor,
  getPlainText,
  isElementNode,
  type Path,
  pathEquals,
  type StateStore,
  type Transaction,
  selectionRoot,
  nodesAbove,
  nodesBlock,
  nodesGet,
  pointsStart,
  selectionGet,
  selectionSet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { comparePoints } from '../../core/clone';
import { getRawSession } from '../../core/commit-pipeline';
import {
  type BlockUpsertOptions,
  canRetype,
  nextSiblingPath,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';

/** Props accepted when inserting or upserting a heading block. */
export interface HeadingInsertProps {
  readonly level?: number;
  readonly [key: string]: unknown;
}

const DEFAULT_HEADING_LEVELS: ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6> =
  /*#__PURE__*/
  Object.freeze([1, 2, 3, 4, 5, 6]);

const HEADING_STATE_STORES =
  /*#__PURE__*/
  new WeakMap<
    object,
    StateStore<{ levels: ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6> }>
  >();

const clampHeadingLevel = (raw: unknown): number => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, Math.floor(n))) : 1;
};

/** Resolves the configured element node type for the heading plugin on `editor`. */
export const getHeadingNodeType = (editor: Editor): string => {
  const entry = editor.kit.pluginsByKey.get('heading');
  if (typeof entry?.elementType === 'string' && entry.elementType.length > 0) {
    return entry.elementType;
  }
  const configuredType = (
    entry?.options?.node as { readonly type?: unknown } | undefined
  )?.type;
  if (typeof configuredType === 'string' && configuredType.length > 0) {
    return configuredType;
  }
  const nodeType = entry?.handle.spec.node?.type;
  return typeof nodeType === 'string' && nodeType.length > 0
    ? nodeType
    : 'heading';
};

const isHeadingLevelAllowed = (editor: Editor, level: number): boolean => {
  const store = HEADING_STATE_STORES.get(getRawSession(editor));
  if (store) {
    const levels = store.get('levels');
    if (Array.isArray(levels)) return levels.includes(level);
  }
  const entry = editor.kit.pluginsByKey.get('heading');
  const configured = (
    entry?.options?.initialState as { readonly levels?: unknown } | undefined
  )?.levels;
  if (Array.isArray(configured)) return configured.includes(level);
  return DEFAULT_HEADING_LEVELS.includes(level as 1);
};

const changeHeadingInTx = (
  tx: Transaction,
  editor: Editor,
  level: number,
  toggle: boolean,
  opts?: { readonly at?: Path; readonly root?: string }
): boolean => {
  if (!isHeadingLevelAllowed(editor, level)) return false;
  const type = getHeadingNodeType(editor);
  const selection = tx.selection();
  const root = opts?.root ?? (selection ? selectionRoot(selection) : undefined);
  const targets = selectedBlocks(tx, opts?.at, root).filter(
    ([block]) => !tx.schema.isVoid(block.type)
  );
  const reset =
    toggle &&
    targets.every(
      ([block]) =>
        (block.type === type || block.type === 'summary') &&
        block.level === level
    );
  const nextType = reset ? 'paragraph' : type;
  const nextLevel = reset ? undefined : level;
  const editable = targets.filter(
    ([block, path]) =>
      block.type === 'summary' || canRetype(tx, path, nextType, root, nextLevel)
  );
  if (!editable.length || (!reset && editable.length !== targets.length)) {
    return false;
  }
  for (const [block, path] of editable) {
    nodesSet(
      tx,
      block.type === 'summary'
        ? { level: nextLevel }
        : { level: nextLevel, type: nextType },
      { at: path, root }
    );
  }
  return true;
};

/** Returns whether `editor` can set the current selection to heading `level`. */
export function headingCanSetLevel(editor: Editor, level: number): boolean {
  return editor.can((tx) => changeHeadingInTx(tx, editor, level, false));
}

/** Returns whether the selection on `editor` is inside a heading (optionally matching `level`). */
export function headingIsActive(
  editor: Editor,
  opts?: { readonly level?: number }
): boolean {
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return false;
  const above = nodesAbove(editor, {
    at: sel.anchor.path,
    root: sel.root,
    type: getHeadingNodeType(editor),
  });
  if (above) {
    if (opts?.level !== undefined) {
      return above[0].level === opts.level;
    }
    return true;
  }
  const summaryAbove = nodesAbove(editor, {
    at: sel.anchor.path,
    root: sel.root,
    type: 'summary',
  });
  if (summaryAbove && typeof summaryAbove[0].level === 'number') {
    if (opts?.level !== undefined) {
      return summaryAbove[0].level === opts.level;
    }
    return true;
  }
  return false;
}

const isHeadingPluginHandle = (handle: unknown): boolean => {
  const seen = new Set<unknown>();
  let cur = handle as { readonly base?: unknown } | undefined;
  while (cur && !seen.has(cur)) {
    if (cur === HeadingPlugin || cur === BaseHeading) return true;
    seen.add(cur);
    cur = cur.base as { readonly base?: unknown } | undefined;
  }
  return false;
};

/** Reads the normalized heading level (`1..6`) from a node, or `undefined` if not a heading. */
export function headingLevel(node: unknown): number | undefined;
export function headingLevel(editor: Editor, node: unknown): number | undefined;
export function headingLevel(
  editorOrNode: unknown,
  maybeNode?: unknown
): number | undefined {
  if (
    maybeNode !== undefined &&
    editorOrNode &&
    typeof editorOrNode === 'object' &&
    'kit' in editorOrNode
  ) {
    const editor = editorOrNode as Editor;
    const entry = editor.kit?.pluginsByKey?.get('heading');
    if (
      entry &&
      entry.handle !== HeadingPlugin &&
      entry.handle !== BaseHeading
    ) {
      const portal =
        typeof editor.plugin === 'function'
          ? editor.plugin(entry.handle)
          : undefined;
      const readObj = portal ? Reflect.get(portal, 'read') : undefined;
      const customLevel = readObj ? Reflect.get(readObj, 'level') : undefined;
      if (typeof customLevel === 'function') {
        return (customLevel as (n: unknown) => number | undefined)(maybeNode);
      }
      if (!isHeadingPluginHandle(entry.handle)) {
        return undefined;
      }
    }
  }
  const node = maybeNode !== undefined ? maybeNode : editorOrNode;
  if (!node || typeof node !== 'object') return undefined;
  const el = node as {
    readonly level?: unknown;
    readonly type?: unknown;
  };
  if (typeof el.type !== 'string') return undefined;
  if (el.type === 'heading') {
    const raw = Number(el.level);
    return Number.isFinite(raw) && raw >= 1 && raw <= 6 ? Math.floor(raw) : 1;
  }
  if (el.type === 'summary') {
    const raw = Number(el.level);
    return Number.isFinite(raw) && raw >= 1 && raw <= 6
      ? Math.floor(raw)
      : undefined;
  }
  const match = /^h([1-6])$/.exec(el.type);
  return match ? Number(match[1]) : undefined;
}

/** Sets the heading level on the targeted or selected blocks of `target`. */
export function headingSetLevel(
  target: Editor | Transaction,
  level: number,
  opts?: { readonly at?: Path; readonly root?: string }
): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    changeHeadingInTx(tx, editor, level, false, opts)
  );
}

/** Toggles a heading level on the selected blocks of `target`. */
export function headingToggle(
  target: Editor | Transaction,
  opts?: { readonly level?: number } | number
): boolean {
  const level = typeof opts === 'number' ? opts : (opts?.level ?? 1);
  return runBlockUpdate(target, (tx, editor) =>
    changeHeadingInTx(tx, editor, level, true)
  );
}

/** Upserts a heading block on `target`. */
export function headingUpsert(
  target: Editor | Transaction,
  props?: HeadingInsertProps,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const level = props?.level ?? 1;
    if (!isHeadingLevelAllowed(editor, level)) return false;
    return upsertBlockInTx(
      tx,
      {
        ...props,
        children: Array.isArray(props?.children)
          ? props.children
          : [{ text: '' }],
        level,
        type: getHeadingNodeType(editor),
      },
      opts
    );
  });
}

/** Inserts a heading block on `target`, reusing an empty block when levels differ. */
export function headingInsert(
  target: Editor | Transaction,
  props?: HeadingInsertProps,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const level = props?.level ?? 1;
    if (!isHeadingLevelAllowed(editor, level)) return false;
    return upsertBlockInTx(
      tx,
      {
        ...props,
        children: Array.isArray(props?.children)
          ? props.children
          : [{ text: '' }],
        level,
        type: getHeadingNodeType(editor),
      },
      {
        reuse: nodesBlock(tx)?.[0].level !== level,
        ...opts,
      }
    );
  });
}

/** Set or toggle a common heading level across the selected blocks. */
const BaseHeading =
  /*#__PURE__*/
  definePlugin({
    activate: ({ editor, state }) => {
      HEADING_STATE_STORES.set(
        getRawSession(editor as Editor),
        state as StateStore<{ levels: ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6> }>
      );
    },
    commands: ({ editor }) => ({
      setHeading: (path: Path, level: 1 | 2 | 3 | 4 | 5 | 6) => {
        headingSetLevel(editor, level, { at: path });
      },
    }),
    dom: {
      element: (el) => ({
        tag: /^h[1-6]$/.test(el.type)
          ? el.type
          : `h${clampHeadingLevel(el.level)}`,
      }),
    },
    initialState: () => ({
      levels: [1, 2, 3, 4, 5, 6] as ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6>,
    }),
    key: 'heading',
    node: { type: 'heading' },
    read: ({ editor }) => ({
      canSetLevel: (level: number) => headingCanSetLevel(editor, level),
      isActive: (opts?: { readonly level?: number }) =>
        headingIsActive(editor, opts),
      level: (node: unknown): number | undefined => headingLevel(node),
    }),
    rules: { merge: { removeEmpty: true } },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor;
      if (ctx.store) {
        HEADING_STATE_STORES.set(
          getRawSession(editor),
          ctx.store as StateStore<{
            levels: ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6>;
          }>
        );
      }
      return {
        insert: (props?: HeadingInsertProps, opts?: BlockUpsertOptions) =>
          headingInsert(tx, props, opts),
        setLevel: (
          level: number,
          opts?: { readonly at?: Path; readonly root?: string }
        ) => headingSetLevel(tx, level, opts),
        toggle: (opts?: { readonly level?: number } | number) =>
          headingToggle(tx, opts),
        upsert: (props?: HeadingInsertProps, opts?: BlockUpsertOptions) =>
          headingUpsert(tx, props, opts),
      };
    },
  });

/** Edit heading levels and handle deletion at heading boundaries. */
export const HeadingPlugin =
  /*#__PURE__*/
  BaseHeading.extend(() => ({
    commands: ({ around }) => [
      around('insertBreak', ({ next, tx }) => {
        const before = nodesBlock(tx);
        const result = next();
        if (before?.[0].type !== 'heading' || before[1].length !== 1) {
          return result;
        }
        const after = nodesBlock(tx);
        const root = tx.selection()?.root;
        if (
          after?.[0].type === 'heading' &&
          pathEquals(after[1], nextSiblingPath(before[1])) &&
          !getPlainText(after[0].children) &&
          canRetype(tx, after[1], 'paragraph', root)
        ) {
          nodesSet(
            tx,
            { level: undefined, type: 'paragraph' },
            { at: after[1], root }
          );
        }
        return result;
      }),
      around('delete', ({ editor, input, next, tx }) => {
        const sel = tx.selection();
        if (
          input?.at !== undefined ||
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) ||
          sel.anchor.offset ||
          sel.anchor.path.at(-1)
        ) {
          return next();
        }
        const block = nodesBlock(tx);
        if (!block) return next();
        const [node, path] = block;
        if (
          editor
            .getPort(AuthoredPolicyPort)
            ?.reviewOf?.(node)
            ?.marks?.some((mark) => mark.kind === 'join')
        ) {
          return next();
        }
        if (
          path.length === 1 &&
          path[0] > 0 &&
          tx.schema.rootConstraint?.prefix[path[0] - 1]?.type === 'heading'
        ) {
          const prev = nodesGet(tx, [path[0] - 1], sel.root)?.[0];
          if (
            prev &&
            isElementNode(prev) &&
            !getPlainText(prev.children) &&
            tx.children(sel.root).length > (tx.schema.rootMin ?? 0)
          ) {
            nodesReplaceChildren(tx, [], {
              at: [],
              count: 1,
              index: path[0],
              root: sel.root,
            });
            nodesReplaceChildren(tx, [], {
              at: [path[0] - 1],
              count: prev.children.length,
              index: 0,
              root: sel.root,
            });
            nodesInsert(tx, node.children, {
              at: [path[0] - 1, 0],
              root: sel.root,
            });
            selectionSet(tx, pointsStart(tx, [path[0] - 1], sel.root));
            return true;
          }
        }
        if (
          node.type !== 'heading' ||
          !canRetype(tx, path, 'paragraph', sel.root)
        ) {
          return next();
        }
        nodesSet(
          tx,
          { level: undefined, type: 'paragraph' },
          { at: path, root: sel.root }
        );
        return true;
      }),
    ],
  }));
