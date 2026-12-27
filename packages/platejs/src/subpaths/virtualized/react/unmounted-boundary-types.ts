import type React from 'react';

import {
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
import {
  findHiddenBoundaryInRegistry,
  type HiddenBoundaryRegistry,
  normalizeRoot,
} from '../../../react/plate-view-lazy-shared';
import type {
  ExternalTextBridgeLike,
  ResolvedViewProps,
} from '../../../react/plate-view-shared';
import type { BoundWidgetConfig } from '../../../react/widgets';

export interface UnmountedBoundaryControllerContext {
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
  readonly normViewRoot: string | undefined;
  readonly propsRef: React.RefObject<ResolvedViewProps>;
  readonly resolvedScrollContainer: HTMLElement | null | undefined;
  readonly root: string | undefined;
  readonly setSuppressProjectedSelChange: (next: boolean) => void;
  readonly viewRootKey: string;
}

export interface UnmountedBoundarySharedState {
  activeNonShift: boolean;
  activeTouch: boolean;
  drag: {
    anchor: Point;
    lastX: number;
    lastY: number;
    moved: boolean;
    shift: boolean;
    startX: number;
    startY: number;
  } | null;
  forceViewport: boolean;
  pendingMat: { anchor: Point; expiresAt: number; focus: Point } | null;
  preferPinned: boolean;
  projectedSel: DOMSelectionPoints | 'caret' | 'viewport' | null;
  recentTouchEndUntil: number;
  shiftPreferredX: number | null;
}

export type UnmountedBoundaryEnv = ReturnType<
  typeof createUnmountedBoundaryEnv
>;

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
) {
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
    deferFrame: (fn: () => void) => {
      const run = () =>
        !isDisposed() && setTimeout(() => !isDisposed() && fn(), 0);
      const raf = globalThis.requestAnimationFrame;
      if (typeof raf === 'function') raf(run);
      else run();
    },
    doc,
    findBoundary: (p: Path) =>
      findHiddenBoundaryInRegistry(hiddenBoundaryRegistry, p),
    getBlock: (i: number) => blockAt(editor, i, normViewRoot),
    isDisposed,
    isVirtualized: () => el.getAttribute('data-editor-virtualized') === 'true',
    on: (
      target: EventTarget | null | undefined,
      type: string,
      fn: (ev: any) => void,
      passive = false
    ) =>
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
    revealBlock: (idx: number) => {
      editor.getPort(DOMHostPort)?.reveal?.([idx]);
    },
    selAt,
    select: (anchor: Point, focus: Point, origin = 'dom:selection') =>
      editor.tx((tx) => tx.setSelection(selAt(anchor, focus)), {
        origin,
        save: false,
      }),
  };
}
