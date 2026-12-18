import {
  BaseParagraphPlugin,
  definePlugin,
  editorCommands,
  editorReads,
  ElementApi,
  getInjectMatch,
  locateAt,
  PLUGINS,
  property,
  schema,
  SelectionApi,
  target,
  txLocate,
  type BlockInsertOptions,
  type BlockUpsertOptions,
  type DefinitionOf,
  type Descendant,
  type Element,
  type ElementWith,
  type Location,
  type NodeSelection,
  type NodeTarget,
  type Path,
} from '../../../core';
import { getActiveCommandEditor } from '../../../facade';
import { applyBlockInsertion } from '../../../internal/plugin/blockInsertion';
import { getCompiledPlateModel } from '../../../internal/plugin/compilePlateModel';
import { indentShift } from '../../../internal/plugin/indentShift';
import { getPlateStateViewEditor } from '../../../internal/plugin/stateViewEditor.internal';
import {
  getPluginDescriptorMetadata,
  markStaticPluginStage,
} from '../../../internal/utils/mergePlugins';
import type { Editor } from '../../../lib/editor';
import { formatting } from '../../basic-styles';
import { BaseIndentPlugin } from '../../indent';
import { toIndentLevel } from '../../indent/lib/indentLevel.internal';
import {
  applyListClear,
  applyListContinue,
  applyListRestart,
  applyListSet,
  applyListToggle,
} from './listCommands.internal';
import {
  deeperRunEnd,
  getEditorListScheme,
  getListFamilies,
  isListFamilyMember,
  planListIndentShift,
} from './listFamily.internal';
import {
  decodeListHtmlProperties,
  encodeListHtml,
  prepareListHtmlDocument,
} from './listHtml.internal';
import { adoptListBlocks, joinInsertedListItem } from './listIdentity.internal';
import {
  applyListCommit,
  DEFAULT_LIST_STYLE_SCHEME,
  getHeadingType,
  isListItem,
  isListLevels,
  isListOrdinal,
  LIST_TYPES,
  listItemDepth,
  readListMarker,
  readListOrdinal,
  resolveElementListStyle,
  type ListLevel,
  type ListLevels,
  type ListMarker,
  type ListStyleScheme,
} from './listIndex.internal';
import {
  handleListDeleteBackward,
  handleListInsertBreak,
  handleListTab,
  handleListUntab,
  handleTaskModEnter,
} from './listKeyboard.internal';
import {
  decodeListMarkdown,
  encodeListPlainText,
} from './listMarkdown.internal';
import { landListPaste } from './listPaste.internal';
import { createListRules } from './listRules.internal';

export type { ListLevel, ListLevels, ListMarker, ListStyleScheme };

/** Configuration state for `BaseListPlugin`. */
export type ListPluginState = {
  /**
   * Default per-depth marker style cycles (`1`-based depth cycles through each
   * sequence). Defaults to flat `'disc'` / `'decimal'`.
   */
  defaultLevelStyles: ListStyleScheme;
};

const initialListState: ListPluginState = {
  defaultLevelStyles: DEFAULT_LIST_STYLE_SCHEME,
};

/** Canonical list kind stored on `element.listType`. */
export type ListType = 'bulleted' | 'numbered' | 'task';

/** Marker or presentation style stored on `element.listStyle`. */
export type ListStyle =
  | 'disc'
  | 'circle'
  | 'square'
  | 'decimal'
  | 'decimal-leading-zero'
  | 'lower-alpha'
  | 'upper-alpha'
  | 'lower-roman'
  | 'upper-roman'
  | 'no-strikethrough'
  | 'strikethrough'
  | (string & {});

/** Options for applying list formatting without toggling off. */
export type ListSetOptions = {
  at?: Location | NodeSelection;
  /** Explicit checked state when `type` is `'task'`; omitted preserves existing boolean or defaults to `false`. */
  checked?: boolean;
  /** Multi-level scheme applied across the active list; `null` clears `listLevels`. */
  levels?: ListLevels | null;
  /** Omitted preserves same-type `listStyle` (resets on cross-type conversion); `null` clears per-item `listStyle`. */
  style?: ListStyle | null;
  type: ListType;
};

/** Options for toggling a list kind on or off. */
export type ListToggleOptions = {
  at?: Location | NodeSelection;
  type: ListType;
};

const DEFAULT_LIST_TARGET_PLUGINS = [
  BaseParagraphPlugin,
  PLUGINS.image,
] as const;

export const BaseListPlugin = definePlugin(PLUGINS.list, {
  contributions: [
    formatting.of({
      keeps: {
        indent: ({ index, siblings }) => isListFamilyMember(siblings, index),
        type: ({ index, siblings }) => isListFamilyMember(siblings, index),
      },
    }),
    indentShift.of(planListIndentShift),
  ],
  dependencies: [BaseIndentPlugin],
  initialState: initialListState,
  schema: ({ targetElementTypes }) => ({
    properties: {
      checked: schema.elementProperty(property.boolean(), {
        target: target.types(targetElementTypes),
        typeChange: 'preserve-if-allowed',
      }),
      listStart: schema.elementProperty(
        property.number({
          validate: isListOrdinal,
          validationVersion: 1,
        }),
        {
          landing: 'adopt',
          split: 'drop',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
      listRestart: schema.elementProperty(
        property.number({
          validate: isListOrdinal,
          validationVersion: 1,
        }),
        {
          landing: 'adopt',
          split: 'drop',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
      listId: schema.elementProperty(property.string(), {
        landing: 'adopt',
        target: target.types(targetElementTypes),
        typeChange: 'preserve-if-allowed',
      }),
      listLevels: schema.elementProperty(
        property.json({ validate: isListLevels, validationVersion: 2 }),
        {
          landing: 'adopt',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
      listStyle: schema.elementProperty(property.string(), {
        landing: 'adopt',
        target: target.types(targetElementTypes),
        typeChange: 'preserve-if-allowed',
      }),
      listType: schema.elementProperty(property.enum(LIST_TYPES), {
        target: target.types(targetElementTypes),
        typeChange: 'preserve-if-allowed',
      }),
    },
  }),
  targetPlugins: DEFAULT_LIST_TARGET_PLUGINS,
  formats: ({ defineFormats }) => [
    defineFormats({
      docx: [
        {
          decode: ({ props }) => props.list?.listType,
          property: 'listType',
        },
        {
          decode: ({ props }) => props.list?.listStyle,
          property: 'listStyle',
        },
        {
          decode: ({ props }) => props.list?.listId,
          property: 'listId',
        },
        {
          decode: ({ props }) => props.list?.listRestart,
          property: 'listRestart',
        },
        {
          decode: ({ props }) => props.list?.listLevels,
          property: 'listLevels',
        },
        {
          decode: ({ props }) => props.list?.checked,
          property: 'checked',
        },
      ],
      html: [
        {
          continuation: ({ block, properties, report }) => {
            const baseIndent =
              (typeof properties.indent === 'number'
                ? toIndentLevel(properties.indent)
                : undefined) ?? 1;
            const minIndent = baseIndent + 1;

            if (!Number.isSafeInteger(minIndent)) {
              report({
                action: 'dropped',
                kind: 'attribute',
                message:
                  'List HTML omitted continuation indent because it exceeds the maximum safe indent level.',
              });

              return { indent: undefined };
            }

            const existing =
              typeof block.indent === 'number'
                ? toIndentLevel(block.indent)
                : undefined;

            if (existing !== undefined && existing >= minIndent) {
              return undefined;
            }

            return { indent: minIndent };
          },
          createsElement: true,
          prepareDocument: (context) => prepareListHtmlDocument(context),
          decode: (context) => decodeListHtmlProperties(context),
          encode: (context) => encodeListHtml(context),
          match: [{ tag: 'li' }],
          priority: 50,
          unwrap: ({ properties }) =>
            Object.fromEntries(
              Object.entries(properties).filter(
                ([key, value]) =>
                  !(
                    key === 'indent' &&
                    (typeof value !== 'number' || value <= 1)
                  )
              )
            ),
        },
        {
          decode: (context) => decodeListHtmlProperties(context),
          decodeOnly: true,
          match: [{ attributes: { 'data-editor-html-list-type': true } }],
          priority: 40,
        },
      ],
      plainText: {
        priority: 40,
        encode: encodeListPlainText,
      },
    }),
    defineFormats(BaseParagraphPlugin, {
      markdown: {
        node: 'list',
        priority: 40,
        decode: (context) => {
          const owner = getPlateStateViewEditor(context.schema);

          if (!owner) {
            throw new Error(
              'List Markdown decoding requires an active Plate editor context.'
            );
          }
          const listProperties =
            getCompiledPlateModel(owner).byName[PLUGINS.list]?.schema
              .properties;

          return decodeListMarkdown(
            context,
            listProperties
              ? {
                  checked: listProperties.checked?.id,
                  listId: listProperties.listId?.id,
                  listStart: listProperties.listStart?.id,
                  listType: listProperties.listType?.id,
                }
              : undefined
          );
        },
      },
    }),
  ],
  rules: {
    merge: {
      removeEmpty: ({ node }) => (isListItem(node) ? false : undefined),
    },
  },
})
  .extend({
    on: {
      commit({ commit, editor }) {
        applyListCommit(editor, commit);
      },
    },
    read: ({ editor: readEditor, state, store }) => ({
      /**
       * Resolves the visual marker for a list item with deterministic precedence:
       * explicit `element.listStyle` -> `element.listLevels[depth]` (`style` and
       * expanded `label`) -> plugin `defaultLevelStyles` cycle for `(listType, depth)`.
       */
      marker: (at: NodeTarget<Element>): ListMarker | undefined => {
        const entry = state.nodes.get(at, { match: ElementApi.isElement });

        if (!entry) return undefined;

        return readListMarker(
          readEditor,
          state,
          entry[0],
          entry[1],
          store.get().defaultLevelStyles
        );
      },
      /**
       * Number shown for a numbered list item: its `listRestart`, or its count in
       * its list at its level, opened at its `listStart`, its level's `listLevels`
       * start, or 1. A shallower item of the list restarts deeper levels unless the
       * level's `restartAfter` says otherwise. Resolves `at` in this editor's root;
       * a known path skips node lookup. Returns `undefined` when `at` is not a
       * numbered list item there.
       */
      ordinal: (at: NodeTarget<Element>) => {
        const entry = state.nodes.get(at, { match: ElementApi.isElement });

        if (!entry) return undefined;

        return readListOrdinal(readEditor, state, entry[0], entry[1]);
      },
      isActive: ({
        style,
        type,
      }: {
        style?: ListStyle;
        type: ListType;
      }): boolean => {
        const selection = state.selection();

        if (!selection) return false;
        const scheme = store.get().defaultLevelStyles;

        return state.nodes.some({
          match: (node) => {
            if (!ElementApi.isElement(node)) return false;

            return (
              node.listType === type &&
              (style === undefined ||
                resolveElementListStyle(node, scheme) === style)
            );
          },
        });
      },
    }),
  })
  .extend(({ plugin }) => ({
    override: {
      [PLUGINS.indent]: Object.freeze({
        targetPlugins: plugin.targetPlugins,
      }),
    },
  }))
  .extend({
    // Each handler reads the editor the key reached: this plugin's own editor
    // misses the caret of the view that took the key.
    shortcuts: {
      tab: {
        handler: ({ editor: viewEditor }) => handleListTab(viewEditor),
        keys: 'tab',
        // After the table's cell navigation, and before generic indent.
        priority: 5,
      },
      toggleTask: {
        handler: ({ editor: viewEditor }) => handleTaskModEnter(viewEditor),
        keys: 'mod+enter',
        // Above exit-break shortcuts (priority 0) so Mod+Enter toggles tasks
        // instead of inserting a paragraph break.
        priority: 5,
      },
      untab: {
        handler: ({ editor: viewEditor }) => handleListUntab(viewEditor),
        keys: 'shift+tab',
        // After the table's cell navigation, and before generic indent and
        // the blockquote lift, which would strip a root item's depth.
        priority: 5,
      },
    },
    update: ({ editor, plugin, store, tx }) => {
      const match = () => getInjectMatch(editor, plugin);
      const scheme = () => store.get().defaultLevelStyles;
      const insertList = (
        { type }: { type: ListType },
        options: BlockInsertOptions
      ) => {
        const element = tx.schema.create(
          editor.plugin(BaseParagraphPlugin).schema.type,
          {
            indent: 1,
            listType: type,
            ...(type === 'task' ? { checked: false } : {}),
          }
        );

        if (!tx.blocks.insert(element, options)) return false;

        const entry = tx.nodes.get(element, { match: ElementApi.isElement });

        if (entry) {
          joinInsertedListItem(tx, entry, getHeadingType(editor), scheme());
        }

        return true;
      };
      const applyListInsertion = (
        mode: 'insert' | 'upsert',
        input: { type: ListType },
        options: BlockInsertOptions | BlockUpsertOptions = {}
      ) =>
        applyBlockInsertion({
          editor,
          insert: (insertOptions) => insertList(input, insertOptions),
          matches: (block) => block.listType === input.type,
          mode,
          options,
          tx,
        });

      return {
        clear: txLocate(
          locateAt(0),
          (options?: { at?: Location | NodeSelection }) =>
            applyListClear(editor, tx, match(), options)
        ),
        continue: txLocate(
          locateAt(0),
          (options?: { at?: Location | NodeSelection }) =>
            applyListContinue(editor, tx, options)
        ),
        insert: txLocate(
          locateAt(1, 'at', 'after', 'before'),
          (input: { type: ListType }, options: BlockInsertOptions = {}) =>
            applyListInsertion('insert', input, options)
        ),
        restart: txLocate(
          locateAt(0),
          (options?: { at?: Location | NodeSelection; start?: number }) =>
            applyListRestart(editor, tx, options)
        ),
        set: txLocate(locateAt(0), (options: ListSetOptions) =>
          applyListSet(editor, tx, match(), options, scheme())
        ),
        toggle: txLocate(locateAt(0), (options: ListToggleOptions) =>
          applyListToggle(editor, tx, match(), options, scheme())
        ),
        upsert: txLocate(
          locateAt(1, 'after', 'before'),
          (input: { type: ListType }, options: BlockUpsertOptions = {}) =>
            applyListInsertion('upsert', input, options)
        ),
      };
    },
    readMiddleware: ({ around }) => [
      around(editorReads.slice.landing, ({ input, next, state }) => {
        const editor = getPlateStateViewEditor(state);

        return editor
          ? landListPaste(state, input, next(), {
              headingType: getHeadingType(editor),
              paragraphType: editor.plugin(BaseParagraphPlugin).schema.type,
              scheme: getEditorListScheme(editor),
            })
          : next();
      }),
      around(editorReads.transfer.adopt, ({ input, next, state }) => {
        const editor = getPlateStateViewEditor(state);

        return editor
          ? adoptListBlocks(state, input, next(), {
              headingType: getHeadingType(editor),
              scheme: getEditorListScheme(editor),
            })
          : next();
      }),
      around(editorReads.transfer.source, ({ next, state }) => {
        const selection = next();
        const entries = selection.paths.flatMap((path) => {
          const entry = state.nodes.get(path, { match: ElementApi.isElement });

          return entry ? [entry] : [];
        });

        return entries.some(([node]) => isListItem(node))
          ? SelectionApi.nodes(
              getListFamilies(state, entries).flatMap((family) =>
                family.map(({ path }) => path)
              ) as [Path, ...Path[]],
              { mode: 'block' }
            )
          : selection;
      }),
      around(editorReads.transfer.landing, ({ input, next, state }) => {
        const { edge, payload, target: landingTarget } = input;

        if (payload.kind !== 'nodes') return next();

        const [first] = payload.nodes;

        if (!first || !ElementApi.isElement(first) || !isListItem(first)) {
          return next();
        }

        const parent = landingTarget[1].slice(0, -1);
        const siblings = state.nodes.children(parent);
        const indent = listItemDepth(first);
        const moving = new Set<Descendant>(payload.nodes);
        let index =
          (landingTarget[1].at(-1) as number) + (edge === 'after' ? 1 : 0);
        let last = -1;

        while (index < siblings.length) {
          if (moving.has(siblings[index])) {
            index += 1;
            continue;
          }
          const end = deeperRunEnd(siblings, indent, index);

          if (end < 0) break;
          last = end;
          index = last + 1;
        }
        while (last >= 0 && moving.has(siblings[last])) last -= 1;

        const key = last >= 0 && state.key([...parent, last]);

        return key ? { edge: 'after' as const, key } : next();
      }),
    ],
    commands: ({ around }) => [
      around(editorCommands.delete, ({ input, next, state }) =>
        handleListDeleteBackward(
          getActiveCommandEditor() as unknown as Editor,
          {
            direction: input.direction,
            next,
            state,
          }
        )
      ),
      around(editorCommands.insertBreak, ({ next, state }) =>
        handleListInsertBreak(getActiveCommandEditor() as unknown as Editor, {
          next,
          state,
        })
      ),
    ],
  })
  .extend({
    corrections: [
      {
        event: 'properties',
        correct({ entry: [node, path], tx }) {
          if (!ElementApi.isElement(node)) return;

          if (node.listType !== 'task' && Object.hasOwn(node, 'checked')) {
            tx.nodes.unset('checked', { at: path });
          }
          if (
            Object.hasOwn(node, 'listStyle') &&
            (node.listType === undefined ||
              (node.listType === 'task' &&
                node.listStyle !== 'no-strikethrough'))
          ) {
            tx.nodes.unset('listStyle', { at: path });
          }
          if (
            (node.listType === undefined || node.listType === 'task') &&
            Object.hasOwn(node, 'listLevels')
          ) {
            tx.nodes.unset('listLevels', { at: path });
          }
        },
      },
    ],
  });

for (const stage of getPluginDescriptorMetadata(BaseListPlugin).stages) {
  markStaticPluginStage(stage);
}

/** Plugin definition type for `BaseListPlugin`. */
export type ListDefinition = DefinitionOf<typeof BaseListPlugin>;

const { BulletedListRules, OrderedListRules, TaskListRules } =
  createListRules(BaseListPlugin);

/** Markdown input rules for bulleted lists. */
export { BulletedListRules };
/** Markdown input rules for ordered lists. */
export { OrderedListRules };
/** Markdown input rules for task lists. */
export { TaskListRules };

/** Element carrying the Indent and List schema capabilities. */
export type ListElement = ElementWith<
  typeof BaseIndentPlugin | typeof BaseListPlugin,
  'indent' | 'listType'
>;
