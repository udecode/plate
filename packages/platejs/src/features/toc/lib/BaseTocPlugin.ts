import {
  defineIndex,
  definePlugin,
  ElementApi,
  locateAt,
  PLUGINS,
  TextApi,
  txLocate,
  type DefinitionOf,
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  type EditorStateView,
  type NodeKey,
  type PluginFormatRegistry,
  type PluginFormatSchemaView,
} from '../../../core';
import { insertVoidBlockAndLandCaret } from '../../../internal/plugin/blockInsertion';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
import type {
  BlockInsertOptions,
  BlockUpsertOptions,
} from '../../../lib/editor/pluginRuntimeTypes';
import { BaseHeadingPlugin, type HeadingLevel } from '../../basic-nodes';

const isTocHeadingLevel = (value: unknown): value is HeadingLevel =>
  value === 1 ||
  value === 2 ||
  value === 3 ||
  value === 4 ||
  value === 5 ||
  value === 6;

const readDetachedContentText = (
  node: Descendant,
  schema: PluginFormatSchemaView
): string => {
  if (TextApi.isText(node)) return node.text;
  if (schema.getElementBehavior(node)?.void) return '';

  let text = '';

  for (const child of node.children) {
    text += readDetachedContentText(child, schema);
  }

  return text;
};

const readDetachedTocHeadings = ({
  document,
  key,
  registry,
  root,
  schema,
}: Readonly<{
  document: EditorDocumentValue;
  key: (node?: Descendant) => string | undefined;
  registry: PluginFormatRegistry;
  root: string;
  schema: PluginFormatSchemaView;
}>): Heading[] => {
  const headingType = registry.type(BaseHeadingPlugin);

  if (!headingType) return [];
  const summaryType = registry.type(PLUGINS.detailsSummary);
  const headings: Heading[] = [];

  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;
      if (
        (node.type === headingType || node.type === summaryType) &&
        isTocHeadingLevel(node.level)
      ) {
        const title = readDetachedContentText(node, schema).trim();

        if (title) {
          const nodeKey = key(node);

          if (nodeKey) {
            headings.push({
              key: nodeKey as NodeKey,
              level: node.level,
              title,
            });
          }
        }
      }
      if (!schema.getElementBehavior(node)?.void) {
        visit(node.children);
      }
    }
  };

  visit(
    root === 'main'
      ? document.children
      : document.roots && Object.hasOwn(document.roots, root)
        ? document.roots[root]
        : []
  );

  return headings;
};

/** One heading entry in a table of contents. */
export type Heading = {
  key: NodeKey;
  level: HeadingLevel;
  title: string;
};

const sameHeadings = (
  previous: readonly Heading[],
  next: readonly Heading[]
): boolean =>
  previous.length === next.length &&
  previous.every((heading, index) => {
    const nextHeading = next[index];

    return (
      heading.key === nextHeading?.key &&
      heading.level === nextHeading.level &&
      heading.title === nextHeading.title
    );
  });

/**
 * Incremental reactive index of every titled content heading in the active
 * root, in document order. Skips non-content subtrees, void ancestors, inline
 * void text, and whitespace-only titles, and uses early cutoff so paragraph
 * edits and heading edits that leave titles unchanged skip downstream updates.
 */
export const tocHeadingsIndex = defineIndex('toc.headings', {
  compute: (ctx): readonly Heading[] => {
    const headingType = ctx.schema.elementType(BaseHeadingPlugin);

    if (!headingType) return [];
    const summaryType = ctx.schema.elementType(PLUGINS.detailsSummary);
    const types = summaryType ? [headingType, summaryType] : [headingType];
    const headings: Heading[] = [];

    for (const entry of ctx.nodes.byType(types)) {
      if (!isTocHeadingLevel(entry.node.level)) continue;
      if (!ctx.nodes.isContent(entry.node)) continue;

      let hiddenByAncestor = false;

      for (const ancestor of ctx.nodes.ancestors(entry.key)) {
        if (!ctx.nodes.isContent(ancestor) || ctx.schema.isVoid(ancestor)) {
          hiddenByAncestor = true;
          break;
        }
      }
      if (hiddenByAncestor) continue;

      const title = ctx.text.content(entry.node).trim();

      if (title) {
        headings.push({
          key: entry.key,
          level: entry.node.level,
          title,
        });
      }
    }

    return headings;
  },
  equals: sameHeadings,
});

const readContentText = (node: Descendant, state: EditorStateView): string => {
  if (TextApi.isText(node)) {
    return state.nodes.isContent(node) ? node.text : '';
  }

  if (!state.nodes.isContent(node) || state.schema.isVoid(node)) {
    return '';
  }

  let text = '';

  for (const child of node.children) {
    text += readContentText(child, state);
  }

  return text;
};

/**
 * Lists every titled content heading in `state`, in document order, at the
 * level the installed `BaseHeadingPlugin` reads. Skips non-content subtrees,
 * inline void text, and whitespace-only titles. A read override filters this
 * list to change which headings a table of contents shows. `editor`'s heading
 * plugin reads each level, so pass the `editor` and `state` of one read.
 */
export const readTocHeadings = ({
  editor,
  state,
}: Readonly<{ editor: Editor; state: EditorStateView }>): Heading[] => {
  const compiledHeading = getCompiledPlatePlugin(editor, BaseHeadingPlugin);

  if (!compiledHeading) return [];

  if (compiledHeading.read === BaseHeadingPlugin.read) {
    return state.index(tocHeadingsIndex).map((heading) => ({ ...heading }));
  }

  const heading = editor.plugin(BaseHeadingPlugin);
  const headings: Heading[] = [];

  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;
      if (!state.nodes.isContent(node)) continue;

      const level = heading.read.level(node);

      if (level !== undefined) {
        const title = readContentText(node, state).trim();

        if (title) {
          headings.push({ key: state.key(node), level, title });
        }
      }

      if (!state.schema.isVoid(node)) {
        visit(node.children);
      }
    }
  };

  visit(state.children());

  return headings;
};

/** Headless table of contents plugin owning the void `toc` block, `read.headings()`, and HTML, Markdown, and DOCX format mappings. */
export const BaseTocPlugin = definePlugin(PLUGINS.toc, {
  read: ({ editor, state }) => ({
    headings: () => readTocHeadings({ editor, state }),
  }),
  render: { readsDocument: true },
  schema: {
    element: {
      void: 'block',
    },
  },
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
}).extend(({ defineFormats, schema: { type } }) => ({
  formats: defineFormats({
    docx: {
      decode: ({ node }) =>
        node.captionCategory
          ? undefined
          : {
              children: [{ text: '' }],
              type,
            },
      encode: ({ document, key, readPlugin, registry, root, schema }) => {
        const headings =
          readPlugin()?.headings() ??
          readDetachedTocHeadings({ document, key, registry, root, schema });

        return {
          children:
            headings.length === 0
              ? [
                  {
                    children: [
                      {
                        kind: 'text',
                        placeholder: 'toc',
                        text: 'Create a heading to display the table of contents.',
                      },
                    ],
                    kind: 'paragraph',
                  },
                ]
              : headings.map((heading) => ({
                  children: [
                    {
                      children: [{ kind: 'text', text: heading.title }],
                      kind: 'link',
                      url: `#${heading.key}`,
                    },
                  ],
                  indentPx: (heading.level - 1) * 24,
                  kind: 'paragraph',
                })),
          kind: 'toc',
        };
      },
      node: 'toc',
    },
    html: {
      decode: ({ preserve }) => {
        preserve('data-editor-html-toc');

        return { children: [{ text: '' }] };
      },
      encode: ({ content }) => ({
        attributes: { 'data-editor-html-toc': 'true' },
        children: content,
        tag: 'nav',
      }),
      match: [{ attributes: { 'data-editor-html-toc': true }, tag: 'nav' }],
      priority: 10,
    },
    markdown: { tag: type },
  }),
}));

/** Inferred plugin definition type of `BaseTocPlugin`. */
export type TocDefinition = DefinitionOf<typeof BaseTocPlugin>;
