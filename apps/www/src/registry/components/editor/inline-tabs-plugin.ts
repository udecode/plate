import {
  BaseParagraphPlugin,
  type Descendant,
  definePlugin,
  type ElementNode,
  ElementApi,
  type ElementOf,
  type Location,
  type NodeKey,
  type Path,
  PathApi,
  PLUGINS,
  PointApi,
  property,
  RangeApi,
  revealTarget,
  type RootKey,
  schema,
  SelectionApi,
  txLocate,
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
  ElementApi.isElementType(node, INLINE_TAB_GROUP_TYPE);

const isItem = (node: unknown): node is ElementNode =>
  ElementApi.isElementType(node, INLINE_TAB_ITEM_TYPE);

/**
 * Replaces every tab group found inside `nodes` (at any depth) with the
 * content of its tabs, so a tab group never ends up inside another tab group
 * through a details, blockquote or callout.
 */
export const flattenNestedInlineTabs = (
  nodes: readonly Descendant[]
): Descendant[] =>
  nodes.flatMap((node): Descendant[] => {
    if (!ElementApi.isElement(node)) return [node];
    if (node.type === INLINE_TAB_GROUP_TYPE) {
      return flattenNestedInlineTabs(
        node.children.flatMap((tab) =>
          ElementApi.isElement(tab) ? (tab.children as Descendant[]) : []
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
    ElementApi.isElement(tab) ? (tab.children as Descendant[]) : []
  );

/** One tab of an inline tab group. Holds blocks, never another tab group. */
export const BaseInlineTabItemPlugin = definePlugin('inlineTabItem', {
  dependencies: [BaseParagraphPlugin],
  schema: ({ plugins }) => ({
    element: {
      blockContent: false,
      content: schema.content.all(
        [
          plugins.blockContent(),
          schema.content.not(
            schema.content.types([INLINE_TAB_GROUP_TYPE, INLINE_TAB_ITEM_TYPE])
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
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      html: {
        decode: ({ element, preserve }) => {
          preserve('data-inline-tab-title', 'data-inline-tab-icon');
          const icon = element.getAttribute('data-inline-tab-icon');

          return {
            ...(icon ? { iconEmoji: icon.slice(0, 16) } : {}),
            title: sanitizeInlineTabTitle(
              element.getAttribute('data-inline-tab-title') ?? ''
            ),
          };
        },
        encode: ({ content, node, preserve }) => {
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
      },
      markdown: {
        decode: ({ decode, marks, node, readTagAttributes }) => {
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
            type,
          };
        },
        encode: ({ encodeFlow, encodeNodeAttributes, node }) => ({
          attributes: encodeNodeAttributes(),
          children: encodeFlow(node.children),
          name: type,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: type,
      },
    }),
});

/**
 * Inline tab group: in-page tabs whose shown tab lives in each view's store,
 * never in the document, so two readers can look at different tabs.
 */
export const BaseInlineTabGroupPlugin = definePlugin('inlineTabGroup', {
  dependencies: [BaseInlineTabItemPlugin],
  initialViewState: (): InlineTabsViewState => ({
    activeTabs: new Map<NodeKey, NodeKey>(),
  }),
  schema: {
    element: {
      content: schema.content.element(BaseInlineTabItemPlugin, { min: 1 }),
      type: INLINE_TAB_GROUP_TYPE,
    },
  },
  api: ({ editor, viewStore }) => {
    const tabKeysOf = (groupKey: NodeKey): NodeKey[] => {
      const entry = editor.read.nodes.get(groupKey);

      if (!entry || !isGroup(entry[0])) return [];

      return entry[0].children.flatMap((tab) => {
        const key = editor.key(tab);

        return key === undefined || key === null ? [] : [key];
      });
    };

    const getActiveTab = (groupKey: NodeKey): NodeKey | undefined => {
      const tabKeys = tabKeysOf(groupKey);
      const stored = viewStore.get('activeTabs').get(groupKey);

      return stored !== undefined && tabKeys.includes(stored)
        ? stored
        : tabKeys[0];
    };

    const setActiveTab = (groupKey: NodeKey, tabKey: NodeKey): boolean => {
      const current = viewStore.get('activeTabs');

      if (current.get(groupKey) === tabKey) return false;

      const activeTabs = new Map(current);

      activeTabs.set(groupKey, tabKey);
      viewStore.set({ activeTabs });

      return true;
    };

    const resolveTargets = (
      target: Location | NodeKey
    ): Array<Readonly<{ path: Path; root: RootKey | undefined }>> => {
      const viewRoot = editor.read.view.root();

      if (PathApi.isPath(target)) return [{ path: target, root: viewRoot }];
      if (PointApi.isPoint(target)) {
        return [{ path: target.path, root: target.root ?? viewRoot }];
      }
      if (RangeApi.isRange(target)) {
        const rangeRoot = SelectionApi.root(target) ?? viewRoot;

        return [
          { path: target.anchor.path, root: rangeRoot },
          { path: target.focus.path, root: rangeRoot },
        ];
      }

      const start = editor.read.points.start(target);

      if (start) return [{ path: start.path, root: start.root ?? viewRoot }];
      const path = editor.read.nodes.path(target);

      return path ? [{ path, root: viewRoot }] : [];
    };

    return {
      getActiveTab,
      /**
       * Shows every inactive tab that holds `target` (following named-root owners),
       * so Find and the review bar can scroll to a match inside a hidden tab.
       * Returns whether any tab changed.
       */
      reveal: (target: Location | NodeKey): boolean => {
        const updates = new Map<NodeKey, NodeKey>();
        const rootsByName = new Map(
          editor.read.roots().map((entry) => [entry.root, entry.owners])
        );
        const visitedRoots = new Set<string>();

        const visitPath = (path: Path, root: RootKey | undefined) => {
          const children =
            !root || root === 'main'
              ? editor.read.children()
              : editor.read.root(root);

          if (!children || path.length === 0) return;

          let current: Descendant | undefined = children[path[0]];

          for (let depth = 0; depth < path.length - 1; depth += 1) {
            if (!current || !ElementApi.isElement(current)) break;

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
                getActiveTab(groupKey) !== tabKey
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

        for (const item of resolveTargets(target)) {
          visitPath(item.path, item.root);
        }

        if (updates.size === 0) return false;

        const activeTabs = new Map(viewStore.get('activeTabs'));

        for (const [groupKey, tabKey] of updates) {
          activeTabs.set(groupKey, tabKey);
        }
        viewStore.set({ activeTabs });

        return true;
      },
      setActiveTab,
    };
  },
  update: ({ tx }) => {
    const groupEntry = (groupKey: NodeKey) => {
      const entry = tx.nodes.get(groupKey);

      return entry && isGroup(entry[0])
        ? ([entry[0], entry[1]] as const)
        : undefined;
    };

    const tabEntry = (tabKey: NodeKey) => {
      const entry = tx.nodes.get(tabKey);

      if (!entry || !isItem(entry[0])) return undefined;

      const parent = tx.nodes.get(PathApi.parent(entry[1]));

      return parent && isGroup(parent[0])
        ? {
            group: [parent[0], parent[1]] as const,
            index: entry[1].at(-1) ?? 0,
            tab: [entry[0], entry[1]] as const,
          }
        : undefined;
    };

    const insideTab = (path: Path) =>
      !!tx.nodes.above({ at: path, type: INLINE_TAB_ITEM_TYPE });

    /** Replaces a group with the content of all its tabs. */
    const unwrapGroup = (group: ElementNode, path: Path) => {
      tx.nodes.replaceChildren(tabContentOf(group), {
        at: PathApi.parent(path),
        count: 1,
        index: path.at(-1) ?? 0,
      });
    };

    return {
      /** Adds a tab after the last one, refusing past the 12-tab cap. */
      addTab: txLocate(
        false,
        (
          groupKey: NodeKey,
          seed: TabSeed & Readonly<{ index?: number }> = {}
        ): NodeKey | undefined => {
          const entry = groupEntry(groupKey);

          if (!entry || !canAddInlineTab(entry[0].children.length)) {
            return undefined;
          }

          const count = entry[0].children.length;
          const index = Math.max(0, Math.min(seed.index ?? count, count));
          const at = [...entry[1], index];

          tx.nodes.insert(createTab(seed, count), { at });

          return tx.key(at) ?? undefined;
        }
      ),
      /**
       * Inserts a tab group at the selection. Refuses inside another tab,
       * however deep, and caps the tabs at 12.
       */
      insert: txLocate(
        false,
        (
          tabs: readonly TabSeed[] = [{ title: 'Tab 1' }, { title: 'Tab 2' }],
          options: Readonly<{ select?: boolean }> = {}
        ): boolean => {
          const block = tx.nodes.block();

          if (!block || insideTab(block[1])) return false;
          if (tabs.length === 0 || tabs.length > INLINE_TABS_MAX_COUNT) {
            return false;
          }

          const inserted = tx.blocks.insert(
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
      ),
      /** Removes a tab. Removing the last tab unwraps the group, keeping its content. */
      removeTab: txLocate(false, (tabKey: NodeKey): boolean => {
        const entry = tabEntry(tabKey);

        if (!entry) return false;

        const [group, groupPath] = entry.group;

        if (group.children.length <= 1) {
          unwrapGroup(group, groupPath);

          return true;
        }

        tx.nodes.remove({ at: entry.tab[1] });

        return true;
      }),
      renameTab: txLocate(false, (tabKey: NodeKey, title: string): boolean => {
        const entry = tabEntry(tabKey);

        if (!entry) return false;

        const next = sanitizeInlineTabTitle(title, entry.index + 1);

        if (next === entry.tab[0].title) return false;

        tx.nodes.set({ title: next }, { at: entry.tab[1] });

        return true;
      }),
      reorderTab: txLocate(
        false,
        (tabKey: NodeKey, toIndex: number): boolean => {
          const entry = tabEntry(tabKey);

          if (!entry) return false;

          const last = entry.group[0].children.length - 1;
          const target = Math.max(0, Math.min(Math.floor(toIndex), last));

          if (target === entry.index) return false;

          tx.nodes.move({ at: entry.tab[1], to: [...entry.group[1], target] });

          return true;
        }
      ),
      /** Replaces the whole group with the content of its tabs, in tab order. */
      unwrap: txLocate(false, (groupKey: NodeKey): boolean => {
        const entry = groupEntry(groupKey);

        if (!entry) return false;

        unwrapGroup(entry[0], entry[1]);

        return true;
      }),
    };
  },
  corrections: [
    {
      event: 'content',
      correct({ entry: [node, path], tx }) {
        if (!isGroup(node)) return;
        if (!tx.nodes.above({ at: path, type: INLINE_TAB_ITEM_TYPE })) return;

        tx.nodes.replaceChildren(flattenNestedInlineTabs(tabContentOf(node)), {
          at: PathApi.parent(path),
          count: 1,
          index: path.at(-1) ?? 0,
        });
      },
    },
  ],
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      html: {
        decode: ({ preserve }) => {
          preserve('data-inline-tabs');

          return {};
        },
        encode: ({ content }) => ({
          attributes: { 'data-inline-tabs': 'true' },
          children: content,
          tag: 'div',
        }),
        match: [{ attributes: { 'data-inline-tabs': true }, tag: 'div' }],
        prepareDocument: ({ document }) => {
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
      },
      markdown: {
        decode: ({ decode, marks, node }) => {
          const tabs = decode(node.children, marks).filter(isItem);

          return {
            children: tabs.length > 0 ? tabs : [createTab({}, 0)],
            type,
          };
        },
        encode: ({ encodeFlow, node }) => ({
          attributes: [],
          children: encodeFlow(node.children),
          name: type,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: type,
      },
    }),
}).extend(({ plugin }) => ({
  contributions: [
    revealTarget.of((viewEditor, target) =>
      viewEditor.plugin(plugin).api.reveal(target)
    ),
  ],
}));

export const BaseInlineTabsKit = [
  BaseInlineTabItemPlugin,
  BaseInlineTabGroupPlugin,
] as const;

export type InlineTabGroupElement = ElementOf<typeof BaseInlineTabGroupPlugin>;
export type InlineTabItemElement = ElementOf<typeof BaseInlineTabItemPlugin>;
