import {
  blockOf,
  chainAt,
  contributionFacet,
  correctionFacet,
  definePlugin,
  type Doc,
  type Editor,
  elementOf,
  type ElementNode,
  findAbove,
  getPluginViewStore,
  hasPlugin,
  htmlRule,
  insertBlocks,
  isElementNode,
  markdownRule,
  type NodeJSON,
  type NodeKey,
  ParagraphPlugin,
  PLUGINS,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  rangeOf,
  type Reader,
  removeNode,
  replace,
  schemaContribution,
  selectionOf,
  setProps,
  sliceOf,
  span,
  type Span,
  stateOf,
  type Step,
  type Transaction,
  type ViewScope,
  widthOf,
} from 'platejs';
import {
  canAddInlineTab,
  INLINE_TAB_GROUP_TYPE,
  INLINE_TAB_ITEM_TYPE,
  INLINE_TABS_MAX_COUNT,
  sanitizeInlineTabTitle,
} from 'platejs/ai';

export {
  INLINE_TAB_GROUP_TYPE,
  INLINE_TAB_ITEM_TYPE,
  INLINE_TABS_MAX_COUNT,
} from 'platejs/ai';

export type InlineTabsViewState = {
  activeTabs: Map<NodeKey, NodeKey>;
};

type TabSeed = Readonly<{
  children?: readonly NodeJSON[];
  iconEmoji?: string;
  title?: string;
}>;

const emptyParagraph = (): ElementNode => ({
  children: [{ text: '' }],
  type: PLUGINS.paragraph,
});

const createTab = (seed: TabSeed, index: number): ElementNode => ({
  children:
    seed.children && seed.children.length > 0
      ? [...seed.children]
      : [emptyParagraph()],
  ...(seed.iconEmoji ? { iconEmoji: seed.iconEmoji.slice(0, 16) } : {}),
  title: sanitizeInlineTabTitle(seed.title ?? '', index + 1),
  type: INLINE_TAB_ITEM_TYPE,
});

const isGroup = (node: unknown): node is ElementNode =>
  isElementNode(node) && node.type === INLINE_TAB_GROUP_TYPE;

const isItem = (node: unknown): node is ElementNode =>
  isElementNode(node) && node.type === INLINE_TAB_ITEM_TYPE;

/**
 * Replaces every tab group found inside `nodes` (at any depth) with the
 * content of its tabs, so a tab group never ends up inside another tab group
 * through a details, blockquote or callout.
 */
export const flattenNestedInlineTabs = (
  nodes: readonly NodeJSON[]
): NodeJSON[] =>
  nodes.flatMap((node): NodeJSON[] => {
    if (!isElementNode(node)) return [node];
    if (node.type === INLINE_TAB_GROUP_TYPE) {
      return flattenNestedInlineTabs(
        node.children.flatMap((tab) =>
          isElementNode(tab) ? (tab.children as NodeJSON[]) : []
        )
      );
    }

    return [
      {
        ...node,
        children: flattenNestedInlineTabs(node.children),
      },
    ];
  });

const tabContentOf = (group: ElementNode): NodeJSON[] =>
  group.children.flatMap((tab) =>
    isElementNode(tab) ? (tab.children as NodeJSON[]) : []
  );

/** One tab of an inline tab group. Holds blocks, never another tab group. */
export const BaseInlineTabItemPlugin = definePlugin({
  key: 'inlineTabItem',
  requires: [ParagraphPlugin],
  build() {
    return [
      schemaContribution(
        {
          element: {
            content: 'block+',
            group: '',
            properties: {
              iconEmoji: { kind: 'string' },
              title: { kind: 'string' },
            },
            type: INLINE_TAB_ITEM_TYPE,
          },
        },
        'inlineTabItem'
      ),
      htmlRule(INLINE_TAB_ITEM_TYPE, {
        decode: ({
          element,
          preserve,
        }: {
          element: { getAttribute: (name: string) => string | null };
          preserve: (...attrs: string[]) => void;
        }) => {
          preserve('data-inline-tab-title', 'data-inline-tab-icon');
          const icon = element.getAttribute('data-inline-tab-icon');

          return {
            ...(icon ? { iconEmoji: icon.slice(0, 16) } : {}),
            title: sanitizeInlineTabTitle(
              element.getAttribute('data-inline-tab-title') ?? ''
            ),
          };
        },
        encode: ({
          content,
          node,
          preserve,
        }: {
          content: unknown;
          node: Readonly<{ iconEmoji?: string; title?: string }>;
          preserve: (...keys: string[]) => void;
        }) => {
          preserve('iconEmoji', 'title');

          return {
            attributes: {
              'data-inline-tab-icon': node.iconEmoji,
              'data-inline-tab-title': node.title ?? '',
            },
            children: content,
            tag: 'section',
          };
        },
        match: [
          { attributes: { 'data-inline-tab-title': true }, tag: 'section' },
        ],
        priority: 25,
      }),
      markdownRule(INLINE_TAB_ITEM_TYPE, {
        decode: ({
          decode,
          marks,
          node,
          readTagAttributes,
        }: {
          decode: (children: unknown, marks: unknown) => readonly NodeJSON[];
          marks: unknown;
          node: Readonly<{ children?: unknown }>;
          readTagAttributes: () => { properties: Record<string, unknown> };
        }) => {
          const { properties } = readTagAttributes();
          const title =
            typeof properties.title === 'string' ? properties.title : '';
          const children = flattenNestedInlineTabs(
            decode(node.children, marks)
          );

          return {
            ...(typeof properties.iconEmoji === 'string'
              ? { iconEmoji: properties.iconEmoji }
              : {}),
            children: children.length > 0 ? children : [emptyParagraph()],
            title: sanitizeInlineTabTitle(title),
            type: INLINE_TAB_ITEM_TYPE,
          };
        },
        encode: ({
          encodeFlow,
          encodeNodeAttributes,
          node,
        }: {
          encodeFlow: (children: readonly NodeJSON[]) => unknown;
          encodeNodeAttributes: () => unknown;
          node: ElementNode;
        }) => ({
          attributes: encodeNodeAttributes(),
          children: encodeFlow(node.children),
          name: INLINE_TAB_ITEM_TYPE,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: INLINE_TAB_ITEM_TYPE,
      }),
    ];
  },
});

/**
 * Inline tab group: in-page tabs whose shown tab lives in each view's store,
 * never in the document, so two readers can look at different tabs.
 */
const RawInlineTabGroupPlugin = definePlugin({
  key: 'inlineTabGroup',
  requires: [BaseInlineTabItemPlugin],
  build() {
    return [
      schemaContribution(
        {
          element: {
            content: `${INLINE_TAB_ITEM_TYPE}+`,
            group: 'block',
            type: INLINE_TAB_GROUP_TYPE,
          },
        },
        'inlineTabGroup'
      ),
      provide(pluginStoreFacet, {
        key: 'inlineTabGroup',
        initialViewState: (): InlineTabsViewState => ({
          activeTabs: new Map<NodeKey, NodeKey>(),
        }),
      }),
      provide(correctionFacet, {
        check: (
          _prev: Doc,
          doc: Doc,
          dirty: readonly NodeKey[]
        ): readonly Step[] => {
          if (dirty.length === 0) return [];
          const calcWidth = (n: NodeJSON): number =>
            isElementNode(n)
              ? n.children.reduce((acc, c) => acc + calcWidth(c), 2)
              : n.text.length;
          const isInsideTabs = (at: Point, selfKey?: NodeKey) =>
            doc.resolve(at).some((anc) => {
              if (anc.key === selfKey) return false;
              const ancNode = doc.node(anc.key)?.value;
              return isGroup(ancNode) || isItem(ancNode);
            });
          const nestedSpans: Array<{
            readonly children: NodeJSON[];
            readonly from: number;
            readonly root: string | undefined;
            readonly to: number;
          }> = [];
          const seenKeys = new Set<string>();
          const recordIfNested = (
            key: NodeKey,
            at: Point,
            node: ElementNode
          ) => {
            if (seenKeys.has(key) || !isInsideTabs(at, key)) return;
            seenKeys.add(key);
            const flattened = flattenNestedInlineTabs(tabContentOf(node));
            nestedSpans.push({
              children: flattened.length > 0 ? flattened : [emptyParagraph()],
              from: at.pos,
              root: at.root,
              to: at.pos + calcWidth(node),
            });
          };
          const scanSubtree = (
            at: Point,
            node: ElementNode,
            includeSelf: boolean
          ) => {
            const start = includeSelf ? at.pos : at.pos + 1;
            const end = at.pos + calcWidth(node) - (includeSelf ? 0 : 1);
            if (start >= end) return;
            for (const [k, pos, n] of doc.nodes(span(start, end, at.root))) {
              if (isGroup(n)) recordIfNested(k, pos, n);
            }
          };
          for (const key of dirty) {
            const hit = doc.node(key);
            if (!hit || !isElementNode(hit.value)) continue;
            const { at, value } = hit;
            if (isGroup(value)) {
              recordIfNested(key, at, value);
              scanSubtree(at, value, false);
            } else if (isItem(value)) {
              scanSubtree(at, value, false);
            } else if (isInsideTabs(at, key)) {
              scanSubtree(at, value, true);
            }
          }
          if (nestedSpans.length === 0) return [];
          nestedSpans.sort((a, b) => a.from - b.from);
          const last = nestedSpans.at(-1);
          if (!last) return [];
          return [
            {
              fit: 'fit',
              insert: sliceOf(last.children),
              kind: 'replace',
              range: span(last.from, last.to, last.root),
            },
          ];
        },
        id: 'inline-tab-group-no-nesting',
        type: INLINE_TAB_GROUP_TYPE,
      }),
      provide(contributionFacet, {
        id: 'dom.revealTarget',
        pluginKey: 'inlineTabGroup',
        value: (
          viewEditor: Editor,
          target: NodeKey | Point | Span,
          view?: ViewScope
        ) => inlineTabGroupReveal(view ?? viewEditor, target),
      }),
      htmlRule(INLINE_TAB_GROUP_TYPE, {
        decode: ({ preserve }: { preserve: (...attrs: string[]) => void }) => {
          preserve('data-inline-tabs');

          return {};
        },
        encode: ({ content }: { content: unknown }) => ({
          attributes: { 'data-inline-tabs': 'true' },
          children: content,
          tag: 'div',
        }),
        match: [{ attributes: { 'data-inline-tabs': true }, tag: 'div' }],
        prepareDocument: ({ document }: { document: Document }) => {
          const nested = Array.from(
            document.querySelectorAll(
              '[data-inline-tab-title] [data-inline-tabs]'
            )
          ).reverse();

          for (const group of nested) {
            for (const tab of Array.from(group.children)) {
              if (tab.hasAttribute('data-inline-tab-title')) {
                while (tab.firstChild) group.before(tab.firstChild);
              } else {
                group.before(tab);
              }
            }
            group.remove();
          }
        },
        priority: 26,
      }),
      markdownRule(INLINE_TAB_GROUP_TYPE, {
        decode: ({
          decode,
          marks,
          node,
        }: {
          decode: (children: unknown, marks: unknown) => readonly NodeJSON[];
          marks: unknown;
          node: Readonly<{ children?: unknown }>;
        }) => {
          const tabs = decode(node.children, marks).filter(isItem);

          return {
            children: tabs.length > 0 ? tabs : [createTab({}, 0)],
            type: INLINE_TAB_GROUP_TYPE,
          };
        },
        encode: ({
          encodeFlow,
          node,
        }: {
          encodeFlow: (children: readonly NodeJSON[]) => unknown;
          node: ElementNode;
        }) => ({
          attributes: [],
          children: encodeFlow(node.children),
          name: INLINE_TAB_GROUP_TYPE,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: INLINE_TAB_GROUP_TYPE,
      }),
    ];
  },
});

export const BaseInlineTabGroupPlugin =
  RawInlineTabGroupPlugin as typeof RawInlineTabGroupPlugin & {
    readonly __viewStore?: InlineTabsViewState;
  };

const tabBlocksOf = (reader: Reader, groupKey: NodeKey) => {
  const group = elementOf(reader, groupKey);
  if (!group || !isGroup(group.node)) return [];

  const { doc } = stateOf(reader);
  const out: Array<NonNullable<ReturnType<typeof elementOf>>> = [];
  for (const [key, pos, node] of doc.nodes(
    span(group.at + 1, group.end, group.root)
  )) {
    if (!isItem(node)) continue;
    const chain = chainAt(reader, pos);
    const parent = chain.at(-1);
    if (parent?.key === groupKey) {
      const el = elementOf(reader, key);
      if (el) out.push(el);
    }
  }
  return out;
};

const tabKeysOf = (reader: Reader, groupKey: NodeKey): NodeKey[] =>
  tabBlocksOf(reader, groupKey).map((tab) => tab.key);

const editorOfView = (view: Editor | ViewScope): Editor =>
  'editor' in view ? view.editor : view;

export function inlineTabGroupGetActiveTab(
  view: Editor | ViewScope,
  groupKey: NodeKey
): NodeKey | undefined {
  const editor = editorOfView(view);
  const tabKeys = tabKeysOf(editor, groupKey);
  const stored = hasPlugin(editor, BaseInlineTabGroupPlugin)
    ? getPluginViewStore(view, BaseInlineTabGroupPlugin)
        .get('activeTabs')
        .get(groupKey)
    : undefined;

  return stored !== undefined && tabKeys.includes(stored) ? stored : tabKeys[0];
}

export function inlineTabGroupSetActiveTab(
  view: Editor | ViewScope,
  groupKey: NodeKey,
  tabKey: NodeKey
): boolean {
  const editor = editorOfView(view);
  if (!hasPlugin(editor, BaseInlineTabGroupPlugin)) return false;

  const store = getPluginViewStore(view, BaseInlineTabGroupPlugin);
  const current = store.get('activeTabs');

  if (current.get(groupKey) === tabKey) return false;

  const activeTabs = new Map(current);

  activeTabs.set(groupKey, tabKey);
  store.set({ activeTabs });

  return true;
}

/**
 * Shows every inactive tab that holds `target`, so Find and the review bar can
 * scroll to a match inside a hidden tab. Returns whether any tab changed.
 */
export function inlineTabGroupReveal(
  view: Editor | ViewScope,
  target: NodeKey | Point | Span,
  scope?: ViewScope
): boolean {
  const targetView = scope ?? view;
  const editor = editorOfView(targetView);
  if (!hasPlugin(editor, BaseInlineTabGroupPlugin)) return false;

  const points: Point[] = [];
  if (typeof target === 'object' && target !== null && 'anchor' in target) {
    points.push(target.anchor, target.focus);
  } else if (typeof target === 'object' && target !== null && 'pos' in target) {
    points.push(target);
  } else {
    const el = elementOf(editor, target);
    if (el) points.push(point(el.at + 1, el.root));
  }

  const updates = new Map<NodeKey, NodeKey>();

  for (const pt of points) {
    const chain = chainAt(editor, pt);
    for (let i = 0; i < chain.length - 1; i += 1) {
      const parent = chain[i];
      const child = chain[i + 1];
      if (
        isGroup(parent.node) &&
        isItem(child.node) &&
        inlineTabGroupGetActiveTab(targetView, parent.key) !== child.key
      ) {
        updates.set(parent.key, child.key);
      }
    }
  }

  if (updates.size === 0) return false;

  const store = getPluginViewStore(targetView, BaseInlineTabGroupPlugin);
  const activeTabs = new Map(store.get('activeTabs'));

  for (const [groupKey, tabKey] of updates) {
    activeTabs.set(groupKey, tabKey);
  }
  store.set({ activeTabs });

  return true;
}

const findTabGroup = (tx: Transaction, tabKey: NodeKey) => {
  const tab = elementOf(tx, tabKey);
  if (!tab || !isItem(tab.node)) return undefined;
  const group = findAbove(tx, (node) => isGroup(node), point(tab.at, tab.root));
  if (!group) return undefined;
  const tabs = tabBlocksOf(tx, group.key);
  const index = tabs.findIndex((t) => t.key === tabKey);
  if (index === -1) return undefined;
  return { group, index, tab, tabs };
};

/** Adds a tab after the last one, refusing past the 12-tab cap. */
export function inlineTabGroupAddTab(
  tx: Transaction,
  groupKey: NodeKey,
  seed: TabSeed & Readonly<{ index?: number }> = {}
): NodeKey | undefined {
  const group = elementOf(tx, groupKey);
  if (!group || !isGroup(group.node)) return undefined;
  if (!canAddInlineTab(group.node.children.length)) return undefined;

  const tabs = tabBlocksOf(tx, groupKey);
  const count = tabs.length;
  const index = Math.max(0, Math.min(seed.index ?? count, count));
  const insertPos =
    index < tabs.length ? tabs[index].at : Math.max(group.at + 1, group.end);

  replace(tx, insertPos, insertPos, group.root, [createTab(seed, count)]);

  return tabKeysOf(tx, groupKey)[index];
}

/**
 * Inserts a tab group at the selection. Refuses inside another tab,
 * however deep, and caps the tabs at 12.
 */
export function inlineTabGroupInsert(
  tx: Transaction,
  tabs: readonly TabSeed[] = [{ title: 'Tab 1' }, { title: 'Tab 2' }],
  _options: Readonly<{ select?: boolean }> = {}
): boolean {
  const range = rangeOf(selectionOf(tx));
  const block = range ? blockOf(tx, range.anchor) : null;
  if (!block) {
    tx.refuse('inline-tab-no-block');
  }
  if (findAbove(tx, (node) => isItem(node), point(block.at, block.root))) {
    tx.refuse('nested-inline-tab-group');
  }
  if (tabs.length === 0 || tabs.length > INLINE_TABS_MAX_COUNT) {
    tx.refuse('invalid-inline-tab-count');
  }

  insertBlocks(
    tx,
    [
      {
        children: tabs.map((seed, index) => createTab(seed, index)),
        type: INLINE_TAB_GROUP_TYPE,
      },
    ],
    point(block.end, block.root)
  );

  return true;
}

/** Removes a tab. Removing the last tab unwraps the group, keeping its content. */
export function inlineTabGroupRemoveTab(
  tx: Transaction,
  tabKey: NodeKey
): boolean {
  const entry = findTabGroup(tx, tabKey);
  if (!entry) return false;

  if (entry.tabs.length <= 1) {
    replace(
      tx,
      entry.group.at,
      entry.group.at + widthOf(tx.state, entry.group.node),
      entry.group.root,
      tabContentOf(entry.group.node)
    );
    return true;
  }

  removeNode(tx, tabKey);
  return true;
}

export function inlineTabGroupRenameTab(
  tx: Transaction,
  tabKey: NodeKey,
  title: string
): boolean {
  const entry = findTabGroup(tx, tabKey);
  if (!entry) return false;

  const next = sanitizeInlineTabTitle(title, entry.index + 1);
  if (next === entry.tab.node.title) return false;

  setProps(tx, tabKey, { title: next });
  return true;
}

export function inlineTabGroupReorderTab(
  tx: Transaction,
  tabKey: NodeKey,
  toIndex: number
): boolean {
  const entry = findTabGroup(tx, tabKey);
  if (!entry) return false;

  const last = entry.group.node.children.length - 1;
  const target = Math.max(0, Math.min(Math.floor(toIndex), last));
  if (target === entry.index) return false;

  const nextChildren = [...entry.group.node.children];
  const [moved] = nextChildren.splice(entry.index, 1);
  if (!moved) return false;
  nextChildren.splice(target, 0, moved);

  replace(
    tx,
    entry.group.at + 1,
    entry.group.end,
    entry.group.root,
    nextChildren
  );
  return true;
}

/** Replaces the whole group with the content of its tabs, in tab order. */
export function inlineTabGroupUnwrap(
  tx: Transaction,
  groupKey: NodeKey
): boolean {
  const group = elementOf(tx, groupKey);
  if (!group || !isGroup(group.node)) return false;

  replace(
    tx,
    group.at,
    group.at + widthOf(tx.state, group.node),
    group.root,
    tabContentOf(group.node)
  );
  return true;
}

export const BaseInlineTabsKit = [
  BaseInlineTabItemPlugin,
  BaseInlineTabGroupPlugin,
] as const;

export type InlineTabGroupElement = ElementNode & {
  readonly type: typeof INLINE_TAB_GROUP_TYPE;
};
export type InlineTabItemElement = ElementNode & {
  readonly iconEmoji?: string;
  readonly title?: string;
  readonly type: typeof INLINE_TAB_ITEM_TYPE;
};
