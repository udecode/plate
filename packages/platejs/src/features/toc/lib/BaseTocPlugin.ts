import {
  defineIndex,
  definePlugin,
  ElementApi,
  locateAt,
  PathApi,
  PLUGINS,
  PointApi,
  RangeApi,
  revealTarget,
  SelectionApi,
  TextApi,
  txLocate,
  type DefinitionOf,
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  type EditorLens,
  type EditorStateView,
  type Location,
  type NodeKey,
  type Path,
  type PluginFormatRegistry,
  type PluginFormatSchemaView,
  type Range,
  type RootKey,
} from '../../../core';
import {
  getEditorViewLens,
  getViewPresentation,
  MAIN_ROOT_KEY,
  onPresentationRelease,
} from '../../../facade';
import { insertVoidBlockAndLandCaret } from '../../../internal/plugin/blockInsertion';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
import { paginationFlowSource } from '../../../internal/plugin/pagedFootnotes.internal';
import type {
  BlockInsertOptions,
  BlockUpsertOptions,
} from '../../../lib/editor/pluginRuntimeTypes';
import {
  createFoldController,
  createFoldDecorationSource,
  createHeadingFoldProvider,
  createHoistController,
  type FoldController,
  type FoldRegionInfo,
  type FoldSnapshot,
  type FoldTarget,
  type HoistController,
  type HoistState,
} from '../../../outline';
import type {
  LayoutIntrospector,
  PageBlockLocation,
} from '../../../pagination';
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
  /** Resolved 1-based display page number when pagination layout metadata is present. */
  pageNumber?: number;
  title: string;
};

/** Model-only pagination flow hint emitted by `tocPageFlowIndex` for TOC blocks. */
export type TocPageFlowBlockHint = Readonly<{
  layoutDependent: true;
}>;

/** Snapshot produced by `tocPageFlowIndex`, structurally compatible with `PageFlowSnapshot`. */
export type TocPageFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, TocPageFlowBlockHint>;
}>;

const TOC_LAYOUT_DEPENDENT_HINT: TocPageFlowBlockHint = Object.freeze({
  layoutDependent: true,
});

const EMPTY_TOC_PAGE_FLOW: TocPageFlowSnapshot = Object.freeze({
  blocks: new Map<string, TocPageFlowBlockHint>(),
});

const sameTocPageFlow = (
  prev: TocPageFlowSnapshot,
  next: TocPageFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const key of prev.blocks.keys()) {
    if (!next.blocks.has(key)) return false;
  }

  return true;
};

/**
 * Reactive flow index marking top-level blocks containing a `toc` element as
 * `layoutDependent` so pagination bypasses stale intrinsic frame caches while
 * live TOC page numbers converge.
 */
export const tocPageFlowIndex = defineIndex<TocPageFlowSnapshot>(
  'toc.pageFlow',
  {
    compute: (ctx): TocPageFlowSnapshot => {
      const tocType = ctx.schema.elementType(PLUGINS.toc);

      if (!tocType) return EMPTY_TOC_PAGE_FLOW;

      const children = ctx.nodes.children();
      const blocks = new Map<string, TocPageFlowBlockHint>();

      for (const entry of ctx.nodes.byType(tocType, { paths: true })) {
        const topIndex = entry.path[0];
        const topNode = topIndex !== undefined ? children[topIndex] : undefined;

        if (!topNode) continue;
        const blockKey = ctx.key(topNode);

        if (blockKey) {
          blocks.set(blockKey, TOC_LAYOUT_DEPENDENT_HINT);
        }
      }

      if (blocks.size === 0) return EMPTY_TOC_PAGE_FLOW;

      return Object.freeze({ blocks });
    },
    equals: sameTocPageFlow,
  }
);

const resolveTocHeadingBlockKey = (
  state: EditorStateView,
  key: NodeKey
): NodeKey | null => {
  const entry = state.nodes.get(key);

  if (!entry) return null;

  const [, path] = entry;

  if (path.length === 1) return key;

  const topIndex = path[0];

  return topIndex !== undefined ? state.key([topIndex]) : null;
};

const readTocHeadingPage = ({
  introspector,
  key,
  state,
}: Readonly<{
  introspector?: LayoutIntrospector | null;
  key: NodeKey;
  state: EditorStateView;
}>): PageBlockLocation | null => {
  if (!introspector) return null;

  const direct = introspector.getPageOfBlock(key);

  if (direct) return direct;

  const blockKey = resolveTocHeadingBlockKey(state, key);

  return blockKey && blockKey !== key
    ? introspector.getPageOfBlock(blockKey)
    : null;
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
 * inline void text, and whitespace-only titles. When `introspector` is supplied,
 * resolves each heading's `pageNumber` via `introspector.getPageOfBlock`
 * (including headings nested inside container blocks). A read override filters
 * this list to change which headings a table of contents shows. `editor`'s
 * heading plugin reads each level, so pass the `editor` and `state` of one read.
 */
export const readTocHeadings = ({
  editor,
  introspector,
  state,
}: Readonly<{
  editor: Editor;
  introspector?: LayoutIntrospector | null;
  state: EditorStateView;
}>): Heading[] => {
  const compiledHeading = getCompiledPlatePlugin(editor, BaseHeadingPlugin);

  if (!compiledHeading) return [];

  const attachPage = (heading: Heading): Heading => {
    if (!introspector) return heading;

    const pageNumber = readTocHeadingPage({
      introspector,
      key: heading.key,
      state,
    })?.displayPageNumber;

    return pageNumber !== null && pageNumber !== undefined
      ? { ...heading, pageNumber }
      : heading;
  };

  if (compiledHeading.read === BaseHeadingPlugin.read) {
    return state
      .index(tocHeadingsIndex)
      .map((heading) => attachPage({ ...heading }));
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
          headings.push(attachPage({ key: state.key(node), level, title }));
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

type TocOutlineViewSlot = {
  decorationSource?: ReturnType<typeof createFoldDecorationSource<Editor>>;
  fold?: FoldController;
  hoist?: HoistController;
  readonly root: RootKey;
  unsubscribeHoist?: () => void;
};

const EMPTY_OUTLINE_DECORATIONS = Object.freeze([]);

const readElementId = (node: unknown): string | null => {
  if (!ElementApi.isElement(node)) return null;
  const raw = (node as Readonly<{ id?: unknown }>).id;

  return typeof raw === 'string' && raw.length > 0 ? raw : null;
};

const readNodeAtRootPath = (
  editor: Editor,
  root: RootKey,
  path: Path
): Descendant | undefined => {
  if (path.length === 0) return undefined;

  return editor.read((state) => {
    const rootChildren =
      root === MAIN_ROOT_KEY ? state.children() : state.root(root);

    if (!rootChildren) return undefined;

    let current: Descendant | undefined = rootChildren[path[0]];

    for (let i = 1; i < path.length; i += 1) {
      if (!current || !ElementApi.isElement(current)) return undefined;
      current = current.children[path[i]];
    }

    return current;
  });
};

const resolveOutlineTargetId = (
  editor: Editor,
  root: RootKey,
  target: FoldTarget
): string | null => {
  if (PathApi.isPath(target)) {
    return readElementId(readNodeAtRootPath(editor, root, target));
  }
  if (typeof target === 'string') {
    const entry = editor.read.nodes.get(target as NodeKey);

    if (entry) {
      const resolvedId = readElementId(entry[0]);

      if (resolvedId) return resolvedId;
    }

    return target.length > 0 ? target : null;
  }
  if (target.kind === 'id') {
    return target.id.length > 0 ? target.id : null;
  }

  const entry = editor.read.nodes.get(target.key);

  return entry ? readElementId(entry[0]) : null;
};

/** Headless table of contents plugin owning the void `toc` block, `read.headings()`, `read.pageOfHeading()`, outline folding & hoisting, and HTML, Markdown, and DOCX format mappings. */
export const BaseTocPlugin = definePlugin(PLUGINS.toc, {
  initialState: {
    autoUnfoldOnSelection: true,
    layoutIntrospector: null as LayoutIntrospector | null,
  },
  read: ({ editor, state, store }) => ({
    blockKey: (key: NodeKey): NodeKey | null =>
      resolveTocHeadingBlockKey(state, key),
    headings: () =>
      readTocHeadings({
        editor,
        introspector: store.get('layoutIntrospector'),
        state,
      }),
    pageOfHeading: (
      key: NodeKey,
      introspector?: LayoutIntrospector | null
    ): PageBlockLocation | null =>
      readTocHeadingPage({
        introspector:
          introspector === undefined
            ? store.get('layoutIntrospector')
            : introspector,
        key,
        state,
      }),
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
}).extend(({ defineFormats, editor, schema: { type }, store }) => {
  const headingProvider = createHeadingFoldProvider({
    getLevel: (block) => {
      const compiled = getCompiledPlatePlugin(editor, BaseHeadingPlugin);

      if (!compiled) return undefined;
      if (compiled.read === BaseHeadingPlugin.read) {
        const headingType = editor.read.schema.element(BaseHeadingPlugin)?.type;

        return headingType &&
          block.type === headingType &&
          isTocHeadingLevel(block.level)
          ? block.level
          : undefined;
      }

      return editor.plugin(BaseHeadingPlugin).read.level(block);
    },
  });
  const providers = Object.freeze([headingProvider]);

  const slotsByPresentation = new Map<
    object,
    Map<RootKey, TocOutlineViewSlot>
  >();
  const lensToSlot = new WeakMap<EditorLens, TocOutlineViewSlot>();
  const pendingFoldObservers = new Map<
    object,
    Map<RootKey, Set<(slot: TocOutlineViewSlot) => void>>
  >();

  const resolveViewRoot = (view: Editor): RootKey =>
    view.read.view.root() ?? MAIN_ROOT_KEY;

  const destroySlot = (slot: TocOutlineViewSlot) => {
    slot.unsubscribeHoist?.();
    slot.unsubscribeHoist = undefined;
    slot.fold?.destroy();
    slot.fold = undefined;
    slot.decorationSource = undefined;
    slot.hoist?.destroy();
    slot.hoist = undefined;
  };

  const getExistingSlot = (view: Editor): TocOutlineViewSlot | undefined => {
    const viewLens = getEditorViewLens(view);

    if (viewLens) {
      const inherited = lensToSlot.get(viewLens);

      if (inherited) return inherited;
    }

    return slotsByPresentation
      .get(getViewPresentation(view))
      ?.get(resolveViewRoot(view));
  };

  const getOrCreateSlot = (view: Editor): TocOutlineViewSlot => {
    const existing = getExistingSlot(view);

    if (existing) return existing;

    const presentation = getViewPresentation(view);
    const root = resolveViewRoot(view);
    const slot: TocOutlineViewSlot = { root };

    let byRoot = slotsByPresentation.get(presentation);

    if (!byRoot) {
      byRoot = new Map();
      slotsByPresentation.set(presentation, byRoot);
      onPresentationRelease(presentation, () => {
        const released = slotsByPresentation.get(presentation);

        slotsByPresentation.delete(presentation);
        pendingFoldObservers.delete(presentation);
        if (released) {
          for (const item of released.values()) {
            destroySlot(item);
          }
        }
      });
    }
    byRoot.set(root, slot);

    return slot;
  };

  const ensureFold = (view: Editor): FoldController => {
    const slot = getOrCreateSlot(view);

    if (slot.fold && slot.decorationSource) return slot.fold;

    const fold = createFoldController(editor, {
      autoUnfoldOnSelection: store.get('autoUnfoldOnSelection'),
      providers,
      root: slot.root,
    });
    const decorationSource = createFoldDecorationSource<Editor>(fold, {
      attributes: {
        'data-editor-outline-fold': 'true',
      },
      id: 'toc-outline-fold',
    });

    slot.fold = fold;
    slot.decorationSource = decorationSource;

    const presentation = getViewPresentation(view);
    const waiting = pendingFoldObservers.get(presentation)?.get(slot.root);

    if (waiting) {
      for (const attach of [...waiting]) {
        attach(slot);
      }
    }

    return fold;
  };

  const ensureHoist = (view: Editor): HoistController => {
    const slot = getOrCreateSlot(view);

    if (slot.hoist) return slot.hoist;

    const hoist = createHoistController(editor, {
      mode: 'auto',
      protectAnchor: true,
      providers,
      root: slot.root,
    });
    const syncLensMap = () => {
      const currentLens = hoist.snapshot().lens;

      if (currentLens) {
        lensToSlot.set(currentLens, slot);
      }
    };

    slot.hoist = hoist;
    slot.unsubscribeHoist = hoist.subscribe(syncLensMap);
    syncLensMap();

    return hoist;
  };

  const resolveTopLevelIndices = (
    view: Editor,
    root: RootKey,
    target: Location | NodeKey
  ): readonly number[] => {
    const viewLens = getEditorViewLens(view);

    const canonicalIndexOfKey = (key: NodeKey | undefined): number | null => {
      if (!key) return null;
      const start = editor.read.points.start(key);

      if (start && (start.root ?? MAIN_ROOT_KEY) === root) {
        return start.path[0] ?? null;
      }
      if (root === MAIN_ROOT_KEY) {
        const path = editor.read.nodes.path(key);

        return path ? (path[0] ?? null) : null;
      }

      return null;
    };

    if (typeof target === 'string') {
      const idx = canonicalIndexOfKey(target);

      return idx !== null ? [idx] : [];
    }

    const resolvePathIndex = (
      path: Path,
      targetRoot: RootKey | undefined
    ): number | null => {
      if ((targetRoot ?? resolveViewRoot(view)) !== root) return null;
      const topIdx = path[0];

      if (typeof topIdx !== 'number') return null;
      if (viewLens) {
        return canonicalIndexOfKey(view.key([topIdx]) ?? undefined);
      }

      return topIdx;
    };

    if (RangeApi.isRange(target)) {
      const rangeRoot = SelectionApi.root(target);
      const a = resolvePathIndex(target.anchor.path, rangeRoot);
      const f = resolvePathIndex(target.focus.path, rangeRoot);
      const out: number[] = [];

      if (a !== null) out.push(a);
      if (f !== null && f !== a) out.push(f);

      return out;
    }
    if (PointApi.isPoint(target)) {
      const idx = resolvePathIndex(target.path, target.root);

      return idx !== null ? [idx] : [];
    }
    if (PathApi.isPath(target)) {
      const idx = resolvePathIndex(target, undefined);

      return idx !== null ? [idx] : [];
    }

    return [];
  };

  const revealOutlineTarget = (
    view: Editor,
    target: Location | NodeKey
  ): boolean => {
    const slot = getExistingSlot(view);

    if (!slot) return false;

    const viewLens = getEditorViewLens(view);
    let revealed = false;

    if (slot.fold) {
      if (typeof target === 'string') {
        if (slot.fold.reveal(target)) revealed = true;
      } else if (RangeApi.isRange(target)) {
        if (viewLens) {
          for (const idx of resolveTopLevelIndices(view, slot.root, target)) {
            if (slot.fold.reveal([idx])) revealed = true;
          }
        } else if (slot.fold.revealRange(target)) {
          revealed = true;
        }
      } else if (PointApi.isPoint(target)) {
        const pointRange: Range = { anchor: target, focus: target };

        if (viewLens) {
          for (const idx of resolveTopLevelIndices(
            view,
            slot.root,
            pointRange
          )) {
            if (slot.fold.reveal([idx])) revealed = true;
          }
        } else if (slot.fold.revealRange(pointRange)) {
          revealed = true;
        }
      } else if (PathApi.isPath(target)) {
        for (const idx of resolveTopLevelIndices(view, slot.root, target)) {
          if (slot.fold.reveal([idx])) revealed = true;
        }
      }
    }

    // If a non-lens caller (such as Find or TocSidebar) reveals a target outside
    // the active hoisted section, return to the full document so it can mount.
    if (!viewLens && slot.hoist) {
      const hoistSnap = slot.hoist.snapshot();

      if (hoistSnap.status === 'active' && hoistSnap.targetId) {
        const indices = resolveTopLevelIndices(view, slot.root, target);

        if (indices.length > 0) {
          const fold = slot.fold ?? ensureFold(view);
          const region = fold.getRegionFor(hoistSnap.targetId);

          if (
            region &&
            indices.some(
              (idx) => idx < region.startIndex || idx > region.endIndex
            )
          ) {
            slot.hoist.zoomRoot();
            revealed = true;
          }
        }
      }
    }

    return revealed;
  };

  return {
    activate: ({ onCleanup }) => {
      onCleanup(() => {
        for (const byRoot of slotsByPresentation.values()) {
          for (const slot of byRoot.values()) {
            destroySlot(slot);
          }
        }
        slotsByPresentation.clear();
        pendingFoldObservers.clear();
      });
    },
    api: ({ editor: viewEditor }) => ({
      /** Collapse the heading section anchored at `target` in this view. */
      fold: (target: FoldTarget): boolean =>
        ensureFold(viewEditor).fold(target),
      /** Collapse all matching heading sections in this view. */
      foldAll: (
        options?: Readonly<{ kind?: string; maxDepth?: number }>
      ): boolean => ensureFold(viewEditor).foldAll(options),
      /** Return the view-local `FoldController` backing heading-section folding. */
      foldController: (): FoldController => ensureFold(viewEditor),
      /** Return metadata for the foldable heading section anchored at `target`, or `null`. */
      foldRegion: (target: FoldTarget): FoldRegionInfo | null =>
        ensureFold(viewEditor).getRegionFor(target),
      /** Return the current `FoldSnapshot` if folding is active in this view, or `null`. */
      foldSnapshot: (): FoldSnapshot | null =>
        getExistingSlot(viewEditor)?.fold?.snapshot() ?? null,
      /** Zoom this view non-destructively into the heading section anchored at `target`. */
      hoist: (target: FoldTarget): boolean => {
        const hoist = ensureHoist(viewEditor);
        const slot = getOrCreateSlot(viewEditor);
        const targetId = resolveOutlineTargetId(editor, slot.root, target);

        if (!targetId) return false;

        const zoomed = hoist.zoomTo(targetId);

        if (zoomed && slot.fold) {
          slot.fold.reveal(targetId);
          if (slot.fold.isCollapsed(targetId)) {
            slot.fold.unfold(targetId);
          }
        }

        return zoomed;
      },
      /** Return the view-local `HoistController` backing section hoisting and breadcrumbs. */
      hoistController: (): HoistController => ensureHoist(viewEditor),
      /** Return the current `HoistState` snapshot for this view. */
      hoistState: (): HoistState => ensureHoist(viewEditor).snapshot(),
      /** Whether the heading section anchored at `target` is currently collapsed in this view. */
      isFolded: (target: FoldTarget): boolean =>
        getExistingSlot(viewEditor)?.fold?.isCollapsed(target) ?? false,
      /** Toggle collapsed state for the heading section anchored at `target` in this view. */
      toggleFold: (target: FoldTarget): boolean =>
        ensureFold(viewEditor).toggle(target),
      /** Expand the heading section anchored at `target` in this view. */
      unfold: (target: FoldTarget): boolean =>
        getExistingSlot(viewEditor)?.fold?.unfold(target) ?? false,
      /** Expand all collapsed heading sections in this view. */
      unfoldAll: (): boolean =>
        getExistingSlot(viewEditor)?.fold?.unfoldAll() ?? false,
      /** Clear any active section hoist and return this view to the full document. */
      unhoist: (): void => {
        getExistingSlot(viewEditor)?.hoist?.zoomRoot();
      },
      /** Step one level up the hoisted breadcrumb chain, or back to the full document. */
      zoomOut: (): boolean =>
        getExistingSlot(viewEditor)?.hoist?.zoomOut() ?? false,
    }),
    contributions: [
      paginationFlowSource.of(tocPageFlowIndex),
      revealTarget.of((viewEditor, target) =>
        revealOutlineTarget(viewEditor as Editor, target)
      ),
    ],
    decorate: {
      observe: ({ editor: view, refresh }) => {
        let stopSource: (() => void) | undefined;
        let disposed = false;

        const attach = (slot: TocOutlineViewSlot) => {
          if (disposed || stopSource || !slot.decorationSource?.observe) {
            return;
          }
          stopSource = slot.decorationSource.observe({ editor: view, refresh });
        };

        const existing = getExistingSlot(view);

        if (existing?.decorationSource) {
          attach(existing);

          return () => {
            disposed = true;
            stopSource?.();
          };
        }

        const presentation = getViewPresentation(view);
        const root = resolveViewRoot(view);
        let byRoot = pendingFoldObservers.get(presentation);

        if (!byRoot) {
          byRoot = new Map();
          pendingFoldObservers.set(presentation, byRoot);
        }

        let set = byRoot.get(root);

        if (!set) {
          set = new Set();
          byRoot.set(root, set);
        }
        set.add(attach);

        return () => {
          disposed = true;
          set.delete(attach);
          if (set.size === 0) byRoot.delete(root);
          if (byRoot.size === 0) pendingFoldObservers.delete(presentation);
          stopSource?.();
        };
      },
      read: ({ editor: view, entry }) => {
        if (entry[1].length !== 1) return EMPTY_OUTLINE_DECORATIONS;

        const slot = getExistingSlot(view);

        if (!slot?.decorationSource) return EMPTY_OUTLINE_DECORATIONS;

        return slot.decorationSource.read({ editor: view, entry });
      },
      static: false,
    },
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
  };
});

/** Inferred plugin definition type of `BaseTocPlugin`. */
export type TocDefinition = DefinitionOf<typeof BaseTocPlugin>;
