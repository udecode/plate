import {
  BaseParagraphPlugin,
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  type ElementOf,
  type Location,
  type NodeKey,
  type Path,
  PLUGINS,
  contributionFacet,
  property,
  type RootKey,
  schema,
  type Transaction,
  isElementNode,
  isElementType,
  isPoint,
  isRange,
  pathIsPath,
  pathParent,
  selectionRoot,
  blocksInsert,
  childrenGet,
  nodesAbove,
  nodesBlock,
  nodesGet,
  nodesInsert,
  nodesMove,
  nodesPath,
  nodesRemove,
  nodesReplaceChildren,
  nodesSet,
  pointsStart,
  rootGet,
  rootsGet,
  type CodecEntry,
  correctionFacet,
  htmlRule,
  markdownRule,
  pluginStoreFacet,
  provide,
  schemaContribution,
  getPluginViewStore,
  hasPlugin,
} from 'platejs';
import {
  canAddInlineTab,
  INLINE_TAB_GROUP_TYPE,
  INLINE_TAB_ITEM_TYPE,
  INLINE_TABS_MAX_COUNT,
  sanitizeInlineTabTitle,
} from 'platejs/ai/blocks';

export {
  INLINE_TAB_GROUP_TYPE,
  INLINE_TAB_ITEM_TYPE,
  INLINE_TABS_MAX_COUNT,
} from 'platejs/ai/blocks';

export type InlineTabsViewState = {
  activeTabs: Map<NodeKey, NodeKey>;
};

type TabSeed = Readonly<{
  children?: readonly Descendant[];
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
  isElementType(node, INLINE_TAB_GROUP_TYPE);

const isItem = (node: unknown): node is ElementNode =>
  isElementType(node, INLINE_TAB_ITEM_TYPE);

/**
 * Replaces every tab group found inside `nodes` (at any depth) with the
 * content of its tabs, so a tab group never ends up inside another tab group
 * through a details, blockquote or callout.
 */
export const flattenNestedInlineTabs = (
  nodes: readonly Descendant[]
): Descendant[] =>
  nodes.flatMap((node): Descendant[] => {
    if (!isElementNode(node)) return [node];
    if (node.type === INLINE_TAB_GROUP_TYPE) {
      return flattenNestedInlineTabs(
        node.children.flatMap((tab) =>
          isElementNode(tab) ? (tab.children as Descendant[]) : []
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

const tabContentOf = (group: ElementNode): Descendant[] =>
  group.children.flatMap((tab) =>
    isElementNode(tab) ? (tab.children as Descendant[]) : []
  );

/** One tab of an inline tab group. Holds blocks, never another tab group. */
export const BaseInlineTabItemPlugin = definePlugin({
  key: 'inlineTabItem',
  requires: [BaseParagraphPlugin],
  build() {
    return [
      schemaContribution(
        ({ plugins }: { plugins: any }) => ({
          element: {
            blockContent: false,
            content: schema.content.all(
              [
                plugins.blockContent(),
                schema.content.not(
                  schema.content.types([
                    INLINE_TAB_GROUP_TYPE,
                    INLINE_TAB_ITEM_TYPE,
                  ])
                ),
              ],
              { default: { type: PLUGINS.paragraph }, min: 1 }
            ),
            properties: {
              iconEmoji: property.string(),
              title: property.string(),
            },
            type: INLINE_TAB_ITEM_TYPE,
          },
        }),
        'inlineTabItem'
      ),
      htmlRule(INLINE_TAB_ITEM_TYPE, {
        decode: ({ element, preserve }: { element: any; preserve: any }) => {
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
          content: any;
          node: any;
          preserve: any;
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
      } as unknown as CodecEntry),
      markdownRule(INLINE_TAB_ITEM_TYPE, {
        decode: ({
          decode,
          marks,
          node,
          readTagAttributes,
        }: {
          decode: any;
          marks: any;
          node: any;
          readTagAttributes: any;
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
          encodeFlow: any;
          encodeNodeAttributes: any;
          node: any;
        }) => ({
          attributes: encodeNodeAttributes(),
          children: encodeFlow(node.children),
          name: INLINE_TAB_ITEM_TYPE,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: INLINE_TAB_ITEM_TYPE,
      } as unknown as CodecEntry),
    ];
  },
});

/**
 * Inline tab group: in-page tabs whose shown tab lives in each view's store,
 * never in the document, so two readers can look at different tabs.
 */
export const BaseInlineTabGroupPlugin = definePlugin({
  key: 'inlineTabGroup',
  requires: [BaseInlineTabItemPlugin],
  build() {
    return [
      schemaContribution(
        {
          element: {
            content: schema.content.element(INLINE_TAB_ITEM_TYPE, { min: 1 }),
            type: INLINE_TAB_GROUP_TYPE,
          },
        },
        'inlineTabGroup'
      ),
      provide(correctionFacet, {
        pluginKey: 'inlineTabGroup',
        correct({ entry: [node, path], tx }) {
          if (!isGroup(node)) return;
          if (!nodesAbove(tx, { at: path, type: INLINE_TAB_ITEM_TYPE })) return;

          nodesReplaceChildren(
            tx,
            flattenNestedInlineTabs(tabContentOf(node)),
            {
              at: pathParent(path),
              count: 1,
              index: path.at(-1) ?? 0,
            }
          );
        },
      }),
      provide(pluginStoreFacet, {
        key: 'inlineTabGroup',
        initialViewState: (): InlineTabsViewState => ({
          activeTabs: new Map<NodeKey, NodeKey>(),
        }),
      }),
      provide(contributionFacet, {
        id: 'dom.revealTarget',
        pluginKey: 'inlineTabGroup',
        value: (viewEditor: Editor, target: any) =>
          inlineTabGroupReveal(viewEditor, target),
      }),
      htmlRule(INLINE_TAB_GROUP_TYPE, {
        decode: ({ preserve }: { preserve: any }) => {
          preserve('data-inline-tabs');

          return {};
        },
        encode: ({ content }: { content: any }) => ({
          attributes: { 'data-inline-tabs': 'true' },
          children: content,
          tag: 'div',
        }),
        match: [{ attributes: { 'data-inline-tabs': true }, tag: 'div' }],
        prepareDocument: ({ document }: { document: any }) => {
          const nested = Array.from(
            document.querySelectorAll(
              '[data-inline-tab-title] [data-inline-tabs]'
            )
          ).reverse() as Element[];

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
      } as unknown as CodecEntry),
      markdownRule(INLINE_TAB_GROUP_TYPE, {
        decode: ({
          decode,
          marks,
          node,
        }: {
          decode: any;
          marks: any;
          node: any;
        }) => {
          const tabs = decode(node.children, marks).filter(isItem);

          return {
            children: tabs.length > 0 ? tabs : [createTab({}, 0)],
            type: INLINE_TAB_GROUP_TYPE,
          };
        },
        encode: ({ encodeFlow, node }: { encodeFlow: any; node: any }) => ({
          attributes: [],
          children: encodeFlow(node.children),
          name: INLINE_TAB_GROUP_TYPE,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: INLINE_TAB_GROUP_TYPE,
      } as unknown as CodecEntry),
    ];
  },
});

const tabKeysOf = (editor: Editor, groupKey: NodeKey): NodeKey[] => {
  const entry = nodesGet(editor, groupKey);

  if (!entry || !isGroup(entry[0])) return [];

  return entry[0].children.flatMap((tab) => {
    const key = editor.key(tab);

    return key === undefined || key === null ? [] : [key];
  });
};

const resolveInlineTabTargets = (
  editor: Editor,
  target: Location | NodeKey
): Array<Readonly<{ path: Path; root: RootKey | undefined }>> => {
  const viewRoot = editor.state.root;

  if (pathIsPath(target)) return [{ path: target, root: viewRoot }];
  if (isPoint(target)) {
    return [{ path: target.path, root: target.root ?? viewRoot }];
  }
  if (isRange(target)) {
    const rangeRoot = selectionRoot(target) ?? viewRoot;

    return [
      { path: target.anchor.path, root: rangeRoot },
      { path: target.focus.path, root: rangeRoot },
    ];
  }

  const start = pointsStart(editor, target);

  if (start) return [{ path: start.path, root: start.root ?? viewRoot }];
  const path = nodesPath(editor, target);

  return path ? [{ path, root: viewRoot }] : [];
};

export function inlineTabGroupGetActiveTab(
  editor: Editor,
  groupKey: NodeKey
): NodeKey | undefined {
  const tabKeys = tabKeysOf(editor, groupKey);
  const stored = hasPlugin(editor, BaseInlineTabGroupPlugin)
    ? getPluginViewStore(editor, BaseInlineTabGroupPlugin)
        .get('activeTabs')
        .get(groupKey)
    : undefined;

  return stored !== undefined && tabKeys.includes(stored) ? stored : tabKeys[0];
}

export function inlineTabGroupSetActiveTab(
  editor: Editor,
  groupKey: NodeKey,
  tabKey: NodeKey
): boolean {
  if (!hasPlugin(editor, BaseInlineTabGroupPlugin)) return false;

  const current = getPluginViewStore(editor, BaseInlineTabGroupPlugin).get(
    'activeTabs'
  );

  if (current.get(groupKey) === tabKey) return false;

  const activeTabs = new Map(current);

  activeTabs.set(groupKey, tabKey);
  getPluginViewStore(editor, BaseInlineTabGroupPlugin).set({ activeTabs });

  return true;
}

/**
 * Shows every inactive tab that holds `target` (following named-root owners),
 * so Find and the review bar can scroll to a match inside a hidden tab.
 * Returns whether any tab changed.
 */
export function inlineTabGroupReveal(
  editor: Editor,
  target: Location | NodeKey
): boolean {
  if (!hasPlugin(editor, BaseInlineTabGroupPlugin)) return false;

  const updates = new Map<NodeKey, NodeKey>();
  const rootsByName = new Map(
    rootsGet(editor).map((entry) => [entry.root, entry.owners])
  );
  const visitedRoots = new Set<string>();

  const visitPath = (path: Path, root: RootKey | undefined) => {
    const children =
      !root || root === 'main' ? childrenGet(editor) : rootGet(editor, root);

    if (!children || path.length === 0) return;

    let current: Descendant | undefined = children[path[0]];

    for (let depth = 0; depth < path.length - 1; depth += 1) {
      if (!current || !isElementNode(current)) break;

      const nextIndex = path[depth + 1];

      if (isGroup(current)) {
        const groupKey = editor.key(current);
        const tab = current.children[nextIndex];
        const tabKey = tab ? editor.key(tab) : undefined;

        if (
          groupKey !== undefined &&
          groupKey !== null &&
          tabKey !== undefined &&
          tabKey !== null &&
          inlineTabGroupGetActiveTab(editor, groupKey) !== tabKey
        ) {
          updates.set(groupKey, tabKey);
        }
      }

      current = current.children[nextIndex];
    }

    if (root && root !== 'main' && !visitedRoots.has(root)) {
      visitedRoots.add(root);
      for (const owner of rootsByName.get(root) ?? []) {
        visitPath(owner.path, owner.root);
      }
    }
  };

  for (const item of resolveInlineTabTargets(editor, target)) {
    visitPath(item.path, item.root);
  }

  if (updates.size === 0) return false;

  const activeTabs = new Map(
    getPluginViewStore(editor, BaseInlineTabGroupPlugin).get('activeTabs')
  );

  for (const [groupKey, tabKey] of updates) {
    activeTabs.set(groupKey, tabKey);
  }
  getPluginViewStore(editor, BaseInlineTabGroupPlugin).set({ activeTabs });

  return true;
}

const groupEntryInTx = (tx: Transaction, groupKey: NodeKey) => {
  const entry = nodesGet(tx, groupKey);

  return entry && isGroup(entry[0])
    ? ([entry[0], entry[1]] as const)
    : undefined;
};

const tabEntryInTx = (tx: Transaction, tabKey: NodeKey) => {
  const entry = nodesGet(tx, tabKey);

  if (!entry || !isItem(entry[0])) return undefined;

  const parent = nodesGet(tx, pathParent(entry[1]));

  return parent && isGroup(parent[0])
    ? {
        group: [parent[0], parent[1]] as const,
        index: entry[1].at(-1) ?? 0,
        tab: [entry[0], entry[1]] as const,
      }
    : undefined;
};

const unwrapGroupInTx = (tx: Transaction, group: ElementNode, path: Path) => {
  nodesReplaceChildren(tx, tabContentOf(group), {
    at: pathParent(path),
    count: 1,
    index: path.at(-1) ?? 0,
  });
};

/** Adds a tab after the last one, refusing past the 12-tab cap. */
export function inlineTabGroupAddTab(
  tx: Transaction,
  groupKey: NodeKey,
  seed: TabSeed & Readonly<{ index?: number }> = {}
): NodeKey | undefined {
  const entry = groupEntryInTx(tx, groupKey);

  if (!entry || !canAddInlineTab(entry[0].children.length)) {
    return undefined;
  }

  const count = entry[0].children.length;
  const index = Math.max(0, Math.min(seed.index ?? count, count));
  const at = [...entry[1], index];

  nodesInsert(tx, createTab(seed, count), { at });

  return tx.key(at) ?? undefined;
}

/**
 * Inserts a tab group at the selection. Refuses inside another tab,
 * however deep, and caps the tabs at 12.
 */
export function inlineTabGroupInsert(
  tx: Transaction,
  tabs: readonly TabSeed[] = [{ title: 'Tab 1' }, { title: 'Tab 2' }],
  options: Readonly<{ select?: boolean }> = {}
): boolean {
  const block = nodesBlock(tx);

  if (
    !block ||
    !!nodesAbove(tx, { at: block[1], type: INLINE_TAB_ITEM_TYPE })
  ) {
    return false;
  }
  if (tabs.length === 0 || tabs.length > INLINE_TABS_MAX_COUNT) {
    return false;
  }

  const inserted = blocksInsert(
    tx,
    {
      children: tabs.map((seed, index) => createTab(seed, index)),
      type: INLINE_TAB_GROUP_TYPE,
    },
    {
      after: block[1],
      replaceEmpty: true,
      select: options.select ?? true,
    }
  );

  return inserted !== undefined;
}

/** Removes a tab. Removing the last tab unwraps the group, keeping its content. */
export function inlineTabGroupRemoveTab(
  tx: Transaction,
  tabKey: NodeKey
): boolean {
  const entry = tabEntryInTx(tx, tabKey);

  if (!entry) return false;

  const [group, groupPath] = entry.group;

  if (group.children.length <= 1) {
    unwrapGroupInTx(tx, group, groupPath);

    return true;
  }

  nodesRemove(tx, { at: entry.tab[1] });

  return true;
}

export function inlineTabGroupRenameTab(
  tx: Transaction,
  tabKey: NodeKey,
  title: string
): boolean {
  const entry = tabEntryInTx(tx, tabKey);

  if (!entry) return false;

  const next = sanitizeInlineTabTitle(title, entry.index + 1);

  if (next === entry.tab[0].title) return false;

  nodesSet(tx, { title: next }, { at: entry.tab[1] });

  return true;
}

export function inlineTabGroupReorderTab(
  tx: Transaction,
  tabKey: NodeKey,
  toIndex: number
): boolean {
  const entry = tabEntryInTx(tx, tabKey);

  if (!entry) return false;

  const last = entry.group[0].children.length - 1;
  const target = Math.max(0, Math.min(Math.floor(toIndex), last));

  if (target === entry.index) return false;

  nodesMove(tx, { at: entry.tab[1], to: [...entry.group[1], target] });

  return true;
}

/** Replaces the whole group with the content of its tabs, in tab order. */
export function inlineTabGroupUnwrap(
  tx: Transaction,
  groupKey: NodeKey
): boolean {
  const entry = groupEntryInTx(tx, groupKey);

  if (!entry) return false;

  unwrapGroupInTx(tx, entry[0], entry[1]);

  return true;
}

export const BaseInlineTabsKit = [
  BaseInlineTabItemPlugin,
  BaseInlineTabGroupPlugin,
] as const;

export type InlineTabGroupElement = ElementOf<typeof BaseInlineTabGroupPlugin>;
export type InlineTabItemElement = ElementOf<typeof BaseInlineTabItemPlugin>;
