import {
  ElementApi,
  PathApi,
  PointApi,
  RangeApi,
  SelectionApi,
  type Decoration,
  type DecorationRefresh,
  type Descendant,
  type Editor,
  type EditorStateView,
  type Location,
  type NodeEntry,
  type NodeKey,
  type Path,
  type RootKey,
} from '../../../core';
import {
  getViewPresentation,
  isEditorLensView,
  MAIN_ROOT_KEY,
  onPresentationRelease,
} from '../../../facade';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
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
import { BaseHeadingPlugin, type HeadingLevel } from '../../basic-nodes';

export const isTocHeadingLevel = (value: unknown): value is HeadingLevel =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 6;

export const resolveTocHeadingBlockKey = (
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

type TocOutlineViewSlot = {
  decorationSource?: ReturnType<typeof createFoldDecorationSource<Editor>>;
  readonly editor: Editor;
  fold?: FoldController;
  hoist?: HoistController;
  readonly root: RootKey;
};

const EMPTY_OUTLINE_DECORATIONS = Object.freeze([]);
const slotByFoldController = new WeakMap<FoldController, TocOutlineViewSlot>();
const slotsByPresentationGlobal = new WeakMap<
  object,
  Map<RootKey, TocOutlineViewSlot>
>();

/** Subscribe to any already-initialized fold or hoist controller for `view` without allocating one. */
export const subscribeExistingTocOutline = (
  view: Editor,
  listener: () => void
): (() => void) => {
  const slot = slotsByPresentationGlobal
    .get(getViewPresentation(view))
    ?.get(resolveViewRoot(view));

  if (!slot) return () => {};

  const stops: Array<() => void> = [];

  if (slot.fold) stops.push(slot.fold.subscribe(listener));
  if (slot.hoist) stops.push(slot.hoist.subscribe(listener));

  return () => {
    for (const stop of stops) stop();
  };
};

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

    return (
      (entry ? readElementId(entry[0]) : null) ??
      (target.length > 0 ? target : null)
    );
  }
  if (target.kind === 'id') {
    return target.id.length > 0 ? target.id : null;
  }

  const entry = editor.read.nodes.get(target.key);

  return entry ? readElementId(entry[0]) : null;
};

const resolveViewRoot = (view: Editor): RootKey =>
  view.read.view.root() ?? MAIN_ROOT_KEY;

const resolveTopLevelIndices = (
  editor: Editor,
  view: Editor,
  root: RootKey,
  target: Location | NodeKey
): readonly number[] => {
  const isLens = isEditorLensView(view);
  const canonicalIndexOfKey = (key: NodeKey | undefined): number | null => {
    if (!key) return null;
    const start = editor.read.points.start(key);

    if (start && (start.root ?? MAIN_ROOT_KEY) === root) {
      return start.path[0] ?? null;
    }

    return root === MAIN_ROOT_KEY
      ? (editor.read.nodes.path(key)?.[0] ?? null)
      : null;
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

    return isLens
      ? canonicalIndexOfKey(view.key([topIdx]) ?? undefined)
      : topIdx;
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

const resolveOwnerFoldRegion = (
  slot: TocOutlineViewSlot,
  view: Editor,
  fold: FoldController,
  fromPath: Path
): FoldRegionInfo | null => {
  const canonicalStart = resolveTopLevelIndices(
    slot.editor,
    view,
    slot.root,
    fromPath
  )[0];

  if (canonicalStart === undefined) return null;

  const snap = fold.snapshot();
  const hiding = snap.regions.findHidingRegions(canonicalStart);
  let ownerRegionIdx = -1;

  for (const regionIdx of hiding) {
    if (snap.regions.isCollapsed(regionIdx)) {
      ownerRegionIdx = regionIdx;
      break;
    }
  }

  const ownerStartIdx =
    ownerRegionIdx !== -1
      ? snap.regions.getStartIndex(ownerRegionIdx)
      : canonicalStart;

  return fold.getRegionFor([ownerStartIdx]);
};

/**
 * Reuses the headless `BaseTocPlugin` fold decoration source for `fold` and
 * attaches a React placeholder renderer without instantiating a second
 * `createFoldDecorationSource` or duplicate projection cache.
 */
export const readTocFoldDecorationsWithPlaceholder = <TWidget>(
  view: Editor,
  entry: NodeEntry,
  fold: FoldController,
  renderPlaceholder: (region: FoldRegionInfo) => TWidget
): ReadonlyArray<Decoration<TWidget>> => {
  if (entry[1].length !== 1) return EMPTY_OUTLINE_DECORATIONS;

  const slot = slotByFoldController.get(fold);

  if (!slot?.decorationSource) return EMPTY_OUTLINE_DECORATIONS;

  const baseDecorations = slot.decorationSource.read({ editor: view, entry });

  if (baseDecorations.length === 0) return EMPTY_OUTLINE_DECORATIONS;

  return baseDecorations.map((decoration): Decoration<TWidget> => {
    if (decoration.kind !== 'replace' || !decoration.block) {
      return decoration;
    }

    const ownerInfo = resolveOwnerFoldRegion(slot, view, fold, decoration.from);

    if (!ownerInfo) {
      return decoration;
    }

    return Object.freeze({
      ...decoration,
      render: () => renderPlaceholder(ownerInfo),
      value: `${ownerInfo.startIndex}:${ownerInfo.endIndex}:${ownerInfo.hiddenEndIndex - ownerInfo.hiddenStartIndex + 1}`,
    });
  });
};

export const createTocOutlineRuntime = ({
  editor,
  getAutoUnfoldOnSelection,
}: Readonly<{
  editor: Editor;
  getAutoUnfoldOnSelection: () => boolean;
}>) => {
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
  const pendingFoldObservers = new Map<
    object,
    Map<RootKey, Set<(slot: TocOutlineViewSlot) => void>>
  >();

  const destroySlot = (slot: TocOutlineViewSlot) => {
    slot.fold?.destroy();
    slot.fold = undefined;
    slot.decorationSource = undefined;
    slot.hoist?.destroy();
    slot.hoist = undefined;
  };

  const getExistingSlot = (view: Editor): TocOutlineViewSlot | undefined =>
    slotsByPresentation
      .get(getViewPresentation(view))
      ?.get(resolveViewRoot(view));

  const getOrCreateSlot = (view: Editor): TocOutlineViewSlot => {
    const existing = getExistingSlot(view);

    if (existing) return existing;

    const presentation = getViewPresentation(view);
    const root = resolveViewRoot(view);
    const slot: TocOutlineViewSlot = { editor, root };
    let byRoot = slotsByPresentation.get(presentation);

    if (!byRoot) {
      byRoot = new Map();
      slotsByPresentation.set(presentation, byRoot);
      slotsByPresentationGlobal.set(presentation, byRoot);
      onPresentationRelease(presentation, () => {
        const released = slotsByPresentation.get(presentation);

        slotsByPresentation.delete(presentation);
        slotsByPresentationGlobal.delete(presentation);
        pendingFoldObservers.delete(presentation);
        if (released) {
          for (const item of released.values()) destroySlot(item);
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
      autoUnfoldOnSelection: getAutoUnfoldOnSelection(),
      providers,
      root: slot.root,
    });

    slot.fold = fold;
    slot.decorationSource = createFoldDecorationSource<Editor>(fold, {
      attributes: { 'data-editor-outline-fold': 'true' },
      id: 'toc-outline-fold',
    });
    slotByFoldController.set(fold, slot);

    const waiting = pendingFoldObservers
      .get(getViewPresentation(view))
      ?.get(slot.root);

    if (waiting) {
      for (const attach of [...waiting]) attach(slot);
    }

    return fold;
  };

  const ensureHoist = (view: Editor): HoistController => {
    const slot = getOrCreateSlot(view);

    if (!slot.hoist) {
      slot.hoist = createHoistController(editor, {
        mode: 'auto',
        protectAnchor: true,
        providers,
        root: slot.root,
      });
    }

    return slot.hoist;
  };

  const revealOutlineTarget = (
    view: Editor,
    target: Location | NodeKey
  ): boolean => {
    const slot = getExistingSlot(view);

    if (!slot) return false;

    const isLens = isEditorLensView(view);
    let revealed = false;

    if (slot.fold) {
      if (typeof target === 'string') {
        revealed = slot.fold.reveal(target);
      } else if (
        !isLens &&
        (RangeApi.isRange(target) || PointApi.isPoint(target))
      ) {
        revealed = slot.fold.revealRange(
          RangeApi.isRange(target) ? target : { anchor: target, focus: target }
        );
      } else {
        for (const idx of resolveTopLevelIndices(
          editor,
          view,
          slot.root,
          target
        )) {
          if (slot.fold.reveal([idx])) revealed = true;
        }
      }
    }

    // If a non-lens caller (such as Find or TocSidebar) reveals a target outside
    // the active hoisted section, return to the full document so it can mount.
    if (!isLens && slot.hoist) {
      const hoistSnap = slot.hoist.snapshot();

      if (hoistSnap.status === 'active' && hoistSnap.targetId) {
        const indices = resolveTopLevelIndices(editor, view, slot.root, target);

        if (indices.length > 0) {
          const region = (slot.fold ?? ensureFold(view)).getRegionFor(
            hoistSnap.targetId
          );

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
    api: (viewEditor: Editor) => ({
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
        const slot = getOrCreateSlot(viewEditor);
        const targetId = resolveOutlineTargetId(editor, slot.root, target);

        if (!targetId) return false;

        const hoist = ensureHoist(viewEditor);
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
    cleanup: () => {
      for (const byRoot of slotsByPresentation.values()) {
        for (const slot of byRoot.values()) {
          destroySlot(slot);
        }
      }
      slotsByPresentation.clear();
      pendingFoldObservers.clear();
    },
    observeDecorations: ({
      editor: view,
      refresh,
    }: Readonly<{
      editor: Editor;
      refresh: (input: DecorationRefresh) => void;
    }>) => {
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
    readDecorations: ({
      editor: view,
      entry,
    }: Readonly<{
      editor: Editor;
      entry: NodeEntry;
    }>) => {
      if (entry[1].length !== 1) return EMPTY_OUTLINE_DECORATIONS;

      const slot = getExistingSlot(view);

      if (!slot?.decorationSource) return EMPTY_OUTLINE_DECORATIONS;

      return slot.decorationSource.read({ editor: view, entry });
    },
    revealOutlineTarget,
  };
};
