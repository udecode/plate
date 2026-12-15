import {
  type Descendant,
  definePlugin,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
} from '../../core';
import { sanitizeInterchangeUrl } from '../../interchange';

function collectLeafPathsInRange(
  children: readonly Descendant[],
  startPath: Path,
  endPath: Path
): Path[] {
  const out: Path[] = [];
  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const p = [...prefix, i];
      if (isTextNode(node)) {
        if (pathCompare(p, startPath) >= 0 && pathCompare(p, endPath) <= 0) {
          out.push(p);
        }
      } else if (isElementNode(node)) {
        walk(node.children, p);
      }
    }
  };
  walk(children, []);
  return out;
}

function toggleMarkAt(ed: Editor, mark: string): void {
  const sel = ed.read.selection();
  if (!sel || sel.kind !== 'text') return;
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
  const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
  const leafPaths = collectLeafPathsInRange(
    ed.read.children(sel.root),
    startPath,
    endPath
  );
  if (leafPaths.length === 0) return;
  const firstLeaf = ed.read.node(leafPaths[0], sel.root);
  if (!firstLeaf || !isTextNode(firstLeaf)) return;
  const active = Boolean(firstLeaf[mark]);
  ed.tx((tx) => {
    for (const lp of leafPaths) {
      tx.setLeafMarks(lp, { [mark]: active ? undefined : true }, sel.root);
    }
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
        const clamped = Math.min(
          6,
          Math.max(1, Math.floor(Number(level) || 1))
        );
        ed.tx((tx) => {
          tx.setNodeProps(path, { level: clamped, type: 'heading' });
        });
      },
    };
  },
  dom: {
    element: (el) => {
      if (/^h[1-6]$/.test(el.type)) {
        return { tag: el.type };
      }
      const rawLevel = Number(el.level);
      const level = Number.isFinite(rawLevel)
        ? Math.min(6, Math.max(1, Math.floor(rawLevel)))
        : 1;
      return { tag: `h${level}` };
    },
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
      ...(typeof el.lang === 'string'
        ? { attrs: { 'data-lang': el.lang } }
        : {}),
      foreignSurface: 'external-text',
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
        const committed = ed.tx((tx) => {
          tx.setNodeProps(path, { url: safe });
        });
        return committed !== null;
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
