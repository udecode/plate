import {
  definePlugin,
  ElementApi,
  PLUGINS,
  TextApi,
  type DefinitionOf,
  type Descendant,
  type Editor,
  type EditorStateView,
  type NodeKey,
} from '../../../core';
import { BaseHeadingPlugin, type HeadingLevel } from '../../basic-nodes';

/** One heading entry in a table of contents. */
export type Heading = {
  key: NodeKey;
  level: HeadingLevel;
  title: string;
};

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
  const heading = editor.plugin(BaseHeadingPlugin);

  if (!heading.installed) return [];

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
}).extend(({ defineFormats, schema: { type } }) => ({
  formats: defineFormats({
    docx: {
      encode: ({ readPlugin }) => {
        const headings = readPlugin().headings();

        if (headings.length === 0) {
          return {
            children: [
              {
                kind: 'text',
                placeholder: 'toc',
                text: 'Create a heading to display the table of contents.',
              },
            ],
            kind: 'paragraph',
          };
        }

        return headings.map((heading) => ({
          children: [
            {
              children: [{ kind: 'text', text: heading.title }],
              kind: 'link',
              url: `#${heading.key}`,
            },
          ],
          indentPx: (heading.level - 1) * 24,
          kind: 'paragraph',
        }));
      },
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
