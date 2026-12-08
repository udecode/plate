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
} from '../../../core';
import { getActiveCommandEditor, projectEditorView } from '../../../facade';
import {
  getIndentShiftContributors,
  hasNonWritableBlock,
  isListFamilyMember,
  readRootedSiblings,
  resolveTargetRoot,
  rootedBlockSelection,
  selectsCodeBlock,
  type IndentShiftPlan,
  type RootedNodeState,
} from '../../../internal/plugin/indentShift';
import { isTextBlockElement } from '../../../internal/plugin/pluginFormatOperation';
import type { Editor } from '../../../lib/editor';
import { BaseBlockquotePlugin } from '../../basic-nodes';
import { formatting } from '../../basic-styles';
import {
  cssUnitToPx,
  decodeHtmlIndentProps,
  encodeHtmlIndentProps,
  HTML_FIRST_LINE_INDENT_ATTR,
  HTML_INDENT_END_ATTR,
  HTML_INDENT_START_ATTR,
} from './indentHtml.internal';
import {
  clampIndentPxToMax,
  clampToIndentMax,
  isExactIndentStep,
  isNonZeroIndentPx,
  isPositiveIndentPx,
  isPositiveSafeInteger,
  toIndentLevel,
} from './indentLevel.internal';
import {
  applyParagraphTabStops,
  isParagraphTabStops,
  TAB_STOPS_DOCX_MAPPING,
} from './paragraphTabStops';

/** Options for increasing, decreasing, setting, or clearing block indentation. */
export type IndentChangeOptions = {
  at?: Location | NodeSelection;
  match?: NodeMatchPredicate<Element>;
  mode?: 'all' | 'highest' | 'lowest';
};

/** Input for updating continuous paragraph indents in CSS pixels (`px`). */
export type ParagraphIndentInput = Readonly<{
  /** Positive for first-line indent, negative for hanging indent, `0` or `null` to clear. */
  firstLineIndent?: number | null;
  /** Positive for inline-end/right indent, `0` or `null` to clear. */
  indentEnd?: number | null;
  /** Positive for continuous inline-start/left indent (replaces discrete `indent` on non-list blocks), `0` or `null` to clear. */
  indentStart?: number | null;
}>;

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

// Protects list items and continuation blocks nested under a list head so
// `indent.set` / `indent.clear` cannot orphan list structure.
const isInListFamily = (
  tx: RootedNodeState,
  path: Path,
  root: string | undefined
): boolean => {
  const index = path.at(-1);

  if (index === undefined) return false;

  return isListFamilyMember(
    readRootedSiblings(tx, PathApi.parent(path), root),
    index
  );
};

const resolveOffsetPx = (offset = 24, unit = 'px'): number =>
  cssUnitToPx(offset, unit) ?? offset;

/** Schema, commands, shortcuts, and HTML/DOCX codecs for discrete and continuous block indentation. */
const BaseIndentPluginCore = definePlugin(PLUGINS.indent, {
  contributions: [
    formatting.of({
      block: [
        'indent',
        'indentStart',
        'indentEnd',
        'firstLineIndent',
        'tabStops',
      ],
    }),
  ],
  initialState,
  schema: ({ targetElementTypes }) => ({
    properties: {
      firstLineIndent: schema.elementProperty(
        property.number({
          validate: isNonZeroIndentPx,
          validationVersion: 1,
        }),
        {
          landing: 'rebase',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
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
      indentEnd: schema.elementProperty(
        property.number({
          validate: isPositiveIndentPx,
          validationVersion: 1,
        }),
        {
          landing: 'rebase',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
      indentStart: schema.elementProperty(
        property.number({
          validate: isPositiveIndentPx,
          validationVersion: 1,
        }),
        {
          landing: 'rebase',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
      tabStops: schema.elementProperty(
        property.json({
          validate: isParagraphTabStops,
          validationVersion: 1,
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
      nodeKey: 'indent',
      styleKey: 'marginInlineStart',
      transformNodeValue: ({ nodeValue, store }) => {
        if (!isPositiveSafeInteger(nodeValue)) return undefined;

        const { offset = 24, unit = 'px' } = store.get();

        return Number(nodeValue) * offset + unit;
      },
      transformProps: ({ editor, element, props, store }) => {
        if (!element) return props;

        const { offset = 24, unit = 'px' } = store.get();
        const nextStyle: Record<string, unknown> = {
          ...(props.style as Record<string, unknown> | undefined),
        };
        let changed = false;

        if (!element.listType && isPositiveIndentPx(element.indentStart)) {
          nextStyle.marginInlineStart = `${element.indentStart}px`;
          changed = true;
        } else if (isPositiveSafeInteger(element.indent)) {
          nextStyle.marginInlineStart = Number(element.indent) * offset + unit;
          changed = true;
        }

        if (isPositiveIndentPx(element.indentEnd)) {
          nextStyle.marginInlineEnd = `${element.indentEnd}px`;
          changed = true;
        }

        if (
          !element.listType &&
          isNonZeroIndentPx(element.firstLineIndent) &&
          isTextBlockElement(element, editor.read.schema)
        ) {
          nextStyle.textIndent = `${element.firstLineIndent}px`;
          changed = true;
        }

        return changed ? { ...props, style: nextStyle } : props;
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

      const genericWrites: Array<{
        clearStart?: boolean;
        key: NodeKey;
        nextIndent: number;
      }> = [];
      const { offset: stepOffset = 24, unit: stepUnit = 'px' } = store.get();
      const offsetPx = resolveOffsetPx(stepOffset, stepUnit);

      for (const [node, path] of unclaimed()) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (
          !key ||
          hasNonWritableBlock(editor, path, root, { descendants: true })
        ) {
          continue;
        }

        const currentIndentStart = tx.schema.getProperty(
          node,
          pluginSchema.properties.indentStart
        );
        const hasStart =
          !isInListFamily(tx, path, root) &&
          isPositiveIndentPx(currentIndentStart);

        if (hasStart) {
          if (normalizedMax !== null && normalizedMax <= 0) {
            genericWrites.push({ clearStart: true, key, nextIndent: 0 });
            continue;
          }

          const stepRatio = offsetPx > 0 ? currentIndentStart / offsetPx : 0;
          const rawNext =
            offset > 0 ? Math.floor(stepRatio) + 1 : Math.ceil(stepRatio) - 1;
          const nextIndent = Math.max(
            0,
            normalizedMax !== null ? Math.min(rawNext, normalizedMax) : rawNext
          );

          genericWrites.push({ clearStart: true, key, nextIndent });
          continue;
        }

        const currentIndent = Number(
          tx.schema.getProperty(node, pluginSchema.properties.indent) ?? 0
        );

        if (normalizedMax !== null && normalizedMax <= 0) {
          if (currentIndent > 0 && !isInListFamily(tx, path, root)) {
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

      for (const { clearStart, key, nextIndent } of genericWrites) {
        if (clearStart) {
          tx.nodes.unset('indentStart', { at: key });
        }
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
      const writes: Array<{ key: NodeKey; props: string[] }> = [];

      for (const [node, path] of entries) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (
          !key ||
          hasNonWritableBlock(editor, path, root, { descendants: true })
        ) {
          continue;
        }

        const inList = isInListFamily(tx, path, root);
        const toClear: string[] = [];

        if (
          !inList &&
          tx.schema.getProperty(node, pluginSchema.properties.indent) !==
            undefined
        ) {
          toClear.push('indent');
        }
        if (
          tx.schema.getProperty(node, pluginSchema.properties.indentStart) !==
          undefined
        ) {
          toClear.push('indentStart');
        }
        if (
          tx.schema.getProperty(node, pluginSchema.properties.indentEnd) !==
          undefined
        ) {
          toClear.push('indentEnd');
        }
        if (
          tx.schema.getProperty(
            node,
            pluginSchema.properties.firstLineIndent
          ) !== undefined
        ) {
          toClear.push('firstLineIndent');
        }

        if (toClear.length > 0) {
          writes.push({ key, props: toClear });
        }
      }

      if (writes.length === 0) return false;

      for (const { key, props } of writes) {
        tx.nodes.unset(props, { at: key });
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
      const keysToSet: Array<{ clearStart: boolean; key: NodeKey }> = [];

      for (const [node, path] of entries) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (
          !key ||
          hasNonWritableBlock(editor, path, root, { descendants: true }) ||
          isInListFamily(tx, path, root)
        ) {
          continue;
        }

        const currentIndent = tx.schema.getProperty(
          node,
          pluginSchema.properties.indent
        );
        const hasStart =
          tx.schema.getProperty(node, pluginSchema.properties.indentStart) !==
          undefined;

        if (currentIndent === clamped && !hasStart) continue;

        keysToSet.push({ clearStart: hasStart, key });
      }

      if (keysToSet.length === 0) return false;

      for (const { clearStart, key } of keysToSet) {
        if (clearStart) tx.nodes.unset('indentStart', { at: key });
        tx.nodes.set({ indent: clamped }, { at: key });
      }

      return true;
    };

    const setParagraphIndent = (
      values: ParagraphIndentInput,
      options: IndentChangeOptions = {}
    ): boolean => {
      const entries = readEntries(options);

      if (entries.length === 0) return false;

      const { indentMax, offset = 24, unit = 'px' } = store.get();
      const offsetPx = resolveOffsetPx(offset, unit);
      const root = resolveTargetRoot(
        options.at,
        tx.view.root(),
        tx.selection()
      );
      const plannedWrites: Array<{
        key: NodeKey;
        toSet: Record<string, number>;
        toUnset: string[];
      }> = [];

      for (const [node, path] of entries) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (
          !key ||
          hasNonWritableBlock(editor, path, root, { descendants: true })
        ) {
          continue;
        }

        const inList = isInListFamily(tx, path, root);
        const toSet: Record<string, number> = {};
        const toUnset: string[] = [];

        if (values.indentStart !== undefined) {
          const isClear =
            values.indentStart === null ||
            (typeof values.indentStart === 'number' &&
              Number.isFinite(values.indentStart) &&
              values.indentStart <= 0);

          if (isClear) {
            if (node.indentStart !== undefined) toUnset.push('indentStart');
            if (!inList && node.indent !== undefined) toUnset.push('indent');
          } else if (!inList && isPositiveIndentPx(values.indentStart)) {
            const clamped = clampIndentPxToMax(
              values.indentStart,
              indentMax,
              offsetPx
            );

            if (clamped === null) {
              if (node.indentStart !== undefined) toUnset.push('indentStart');
            } else if (node.indentStart !== clamped) {
              toSet.indentStart = clamped;
            }
            if (node.indent !== undefined) toUnset.push('indent');
          }
        }

        if (values.indentEnd !== undefined) {
          if (
            values.indentEnd === null ||
            (typeof values.indentEnd === 'number' &&
              Number.isFinite(values.indentEnd) &&
              values.indentEnd <= 0)
          ) {
            if (node.indentEnd !== undefined) toUnset.push('indentEnd');
          } else if (
            isPositiveIndentPx(values.indentEnd) &&
            node.indentEnd !== values.indentEnd
          ) {
            toSet.indentEnd = values.indentEnd;
          }
        }

        if (values.firstLineIndent !== undefined) {
          if (values.firstLineIndent === null || values.firstLineIndent === 0) {
            if (node.firstLineIndent !== undefined) {
              toUnset.push('firstLineIndent');
            }
          } else if (
            !inList &&
            isNonZeroIndentPx(values.firstLineIndent) &&
            node.firstLineIndent !== values.firstLineIndent
          ) {
            toSet.firstLineIndent = values.firstLineIndent;
          }
        }

        if (Object.keys(toSet).length > 0 || toUnset.length > 0) {
          plannedWrites.push({ key, toSet, toUnset });
        }
      }

      if (plannedWrites.length === 0) return false;

      for (const { key, toSet, toUnset } of plannedWrites) {
        if (Object.keys(toSet).length > 0) {
          tx.nodes.set(toSet, { at: key });
        }
        if (toUnset.length > 0) {
          tx.nodes.unset(toUnset, { at: key });
        }
      }

      return true;
    };

    const setTabStops = (
      stops: unknown,
      options: IndentChangeOptions = {}
    ): boolean => {
      const root = resolveTargetRoot(
        options.at,
        tx.view.root(),
        tx.selection()
      );

      return applyParagraphTabStops(readEntries(options), stops, {
        getTabStops: (node) => node.tabStops,
        isElement: ElementApi.isElement,
        isWritable: (path) =>
          !hasNonWritableBlock(editor, path, root, { descendants: true }),
        keyOf: (node) => tx.key(node),
        set: (key, tabStops) => tx.nodes.set({ tabStops }, { at: key }),
        unset: (key) => tx.nodes.unset('tabStops', { at: key }),
      });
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
      setParagraphIndent: txLocate(locateAt(1), setParagraphIndent),
      /** Replaces custom tab stops on the target blocks; an empty list removes them. */
      setTabStops: txLocate(locateAt(1), setTabStops),
    };
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: [
        {
          decode: ({ pluginState, props }) => {
            if (props.list) {
              return (
                clampToIndentMax(props.list.indent, pluginState.indentMax) ??
                undefined
              );
            }
            if (!isPositiveIndentPx(props.indentPx)) {
              return undefined;
            }

            const offsetPx = resolveOffsetPx(
              pluginState.offset,
              pluginState.unit
            );

            if (!isExactIndentStep(props.indentPx, offsetPx)) {
              return undefined;
            }

            const level = toIndentLevel(Math.round(props.indentPx / offsetPx));

            return level === undefined
              ? undefined
              : (clampToIndentMax(level, pluginState.indentMax) ?? undefined);
          },
          encode: ({ node, pluginState, value }) => {
            if (!isPositiveSafeInteger(value)) return null;
            if (isPositiveIndentPx(node.indentStart)) return null;
            const offsetPx = resolveOffsetPx(
              pluginState.offset,
              pluginState.unit
            );

            return offsetPx > 0 ? { indentPx: value * offsetPx } : null;
          },
          property: 'indent',
        },
        {
          decode: ({ pluginState, props }) => {
            if (props.list || !isPositiveIndentPx(props.indentPx)) {
              return undefined;
            }

            const offsetPx = resolveOffsetPx(
              pluginState.offset,
              pluginState.unit
            );

            if (isExactIndentStep(props.indentPx, offsetPx)) {
              return undefined;
            }

            return (
              clampIndentPxToMax(
                props.indentPx,
                pluginState.indentMax,
                offsetPx
              ) ?? undefined
            );
          },
          encode: ({ value }) =>
            isPositiveIndentPx(value) ? { indentPx: value } : null,
          property: 'indentStart',
        },
        {
          decode: ({ props }) =>
            isPositiveIndentPx(props.indentEndPx)
              ? props.indentEndPx
              : undefined,
          encode: ({ value }) =>
            isPositiveIndentPx(value) ? { indentEndPx: value } : null,
          property: 'indentEnd',
        },
        {
          decode: ({ props }) =>
            !props.list && isNonZeroIndentPx(props.firstLineIndentPx)
              ? props.firstLineIndentPx
              : undefined,
          encode: ({ node, value }) =>
            !node.listType && isNonZeroIndentPx(value)
              ? { firstLineIndentPx: value }
              : null,
          property: 'firstLineIndent',
        },
        TAB_STOPS_DOCX_MAPPING,
      ],
      html: {
        decode: ({ element, pluginState, preserve, registry }) =>
          decodeHtmlIndentProps({
            element,
            hasListPlugin: registry.has(PLUGINS.list),
            isWordPaste: Boolean(
              element.closest('[data-editor-word-paste="true"]')
            ),
            pluginState,
            preserve,
          }),
        encode: ({ pluginState, preserve, values }) =>
          encodeHtmlIndentProps({ pluginState, preserve, values }),
        match: [
          { attributes: { 'aria-level': true } },
          { attributes: { 'data-editor-html-indent': true } },
          { attributes: { [HTML_INDENT_START_ATTR]: true } },
          { attributes: { [HTML_INDENT_END_ATTR]: true } },
          { attributes: { [HTML_FIRST_LINE_INDENT_ATTR]: true } },
          { style: { marginInlineStart: '*' } },
          { style: { marginInlineEnd: '*' } },
          { style: { marginLeft: '*' } },
          { style: { marginRight: '*' } },
          { style: { textIndent: '*' } },
          { tag: 'li' },
        ],
      },
    }),
}).extend({
  commands: ({ handle }) => [
    handle(editorCommands.delete, ({ input, state }) => {
      const indentEditor = getActiveCommandEditor() as unknown as Editor;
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
        (!element.indent && !element.indentStart) ||
        element.listType ||
        element.type !== indentEditor.plugin(BaseParagraphPlugin).schema.type ||
        !getInjectMatch(
          indentEditor,
          indentEditor.plugin(BaseIndentPlugin)
        )(element) ||
        !state.points.isStart(selection.anchor, blockKey) ||
        hasNonWritableBlock(indentEditor, path, root, { descendants: true })
      ) {
        return false;
      }

      return state.transaction((tx) => {
        tx.indent.decrease({ at: rootedBlockSelection(path, root) });
      });
    }),
  ],
});

/** Schema, commands, shortcuts, and HTML/DOCX codecs for discrete and continuous block indentation. */
export const BaseIndentPlugin = BaseIndentPluginCore.extend({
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
          match: getInjectMatch(view, view.plugin(BaseIndentPluginCore)),
          mode: 'lowest',
        });

        if (entries.length === 0 || selectsCodeBlock(view)) return false;

        view.plugin(BaseIndentPluginCore).update.increase();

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
          match: getInjectMatch(view, view.plugin(BaseIndentPluginCore)),
          mode: 'lowest',
        });

        if (entries.length === 0 || selectsCodeBlock(view)) return false;

        if (
          entries.every(([element]) => !element.indent && !element.indentStart)
        ) {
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

        view.plugin(BaseIndentPluginCore).update.decrease();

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
        const { firstLineIndent, indent, indentStart } = node;

        if (
          indent === undefined &&
          indentStart === undefined &&
          firstLineIndent === undefined
        ) {
          return;
        }
        if (
          !getInjectMatch(editor, editor.plugin(BaseIndentPluginCore))(node)
        ) {
          return;
        }
        if (
          hasNonWritableBlock(editor, path, undefined, {
            descendants: true,
          })
        ) {
          return;
        }

        const {
          indentMax,
          offset = 24,
          unit = 'px',
        } = editor.plugin(BaseIndentPluginCore).store.get();
        const inList = isInListFamily(tx, path, undefined);

        if (inList) {
          const toRemove: string[] = [];

          if (indentStart !== undefined) toRemove.push('indentStart');
          if (firstLineIndent !== undefined) toRemove.push('firstLineIndent');
          if (toRemove.length > 0) {
            tx.nodes.unset(toRemove, { at: path });
          }

          return;
        }

        if (indent !== undefined && indentStart !== undefined) {
          tx.nodes.unset('indent', { at: path });
        }

        if (typeof indentMax === 'number' && Number.isFinite(indentMax)) {
          const max = Math.trunc(indentMax);
          const offsetPx = resolveOffsetPx(offset, unit);

          if (max <= 0) {
            const toRemove: string[] = [];

            if (typeof indent === 'number') toRemove.push('indent');
            if (typeof indentStart === 'number') toRemove.push('indentStart');
            if (toRemove.length > 0) tx.nodes.unset(toRemove, { at: path });
          } else {
            if (typeof indent === 'number' && indent > max) {
              tx.nodes.set({ indent: max }, { at: path });
            }
            if (
              typeof indentStart === 'number' &&
              offsetPx > 0 &&
              indentStart > max * offsetPx
            ) {
              tx.nodes.set({ indentStart: max * offsetPx }, { at: path });
            }
          }
        }
      },
    },
  ],
});

/** Plugin definition type for `BaseIndentPlugin`. */
export type IndentDefinition = DefinitionOf<typeof BaseIndentPlugin>;
