import type React from 'react';

import {
  type Commit,
  DOMHostPort,
  type Editor,
  type Path,
  type Point,
  type TextSelection,
  blockAt,
  selectionGet,
} from '../../../core';
import type { MountedEditorHandle } from '../../../dom';
import type { DOMSelectionPoints } from '../../../dom/selection-writes';
import type { PaginationViewportBridge } from '../../../react/pagination-bridge';
import {
  type CompiledStructuralDecorations,
  findHiddenBoundaryInRegistry,
  type HiddenBoundaryEntry,
  type HiddenBoundaryRegistry,
  normalizeRoot,
} from '../../../react/plate-view-lazy-shared';
import type {
  ExternalTextBridgeLike,
  ResolvedViewProps,
} from '../../../react/plate-view-shared';
import type { BoundWidgetConfig } from '../../../react/widgets';

export interface UnmountedBoundaryControllerContext {
  readonly compiledDecorationsRef: React.RefObject<CompiledStructuralDecorations | null>;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly externalTextRuntime: ExternalTextBridgeLike | null;
  readonly getContractDisposed: () => boolean;
  readonly getLiveWidgetMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>;
  readonly getSuppressProjectedSelChange: () => boolean;
  readonly handle: MountedEditorHandle;
  readonly hiddenBoundaryRegistry: HiddenBoundaryRegistry;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly isPagedVirtualized: boolean;
  readonly normViewRoot: string | undefined;
  readonly pagedWidgetPinsRef: React.RefObject<Set<number>>;
  readonly paginationBridgeRef: React.RefObject<PaginationViewportBridge | null>;
  readonly propsRef: React.RefObject<ResolvedViewProps>;
  readonly resolvedScrollContainer: HTMLElement | null | undefined;
  readonly root: string | undefined;
  readonly setSuppressProjectedSelChange: (next: boolean) => void;
  readonly viewRootKey: string;
}

export interface UnmountedBoundaryController {
  readonly cleanup: () => void;
  readonly clearViewportBackedSelectionState: () => void;
  readonly handleCommit: (commit: Commit) => void;
  readonly nominateRenderContractSelection: () => void;
  readonly projectVisibleSelectionForUnmounted: () => void;
  readonly resetOmittedChildren: () => void;
  readonly resolveMainOwnerBlockIndex: (childRoot: string) => number | null;
  readonly shouldGuardProjectedSelection: (
    domSel: globalThis.Selection | null
  ) => boolean;
  readonly syncSelectionPins: (nextIndices: readonly number[]) => void;
}

interface UnmountedBoundaryDragState {
  anchor: Point;
  lastX: number;
  lastY: number;
  moved: boolean;
  shift: boolean;
  startX: number;
  startY: number;
}

interface UnmountedBoundaryPendingMaterialize {
  anchor: Point;
  expiresAt: number;
  focus: Point;
}

export interface UnmountedBoundarySharedState {
  activeNonShift: boolean;
  activeTouch: boolean;
  drag: UnmountedBoundaryDragState | null;
  forceViewport: boolean;
  pendingMat: UnmountedBoundaryPendingMaterialize | null;
  preferPinned: boolean;
  projectedSel: DOMSelectionPoints | 'caret' | 'viewport' | null;
  recentTouchEndUntil: number;
  shiftPreferredX: number | null;
}

export interface UnmountedBoundaryEnv {
  readonly ac: AbortController;
  readonly ctx: UnmountedBoundaryControllerContext;
  readonly deferFrame: (fn: () => void) => void;
  readonly doc: Document;
  readonly findBoundary: (p: Path) => HiddenBoundaryEntry | null;
  readonly getBlock: (i: number) => ReturnType<typeof blockAt>;
  readonly isDisposed: () => boolean;
  readonly isVirtualized: () => boolean;
  readonly on: (
    target: EventTarget | null | undefined,
    type: string,
    fn: (ev: any) => void,
    passive?: boolean
  ) => void;
  readonly readSel: () => TextSelection | null;
  readonly revealBlock: (idx: number) => void;
  readonly selAt: (anchor: Point, focus: Point) => TextSelection;
  readonly select: (anchor: Point, focus: Point, origin?: string) => unknown;
}

export interface UnmountedBoundaryProjection {
  readonly applyNative: (
    a: readonly [Node, number],
    f: readonly [Node, number],
    backward: boolean
  ) => globalThis.Selection | null;
  readonly clearViewportBackedSelectionState: () => void;
  readonly filteredCopyText: () => string | null;
  readonly flushMaterialize: () => void;
  readonly fullyMounted: (sel: TextSelection, virtualized: boolean) => boolean;
  readonly hasUnmountedBetween: (a: Point, f: Point) => boolean;
  readonly materialize: (
    anchor: Point,
    focus: Point,
    boundary: HiddenBoundaryEntry | null
  ) => void;
  readonly projectVisibleSelectionForUnmounted: () => void;
  readonly resetProjection: (owner?: number | null) => void;
  readonly resolveMainOwnerBlockIndex: (childRoot: string) => number | null;
  readonly resolveMountedDOM: (pt: Point) => readonly [Node, number] | null;
  readonly shouldGuardProjectedSelection: (
    domSel: globalThis.Selection | null
  ) => boolean;
  readonly syncSelectionPins: (next: readonly number[]) => void;
}

export const SKIP_OMITTED = new Set(['table', 'table-row', 'tr', 'tableRow']);

export const INPUT_KIND: Record<string, 'break' | 'delete' | 'insert'> = {
  deleteByCut: 'delete',
  deleteContentBackward: 'delete',
  deleteContentForward: 'delete',
  insertLineBreak: 'break',
  insertParagraph: 'break',
  insertText: 'insert',
};

export const HIDDEN_EDGE_SEL =
  '[data-editor-dom-coverage-boundary],[data-editor-hidden-slot="true"],[data-foreign-surface],[contenteditable="false"]';

export function measureCaretRect(doc: Document, node: Node, offset: number) {
  try {
    const r = doc.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    const rect = r.getClientRects()[0] ?? r.getBoundingClientRect();
    return rect && (rect.height || rect.width || rect.left) ? rect : null;
  } catch {
    return null;
  }
}

export function syncPinSet(
  handle: MountedEditorHandle,
  prev: Set<number>,
  nextIndices: readonly number[],
  reason: 'selection' | 'widget'
) {
  const next = new Set(nextIndices);
  for (const i of prev) {
    if (!next.has(i)) {
      handle.unpinBlock?.(i, reason);
      prev.delete(i);
    }
  }
  for (const i of next) {
    if (!prev.has(i)) {
      handle.pinBlock?.(i, reason);
      prev.add(i);
    }
  }
}

export function consume(ev: Event, immediate = true) {
  // native-override: model owns selection, navigation, edits, and copy across unmounted or hidden boundaries
  ev.preventDefault();
  if (immediate) ev.stopImmediatePropagation();
}

export function createUnmountedBoundaryEnv(
  ctx: UnmountedBoundaryControllerContext
): UnmountedBoundaryEnv {
  const { editor, el, hiddenBoundaryRegistry, normViewRoot } = ctx;
  const doc = el.ownerDocument;
  const ac = new AbortController();
  const isDisposed = () => ac.signal.aborted || ctx.getContractDisposed();
  const selAt = (anchor: Point, focus: Point): TextSelection => ({
    anchor,
    focus,
    kind: 'text',
    ...(normViewRoot !== undefined && { root: normViewRoot }),
  });

  return {
    ac,
    ctx,
    deferFrame: (fn) => {
      const run = () =>
        !isDisposed() && setTimeout(() => !isDisposed() && fn(), 0);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(run);
      } else {
        run();
      }
    },
    doc,
    findBoundary: (p) =>
      findHiddenBoundaryInRegistry(hiddenBoundaryRegistry, p),
    getBlock: (i) => blockAt(editor, i, normViewRoot),
    isDisposed,
    isVirtualized: () =>
      el.getAttribute('data-editor-virtualized') === 'true' ||
      el.getAttribute('data-editor-paged-virtualized') === 'true',
    on: (target, type, fn, passive = false) =>
      target?.addEventListener(type, fn, {
        capture: true,
        passive,
        signal: ac.signal,
      }),
    readSel: () => {
      const s = selectionGet(editor);
      return s?.kind === 'text' && normalizeRoot(s.root) === normViewRoot
        ? s
        : null;
    },
    revealBlock: (idx) => {
      editor.getPort(DOMHostPort)?.reveal?.([idx]);
    },
    selAt,
    select: (anchor, focus, origin = 'dom:selection') =>
      editor.tx((tx) => tx.setSelection(selAt(anchor, focus)), {
        origin,
        save: false,
      }),
  };
}
