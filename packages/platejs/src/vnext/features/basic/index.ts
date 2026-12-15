import { definePlugin, type Editor, isTextNode, type Path } from '../../core';
import { sanitizeInterchangeUrl } from '../../interchange';

function toggleMarkAt(ed: Editor, mark: string): void {
  const sel = ed.read.selection();
  if (!sel || sel.kind !== 'text') return;
  const leaf = ed.read.node(sel.anchor.path, sel.root);
  if (!leaf || !isTextNode(leaf)) return;
  const active = Boolean(leaf[mark]);
  ed.tx((tx) => {
    tx.setLeafMarks(
      sel.anchor.path,
      { [mark]: active ? undefined : true },
      sel.root
    );
  });
}

export const ParagraphPlugin = definePlugin({
  dom: { element: () => ({ tag: 'p' }) },
  key: 'paragraph',
  node: { type: 'paragraph' },
});

export const HeadingPlugin = definePlugin({
  commands: ({ editor }) => {
    const ed = editor;
    return {
      setHeading: (path: Path, level: 1 | 2 | 3 | 4 | 5 | 6) => {
        ed.tx((tx) => {
          tx.setNodeProps(path, { type: `h${level}` });
        });
      },
    };
  },
  dom: {
    element: (el) => ({
      tag: /^h[1-6]$/.test(el.type)
        ? el.type
        : `h${Math.min(6, Math.max(1, Number(el.level) || 1))}`,
    }),
  },
  key: 'heading',
  node: { type: 'heading' },
});

export const BlockquotePlugin = definePlugin({
  dom: { element: () => ({ tag: 'blockquote' }) },
  key: 'blockquote',
  node: { type: 'blockquote' },
});

export const CodeBlockPlugin = definePlugin({
  dom: {
    element: (el) => ({
      attrs: {
        'data-foreign-surface': 'external-text',
        ...(typeof el.lang === 'string' ? { 'data-lang': el.lang } : {}),
      },
      tag: 'pre',
    }),
  },
  key: 'code-block',
  node: { type: 'code-block' },
});

export const LinkPlugin = definePlugin({
  commands: ({ editor }) => {
    const ed = editor;
    return {
      setLinkUrl: (path: Path, url: string) => {
        const safe = sanitizeInterchangeUrl(url);
        if (!safe) return false;
        ed.tx((tx) => {
          tx.setNodeProps(path, { url: safe });
        });
        return true;
      },
    };
  },
  dom: {
    element: (el) => {
      const safe =
        typeof el.url === 'string' ? sanitizeInterchangeUrl(el.url) : null;
      return {
        attrs: {
          'data-semantic-link': 'true',
          ...(safe ? { href: safe } : {}),
        },
        tag: 'a',
      };
    },
  },
  key: 'link',
  node: { inline: true, type: 'link' },
});

export const HorizontalRulePlugin = definePlugin({
  dom: { element: () => ({ tag: 'hr', void: true }) },
  key: 'hr',
  node: { type: 'hr', void: true },
});

export const BoldPlugin = definePlugin({
  commands: ({ editor }) => ({
    toggle: () => toggleMarkAt(editor, 'bold'),
  }),
  key: 'bold',
  shortcuts: {
    'Mod+b': ({ editor }) => {
      toggleMarkAt(editor, 'bold');
      return true;
    },
  },
});

export const ItalicPlugin = definePlugin({
  commands: ({ editor }) => ({
    toggle: () => toggleMarkAt(editor, 'italic'),
  }),
  key: 'italic',
  shortcuts: {
    'Mod+i': ({ editor }) => {
      toggleMarkAt(editor, 'italic');
      return true;
    },
  },
});

export const UnderlinePlugin = definePlugin({
  commands: ({ editor }) => ({
    toggle: () => toggleMarkAt(editor, 'underline'),
  }),
  key: 'underline',
  shortcuts: {
    'Mod+u': ({ editor }) => {
      toggleMarkAt(editor, 'underline');
      return true;
    },
  },
});

export const StrikethroughPlugin = definePlugin({
  commands: ({ editor }) => ({
    toggle: () => toggleMarkAt(editor, 'strikethrough'),
  }),
  key: 'strikethrough',
});

export const CodePlugin = definePlugin({
  commands: ({ editor }) => ({
    toggle: () => toggleMarkAt(editor, 'code'),
  }),
  key: 'code',
  shortcuts: {
    'Mod+e': ({ editor }) => {
      toggleMarkAt(editor, 'code');
      return true;
    },
  },
});

export const HighlightPlugin = definePlugin({
  commands: ({ editor }) => ({
    toggle: () => toggleMarkAt(editor, 'highlight'),
  }),
  key: 'highlight',
});

export const BasicRichTextPlugins = [
  ParagraphPlugin,
  HeadingPlugin,
  BlockquotePlugin,
  CodeBlockPlugin,
  LinkPlugin,
  HorizontalRulePlugin,
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  StrikethroughPlugin,
  CodePlugin,
  HighlightPlugin,
] as const;
