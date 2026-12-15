import {
  type Descendant,
  definePlugin,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
} from '../../core';
import { sanitizeInterchangeUrl } from '../../interchange';

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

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

  const cmp = comparePoints(sel.anchor, sel.focus);
  const backward = cmp > 0;
  const start = backward ? sel.focus : sel.anchor;
  const end = backward ? sel.anchor : sel.focus;

  // Collapsed selection: toggle stored marks for upcoming typing.
  if (cmp === 0) {
    const leaf = ed.read.node(start.path, sel.root);
    const curMarks = ed.read.marks();
    const active =
      curMarks !== null && Object.hasOwn(curMarks, mark)
        ? Boolean(curMarks[mark])
        : Boolean(leaf && isTextNode(leaf) && leaf[mark]);
    const nextMarks: Record<string, unknown> = { ...curMarks };
    if (active) delete nextMarks[mark];
    else nextMarks[mark] = true;
    ed.tx((tx) => {
      tx.setStoredMarks(Object.keys(nextMarks).length > 0 ? nextMarks : null);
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

  // Multi-leaf range: split boundary leaves cleanly, toggle marks, and restore valid range selection.
  const leafPaths = collectLeafPathsInRange(
    ed.read.children(sel.root),
    start.path,
    end.path
  );
  if (leafPaths.length === 0) return;
  const firstLeaf = ed.read.node(leafPaths[0], sel.root);
  if (!firstLeaf || !isTextNode(firstLeaf)) return;
  const active = Boolean(firstLeaf[mark]);
  const nextVal = active ? undefined : true;
  const endLeaf = ed.read.node(end.path, sel.root);
  const splitEnd =
    endLeaf &&
    isTextNode(endLeaf) &&
    end.offset > 0 &&
    end.offset < endLeaf.text.length;
  const startLeaf = ed.read.node(start.path, sel.root);
  const splitStart =
    startLeaf &&
    isTextNode(startLeaf) &&
    start.offset > 0 &&
    start.offset < startLeaf.text.length;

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
    const sameParent = pathEquals(
      start.path.slice(0, -1),
      end.path.slice(0, -1)
    );
    const nextEndPath: Path =
      splitStart && sameParent
        ? [...end.path.slice(0, -1), (end.path.at(-1) ?? 0) + 1]
        : end.path;
    const val = tx.getValue();
    const list =
      sel.root === undefined
        ? val.children
        : val.roots && Object.hasOwn(val.roots, sel.root)
          ? val.roots[sel.root]
          : [];
    const updatedLeaves = collectLeafPathsInRange(
      list,
      nextStartPath,
      nextEndPath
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
