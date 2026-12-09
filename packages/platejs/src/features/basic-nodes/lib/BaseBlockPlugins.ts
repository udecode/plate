import {
  BaseParagraphPlugin,
  defineInputRule,
  definePlugin,
  matchBlockStart,
  type InsertTextInputRuleReadContext,
  ElementApi,
  NodeApi,
  PathApi,
  PLUGINS,
  type Location,
  type NodeSelection,
  type Path,
  type StructuralRuleContext,
  TextApi,
  txLocate,
  locateAt,
} from '../../../core';
import {
  hasLandedAfterVoidBlock,
  insertVoidBlockAndLandCaret,
} from '../../../internal/plugin/blockInsertion';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from '../../../internal/plugin/markdownParagraph';
import type {
  BlockInsertOptions,
  BlockUpsertOptions,
} from '../../../lib/editor/pluginRuntimeTypes';
import { SPACE_TRIGGERS } from '../../../lib/plugins/input-rules/inputRules.internal';
import { resolveInputRuleEditor } from '../../../lib/plugins/input-rules/inputRuleVeto.internal';

/** Markdown thematic-break marker recognized by {@link HorizontalRuleRules.markdown}. */
export type HorizontalRuleMarkdownVariant = '-' | '_' | '*';

const thematicBreakDashRe = /^(--|—)$/;
const DEFAULT_HORIZONTAL_RULE_VARIANTS: readonly HorizontalRuleMarkdownVariant[] =
  ['-', '_', '*'];

export const BlockquoteRules = {
  markdown: ({
    enabled,
    marker = '>',
    priority,
  }: {
    enabled?: (context: InsertTextInputRuleReadContext) => boolean;
    marker?: string;
    priority?: number;
  } = {}) =>
    defineInputRule({
      target: 'insertText',
      trigger: SPACE_TRIGGERS,
      priority,
      enabled,
      resolve: (context) => {
        const match = matchBlockStart(context, { match: marker });
        const blockEntry = context.getBlockEntry();

        return match && blockEntry
          ? { ...match, blockPath: blockEntry[1] }
          : undefined;
      },
      apply: ({ decline, editor, tx }, match) => {
        const block = tx.nodes.get(match.blockPath);
        const { type } = editor.plugin(BaseBlockquotePlugin).schema;

        if (!block || !ElementApi.isElement(block[0])) return decline();

        tx.text.delete({ at: match.range });
        if (!tx.nodes.wrap({ children: [], type }, { at: match.blockPath })) {
          return decline();
        }
        return undefined;
      },
    }),
};

export const HorizontalRuleRules = {
  markdown: ({
    enabled,
    priority,
    variants = DEFAULT_HORIZONTAL_RULE_VARIANTS,
  }: {
    enabled?: (context: InsertTextInputRuleReadContext) => boolean;
    priority?: number;
    variants?: readonly HorizontalRuleMarkdownVariant[];
  } = {}) => {
    const hasDash = variants.includes('-');
    const hasUnderscore = variants.includes('_');
    const hasStar = variants.includes('*');
    const triggers: string[] = [
      ...(hasDash ? ['-'] : []),
      ...(hasUnderscore || hasStar ? SPACE_TRIGGERS : []),
    ];

    return defineInputRule({
      target: 'insertText',
      trigger: triggers,
      enabled,
      priority,
      resolve: (context) => {
        if (triggers.length === 0) return undefined;

        const block = context.getBlockEntry();

        if (
          !block ||
          !block[0].children.every((child) => TextApi.isText(child)) ||
          NodeApi.string(block[0]) !== context.getBlockStartText()
        ) {
          return undefined;
        }

        const match =
          context.text === '-'
            ? hasDash
              ? matchBlockStart(context, { match: thematicBreakDashRe })
              : undefined
            : SPACE_TRIGGERS.some((trigger) => trigger === context.text)
              ? (hasUnderscore && matchBlockStart(context, { match: '___' })) ||
                (hasStar && matchBlockStart(context, { match: '***' })) ||
                undefined
              : undefined;

        return match ? { ...match, path: block[1] } : undefined;
      },
      apply: ({ decline, editor, tx }, match) => {
        tx.text.delete({ at: match.range });

        const inserted = tx.blocks.insert(
          tx.schema.create(editor.plugin(BaseHorizontalRulePlugin).schema.type),
          {
            after: match.path,
            replaceEmpty: true,
            select: true,
          }
        );

        if (!inserted) {
          return decline();
        }

        tx.break.insert();

        return hasLandedAfterVoidBlock(
          tx,
          match.path,
          resolveInputRuleEditor(editor)
        )
          ? undefined
          : decline();
      },
    });
  },
};

/** Enables support for block quotes, useful for quotations and passages. */
export const BaseBlockquotePlugin = definePlugin(PLUGINS.blockquote, {
  schema: ({ plugins }) => ({
    element: {
      content: plugins.blockContent({
        default: BaseParagraphPlugin,
        min: 1,
      }),
    },
  }),
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ decodeBlocks, node }) => ({
          children: decodeBlocks(node.children),
          type,
        }),
        encode: ({ encodeBlocks }) => ({
          children: encodeBlocks(),
          kind: 'blockquote',
        }),
        node: 'blockquote',
      },
      plainText: {
        encode: ({ children }) =>
          children
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n'),
      },
      html: {
        decode: () => ({}),
        encode: ({ content }) => ({ children: content, tag: 'blockquote' }),
        match: [{ tag: 'blockquote' }],
      },

      markdown: {
        node: 'blockquote',
        decode: ({ decode, marks, registry, isBlock, isInline, node }) => ({
          children: groupMarkdownInlineRuns(
            node.children.length === 0 ? [] : decode(node.children, marks),
            {
              defaultEmpty: true,
              isBlock: (child) => !isInline(child) && isBlock(child),
              paragraphType: getMarkdownParagraphType(registry),
            }
          ),
          type,
        }),
        encode: ({ encodeFlow, isBlock, isInline, node, registry }) => ({
          children: encodeFlow(
            groupMarkdownInlineRuns(node.children, {
              defaultEmpty: true,
              isBlock: (child) => !isInline(child) && isBlock(child),
              paragraphType: getMarkdownParagraphType(registry),
            })
          ),
          type: 'blockquote',
        }),
      },
    }),
  component: 'blockquote',
  rules: {
    break: {
      empty: (context) =>
        isLiftableBlockquoteChild(context) ? 'lift' : undefined,
    },
    delete: {
      start: (context) => {
        if (!isLiftableBlockquoteChild(context)) return undefined;

        const { node, path, state } = context;

        if (!state.selection() || !state.nodes.isEmpty(node)) {
          return 'lift';
        }

        return PathApi.hasPrevious(path) ? undefined : 'lift';
      },
    },
  },
  shortcuts: {
    untab: { keys: 'shift+tab', priority: -10 },
  },
  update: ({ plugin, tx, schema: { type } }) => ({
    wrap: txLocate(
      locateAt(0),
      ({ at }: { at?: Location | NodeSelection } = {}) => {
        const runs: Array<[Path, ...Path[]]> = [];
        const blocks = [...tx.nodes.blocks({ at })].toSorted((a, b) =>
          PathApi.compare(a[1], b[1])
        );

        for (const [node, path] of blocks) {
          if (
            node.type === type ||
            tx.nodes.above({ at: path, type: plugin })
          ) {
            continue;
          }

          const run = runs.at(-1);
          const last = run?.at(-1);

          if (run && last && PathApi.equals(PathApi.next(last), path)) {
            run.push(path);
          } else {
            runs.push([path]);
          }
        }

        if (runs.length === 0) return false;

        const canWrapAll = runs.every((run) =>
          run.every((path) =>
            tx.schema.canWrap({ children: [], type }, { at: path })
          )
        );

        if (!canWrapAll) return false;

        let changed = false;

        for (const run of runs.toReversed()) {
          if (
            tx.nodes.wrap(
              { children: [], type },
              run.length === 1
                ? { at: run[0] }
                : {
                    at: PathApi.parent(run[0]),
                    match: (_node, path) =>
                      run.some((member) => PathApi.equals(member, path)),
                  }
            )
          ) {
            changed = true;
          }
        }

        return changed;
      }
    ),
    toggle: () => tx.blocks.toggle({ type }, { wrap: true }),
    untab: () => {
      const blocks = [...tx.nodes.blocks({ mode: 'lowest' })]
        .filter(([node, path]) => {
          if (
            node.indent ||
            node.listType ||
            tx.schema.getElementBehavior(node)?.ownsExit
          ) {
            return false;
          }

          const parent = tx.nodes.parent(path);

          return (
            !!parent &&
            ElementApi.isElement(parent[0]) &&
            parent[0].type === type
          );
        })
        .toSorted((a, b) => PathApi.compare(b[1], a[1]));

      if (blocks.length === 0) return false;

      let lifted = false;

      for (const [node, path] of blocks) {
        const key = tx.key(node);

        tx.nodes.lift({ at: path });

        const nextEntry = tx.nodes.get(key);

        if (nextEntry && !PathApi.equals(nextEntry[1], path)) {
          lifted = true;
        }
      }

      return lifted;
    },
  }),
});

function isLiftableBlockquoteChild({
  editor,
  node,
  path,
  schema,
  state,
}: StructuralRuleContext) {
  if (
    node.type !== editor.plugin(BaseParagraphPlugin).schema.type ||
    node.listType
  ) {
    return false;
  }

  const parent = state.nodes.parent(path);

  return (
    !!parent &&
    ElementApi.isElement(parent[0]) &&
    parent[0].type === schema.type
  );
}

export const BaseHorizontalRulePlugin = definePlugin(PLUGINS.horizontalRule, {
  schema: {
    element: {
      void: 'block',
    },
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: () => ({ children: [{ text: '' }], type }),
        encode: () => ({ kind: 'horizontalRule' }),
        node: 'horizontalRule',
      },
      plainText: {
        encode: () => '---',
      },
      html: {
        decode: () => ({}),
        encode: () => ({ tag: 'hr' }),
        match: [{ tag: 'hr' }],
      },

      markdown: {
        node: 'thematicBreak',
        decode: () => ({
          children: [{ text: '' }],
          type,
        }),
        encode: () => ({ type: 'thematicBreak' as const }),
      },
    }),
  component: 'hr',
  update: ({ editor, tx, schema: { type } }) => ({
    insert: txLocate(
      locateAt(1, 'at', 'after', 'before'),
      (
        properties: Readonly<Record<string, unknown>> = {},
        options?: BlockInsertOptions
      ) =>
        insertVoidBlockAndLandCaret({
          editor,
          mode: 'insert',
          options,
          properties,
          tx,
          type,
        })
    ),
    upsert: txLocate(
      locateAt(1, 'after', 'before'),
      (
        properties: Readonly<Record<string, unknown>> = {},
        options?: BlockUpsertOptions
      ) =>
        insertVoidBlockAndLandCaret({
          editor,
          mode: 'upsert',
          options,
          properties,
          tx,
          type,
        })
    ),
  }),
});
