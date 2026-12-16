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
  sanitizeUrl,
} from '../../core';

const comparePoints = (a: Point, b: Point): -1 | 0 | 1 => {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0
    ? cmp
    : a.offset < b.offset
      ? -1
      : a.offset > b.offset
        ? 1
        : 0;
};

const nextSiblingPath = (p: Path, delta = 1): Path => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + delta,
];

const canSplitLeafAt = (leaf: Descendant | null, offset: number): boolean =>
  Boolean(leaf && isTextNode(leaf) && offset > 0 && offset < leaf.text.length);

const safeUrl = (v: unknown): string | null =>
  typeof v === 'string' ? sanitizeUrl(v) : null;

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
      if (
        cmpStart < 0 ||
        cmpEnd > 0 ||
        (excludeStart && cmpStart === 0) ||
        (excludeEnd && cmpEnd === 0)
      ) {
        return;
      }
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
  const rootField = sel.root !== undefined ? { root: sel.root } : {};
  const buildSel = (nextStart: Point, nextEnd: Point) => ({
    anchor: backward ? nextEnd : nextStart,
    focus: backward ? nextStart : nextEnd,
    kind: 'text' as const,
    ...rootField,
  });

  // Collapsed selection: toggle stored marks for upcoming typing while preserving sibling marks.
  if (cmp === 0) {
    const leaf = ed.read.node(start.path, sel.root);
    const curMarks = ed.read.marks();
    const leafMarks: Record<string, unknown> = {};
    if (leaf && isTextNode(leaf)) {
      for (const [k, v] of Object.entries(leaf)) {
        if (k !== 'text' && v !== undefined && v !== false) leafMarks[k] = v;
      }
    }
    const baseMarks: Record<string, unknown> =
      curMarks !== null ? { ...curMarks } : { ...leafMarks };
    const active = Boolean(
      Object.hasOwn(baseMarks, mark) ? baseMarks[mark] : leafMarks[mark]
    );
    if (active) {
      if (leafMarks[mark]) baseMarks[mark] = false;
      else delete baseMarks[mark];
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
    const nextVal = leaf[mark] ? undefined : true;
    ed.tx((tx) => {
      if (to < leaf.text.length) tx.splitLeaf(start.path, to, sel.root);
      if (from > 0) tx.splitLeaf(start.path, from, sel.root);
      const targetPath = nextSiblingPath(start.path, from > 0 ? 1 : 0);
      tx.setLeafMarks(targetPath, { [mark]: nextVal }, sel.root);
      tx.setSelection(
        buildSel(
          { offset: 0, path: targetPath },
          { offset: to - from, path: targetPath }
        )
      );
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
  const nextVal = firstLeaf[mark] ? undefined : true;
  const splitEnd = canSplitLeafAt(endLeaf, end.offset);
  const splitStart = canSplitLeafAt(startLeaf, start.offset);

  ed.tx((tx) => {
    if (splitEnd) tx.splitLeaf(end.path, end.offset, sel.root);
    if (splitStart) tx.splitLeaf(start.path, start.offset, sel.root);
    const nextStartPath = splitStart ? nextSiblingPath(start.path) : start.path;
    const nextEndPath: Path = splitStart
      ? (mapPath(
          end.path,
          {
            kind: 'splitNode',
            path: start.path,
            position: start.offset,
            props: {},
            ...rootField,
          },
          sel.root
        ) ?? end.path)
      : end.path;
    const val = tx.getValue();
    for (const lp of collectLeafPathsInBlockRange(
      (bi) => getNodeAtDoc(val, [bi], sel.root),
      nextStartPath,
      nextEndPath,
      excludeStart,
      excludeEnd
    )) {
      tx.setLeafMarks(lp, { [mark]: nextVal }, sel.root);
    }
    tx.setSelection(
      buildSel(
        { offset: splitStart ? 0 : start.offset, path: nextStartPath },
        { offset: end.offset, path: nextEndPath }
      )
    );
  });
}

const defineSimpleBlockPlugin = <const TKey extends string>(
  key: TKey,
  tag: string,
  isVoid?: boolean
) =>
  definePlugin({
    dom: { element: () => (isVoid ? { tag, void: true } : { tag }) },
    key,
    node: isVoid ? { type: key, void: true } : { type: key },
  });

const defineMarkPlugin = <const TKey extends string>(
  key: TKey,
  shortcut?: string
) =>
  definePlugin({
    commands: ({ editor }) => ({ toggle: () => toggleMarkAt(editor, key) }),
    key,
    ...(shortcut
      ? {
          shortcuts: {
            [shortcut]: ({ editor }: { readonly editor: Editor }) => {
              toggleMarkAt(editor, key);
              return true;
            },
          },
        }
      : {}),
  });

const clampHeadingLevel = (raw: unknown): number => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, Math.floor(n))) : 1;
};

export const ParagraphPlugin = defineSimpleBlockPlugin('paragraph', 'p');

export const HeadingPlugin = definePlugin({
  commands: ({ editor }) => ({
    setHeading: (path: Path, level: 1 | 2 | 3 | 4 | 5 | 6) => {
      editor.tx((tx) => {
        tx.setNodeProps(path, {
          level: clampHeadingLevel(level),
          type: 'heading',
        });
      });
    },
  }),
  dom: {
    element: (el) => ({
      tag: /^h[1-6]$/.test(el.type)
        ? el.type
        : `h${clampHeadingLevel(el.level)}`,
    }),
  },
  key: 'heading',
  node: { type: 'heading' },
});

export const BlockquotePlugin = defineSimpleBlockPlugin(
  'blockquote',
  'blockquote'
);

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
      const href = safeUrl(link.url) ?? undefined;
      return {
        ...(href ? { href } : {}),
        rel: 'noopener noreferrer',
        target: typeof link.target === 'string' ? link.target : '_blank',
        ...(typeof link.title === 'string' ? { title: link.title } : {}),
      };
    },
  }),
  commands: ({ editor }) => ({
    setLinkUrl: (path: Path, url: string) => {
      const safe = sanitizeUrl(url);
      return (
        Boolean(safe) &&
        editor.tx((tx) => {
          tx.setNodeProps(path, { url: safe });
        }) !== null
      );
    },
  }),
  dom: {
    element: (el) => {
      const safe = safeUrl(el.url);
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

export const HorizontalRulePlugin = defineSimpleBlockPlugin('hr', 'hr', true);

export const BoldPlugin = defineMarkPlugin('bold', 'Mod+b');
export const ItalicPlugin = defineMarkPlugin('italic', 'Mod+i');
export const UnderlinePlugin = defineMarkPlugin('underline', 'Mod+u');
export const StrikethroughPlugin = defineMarkPlugin('strikethrough');
export const CodePlugin = defineMarkPlugin('code', 'Mod+e');
export const HighlightPlugin = defineMarkPlugin('highlight');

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
