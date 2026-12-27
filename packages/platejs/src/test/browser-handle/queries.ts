import {
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  type Point,
  type Range,
  type Selection,
  childrenGet,
  historySnapshot,
  nodeGet,
  nodeKey as plateNodeKey,
  selectionGet,
  valueGet,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { resolveSelectionRoot } from '../../core/selection-root';
import { toDOMPoint } from '../../dom/reconciler';
import type { EditorDomElement } from '../../dom/types';
import type { CrashCapsuleOptions, CrashCapsuleV1 } from '../crash-capsule';
import type {
  PhysicsCheckOptions,
  PhysicsCheckReport,
  PhysicsViolation,
} from '../physics';
import {
  cloneRange,
  collectNodeText,
  findFirstLeafPoint,
  findLastLeafPoint,
  findPathByNodeKey,
  getProjectedNativeAffordanceMatrix,
  isRangeSelection,
  readSharedViewSelection,
  resolveElementByPath,
  summarizeCommit,
} from './helpers';
import type { BrowserHandleContext } from './types';

export function createBrowserHandleQueries(ctx: BrowserHandleContext) {
  const {
    crashCapsule,
    getBlock,
    kernelTrace,
    options,
    resolveDOMSelectionRange,
    state,
  } = ctx;
  const { editable, editor, foreignSurfaces, root, slotView } = options;

  const getSelection = (): Range | null => {
    const sel = selectionGet(editor);
    if (!sel) return null;
    const readPointRoot = (point?: {
      readonly root?: string;
    }): string | undefined => point?.root;
    const rawSelRoot =
      'root' in sel && typeof sel.root === 'string'
        ? sel.root
        : isRangeSelection(sel)
          ? (readPointRoot(sel.anchor) ?? readPointRoot(sel.focus))
          : sel.kind === 'multi-range'
            ? (readPointRoot(sel.ranges[0]?.anchor) ??
              readPointRoot(sel.ranges[0]?.focus))
            : undefined;
    const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
    const viewRoot = root === 'main' ? undefined : root;
    if (selRoot !== viewRoot) return null;

    const attachRoot = (range: Range | null): Range | null => {
      if (!range) return null;
      if (viewRoot !== undefined) {
        return {
          anchor: { ...range.anchor, root: viewRoot },
          focus: { ...range.focus, root: viewRoot },
        };
      }
      return range;
    };

    if (isRangeSelection(sel)) {
      return attachRoot(cloneRange(sel));
    }

    if (sel.kind === 'multi-range') {
      const primaryIndex =
        'primaryIndex' in sel && typeof sel.primaryIndex === 'number'
          ? sel.primaryIndex
          : 0;
      const primary = sel.ranges[primaryIndex] ?? sel.ranges[0];
      return attachRoot(cloneRange(primary));
    }

    const resolvePathEndpoints = (
      path: Path
    ): { readonly end: Point; readonly start: Point } | null => {
      const node = nodeGet(editor, path, selRoot);
      if (!node) return null;
      if (isTextNode(node)) {
        return {
          end: { offset: node.text.length, path: [...path] },
          start: { offset: 0, path: [...path] },
        };
      }
      if (isElementNode(node)) {
        const prefix = [...path];
        const start = findFirstLeafPoint(node.children, prefix);
        const end = findLastLeafPoint(node.children, prefix);
        if (start && end) return { end, start };
      }
      return null;
    };

    const projectSpanningRange = (
      anchorPath: Path,
      focusPath: Path
    ): Range | null => {
      const anchorPts = resolvePathEndpoints(anchorPath);
      const focusPts = resolvePathEndpoints(focusPath);
      if (!anchorPts || !focusPts) return null;
      const backward = pathCompare(anchorPath, focusPath) > 0;
      return attachRoot({
        anchor: backward ? anchorPts.end : anchorPts.start,
        focus: backward ? focusPts.start : focusPts.end,
      });
    };

    if (sel.kind === 'node' && sel.paths.length > 0) {
      const anchorPath = sel.anchorPath ?? sel.paths[0];
      const focusPath = sel.focusPath ?? sel.paths.at(-1);
      if (!anchorPath || !focusPath) return null;
      return projectSpanningRange(anchorPath, focusPath);
    }

    if (sel.kind === 'grid') {
      const anchorPath: Path = [
        ...sel.tablePath,
        sel.anchorCell[0],
        sel.anchorCell[1],
      ];
      const focusPath: Path = [
        ...sel.tablePath,
        sel.focusCell[0],
        sel.focusCell[1],
      ];
      return projectSpanningRange(anchorPath, focusPath);
    }

    return null;
  };

  return {
    checkPhysics: (checkOptions?: PhysicsCheckOptions): PhysicsCheckReport => {
      if (!state.physicsMonitor) {
        throw new Error('Physics monitor is not attached.');
      }
      return state.physicsMonitor.check(checkOptions);
    },
    exportCrashCapsule: (
      capsuleOptions?: CrashCapsuleOptions
    ): CrashCapsuleV1 =>
      crashCapsule.exportCapsule(
        valueGet(editor),
        getSelection(),
        capsuleOptions
      ),
    getBlockText: (index: number): string | null => {
      const children = childrenGet(editor, root);
      if (index < 0 || index >= children.length) return null;
      return collectNodeText(children[index], editor.state.schema);
    },
    getBlockTexts: (): string[] =>
      childrenGet(editor, root).map((child) =>
        collectNodeText(child, editor.state.schema)
      ),
    getDOMPhaseSchedulerDiagnostics: () => null,
    getDOMSelection: (): Range | null => resolveDOMSelectionRange(),
    getElementByPath: (path: Path): HTMLElement | null =>
      resolveElementByPath(editable, editor, slotView, path, root),
    getExternalTextMetrics: () => {
      const fn = (
        editable as unknown as Record<symbol, (() => unknown) | undefined>
      )[Symbol.for('platejs.vnext.getExternalTextMetrics')];
      return typeof fn === 'function' ? fn() : null;
    },
    getHistory: () => {
      const snap = historySnapshot(editor);
      return {
        redos: snap?.redos ? [...snap.redos] : [],
        undos: snap?.undos ? [...snap.undos] : [],
      };
    },
    getInputState: () => {
      const sel = selectionGet(editor);
      let modelOwnedDOMCoverageSelection = false;
      if (isRangeSelection(sel)) {
        const isPointInCoverage = (pt: Point): boolean => {
          if (pt.path.length === 0) return false;
          const blockIdx = pt.path[0];
          const blockEl = slotView.getBlockElement(blockIdx);
          if (!blockEl) return slotView.isVirtualized;
          if (
            blockEl.getAttribute('data-foreign-surface') === 'external-text' ||
            blockEl.querySelector('[data-foreign-surface="external-text"]') !==
              null ||
            blockEl.hasAttribute('data-editor-dom-coverage-boundary') ||
            blockEl.querySelector('[data-editor-dom-coverage-boundary]') !==
              null
          ) {
            return true;
          }
          return false;
        };
        if (isPointInCoverage(sel.anchor) || isPointInCoverage(sel.focus)) {
          modelOwnedDOMCoverageSelection = true;
        } else if (sel.anchor.path[0] !== sel.focus.path[0]) {
          const minBlock = Math.min(
            sel.anchor.path[0] ?? 0,
            sel.focus.path[0] ?? 0
          );
          const maxBlock = Math.max(
            sel.anchor.path[0] ?? 0,
            sel.focus.path[0] ?? 0
          );
          for (const entry of foreignSurfaces.entries()) {
            if (entry.kind !== 'external-text') continue;
            const blockHost = entry.element.closest<EditorDomElement>(
              ':scope [data-editor-node="element"]'
            );
            const idx =
              typeof blockHost?.__edBlockIdx === 'number'
                ? blockHost.__edBlockIdx
                : entry.path?.[0];
            if (idx !== undefined && idx >= minBlock && idx <= maxBlock) {
              modelOwnedDOMCoverageSelection = true;
              break;
            }
          }
          if (!modelOwnedDOMCoverageSelection && slotView.isVirtualized) {
            for (let i = minBlock; i <= maxBlock; i += 1) {
              if (!slotView.getBlockElement(i)) {
                modelOwnedDOMCoverageSelection = true;
                break;
              }
            }
          }
        }
      }
      return {
        activeIntent: state.isComposing ? 'composition' : null,
        isProjectingSelection: false,
        modelOwnedDOMCoverageSelection,
        modelOwnedTextInputGuard: 0,
        modelSelectionPreference: 'model-owned',
        pendingDOMSelectionImport: options.hasPendingDOMSelectionImport(),
        pendingNativeTextInputRepairOffset: null,
        pendingNativeTextInputRepairPathKey: null,
        preferModelSelection: false,
        recentTextInputRepairEcho: false,
        selectionChangeOrigin: null,
        selectionSource: 'dom-current',
      };
    },
    getKernelTrace: () => kernelTrace.get(),
    getLastCommit: () => summarizeCommit(editor.lastCommit()),
    getLastPasteVersion: () => state.lastPasteVersion,
    getModelSelection: (): Selection | null => {
      const sel = selectionGet(editor);
      if (!sel) return null;
      const readPointRoot = (point?: {
        readonly root?: string;
      }): string | undefined => point?.root;
      const rawSelRoot =
        'root' in sel && typeof sel.root === 'string'
          ? sel.root
          : isRangeSelection(sel)
            ? (readPointRoot(sel.anchor) ?? readPointRoot(sel.focus))
            : undefined;
      const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      const viewRoot = root === 'main' ? undefined : root;
      if (selRoot !== viewRoot) return null;
      return sel;
    },
    getNodeKey: (path: Path): string | null => {
      const key = plateNodeKey(editor, path, root);
      return key === null ? null : String(key);
    },
    getPathByNodeKey: (nodeKey: NodeKey): Path | null =>
      findPathByNodeKey(editor, nodeKey, childrenGet(editor, root), root),
    getPhysicsViolations: (): PhysicsViolation[] =>
      state.physicsMonitor?.getViolations() ?? [],
    getProjectedNativeAffordanceMatrix: () =>
      getProjectedNativeAffordanceMatrix(),
    getSelection,
    getSelectionRoot: (): string | undefined => {
      const sel = selectionGet(editor);
      if (!sel) return undefined;
      const rawSelRoot =
        sel.kind === 'multi-range'
          ? resolveSelectionRoot(sel.ranges[0])
          : resolveSelectionRoot(sel);
      const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      const viewRoot = root === 'main' ? undefined : root;
      return selRoot === viewRoot ? selRoot : undefined;
    },
    getText: (path?: Path): string => {
      if (path && path.length > 0) {
        const node = nodeGet(editor, path, root);
        return node ? collectNodeText(node, editor.state.schema) : '';
      }
      return childrenGet(editor, root)
        .map((child) => collectNodeText(child, editor.state.schema))
        .join('');
    },
    getValue: () => {
      const rawSession = EDITOR_INTERNALS.get(editor)?.getRawSession();
      if (rawSession && !rawSession.destroyed) {
        return rawSession.value();
      }
      return valueGet(editor);
    },
    getViewSelection: () => readSharedViewSelection(editor),
    resolveDOMPoint: (point: Point): readonly [Node, number] | null =>
      toDOMPoint(slotView, point, null, getBlock),
    resolveRangeAnchor: (id: string): Range | null => {
      const anchorHandle = state.rangeAnchors.get(id);
      return anchorHandle ? cloneRange(anchorHandle.read()) : null;
    },
  };
}
