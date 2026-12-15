import type { Point, RootKey } from '../..';
import type { PliteViewBoundaryOwner } from './content-root-owners';
import type { EditableDOMRuntime } from './editable-dom-runtime';

export type RootInteractionDragEndpoint = {
  affinity?: 'backward' | 'forward';
  isDOMCoverageBoundary: boolean;
  owner?: PliteViewBoundaryOwner | null;
  point: Point;
  root: RootKey;
};

export type PendingProjectedDrag<TEditor = unknown> = {
  browserOwned: boolean;
  cancel: () => void;
  clientX: number;
  clientY: number;
  editableElement: HTMLElement | null;
  editor: TEditor;
  endpoint: RootInteractionDragEndpoint;
  finish: () => void;
  ownerDocument: Document;
  /**
   * Whether the drag holds a model selection the set law settled. WebKit runs
   * its own drag selection after a cancelled mousemove, so the drag projects
   * until release and then draws its selection again.
   */
  ownsSettledSelection: boolean;
  runtime: EditableDOMRuntime | undefined;
  wroteViewSelection: boolean;
  releaseCleanup: () => void;
};

const PENDING_PROJECTED_DRAGS = new WeakMap<Document, PendingProjectedDrag>();

export const getPendingProjectedDrag = <TEditor = unknown>(
  ownerDocument: Document
): PendingProjectedDrag<TEditor> | null =>
  (PENDING_PROJECTED_DRAGS.get(ownerDocument) as
    | PendingProjectedDrag<TEditor>
    | undefined) ?? null;

export const setPendingProjectedDrag = <TEditor = unknown>(
  ownerDocument: Document,
  projectedDrag: PendingProjectedDrag<TEditor> | null
): void => {
  if (projectedDrag) {
    PENDING_PROJECTED_DRAGS.set(ownerDocument, projectedDrag);
  } else {
    PENDING_PROJECTED_DRAGS.delete(ownerDocument);
  }
};

export const finishPendingProjectedDrag = <TEditor = unknown>(
  projectedDrag: PendingProjectedDrag<TEditor>
): void => {
  projectedDrag.releaseCleanup();
  projectedDrag.finish();
  if (getPendingProjectedDrag(projectedDrag.ownerDocument) === projectedDrag) {
    PENDING_PROJECTED_DRAGS.delete(projectedDrag.ownerDocument);
  }
};

export const cancelPendingProjectedDrag = <TEditor = unknown>(
  projectedDrag: PendingProjectedDrag<TEditor>
): void => {
  projectedDrag.releaseCleanup();
  if (getPendingProjectedDrag(projectedDrag.ownerDocument) !== projectedDrag) {
    return;
  }
  PENDING_PROJECTED_DRAGS.delete(projectedDrag.ownerDocument);
  projectedDrag.cancel();
};

export const clearPendingProjectedDragForEditor = (
  ownerDocument: Document,
  editor: unknown
): void => {
  const pending = PENDING_PROJECTED_DRAGS.get(ownerDocument);

  if (
    !pending ||
    (pending.editor !== editor && pending.runtime?.editor !== editor)
  ) {
    return;
  }
  cancelPendingProjectedDrag(pending);
};

export const attachProjectedDragReleaseListeners = <TEditor = unknown>(
  projectedDrag: PendingProjectedDrag<TEditor>,
  rootElement: HTMLElement
): (() => void) => {
  const ownerDoc = rootElement.ownerDocument;
  const ownerWin = ownerDoc.defaultView;
  const release = () => {
    if (getPendingProjectedDrag(ownerDoc) === projectedDrag) {
      finishPendingProjectedDrag(projectedDrag);
    }
  };

  ownerDoc.addEventListener('mouseup', release);
  ownerWin?.addEventListener('blur', release);

  return () => {
    ownerDoc.removeEventListener('mouseup', release);
    ownerWin?.removeEventListener('blur', release);
  };
};

export const onNextPress = (
  rootElement: HTMLElement,
  run: () => void
): (() => void) => {
  const ownerDoc = rootElement.ownerDocument;
  let active = true;
  const cancel = () => {
    if (!active) return;
    active = false;
    ownerDoc.removeEventListener('mousedown', next, true);
  };
  const next = () => {
    cancel();
    run();
  };

  // Register directly on ownerDoc (not the shared hub) so DOM EventTarget dispatch
  // guarantees `next` never fires during the currently dispatching mousedown when
  // React attaches capture delegation on `document` (e.g. Next.js hydrateRoot(document)).
  ownerDoc.addEventListener('mousedown', next, true);

  return cancel;
};
