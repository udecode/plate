import {
  blockOf,
  contributionFacet,
  defineInputRule,
  definePlugin,
  Delete,
  domElementSpecFacet,
  draw,
  type Editor,
  findAbove,
  getPluginStore,
  type InputRule,
  InsertBreak,
  isCollapsed,
  type Json,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  override,
  pluginElementType,
  pluginOptions,
  pluginStoreFacet,
  provide,
  rangeOf,
  selectionOf,
  setBlock,
  setProps,
  type Span,
  textOf,
  type Transaction,
} from '../../core';
import {
  type BlockUpsertOptions,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';

/** Props accepted when inserting or upserting a heading block. */
export interface HeadingInsertProps {
  readonly level?: number;
  readonly [key: string]: Json | undefined;
}

/** Configuration options for the heading plugin. */
interface HeadingPluginOptions {
  readonly inputRules?: readonly InputRule[];
  readonly levels?: ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6>;
  readonly type?: string;
}

const DEFAULT_HEADING_LEVELS: ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6> =
  /*#__PURE__*/
  Object.freeze([1, 2, 3, 4, 5, 6]);

const clampHeadingLevel = (raw: unknown): number => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, Math.floor(n))) : 1;
};

/** Resolves the configured element node type for the heading plugin on `editor`. */
const getHeadingNodeType = (editor: Editor): string => {
  const opts = pluginOptions<HeadingPluginOptions>(editor, 'heading');
  if (typeof opts?.type === 'string' && opts.type.length > 0) {
    return opts.type;
  }
  return pluginElementType(editor, 'heading') || 'heading';
};

const isHeadingLevelAllowed = (editor: Editor, level: number): boolean => {
  const store = getPluginStore(editor, HeadingPlugin);
  const levels = store.get('levels');
  if (Array.isArray(levels)) return levels.includes(level);
  const opts = pluginOptions<HeadingPluginOptions>(editor, 'heading');
  if (Array.isArray(opts?.levels)) return opts.levels.includes(level);
  return DEFAULT_HEADING_LEVELS.includes(level as 1);
};

const changeHeadingInTx = (
  tx: Transaction,
  editor: Editor,
  level: number,
  toggle: boolean,
  opts?: { readonly at?: Span | NodeKey }
): boolean => {
  if (!isHeadingLevelAllowed(editor, level)) return false;
  const type = getHeadingNodeType(editor);
  const targets = selectedBlocks(tx, opts?.at).filter(
    (block) => !tx.state.schema.nodes[block.node.type]?.void
  );
  if (!targets.length) return false;
  const reset =
    toggle &&
    targets.every(
      (block) =>
        (block.node.type === type || block.node.type === 'summary') &&
        block.node.level === level
    );
  for (const block of [...targets].reverse()) {
    if (block.node.type === 'summary') {
      setProps(tx, block.key, { level: reset ? null : level });
    } else if (reset) {
      setProps(tx, block.key, { level: null, type: 'paragraph' });
    } else {
      setProps(tx, block.key, { level, type });
    }
  }
  return true;
};

/** Returns whether `editor` can set the current selection to heading `level`. */
export function headingCanSetLevel(editor: Editor, level: number): boolean {
  if (!isHeadingLevelAllowed(editor, level)) return false;
  return editor.can((tx) => {
    if (!changeHeadingInTx(tx, editor, level, false)) {
      tx.refuse('heading-cannot-set');
    }
  });
}

/** Returns whether the selection on `editor` is inside a heading (optionally matching `level`). */
export function headingIsActive(
  editor: Editor,
  opts?: { readonly level?: number }
): boolean {
  const sel = selectionOf(editor);
  if (!sel || (sel.kind !== 'text' && sel.kind !== 'multi-range')) return false;
  const heading = findAbove(editor, getHeadingNodeType(editor));
  if (heading) {
    return opts?.level === undefined || heading.node.level === opts.level;
  }
  const summary = findAbove(editor, 'summary');
  if (summary && typeof summary.node.level === 'number') {
    return opts?.level === undefined || summary.node.level === opts.level;
  }
  return false;
}

/** Reads the normalized heading level (`1..6`) from a node, or `undefined` if not a heading. */
export function headingLevel(node: unknown): number | undefined;
export function headingLevel(editor: Editor, node: unknown): number | undefined;
export function headingLevel(
  editorOrNode: unknown,
  maybeNode?: unknown
): number | undefined {
  const node = maybeNode !== undefined ? maybeNode : editorOrNode;
  if (!node || typeof node !== 'object') return undefined;
  const el = node as { readonly level?: unknown; readonly type?: unknown };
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
  opts?: { readonly at?: Span | NodeKey }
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
          ? (props.children as readonly NodeJSON[])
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
          ? (props.children as readonly NodeJSON[])
          : [{ text: '' }],
        level,
        type: getHeadingNodeType(editor),
      },
      {
        reuse: blockOf(tx)?.node.level !== level,
        ...opts,
      }
    );
  });
}

/** Edit heading levels and handle Enter/Backspace at heading boundaries. */
export const HeadingPlugin =
  /*#__PURE__*/
  definePlugin<HeadingPluginOptions>({
    build: ({ options }) => {
      const nodeType =
        (typeof options.type === 'string' && options.type) || 'heading';
      const levels = options.levels ?? DEFAULT_HEADING_LEVELS;
      return [
        nodeSchema(
          {
            properties: {
              level: {
                kind: 'number',
                validate: (v) =>
                  typeof v === 'number' &&
                  Number.isInteger(v) &&
                  v >= 1 &&
                  v <= 6,
              },
            },
            type: nodeType,
          },
          'heading'
        ),
        provide(contributionFacet, {
          id: 'heading.canonical',
          pluginKey: 'heading',
          value: true,
        }),
        ...(options.inputRules ?? []).flatMap((rule) =>
          defineInputRule({ ...rule, pluginKey: rule.pluginKey ?? 'heading' })
        ),
        provide(
          domElementSpecFacet,
          {
            renderer: (el) =>
              draw({
                tag: /^h[1-6]$/.test(el.type)
                  ? el.type
                  : `h${clampHeadingLevel(el.level)}`,
              }),
            type: nodeType,
          },
          { precedence: 'low' }
        ),
        provide(pluginStoreFacet, {
          initialState: () => ({ levels }),
          key: 'heading',
        }),
        override(InsertBreak, ({ input, next, tx }) => {
          if (input.soft) return next();
          const before = blockOf(tx);
          const result = next();
          if (before?.node.type !== nodeType) return result;
          const after = blockOf(tx);
          if (
            after &&
            after.key !== before.key &&
            after.node.type === nodeType &&
            textOf(tx, after.key).length === 0
          ) {
            setBlock(tx, { type: 'paragraph' });
          }
          return result;
        }),
        override(Delete, ({ input, next, tx }) => {
          if (!input.backward) return next();
          const range = rangeOf(tx.state.selection);
          if (!range || !isCollapsed(range)) return next();
          const block = blockOf(tx);
          if (!block || block.node.type !== nodeType) return next();
          if (range.focus.pos !== block.start) return next();
          setProps(tx, block.key, { level: null, type: 'paragraph' });
          return true;
        }),
      ];
    },
    key: 'heading',
    options: {},
  });
