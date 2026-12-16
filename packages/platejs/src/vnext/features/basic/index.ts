import {
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  mapPath,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  pluginNodeType,
} from '../../core';
import { sanitizeInterchangeUrl } from '../../interchange';

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

function collectLeafPathsInBlockRange(
  getBlock: (index: number) => Descendant | null,
  startPath: Path,
  endPath: Path,
  excludeStart: boolean,
  excludeEnd: boolean
): Path[] {
  const firstBlock = startPath[0] ?? 0;
  const lastBlock = endPath[0] ?? firstBlock;
  const out: Path[] = [];
  const walk = (node: Descendant, p: Path) => {
    if (isTextNode(node)) {
      const cmpStart = pathCompare(p, startPath);
      const cmpEnd = pathCompare(p, endPath);
      if (cmpStart < 0 || cmpEnd > 0) return;
      if (excludeStart && cmpStart === 0) return;
      if (excludeEnd && cmpEnd === 0) return;
      out.push(p);
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...p, i]);
      }
    }
  };
  for (let bi = firstBlock; bi <= lastBlock; bi += 1) {
    const block = getBlock(bi);
    if (block) walk(block, [bi]);
  }
  return out;
}

function toggleMarkAt(ed: Editor, mark: string): void {
  const sel = ed.read.selection();
  if (!sel || sel.kind !== 'text') return;

  const cmp = comparePoints(sel.anchor, sel.focus);
  const backward = cmp > 0;
  const start = backward ? sel.focus : sel.anchor;
  const end = backward ? sel.anchor : sel.focus;

  // Collapsed selection: toggle stored marks for upcoming typing while preserving sibling marks.
  if (cmp === 0) {
    const leaf = ed.read.node(start.path, sel.root);
    const curMarks = ed.read.marks();
    const leafMarks: Record<string, unknown> = {};
    if (leaf && isTextNode(leaf)) {
      for (const [k, v] of Object.entries(leaf)) {
        if (k !== 'text' && v !== undefined && v !== false) {
          leafMarks[k] = v;
        }
      }
    }
    const baseMarks: Record<string, unknown> =
      curMarks !== null ? { ...curMarks } : { ...leafMarks };
    const active = Object.hasOwn(baseMarks, mark)
      ? Boolean(baseMarks[mark])
      : Boolean(leafMarks[mark]);
    if (active) {
      if (leafMarks[mark]) {
        baseMarks[mark] = false;
      } else {
        delete baseMarks[mark];
      }
    } else {
      baseMarks[mark] = true;
    }
    ed.tx((tx) => {
      tx.setStoredMarks(Object.keys(baseMarks).length > 0 ? baseMarks : null);
    });
    return;
  }

  // Same text leaf partial or full toggle: split leaf only (never block) and keep valid selection.
  if (pathEquals(start.path, end.path)) {
    const leaf = ed.read.node(start.path, sel.root);
    if (!leaf || !isTextNode(leaf)) return;
    const from = Math.max(0, Math.min(start.offset, leaf.text.length));
    const to = Math.max(from, Math.min(end.offset, leaf.text.length));
    const active = Boolean(leaf[mark]);
    const nextVal = active ? undefined : true;
    ed.tx((tx) => {
      const parentPath = start.path.slice(0, -1);
      const leafIdx = start.path.at(-1) ?? 0;
      if (to < leaf.text.length) {
        tx.splitLeaf(start.path, to, sel.root);
      }
      if (from > 0) {
        tx.splitLeaf(start.path, from, sel.root);
      }
      const targetPath: Path = [...parentPath, leafIdx + (from > 0 ? 1 : 0)];
      tx.setLeafMarks(targetPath, { [mark]: nextVal }, sel.root);
      const nextStart: Point = { offset: 0, path: targetPath };
      const nextEnd: Point = { offset: to - from, path: targetPath };
      tx.setSelection({
        anchor: backward ? nextEnd : nextStart,
        focus: backward ? nextStart : nextEnd,
        kind: 'text',
        ...(sel.root !== undefined ? { root: sel.root } : {}),
      });
    });
    return;
  }

  // Multi-leaf range: O(selected blocks) traversal, split partial boundary leaves, exclude zero-length boundary slices.
  const startLeaf = ed.read.node(start.path, sel.root);
  const endLeaf = ed.read.node(end.path, sel.root);
  const excludeStart = Boolean(
    startLeaf && isTextNode(startLeaf) && start.offset >= startLeaf.text.length
  );
  const excludeEnd = end.offset === 0;
  const leafPaths = collectLeafPathsInBlockRange(
    (bi) => ed.read.blockAt(bi, sel.root),
    start.path,
    end.path,
    excludeStart,
    excludeEnd
  );
  if (leafPaths.length === 0) return;
  const firstLeaf = ed.read.node(leafPaths[0], sel.root);
  if (!firstLeaf || !isTextNode(firstLeaf)) return;
  const active = Boolean(firstLeaf[mark]);
  const nextVal = active ? undefined : true;
  const splitEnd = Boolean(
    endLeaf &&
    isTextNode(endLeaf) &&
    end.offset > 0 &&
    end.offset < endLeaf.text.length
  );
  const splitStart = Boolean(
    startLeaf &&
    isTextNode(startLeaf) &&
    start.offset > 0 &&
    start.offset < startLeaf.text.length
  );

  ed.tx((tx) => {
    if (splitEnd) {
      tx.splitLeaf(end.path, end.offset, sel.root);
    }
    if (splitStart) {
      tx.splitLeaf(start.path, start.offset, sel.root);
    }
    const nextStartPath: Path = splitStart
      ? [...start.path.slice(0, -1), (start.path.at(-1) ?? 0) + 1]
      : start.path;
    const nextEndPath: Path = splitStart
      ? (mapPath(
          end.path,
          {
            kind: 'splitNode',
            path: start.path,
            position: start.offset,
            props: {},
            ...(sel.root !== undefined ? { root: sel.root } : {}),
          },
          sel.root
        ) ?? end.path)
      : end.path;
    const val = tx.getValue();
    const updatedLeaves = collectLeafPathsInBlockRange(
      (bi) => getNodeAtDoc(val, [bi], sel.root),
      nextStartPath,
      nextEndPath,
      excludeStart,
      excludeEnd
    );
    for (const lp of updatedLeaves) {
      tx.setLeafMarks(lp, { [mark]: nextVal }, sel.root);
    }
    const nextStartPt: Point = {
      offset: splitStart ? 0 : start.offset,
      path: nextStartPath,
    };
    const nextEndPt: Point = { offset: end.offset, path: nextEndPath };
    tx.setSelection({
      anchor: backward ? nextEndPt : nextStartPt,
      focus: backward ? nextStartPt : nextEndPt,
      kind: 'text',
      ...(sel.root !== undefined ? { root: sel.root } : {}),
    });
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

export interface LinkElement extends ElementNode {
  readonly target?: string;
  readonly type: 'link';
  readonly url: string;
}

export const LinkPlugin = definePlugin({
  __nodeType: pluginNodeType<LinkElement>(),
  api: () => ({
    getAttributes: (link: Readonly<Record<string, unknown>>) => {
      const rawUrl = typeof link.url === 'string' ? link.url : undefined;
      const href = rawUrl
        ? (sanitizeInterchangeUrl(rawUrl) ?? undefined)
        : undefined;
      const target = typeof link.target === 'string' ? link.target : '_blank';
      return {
        ...(href ? { href } : {}),
        rel: 'noopener noreferrer',
        target,
        ...(typeof link.title === 'string' ? { title: link.title } : {}),
      };
    },
  }),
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
