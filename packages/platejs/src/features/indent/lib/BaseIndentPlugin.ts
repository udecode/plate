import {
  BaseParagraphPlugin,
  definePlugin,
  editorCommands,
  ElementApi,
  getInjectMatch,
  locateAt,
  PathApi,
  PLUGINS,
  property,
  schema,
  SelectionApi,
  target,
  txLocate,
  type DefinitionOf,
  type Element,
  type Location,
  type NodeKey,
  type NodeMatchPredicate,
  type NodeSelection,
  type Path,
  type PluginTransaction,
} from '../../../core';
import { projectEditorView } from '../../../facade';
import {
  getIndentShiftContributors,
  hasNonWritableBlock,
  resolveTargetRoot,
  rootedBlockSelection,
  selectsCodeBlock,
  type IndentShiftPlan,
} from '../../../internal/plugin/indentShift';
import { isHtmlContainerBoundary } from '../../../lib/plugins/html/htmlMatcher.internal';
import { BaseBlockquotePlugin } from '../../basic-nodes';
import { formatting } from '../../basic-styles';
import { cssUnitToPx, readHtmlMarginIndent } from './indentHtml.internal';
import { isPositiveSafeInteger, toIndentLevel } from './indentLevel.internal';

/** Options for increasing, decreasing, setting, or clearing block indentation. */
export type IndentChangeOptions = {
  at?: Location | NodeSelection;
  match?: NodeMatchPredicate<Element>;
  mode?: 'all' | 'highest' | 'lowest';
};

/** Configuration state for block margin indentation. */
export type IndentPluginState = {
  /** Maximum number of indentation levels. */
  indentMax: number | null;
  /**
   * Indentation offset used in `(offset * element.indent) + unit`.
   *
   * @default 24
   */
  offset: number;
  /**
   * Indentation unit used in `(offset * element.indent) + unit`.
   *
   * @default 'px'
   */
  unit: string;
};

const initialState: IndentPluginState = {
  indentMax: null,
  offset: 24,
  unit: 'px',
};

const indentDepthOf = (node: Element) =>
  isPositiveSafeInteger(node.indent) ? node.indent : node.listType ? 1 : 0;

// Protects list items and continuation blocks nested under a list head so
// `indent.set` / `indent.clear` cannot orphan list structure.
const isInListFamily = (
  tx: Pick<PluginTransaction, 'nodes'>,
  path: Path
): boolean => {
  const index = path.at(-1);

  if (index === undefined) return false;

  const parentPath = PathApi.parent(path);
  const targetNode = tx.nodes.get(path)?.[0];

  if (!ElementApi.isElement(targetNode)) return false;
  if (targetNode.listType) return true;

  const targetDepth = indentDepthOf(targetNode);

  if (targetDepth <= 0) return false;

  let minDepth = targetDepth;

  for (let i = index - 1; i >= 0; i -= 1) {
    const sibling = tx.nodes.get([...parentPath, i])?.[0];

    if (!ElementApi.isElement(sibling)) return false;

    const depth = indentDepthOf(sibling);

    if (depth < minDepth) {
      if (sibling.listType) return true;
      minDepth = depth;
      if (minDepth <= 0) return false;
    }
  }

  return false;
};

const clampToIndentMax = (
  level: number,
  indentMax: number | null
): number | null => {
  if (typeof indentMax !== 'number' || !Number.isFinite(indentMax)) {
    return level;
  }

  const max = Math.trunc(indentMax);

  if (max <= 0) return null;

  return Math.min(level, max);
};

const resolveOffsetPx = (offset = 24, unit = 'px'): number =>
  cssUnitToPx(offset, unit) ?? offset;

/** Schema, commands, shortcuts, and HTML codec for block margin indentation. */
export const BaseIndentPlugin = definePlugin(PLUGINS.indent, {
  contributions: [formatting.of({ block: ['indent'] })],
  initialState,
  schema: ({ targetElementTypes }) => ({
    properties: {
      indent: schema.elementProperty(
        property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 2,
        }),
        {
          landing: 'rebase',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
    },
  }),
  targetPlugins: [BaseParagraphPlugin],
  inject: {
    isBlock: true,
    nodeProps: {
      styleKey: 'marginInlineStart',
      transformNodeValue: ({ store, nodeValue }) => {
        const { offset = 24, unit = 'px' } = store.get();

        return Number(nodeValue) * offset + unit;
      },
    },
  },
  update: ({ editor, plugin, schema: pluginSchema, store, tx }) => {
    const readEntries = ({
      at,
      match,
      mode = 'lowest',
    }: IndentChangeOptions = {}) => {
      const injectMatch = getInjectMatch(editor, plugin);

      return tx.nodes.blocks({
        ...(at === undefined ? {} : { at }),
        mode,
        match: (node, path) =>
          injectMatch(node) && (!match || match(node, path)),
      });
    };

    const change = (
      offset: 1 | -1,
      options: IndentChangeOptions = {}
    ): boolean => {
      const entries = readEntries(options);

      if (entries.length === 0) return false;

      const { indentMax } = store.get();
      const normalizedMax =
        typeof indentMax === 'number' && Number.isFinite(indentMax)
          ? Math.trunc(indentMax)
          : null;
      const root = resolveTargetRoot(
        options.at,
        tx.view.root(),
        tx.selection()
      );
      const claimed = new Set<NodeKey>();
      const plans: IndentShiftPlan[] = [];
      const unclaimed = () =>
        entries.filter(([node]) => {
          const key = tx.key(node);

          return key !== null && !claimed.has(key);
        });

      for (const contribute of getIndentShiftContributors(editor)) {
        const remaining = unclaimed();

        if (remaining.length === 0) break;

        const plan = contribute({
          editor,
          entries: remaining,
          indentMax: normalizedMax,
          offset,
          root,
          tx,
        });

        if (!plan) continue;
        plans.push(plan);
        for (const key of plan.claimed) claimed.add(key);
      }

      const genericWrites: Array<{ key: NodeKey; nextIndent: number }> = [];

      for (const [node, path] of unclaimed()) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (
          !key ||
          hasNonWritableBlock(editor, path, root, { descendants: true })
        ) {
          continue;
        }

        const currentIndent = Number(
          tx.schema.getProperty(node, pluginSchema.properties.indent) ?? 0
        );

        if (normalizedMax !== null && normalizedMax <= 0) {
          if (currentIndent > 0 && !isInListFamily(tx, path)) {
            genericWrites.push({ key, nextIndent: 0 });
          }
          continue;
        }
        if (
          offset > 0 &&
          ((normalizedMax !== null && currentIndent >= normalizedMax) ||
            currentIndent >= Number.MAX_SAFE_INTEGER)
        ) {
          continue;
        }
        if (offset < 0 && currentIndent <= 0) continue;

        const nextIndent = Math.max(
          0,
          normalizedMax !== null
            ? Math.min(currentIndent + offset, normalizedMax)
            : currentIndent + offset
        );

        if (nextIndent === currentIndent) continue;

        genericWrites.push({ key, nextIndent });
      }

      let changed = false;

      for (const plan of plans) {
        if (plan.apply(tx)) changed = true;
      }

      for (const { key, nextIndent } of genericWrites) {
        if (nextIndent <= 0) {
          tx.nodes.unset('indent', { at: key });
        } else {
          tx.nodes.set({ indent: nextIndent }, { at: key });
        }
        changed = true;
      }

      return changed;
    };

    const clear = (options: IndentChangeOptions = {}): boolean => {
      const entries = readEntries(options);

      if (entries.length === 0) return false;

      const root = resolveTargetRoot(
        options.at,
        tx.view.root(),
        tx.selection()
      );
      const keysToClear: NodeKey[] = [];

      for (const [node, path] of entries) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (
          !key ||
          hasNonWritableBlock(editor, path, root, { descendants: true }) ||
          isInListFamily(tx, path)
        ) {
          continue;
        }
        if (
          tx.schema.getProperty(node, pluginSchema.properties.indent) ===
          undefined
        ) {
          continue;
        }

        keysToClear.push(key);
      }

      if (keysToClear.length === 0) return false;

      for (const key of keysToClear) {
        tx.nodes.unset('indent', { at: key });
      }

      return true;
    };

    const set = (level: number, options: IndentChangeOptions = {}): boolean => {
      if (typeof level !== 'number' || !Number.isFinite(level)) return false;

      const truncated = Math.trunc(level);

      if (truncated <= 0) return clear(options);
      if (!Number.isSafeInteger(truncated)) return false;

      const { indentMax } = store.get();
      const clamped = clampToIndentMax(truncated, indentMax);

      if (clamped === null) return clear(options);

      const entries = readEntries(options);

      if (entries.length === 0) return false;

      const root = resolveTargetRoot(
        options.at,
        tx.view.root(),
        tx.selection()
      );
      const keysToSet: NodeKey[] = [];

      for (const [node, path] of entries) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (
          !key ||
          hasNonWritableBlock(editor, path, root, { descendants: true }) ||
          isInListFamily(tx, path)
        ) {
          continue;
        }

        const currentIndent = tx.schema.getProperty(
          node,
          pluginSchema.properties.indent
        );

        if (currentIndent === clamped) continue;

        keysToSet.push(key);
      }

      if (keysToSet.length === 0) return false;

      for (const key of keysToSet) {
        tx.nodes.set({ indent: clamped }, { at: key });
      }

      return true;
    };

    return {
      clear: txLocate(locateAt(0), clear),
      decrease: txLocate(locateAt(0), (options?: IndentChangeOptions) =>
        change(-1, options)
      ),
      increase: txLocate(locateAt(0), (options?: IndentChangeOptions) =>
        change(1, options)
      ),
      set: txLocate(locateAt(1), set),
    };
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ pluginState, props }) => {
          if (props.list) {
            return (
              clampToIndentMax(props.list.indent, pluginState.indentMax) ??
              undefined
            );
          }
          if (
            typeof props.indentPx !== 'number' ||
            !Number.isFinite(props.indentPx) ||
            props.indentPx <= 0
          ) {
            return undefined;
          }

          const offsetPx = resolveOffsetPx(
            pluginState.offset,
            pluginState.unit
          );

          if (offsetPx <= 0) return undefined;

          const level = toIndentLevel(Math.round(props.indentPx / offsetPx));

          return level === undefined
            ? undefined
            : (clampToIndentMax(level, pluginState.indentMax) ?? undefined);
        },
        encode: ({ pluginState, value }) => {
          if (!isPositiveSafeInteger(value)) return null;
          const offsetPx = resolveOffsetPx(
            pluginState.offset,
            pluginState.unit
          );

          return offsetPx > 0 ? { indentPx: value * offsetPx } : null;
        },
      },
      html: {
        decode: ({ element, pluginState, preserve, registry }) => {
          const clampDecoded = (level: number | undefined) => {
            if (level === undefined) return undefined;

            const { indentMax } = pluginState;

            if (
              element.tagName === 'LI' &&
              registry.has(PLUGINS.list) &&
              typeof indentMax === 'number' &&
              Number.isFinite(indentMax) &&
              Math.trunc(indentMax) <= 0
            ) {
              return level;
            }

            return clampToIndentMax(level, indentMax) ?? undefined;
          };

          const dataIndent = element.getAttribute('data-editor-html-indent');
          const parsedDataIndent =
            dataIndent !== null ? toIndentLevel(Number(dataIndent)) : undefined;

          if (parsedDataIndent !== undefined) {
            preserve('data-editor-html-indent');

            return clampDecoded(parsedDataIndent);
          }

          const ariaLevel = element.getAttribute('aria-level');
          const parsedAriaLevel =
            ariaLevel !== null ? toIndentLevel(Number(ariaLevel)) : undefined;

          if (parsedAriaLevel !== undefined) {
            return clampDecoded(parsedAriaLevel);
          }

          const marginIndent = readHtmlMarginIndent(element, pluginState);

          if (marginIndent !== undefined) return clampDecoded(marginIndent);
          if (element.tagName !== 'LI' || !registry.has(PLUGINS.list)) {
            return undefined;
          }

          let depth = 0;

          // A list inside a block container (quote, table cell, details, etc.)
          // starts its own nesting depth.
          for (
            let parent = element.parentElement;
            parent && !isHtmlContainerBoundary(parent);
            parent = parent.parentElement
          ) {
            if (parent.tagName === 'UL' || parent.tagName === 'OL') depth += 1;
          }

          return clampDecoded(toIndentLevel(depth));
        },
        encode: ({ pluginState, value }) => {
          const { offset = 24, unit = 'px' } = pluginState;

          // Word and Outlook ignore margin-inline-start, so copied and
          // serialized HTML keeps a physical margin.
          return {
            attributes: { 'data-editor-html-indent': value },
            style: { marginLeft: value * offset + unit },
          };
        },
        match: [
          { attributes: { 'aria-level': true } },
          { attributes: { 'data-editor-html-indent': true } },
          { style: { marginInlineStart: '*' } },
          { style: { marginLeft: '*' } },
          { style: { marginRight: '*' } },
          { tag: 'li' },
        ],
      },
    }),
}).extend(({ editor: indentEditor, plugin }) => ({
  commands: ({ handle }) => [
    handle(editorCommands.delete, ({ input, state }) => {
      const selection = state.selection();
      const entry = selection
        ? state.nodes.block({ at: selection })
        : undefined;

      if (
        input.direction !== 'backward' ||
        !selection ||
        !entry ||
        state.selection.isExpanded() ||
        state.selection.nodes().length > 0
      ) {
        return false;
      }

      const [element, path] = entry;
      const root = SelectionApi.root(selection) ?? state.view.root();
      const blockKey = state.key(element);

      if (
        !blockKey ||
        !element.indent ||
        element.listType ||
        element.type !== indentEditor.plugin(BaseParagraphPlugin).schema.type ||
        !getInjectMatch(indentEditor, plugin)(element) ||
        !state.points.isStart(selection.anchor, blockKey) ||
        hasNonWritableBlock(indentEditor, path, root)
      ) {
        return false;
      }

      return state.transaction((tx) => {
        tx.indent.decrease({ at: rootedBlockSelection(path, root) });
      });
    }),
  ],
  // Each shortcut reads the blocks its command changes, so a caret in a Details
  // title reaches the Details and a range reaches every block it spans.
  shortcuts: {
    tab: {
      handler: ({ editor }) => {
        const selection = editor.read.selection();

        if (!selection) return false;

        const root = SelectionApi.root(selection);
        const view = root ? projectEditorView(editor, { root }) : editor;
        const entries = view.read.nodes.blocks({
          match: getInjectMatch(view, view.plugin(plugin)),
          mode: 'lowest',
        });

        if (entries.length === 0 || selectsCodeBlock(view)) return false;

        view.plugin(plugin).update.increase();

        return true;
      },
      keys: 'tab',
    },
    untab: {
      handler: ({ editor }) => {
        const selection = editor.read.selection();

        if (!selection) return false;

        const root = SelectionApi.root(selection);
        const view = root ? projectEditorView(editor, { root }) : editor;
        const entries = view.read.nodes.blocks({
          match: getInjectMatch(view, view.plugin(plugin)),
          mode: 'lowest',
        });

        if (entries.length === 0 || selectsCodeBlock(view)) return false;

        if (entries.every(([element]) => !element.indent)) {
          const quote = view.plugin(BaseBlockquotePlugin);
          const inQuote =
            quote.installed &&
            entries.some(
              ([, path]) =>
                !!view.read.nodes.above({
                  at: path,
                  match: (node, nodePath) =>
                    nodePath.length < path.length &&
                    ElementApi.isElement(node) &&
                    node.type === quote.schema.type,
                })
            );

          return !inQuote;
        }

        view.plugin(plugin).update.decrease();

        return true;
      },
      keys: 'shift+tab',
    },
  },
  corrections: [
    {
      event: 'properties',
      correct({ editor, entry, tx }) {
        const [node, path] = entry;

        if (!ElementApi.isElement(node)) return;
        if (!getInjectMatch(editor, plugin)(node)) return;
        if (
          hasNonWritableBlock(editor, path, editor.read.view.root(), {
            descendants: true,
          })
        ) {
          return;
        }

        const { indentMax } = editor.plugin(BaseIndentPlugin).store.get();
        const { indent } = node;

        if (
          typeof indentMax === 'number' &&
          Number.isFinite(indentMax) &&
          typeof indent === 'number'
        ) {
          const max = Math.trunc(indentMax);

          if (max <= 0) {
            if (!isInListFamily(tx, path)) {
              tx.nodes.unset('indent', { at: path });
            }
          } else if (indent > max) {
            tx.nodes.set({ indent: max }, { at: path });
          }
        }
      },
    },
  ],
}));

/** Plugin definition type for `BaseIndentPlugin`. */
export type IndentDefinition = DefinitionOf<typeof BaseIndentPlugin>;
