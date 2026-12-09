import type {
  BlockReplaceDecoration,
  BlockReplaceMaterializePayload,
  DecorationAttributes,
  DecorationBlockTag,
  DecorationSource,
  Descendant,
  Editor,
  NodeKey,
} from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  FOLD_CONTROLLER_INTERNALS,
  type FoldController,
  type FoldRegionInfo,
  type FoldSnapshot,
  type FoldTarget,
  keyOfTopLevel,
  readBlockId,
  readRootChildren,
} from './fold-controller';

/**
 * Create a `#5` `DecorationSource` backed by a `FoldController`.
 *
 * Emits `BlockReplaceDecoration` only for top-level start blocks (`entry[1].length === 1`),
 * refreshes ONLY changed start `NodeKey`s (never `'all'`), resolves ranges in `view`'s own
 * coordinate frame (working inside hoisted lens views), and wires `onMaterialize` to unfold
 * the collapsed region automatically.
 */
export const createFoldDecorationSource = <TEditor = Editor, TWidget = never>(
  controller: FoldController,
  options?: Readonly<{
    as?: DecorationBlockTag;
    attributes?: DecorationAttributes;
    id?: string;
    renderPlaceholder?: (region: FoldRegionInfo) => TWidget;
  }>
): DecorationSource<TEditor, TWidget> => {
  const sourceId = options?.id ?? 'outline-fold';
  const asTag = options?.as;
  const attrs = options?.attributes;
  const renderPlaceholder = options?.renderPlaceholder;
  const internal = FOLD_CONTROLLER_INTERNALS.get(controller);

  type ProjectedFoldEntry = Readonly<{
    endIndex: number;
    ownerIntervalStart: number;
    startIndex: number;
  }>;

  const projectedCache = new WeakMap<
    readonly Descendant[],
    Readonly<{
      byStartIndex: ReadonlyMap<number, ProjectedFoldEntry>;
      entries: readonly ProjectedFoldEntry[];
      version: number;
    }>
  >();

  const resolveViewFolds = (
    view: Editor,
    snap: FoldSnapshot
  ): Readonly<{
    byStartIndex: ReadonlyMap<number, ProjectedFoldEntry>;
    entries: readonly ProjectedFoldEntry[];
  }> => {
    const viewChildren = readRootChildren(view, controller.root);
    const cached = projectedCache.get(viewChildren);

    if (cached && cached.version === snap.version) return cached;

    const intervals = snap.collapsedIntervals;
    const entries: ProjectedFoldEntry[] = [];
    const byStartIndex = new Map<number, ProjectedFoldEntry>();

    if (intervals.length > 0 && viewChildren.length > 0) {
      if (!internal || view === internal.editor) {
        for (const iv of intervals) {
          if (iv.startIndex >= viewChildren.length) continue;
          const clampedEnd = Math.min(viewChildren.length - 1, iv.endIndex);

          if (clampedEnd < iv.startIndex) continue;
          const entry: ProjectedFoldEntry = Object.freeze({
            endIndex: clampedEnd,
            ownerIntervalStart: iv.startIndex,
            startIndex: iv.startIndex,
          });

          entries.push(entry);
          byStartIndex.set(entry.startIndex, entry);
        }
      } else {
        // Project owner collapsed intervals into a lens view in O(V log F) via binary search.
        const ownerChildren = internal.getChildren();
        const ownerKeyToIdx = new Map<NodeKey, number>();
        const ownerIdToIdx = new Map<string, number>();

        for (let i = 0; i < ownerChildren.length; i += 1) {
          const k = keyOfTopLevel(internal.editor, controller.root, i);

          if (k) ownerKeyToIdx.set(k, i);
          const id = readBlockId(ownerChildren[i]);

          if (id && !ownerIdToIdx.has(id)) ownerIdToIdx.set(id, i);
        }

        const findContainingInterval = (oIdx: number): number => {
          if (oIdx < 0) return -1;
          let lo = 0;
          let hi = intervals.length - 1;

          while (lo <= hi) {
            const mid = (lo + hi) >>> 1;
            const iv = intervals[mid];

            if (oIdx < iv.startIndex) hi = mid - 1;
            else if (oIdx > iv.endIndex) lo = mid + 1;
            else return mid;
          }

          return -1;
        };

        let activeIvIdx = -1;
        let runStart = -1;
        let runEnd = -1;

        const flushRun = () => {
          if (runStart === -1 || activeIvIdx === -1) return;
          const entry: ProjectedFoldEntry = Object.freeze({
            endIndex: runEnd,
            ownerIntervalStart: intervals[activeIvIdx].startIndex,
            startIndex: runStart,
          });

          entries.push(entry);
          byStartIndex.set(entry.startIndex, entry);
          activeIvIdx = -1;
          runStart = -1;
          runEnd = -1;
        };

        for (let vIdx = 0; vIdx < viewChildren.length; vIdx += 1) {
          const vKey = keyOfTopLevel(view, controller.root, vIdx);
          let oIdx = vKey ? ownerKeyToIdx.get(vKey) : undefined;

          if (oIdx === undefined) {
            const vId = readBlockId(viewChildren[vIdx]);

            if (vId) oIdx = ownerIdToIdx.get(vId);
          }

          const ivIdx = findContainingInterval(oIdx ?? -1);

          if (ivIdx === -1) {
            flushRun();
          } else if (ivIdx === activeIvIdx) {
            runEnd = vIdx;
          } else {
            flushRun();
            activeIvIdx = ivIdx;
            runStart = vIdx;
            runEnd = vIdx;
          }
        }
        flushRun();
      }
    }

    const built = Object.freeze({
      byStartIndex,
      entries: Object.freeze(entries),
      version: snap.version,
    });

    projectedCache.set(viewChildren, built);

    return built;
  };

  const collectActiveSignatures = (view: Editor): Map<NodeKey, string> => {
    const out = new Map<NodeKey, string>();
    const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;

    if (viewRoot !== controller.root) return out;

    const snap = controller.snapshot();
    const { entries } = resolveViewFolds(view, snap);

    for (const entry of entries) {
      const key = view.key([entry.startIndex]);

      if (key) {
        out.set(
          key,
          `${entry.startIndex}:${entry.endIndex}:${entry.ownerIntervalStart}`
        );
      }
    }

    return out;
  };

  return Object.freeze({
    id: sourceId,
    observe: ({ editor: rawView, refresh }) => {
      const view = rawView as unknown as Editor;
      let prevSigs = collectActiveSignatures(view);

      return controller.subscribe(() => {
        const nextSigs = collectActiveSignatures(view);
        const changed: NodeKey[] = [];

        for (const [k, sig] of prevSigs) {
          if (nextSigs.get(k) !== sig) changed.push(k);
        }
        for (const [k, sig] of nextSigs) {
          if (prevSigs.get(k) !== sig) changed.push(k);
        }
        prevSigs = nextSigs;
        if (changed.length > 0) {
          refresh({ nodeKeys: changed });
        }
      });
    },
    read: ({ editor: rawView, entry }) => {
      const view = rawView as unknown as Editor;
      // Fast bail for non-top-level nodes so 50k-block docs never scan text leaves.
      if (entry[1].length !== 1) return [];

      const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;

      if (viewRoot !== controller.root) return [];

      const blockIndex = entry[1][0];
      const snap = controller.snapshot();

      if (snap.collapsedIntervals.length === 0) return [];

      const matched = resolveViewFolds(view, snap).byStartIndex.get(blockIndex);

      if (!matched) return [];

      // Find the owning region to provide metadata + materialize unfold target.
      const hiding = snap.regions.findHidingRegions(matched.ownerIntervalStart);
      let ownerRegionIdx = -1;

      for (const r of hiding) {
        if (snap.regions.isCollapsed(r)) {
          ownerRegionIdx = r;
          break;
        }
      }
      const ownerStartIdx =
        ownerRegionIdx !== -1
          ? snap.regions.getStartIndex(ownerRegionIdx)
          : matched.ownerIntervalStart;
      const ownerInfo = controller.getRegionFor([ownerStartIdx]);
      const anchorTarget: FoldTarget = ownerInfo?.anchor ?? [ownerStartIdx];

      const decoration: BlockReplaceDecoration<TWidget> = Object.freeze({
        ...(asTag !== undefined ? { as: asTag } : {}),
        ...(attrs !== undefined ? { attributes: attrs } : {}),
        block: true as const,
        from: [matched.startIndex],
        key: `${sourceId}:${matched.startIndex}:${matched.endIndex}`,
        kind: 'replace' as const,
        onMaterialize: (payload: BlockReplaceMaterializePayload) => {
          if (!payload.range || !controller.revealRange(payload.range)) {
            controller.unfold(anchorTarget);
          }
        },
        ...(renderPlaceholder && ownerInfo
          ? {
              render: () => renderPlaceholder(ownerInfo),
              value: `${ownerInfo.startIndex}:${ownerInfo.endIndex}:${ownerInfo.hiddenEndIndex - ownerInfo.hiddenStartIndex + 1}`,
            }
          : {}),
        ...(controller.root !== MAIN_ROOT_KEY ? { root: controller.root } : {}),
        to: [matched.endIndex],
      });

      return [decoration];
    },
  });
};
