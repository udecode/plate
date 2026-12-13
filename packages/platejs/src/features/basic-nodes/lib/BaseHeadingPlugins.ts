import {
  type BasePluginDefinitionInput,
  type Descendant,
  type Element,
  ElementApi,
  defineInputRule,
  definePlugin,
  locateAt,
  matchBlockStart,
  type InsertTextInputRuleReadContext,
  property,
  schema,
  SelectionApi,
  TextApi,
  PLUGINS,
  txLocate,
} from '../../../core';
import {
  applyBlockInsertion,
  hasInsertionTarget,
  matchesGeneratedBlockInsertion,
} from '../../../internal/plugin/blockInsertion';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
import type {
  BlockInsertOptions,
  BlockUpsertOptions,
} from '../../../lib/editor/pluginRuntimeTypes';
import { SPACE_TRIGGERS } from '../../../lib/plugins/input-rules/inputRules.internal';

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** Configurable runtime state for {@link BaseHeadingPlugin}. */
export type HeadingPluginState = {
  levels: readonly HeadingLevel[];
};

export type ToggleHeadingOptions = {
  level: HeadingLevel;
};

type HeadingInsertProperties = {
  level: HeadingLevel;
  [key: string]: unknown;
};

const DEFAULT_HEADING_LEVELS: readonly HeadingLevel[] = [1, 2, 3, 4, 5, 6];

const initialState: HeadingPluginState = {
  levels: DEFAULT_HEADING_LEVELS,
};

const isHeadingLevel = (value: unknown): value is HeadingLevel =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 6;

const isAllowedHeadingLevel = (
  levels: readonly HeadingLevel[] | undefined,
  value: unknown
): value is HeadingLevel =>
  isHeadingLevel(value) && (levels ?? DEFAULT_HEADING_LEVELS).includes(value);

const levelProps =
  (level: HeadingLevel, type: string, detailsTitleType: string | undefined) =>
  (node: Readonly<Element>) =>
    node.type === detailsTitleType ? { level } : { level, type };

const rules = {
  break: { splitReset: true },
  delete: { empty: 'reset', start: 'reset' },
  merge: { removeEmpty: true },
} satisfies NonNullable<BasePluginDefinitionInput['rules']>;

const FILL_ELEMENT_ID_RE = /^fill\.\d+$/;
const BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const INTERNAL_BOOKMARK_NAME_RE = /^bookmark_\d+$/i;
const HEADING_ANCHOR_PREFIX = '#heading-';
const REFERENCED_HEADING_IDS = new WeakMap<object, ReadonlySet<string>>();
const isDurableHeadingId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && !FILL_ELEMENT_ID_RE.test(id);
const hasValidBookmarkSlug = (value: unknown): value is string =>
  typeof value === 'string' &&
  BOOKMARK_SLUG_RE.test(value) &&
  !INTERNAL_BOOKMARK_NAME_RE.test(value);

const collectHeadingAnchorTargets = (
  nodes: readonly Descendant[],
  targets: Set<string>
): void => {
  for (const child of nodes) {
    if (!ElementApi.isElement(child)) continue;

    const { url } = child;

    if (typeof url === 'string' && url.startsWith(HEADING_ANCHOR_PREFIX)) {
      const raw = url.slice(HEADING_ANCHOR_PREFIX.length);

      if (raw.length > 0) {
        targets.add(raw);
        try {
          const decoded = decodeURIComponent(raw);

          if (decoded.length > 0) targets.add(decoded);
        } catch {
          // Malformed percent-encoding stays matched only by its raw fragment.
        }
      }
    }
    if (child.children.length > 0) {
      collectHeadingAnchorTargets(child.children, targets);
    }
  }
};

const getReferencedHeadingIds = (
  document: Readonly<{
    children: readonly Descendant[];
    roots?: Readonly<Record<string, readonly Descendant[]>>;
  }>
): ReadonlySet<string> => {
  const cached = REFERENCED_HEADING_IDS.get(document);

  if (cached) return cached;

  const targets = new Set<string>();

  collectHeadingAnchorTargets(document.children, targets);
  if (document.roots) {
    for (const rootNodes of Object.values(document.roots)) {
      collectHeadingAnchorTargets(rootNodes, targets);
    }
  }
  REFERENCED_HEADING_IDS.set(document, targets);

  return targets;
};

const HEADING_DOM_SPECS = Object.freeze({
  1: Object.freeze({ tag: 'h1' }),
  2: Object.freeze({ tag: 'h2' }),
  3: Object.freeze({ tag: 'h3' }),
  4: Object.freeze({ tag: 'h4' }),
  5: Object.freeze({ tag: 'h5' }),
  6: Object.freeze({ tag: 'h6' }),
}) as Readonly<Record<number, Readonly<{ tag: string }>>>;

export const BaseHeadingPlugin = definePlugin(PLUGINS.heading, {
  initialState,
  schema: {
    element: {
      ...schema.element.textBlock(),
      properties: {
        level: property.json({
          required: true,
          validate: isHeadingLevel,
          validationVersion: 1,
        }),
      },
    },
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ decodeInlines, node }) => ({
          children: decodeInlines(node.children),
          level: node.level,
          type,
        }),
        encode: ({ encodeInlines, key, node }) => {
          const bookmark = key();
          const bookmarkAliases = isDurableHeadingId(node.id)
            ? [`heading-${node.id}`]
            : undefined;

          return {
            ...(bookmark === undefined ? {} : { bookmark }),
            ...(bookmarkAliases === undefined ? {} : { bookmarkAliases }),
            children: encodeInlines(),
            kind: 'paragraph',
            style: `Heading${node.level}`,
          };
        },
        node: 'heading',
      },
      html: {
        decode: ({ element, registry }) => {
          if (
            element.parentElement?.tagName === 'SUMMARY' &&
            registry.has(PLUGINS.detailsSummary)
          ) {
            return undefined;
          }

          const level = Number(element.tagName.slice(1));

          return isHeadingLevel(level) ? { level } : undefined;
        },
        encode: ({ content, document, node, preserve }) => {
          preserve('level');

          const htmlId =
            isDurableHeadingId(node.id) &&
            !hasValidBookmarkSlug(node.bookmark) &&
            getReferencedHeadingIds(document).has(node.id)
              ? `heading-${node.id}`
              : undefined;

          return {
            ...(htmlId === undefined ? {} : { attributes: { id: htmlId } }),
            children: content,
            tag: `h${node.level}`,
          };
        },
        match: [{ tag: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] }],
      },

      markdown: {
        node: 'heading',
        decode: ({ decode, marks, node, schema: formatSchema }) => {
          if (!isHeadingLevel(node.depth)) return undefined;

          const children = decode(node.children, marks);
          const isDisallowedBlock = (child: Descendant) =>
            ElementApi.isElement(child) &&
            !formatSchema.getElementBehavior(child)?.inline &&
            !formatSchema.allowsElementType(type, child.type);

          if (!children.some(isDisallowedBlock)) {
            return {
              children,
              level: node.depth,
              type,
            };
          }

          const nodes: Descendant[] = [];
          let run: Descendant[] = [];
          const flush = () => {
            if (
              run.some(
                (child) => !TextApi.isText(child) || child.text.trim() !== ''
              )
            ) {
              nodes.push({
                children: run,
                level: node.depth,
                type,
              });
            }
            run = [];
          };

          for (const child of children) {
            if (isDisallowedBlock(child)) {
              flush();
              nodes.push(child);
            } else {
              run.push(child);
            }
          }
          flush();

          return nodes;
        },
        encode: ({ encodePhrasing, node, preserve }) => {
          preserve('level');

          return {
            children: encodePhrasing(node.children),
            depth: node.level,
            type: 'heading',
          };
        },
      },
    }),
  render: {
    domSpec: ({ element }) =>
      HEADING_DOM_SPECS[element.level ?? 1] ?? {
        tag: `h${element.level ?? 1}`,
      },
  },
  rules,
  read: ({ editor, schema: { type }, state, store }) => {
    const detailsTitleType = () => {
      const summary = getCompiledPlatePlugin(editor, PLUGINS.detailsSummary);
      const summarySchema = summary ? editor.plugin(summary).schema : undefined;

      return summarySchema && 'type' in summarySchema
        ? summarySchema.type
        : undefined;
    };

    return {
      level: (node: Readonly<Element>): HeadingLevel | undefined =>
        (node.type === type || node.type === detailsTitleType()) &&
        isHeadingLevel(node.level)
          ? node.level
          : undefined,
      /**
       * Whether `setLevel(level)` can apply: `level` is enabled and the schema
       * lets every selected block take the level where it sits.
       */
      canSetLevel: (level: HeadingLevel) => {
        if (!isAllowedHeadingLevel(store.get().levels, level)) return false;

        const blocks = state.nodes.blocks();
        const props = levelProps(level, type, detailsTitleType());
        const selection = state.selection();
        const root =
          (selection ? SelectionApi.root(selection) : undefined) ??
          state.view.root();

        return (
          blocks.length > 0 &&
          blocks.every(([node, path]) =>
            state.schema.canPlace([{ ...node, ...props(node) }], {
              at: path,
              replace: true,
              root,
            })
          )
        );
      },
    };
  },
}).extend({
  update: ({ editor, name, read, store, tx, schema: { type } }) => {
    const summary = getCompiledPlatePlugin(editor, PLUGINS.detailsSummary);
    const summarySchema = summary ? editor.plugin(summary).schema : undefined;
    const detailsTitleType =
      summarySchema && 'type' in summarySchema ? summarySchema.type : undefined;
    const insertHeading = (
      mode: 'insert' | 'upsert',
      properties: HeadingInsertProperties,
      options: BlockInsertOptions | BlockUpsertOptions = {}
    ) => {
      if (!isAllowedHeadingLevel(store.get().levels, properties.level)) {
        return false;
      }

      if (!hasInsertionTarget(tx, options)) {
        return false;
      }

      const element = tx.schema.create(type, properties);

      return applyBlockInsertion({
        editor,
        insert: (blockOptions) =>
          tx.blocks.insert(element, blockOptions) !== undefined,
        matches: (source) =>
          matchesGeneratedBlockInsertion({
            editor,
            pluginName: name,
            properties,
            source,
            target: element,
            tx,
          }),
        mode,
        options,
        tx,
      });
    };
    const setLevel = txLocate(false, (level: HeadingLevel) => {
      if (!isAllowedHeadingLevel(store.get().levels, level)) return false;

      const blocks = tx.nodes.blocks();

      if (blocks.length === 0) return false;

      return (
        blocks.every(([node]) => read.level(node) === level) ||
        tx.blocks.set(levelProps(level, type, detailsTitleType))
      );
    });

    return {
      insert: txLocate(
        locateAt(1, 'at', 'after', 'before'),
        (properties: HeadingInsertProperties, options?: BlockInsertOptions) =>
          insertHeading('insert', properties, options)
      ),
      setLevel,
      toggle: txLocate(false, ({ level }: ToggleHeadingOptions) => {
        if (!isAllowedHeadingLevel(store.get().levels, level)) return false;

        const blocks = tx.nodes.blocks();

        if (blocks.length === 0) return false;

        return blocks.every(([node]) => read.level(node) === level)
          ? tx.blocks.reset({ unset: 'level' })
          : setLevel(level);
      }),
      upsert: txLocate(
        locateAt(1, 'after', 'before'),
        (properties: HeadingInsertProperties, options?: BlockUpsertOptions) =>
          insertHeading('upsert', properties, options)
      ),
    };
  },
});

export const HeadingRules = {
  markdown: ({
    enabled,
    priority,
  }: {
    enabled?: (context: InsertTextInputRuleReadContext) => boolean;
    priority?: number;
  } = {}) =>
    defineInputRule(BaseHeadingPlugin, {
      target: 'insertText',
      trigger: SPACE_TRIGGERS,
      enabled,
      priority,
      resolve: (context) => {
        const heading = context.editor.plugin(BaseHeadingPlugin);

        if (!heading.installed) return undefined;

        const allowedLevels = heading.store.get().levels;

        return matchBlockStart(context, {
          match: /^(#{1,6})$/,
          resolveMatch: ({ match }) => {
            const level = (match as RegExpMatchArray)[1].length;

            return isAllowedHeadingLevel(allowedLevels, level)
              ? { level }
              : undefined;
          },
        });
      },
      apply: ({ decline, editor, tx }, match) => {
        const block = tx.nodes.block();
        if (
          !block ||
          editor.plugin(BaseHeadingPlugin).read.level(block[0]) === match.level
        ) {
          return decline();
        }

        tx.text.delete({ at: match.range });
        if (!tx.heading.toggle({ level: match.level })) return decline();
        return undefined;
      },
    }),
};
