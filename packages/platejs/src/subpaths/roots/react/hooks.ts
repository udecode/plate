import {
  useContext,
  useMemo,
  type MouseEventHandler,
  useRef,
  useCallback,
  useEffect,
  type MouseEvent as ReactMouseEvent,
  useSyncExternalStore,
} from 'react';

import type { ElementNode, Selection } from '../../../core';
import { nodeKey as plateNodeKey, selectionGet } from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { resolveParkedViewCaret } from '../../../core/view-carets';
import { recordFocusedRootEditable } from '../../../dom/roots/normalize';
import { saveRootSelection } from '../../../dom/roots/state';
import { clearDOMSelection } from '../../../dom/selection-writes';
import {
  useEditorPresentation,
  type EditorPresentationAreasSnapshot,
} from '../../../react/context';
import {
  useCaretView,
  type EditorRootAreas,
  useContextOrControllerEditor,
} from '../../../react/controller';
import {
  isObj,
  setLastFocusedEditor,
  subscribeDomRuntime,
  NOOP,
} from '../../../react/dom-state';
import {
  writeSelectionToMountedEditable,
  resolveLineEdgePointInEditable,
  getSavedRootSelection,
  clampSelectionToRoot,
  getRootBoundaryPoint,
  getMountedRootView,
} from '../../../react/plate-view-lazy-shared';
import {
  ElementContext,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../../react/primitives';
import {
  resolveOptionalTargetEditor,
  resolvePresentationForEditor,
  EMPTY_ROOT_AREAS_SNAPSHOT,
  sameRootAreasSnapshot,
} from '../../../react/refs';
import type { Editor } from '../../../react/types';
import { DEFAULT_CHILD_ROOT_SLOT } from '../../nodes/react/hooks';

/** Resolves the scoped child root key for a nested editable slot on an element. */
export function useChildRoot(
  element?: ElementNode | null,
  slot: string = DEFAULT_CHILD_ROOT_SLOT
): string {
  const ctx = useContext(ElementContext);
  const editor = useCoreOptionalEditor();
  const targetElement = element ?? ctx?.element;
  const nodeKey =
    (targetElement && editor
      ? plateNodeKey(editor, targetElement, ctx?.root)
      : null) ??
    ctx?.nodeKey ??
    null;

  return useMemo(() => {
    if (!targetElement) {
      throw new Error(
        '`useChildRoot` must receive an element or be used inside an element renderer.'
      );
    }
    const rawChildRoots = targetElement.childRoots;
    const childRoots = isObj(rawChildRoots) ? rawChildRoots : null;
    const rawContentRoots = (targetElement as Record<string, unknown>)
      .contentRoots;
    const contentRoots = isObj(rawContentRoots) ? rawContentRoots : null;
    const explicit =
      childRoots &&
      Object.hasOwn(childRoots, slot) &&
      typeof childRoots[slot] === 'string'
        ? childRoots[slot]
        : contentRoots &&
            Object.hasOwn(contentRoots, slot) &&
            typeof contentRoots[slot] === 'string'
          ? contentRoots[slot]
          : slot === DEFAULT_CHILD_ROOT_SLOT &&
              typeof targetElement.childRoot === 'string'
            ? targetElement.childRoot
            : null;
    if (explicit) {
      if (explicit === 'main') {
        throw new Error(
          'A child content root cannot target the primary document.'
        );
      }
      return explicit;
    }
    if (!nodeKey) {
      throw new Error(
        '`useChildRoot` needs an element node key when no explicit child root key exists.'
      );
    }
    return `core:child:${String(nodeKey)}:${slot}`;
  }, [nodeKey, slot, targetElement]);
}

/** Options controlling enablement and selection behavior for root chrome handlers. */
export interface UseRootChromeOptions {
  readonly disabled?: boolean;
  readonly selection?: 'end' | 'restore';
}

/** Event handler props and root identifier returned by useRootChrome. */
export interface RootChromeController {
  readonly props: {
    readonly 'data-editor-root-chrome'?: string;
    readonly onMouseDownCapture: MouseEventHandler<HTMLElement>;
    readonly onMouseMoveCapture: MouseEventHandler<HTMLElement>;
    readonly onMouseUpCapture: MouseEventHandler<HTMLElement>;
  };
  readonly root: string | undefined;
}

function attachBlankPressWindowListeners(
  win: Window,
  onWinMove: (ev: MouseEvent) => void,
  onWinUp: () => void
): () => void {
  win.addEventListener('mousemove', onWinMove, true);
  win.addEventListener('mouseup', onWinUp, false);
  return () => {
    win.removeEventListener('mousemove', onWinMove, true);
    win.removeEventListener('mouseup', onWinUp, false);
  };
}

/** Creates pointer capture handlers so clicking blank root chrome focuses the target root. */
export function useRootChrome<const TRoot extends string = string>(
  root?: TRoot,
  { disabled = false, selection = 'restore' }: UseRootChromeOptions = {}
): RootChromeController {
  if (root === 'main') {
    throw new Error('Omit root to create chrome for the primary document.');
  }
  const editor = useCaretView(root ?? 'main');
  const targetRootKey = root ?? 'main';
  const pendingBlankPressRef = useRef<{
    cleanup: (() => void) | null;
    dragged: boolean;
    editable: HTMLElement;
    startX: number;
    startY: number;
  } | null>(null);

  const clearPendingBlankPress = useCallback(() => {
    const pending = pendingBlankPressRef.current;
    if (!pending) return;
    pending.cleanup?.();
    pendingBlankPressRef.current = null;
  }, []);

  useEffect(() => clearPendingBlankPress, [clearPendingBlankPress]);

  const focusAndPlaceSelection = useCallback(
    (editable: HTMLElement, nextSel: Selection | null) => {
      editable.focus({ preventScroll: true });
      if (!editor) return;
      setLastFocusedEditor(editor);
      recordFocusedRootEditable(editor, targetRootKey, editable);
      if (nextSel) {
        editor.tx(
          (tx) => {
            tx.setSelection(nextSel);
          },
          { origin: 'input:root-chrome', save: false }
        );
        saveRootSelection(editor, targetRootKey, nextSel);
        writeSelectionToMountedEditable(
          editor,
          targetRootKey,
          editable,
          nextSel
        );
      }
    },
    [editor, targetRootKey]
  );

  const onMouseDownCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      clearPendingBlankPress();
      if (disabled || event.defaultPrevented || event.button !== 0) return;
      const rawTarget = event.target;
      const target =
        rawTarget instanceof Element
          ? rawTarget
          : rawTarget instanceof Node
            ? rawTarget.parentElement
            : null;
      if (
        !target ||
        target.closest(
          'button, input, textarea, select, a, [role="button"], [data-foreign-surface], [data-editor-foreign-surface], [data-editor-root-chrome-ignore="true"]'
        )
      ) {
        return;
      }
      const candidates = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>('[data-editor-root]')
      );
      const editable =
        candidates.find(
          (el) => el.getAttribute('data-editor-root') === targetRootKey
        ) ??
        candidates[0] ??
        null;
      if (!editable) return;
      const nearestEditor = target.closest('[data-editor="true"]');
      if (nearestEditor && nearestEditor !== editable) return;

      const normRoot = targetRootKey === 'main' ? undefined : targetRootKey;

      if (editable.contains(target)) {
        if (target === editable && editable.children.length > 0) {
          let minTop = Infinity;
          let maxBottom = -Infinity;
          for (const child of Array.from(editable.children)) {
            const r = child.getBoundingClientRect();
            if (r.height > 0 || r.width > 0) {
              if (r.top < minTop) minTop = r.top;
              if (r.bottom > maxBottom) maxBottom = r.bottom;
            }
          }
          if (
            Number.isFinite(minTop) &&
            Number.isFinite(maxBottom) &&
            (event.clientY < minTop || event.clientY > maxBottom)
          ) {
            // native-override: suppress native caret jump when pressing blank padding outside content bounds before drag check
            event.preventDefault();
            const domSel = editable.ownerDocument.getSelection();
            if (domSel && domSel.rangeCount > 0) {
              clearDOMSelection(domSel);
            }
            const win = editable.ownerDocument.defaultView;
            const state = {
              cleanup: null as (() => void) | null,
              dragged: false,
              editable,
              startX: event.clientX,
              startY: event.clientY,
            };
            const onWinMove = (ev: MouseEvent) => {
              if (
                Math.hypot(
                  ev.clientX - state.startX,
                  ev.clientY - state.startY
                ) > 4
              ) {
                state.dragged = true;
              }
            };
            const onWinUp = () => {
              if (pendingBlankPressRef.current === state) {
                clearPendingBlankPress();
              }
            };
            if (win) {
              state.cleanup = attachBlankPressWindowListeners(
                win,
                onWinMove,
                onWinUp
              );
            }
            pendingBlankPressRef.current = state;
          }
        }
        return;
      }

      // native-override: prevent browser focus blur onto non-focusable chrome and suppress cross-boundary drag selection
      event.preventDefault();
      const editableRect = editable.getBoundingClientRect();
      let nextSel: Selection | null = null;
      if (editor) {
        if (
          editableRect.height > 0 &&
          event.clientY >= editableRect.top &&
          event.clientY <= editableRect.bottom
        ) {
          const pt = resolveLineEdgePointInEditable(
            editor,
            targetRootKey,
            editable,
            event.clientX,
            event.clientY
          );
          if (pt) {
            nextSel = {
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(normRoot !== undefined ? { root: normRoot } : {}),
            };
          }
        } else {
          if (selection === 'restore') {
            const saved =
              resolveParkedViewCaret(editor) ??
              selectionGet(editor) ??
              getSavedRootSelection(editor, targetRootKey);
            nextSel = clampSelectionToRoot(editor, targetRootKey, saved);
          }
          if (!nextSel) {
            const endPt = getRootBoundaryPoint(editor, targetRootKey, 'end');
            if (endPt) {
              nextSel = {
                anchor: endPt,
                focus: endPt,
                kind: 'text',
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              };
            }
          }
        }
      }
      focusAndPlaceSelection(editable, nextSel);
    },
    [
      clearPendingBlankPress,
      disabled,
      editor,
      focusAndPlaceSelection,
      selection,
      targetRootKey,
    ]
  );

  const onMouseMoveCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      const pending = pendingBlankPressRef.current;
      if (!pending) return;
      if (
        Math.hypot(
          event.clientX - pending.startX,
          event.clientY - pending.startY
        ) > 4
      ) {
        pending.dragged = true;
        clearPendingBlankPress();
      }
    },
    [clearPendingBlankPress]
  );

  const onMouseUpCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      const pending = pendingBlankPressRef.current;
      if (!pending) return;
      const wasDragged =
        pending.dragged ||
        Math.hypot(
          event.clientX - pending.startX,
          event.clientY - pending.startY
        ) > 4;
      const { editable } = pending;
      clearPendingBlankPress();
      if (wasDragged || !editor) return;
      const normRoot = targetRootKey === 'main' ? undefined : targetRootKey;
      const pt = resolveLineEdgePointInEditable(
        editor,
        targetRootKey,
        editable,
        event.clientX,
        event.clientY
      );
      const nextSel: Selection | null = pt
        ? {
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(normRoot !== undefined ? { root: normRoot } : {}),
          }
        : null;
      focusAndPlaceSelection(editable, nextSel);
    },
    [clearPendingBlankPress, editor, focusAndPlaceSelection, targetRootKey]
  );

  return useMemo(
    () => ({
      props: {
        ...(root ? { 'data-editor-root-chrome': root } : {}),
        onMouseDownCapture,
        onMouseMoveCapture,
        onMouseUpCapture,
      },
      root,
    }),
    [onMouseDownCapture, onMouseMoveCapture, onMouseUpCapture, root]
  );
}

/** Subscribes to the active editor's primary status, standalone roots, and nested views. */
export function useEditorRootAreas(
  explicitEditor?: unknown
): EditorRootAreas & {
  readonly presentation: object | null;
} {
  const ctxEditor = useContextOrControllerEditor();
  const ctxPresentation = useEditorPresentation();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const subscribeBinding = useCallback(
    (onStoreChange: () => void) => {
      const unsubs: Array<() => void> = [];
      const seen = new Set<Editor>();
      for (
        let cur = target;
        cur && !seen.has(cur);
        cur = (EDITOR_INTERNALS.get(cur)?.parentEditor as Editor | null) ?? null
      ) {
        seen.add(cur);
        unsubs.push(subscribeDomRuntime(cur, onStoreChange));
      }
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [target]
  );
  const getBoundPresentation = useCallback(
    () => resolvePresentationForEditor(target, ctxPresentation),
    [ctxPresentation, target]
  );
  const presentationStore = useSyncExternalStore(
    subscribeBinding,
    getBoundPresentation,
    getBoundPresentation
  );
  const cacheRef = useRef<EditorPresentationAreasSnapshot>(
    EMPTY_ROOT_AREAS_SNAPSHOT
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      presentationStore ? presentationStore.subscribe(onStoreChange) : NOOP,
    [presentationStore]
  );

  const getSnapshot = useCallback((): EditorPresentationAreasSnapshot => {
    if (!target || !presentationStore) {
      return EMPTY_ROOT_AREAS_SNAPSHOT;
    }
    const next = presentationStore.readSnapshot(target);
    if (sameRootAreasSnapshot(cacheRef.current, next)) {
      return cacheRef.current;
    }
    const frozen: EditorPresentationAreasSnapshot = Object.freeze({
      isPrimaryForRoot: next.isPrimaryForRoot,
      standaloneRoots: Object.freeze([...next.standaloneRoots]),
    });
    cacheRef.current = frozen;
    return frozen;
  }, [presentationStore, target]);

  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_ROOT_AREAS_SNAPSHOT
  );

  const nestedView = useCallback(
    (rootName: string): Editor | null => {
      if (!target) return null;
      const inPresentation = presentationStore?.getNestedView(rootName) ?? null;
      if (inPresentation) return inPresentation;
      if (snapshot.standaloneRoots.includes(rootName)) return null;
      return getMountedRootView(target, rootName);
    },
    [presentationStore, snapshot.standaloneRoots, target]
  );

  return useMemo(
    () =>
      Object.freeze({
        isPrimaryForRoot: snapshot.isPrimaryForRoot,
        presentation: presentationStore?.identity ?? null,
        nestedView,
        standaloneRoots: snapshot.standaloneRoots,
      }),
    [nestedView, presentationStore, snapshot]
  );
}
