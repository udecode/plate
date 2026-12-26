import React, {
  type RefObject,
  useEffect,
  useContext,
  useCallback,
  useState,
  useMemo,
} from 'react';

import {
  type Editor as CoreEditor,
  HistoryReplayPort,
  type Selection,
  isEditorViewing,
  selectionGet,
} from '../../../core';
import { isHotkey, isComposingKeyEvent } from '../../../dom';
import { recordFocusedRootEditable } from '../../../dom/roots/normalize';
import {
  getMountedRootKeys,
  subscribeMountedRoots,
} from '../../../dom/roots/state';
import { useContextOrControllerEditor } from '../../../react/controller';
import {
  useLatestRef,
  subscribeOptionalEditor,
  NOOP,
  useStore,
  EDITOR_DOM_RUNTIME,
  setLastFocusedEditor,
} from '../../../react/dom-state';
import {
  getMountedRootEditable,
  getLastFocusedRootEditable,
  getSavedRootSelection,
  clampSelectionToRoot,
  writeSelectionToMountedEditable,
} from '../../../react/plate-view-lazy-shared';
import { EditorReadOnlyContext } from '../../../react/plate-view-shared';
import { resolveOptionalTargetEditor } from '../../../react/refs';
import { useCachedExternalStore } from '../../../react/selectors';
import {
  shouldHandleShortcut,
  isNativeTextControlTarget,
  hasOpenBlockingOverlay,
  matchShortcut,
} from '../../../react/shortcuts';
import {
  subscribeEditorViewState,
  getEditorReadOnlyState,
  getEditorViewingState,
} from '../../root/base';
import { getEditorHistoryPort } from './port';

/** Event payload emitted when undo or redo replays through editor history. */
export interface EditableHistoryReplayEvent {
  readonly direction: 'redo' | 'undo';
  readonly result?: {
    readonly reason?: unknown;
    readonly root?: string;
    readonly status: string;
    readonly [key: string]: unknown;
  };
}

/** Options controlling scope, enabled state, and replay callbacks for editor history hooks. */
export interface UseEditorHistoryOptions {
  readonly enabled?: boolean;
  readonly onReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly scope?: RefObject<HTMLElement | null>;
  readonly [key: string]: unknown;
}

function isHistoryReplayAccepted(result: unknown): boolean {
  if (typeof result === 'boolean') return result;
  if (result && typeof result === 'object' && 'status' in result) {
    const { status } = result as { readonly status?: unknown };
    return status === 'applied' || status === 'pending';
  }
  return false;
}

/** Binds global undo and redo keyboard shortcuts to the active editor. */
export function useGlobalHistoryShortcuts(
  options?: UseEditorHistoryOptions
): void {
  const explicitEditor = options?.editor as CoreEditor | null | undefined;
  const resolvedEditor = useContextOrControllerEditor(explicitEditor);
  const optionsRef = useLatestRef(options);
  const explicitTarget = options?.target as
    | {
        readonly canRedo?: () => boolean;
        readonly canUndo?: () => boolean;
        readonly redo?: () => unknown;
        readonly undo?: () => unknown;
      }
    | null
    | undefined;
  const hasHistoryTarget = Boolean(explicitTarget || resolvedEditor);

  useEffect(() => {
    if (
      options?.enabled === false ||
      !hasHistoryTarget ||
      typeof document === 'undefined'
    ) {
      return undefined;
    }
    const targetDoc =
      (options?.targetDocument as Document | ShadowRoot | null | undefined) ??
      undefined;
    const rawScope = options?.scope as
      | RefObject<HTMLElement | null>
      | HTMLElement
      | null
      | undefined;
    const scopeEl =
      rawScope && typeof rawScope === 'object' && 'current' in rawScope
        ? rawScope.current
        : rawScope;
    const target: EventTarget = targetDoc ?? scopeEl?.ownerDocument ?? document;
    const handleKeyDown = (rawEvent: Event) => {
      const event = rawEvent as KeyboardEvent;
      if (
        !shouldHandleShortcut(event, { allowInDialog: true }) ||
        isNativeTextControlTarget(event.target) ||
        (!optionsRef.current?.allowInOverlay &&
          (hasOpenBlockingOverlay(event.target, targetDoc) ||
            event
              .composedPath()
              .some(
                (el) =>
                  el instanceof HTMLElement &&
                  el.matches('[data-radix-popper-content-wrapper]')
              ) ||
            (resolvedEditor &&
              [...getMountedRootKeys(resolvedEditor)].some((root) => {
                const tree = getMountedRootEditable(
                  resolvedEditor,
                  root
                )?.getRootNode();
                return (
                  tree instanceof ShadowRoot &&
                  hasOpenBlockingOverlay(null, tree)
                );
              }))))
      ) {
        return;
      }
      const isRedo = isHotkey('Mod+Shift+z', event) || isHotkey('Mod+y', event);
      if (!isRedo && !isHotkey('Mod+z', event)) return;
      const customTarget = optionsRef.current?.target as
        | {
            readonly canRedo?: () => boolean;
            readonly canUndo?: () => boolean;
            readonly redo?: () => unknown;
            readonly undo?: () => unknown;
          }
        | null
        | undefined;
      const port =
        customTarget &&
        typeof customTarget.undo === 'function' &&
        typeof customTarget.redo === 'function'
          ? (customTarget as {
              readonly canRedo?: () => boolean;
              readonly canUndo?: () => boolean;
              readonly redo: () => unknown;
              readonly undo: () => unknown;
            })
          : getEditorHistoryPort(resolvedEditor);
      if (!port) return;
      const direction: 'redo' | 'undo' = isRedo ? 'redo' : 'undo';
      if (!(isRedo ? (port.canRedo?.() ?? true) : (port.canUndo?.() ?? true))) {
        return;
      }
      // native-override: route Mod+Z/Mod+Shift+Z to editor history instead of native input undo
      event.preventDefault();
      if (event.repeat) return;
      if (isHistoryReplayAccepted(port[direction]())) {
        optionsRef.current?.onReplay?.({ direction });
      }
    };
    target.addEventListener('keydown', handleKeyDown, Boolean(explicitTarget));
    return () =>
      target.removeEventListener(
        'keydown',
        handleKeyDown,
        Boolean(explicitTarget)
      );
  }, [
    explicitTarget,
    hasHistoryTarget,
    options?.enabled,
    options?.scope,
    options?.targetDocument,
    optionsRef,
    resolvedEditor,
  ]);
}

function getTopHistoryEntry(
  ed: CoreEditor,
  direction: 'redo' | 'undo'
):
  | {
      readonly selectionAfter?: { readonly root?: string } | null;
      readonly selectionBefore?: { readonly root?: string } | null;
      readonly steps?: ReadonlyArray<{
        readonly kind?: string;
        readonly name?: string;
        readonly root?: string;
      }>;
    }
  | undefined {
  const port = ed.getPort(HistoryReplayPort) as
    | {
        readonly toJSON?: () => {
          readonly redos?: readonly unknown[];
          readonly undos?: readonly unknown[];
        };
        readonly topEntry?: (d: 'redo' | 'undo') => unknown;
      }
    | undefined;
  if (!port) return undefined;
  if (port.topEntry) {
    return port.topEntry(direction) as
      | {
          readonly selectionAfter?: { readonly root?: string } | null;
          readonly selectionBefore?: { readonly root?: string } | null;
          readonly steps?: ReadonlyArray<{
            readonly kind?: string;
            readonly name?: string;
            readonly root?: string;
          }>;
        }
      | undefined;
  }
  const json = port.toJSON?.();
  const stack = direction === 'undo' ? json?.undos : json?.redos;
  if (!Array.isArray(stack) || stack.length === 0) return undefined;
  return stack.at(-1) as
    | {
        readonly selectionAfter?: { readonly root?: string } | null;
        readonly selectionBefore?: { readonly root?: string } | null;
        readonly steps?: ReadonlyArray<{
          readonly kind?: string;
          readonly name?: string;
          readonly root?: string;
        }>;
      }
    | undefined;
}

function isTopEntryVisibleInMountedRoots(
  ed: CoreEditor,
  direction: 'redo' | 'undo'
): boolean {
  const mountedRoots = getMountedRootKeys(ed);
  if (mountedRoots.size === 0) return true;
  const top = getTopHistoryEntry(ed, direction);
  if (!top) return true;
  const touchedRoots = new Set<string>();
  if (Array.isArray(top.steps)) {
    for (const step of top.steps) {
      if (step && typeof step === 'object') {
        touchedRoots.add(
          typeof step.root === 'string' && step.root.length > 0
            ? step.root
            : 'main'
        );
      }
    }
  }
  if (touchedRoots.size === 0) {
    const selRoot = top.selectionAfter?.root ?? top.selectionBefore?.root;
    if (typeof selRoot === 'string' && selRoot.length > 0) {
      touchedRoots.add(selRoot);
    } else {
      return true;
    }
  }
  for (const r of touchedRoots) {
    if (mountedRoots.has(r)) return true;
  }
  return false;
}

function getTopEntryTouchedRoots(
  ed: CoreEditor,
  direction: 'redo' | 'undo'
): ReadonlySet<string> | null {
  const top = getTopHistoryEntry(ed, direction);
  if (!top) return null;
  const touchedRoots = new Set<string>();
  if (Array.isArray(top.steps)) {
    for (const step of top.steps) {
      if (!step || typeof step !== 'object') continue;
      if (step.kind === 'setSelection' || step.kind === 'setMeta') {
        continue;
      }
      const rawRoot = step.root ?? step.name;
      touchedRoots.add(
        typeof rawRoot === 'string' && rawRoot.length > 0 ? rawRoot : 'main'
      );
    }
  }
  return touchedRoots;
}

function subscribeEditorHistoryChannels(
  editor: CoreEditor | null,
  onStoreChange: () => void
): () => void {
  const unsubEditor = subscribeOptionalEditor(editor, onStoreChange);
  const unsubMounted = editor
    ? subscribeMountedRoots(editor, onStoreChange)
    : undefined;
  const unsubViewState = editor
    ? subscribeEditorViewState(editor, onStoreChange)
    : undefined;
  const rawPort = editor?.getPort(HistoryReplayPort) as
    | { readonly subscribe?: (listener: () => void) => () => void }
    | undefined;
  const apiPort = getEditorHistoryPort(editor) as {
    readonly subscribe?: (listener: () => void) => () => void;
  } | null;
  const unsubPort =
    typeof rawPort?.subscribe === 'function'
      ? rawPort.subscribe(onStoreChange)
      : typeof apiPort?.subscribe === 'function'
        ? apiPort.subscribe(onStoreChange)
        : undefined;
  if (!unsubPort && !unsubMounted && !unsubViewState) return unsubEditor;
  return () => {
    unsubPort?.();
    unsubViewState?.();
    unsubMounted?.();
    unsubEditor();
  };
}

/** Provides undo, redo, capability flags, and replay status for the active editor. */
export function useEditorHistory(options?: UseEditorHistoryOptions) {
  const ctxEditor = useContextOrControllerEditor();
  const explicitEditor = (options as { readonly editor?: unknown } | undefined)
    ?.editor;
  const editor = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const subscribeReadOnly = useCallback(
    (onStoreChange: () => void) =>
      editor ? subscribeEditorViewState(editor, onStoreChange) : NOOP,
    [editor]
  );
  const isReadOnly = useStore(subscribeReadOnly, () =>
    Boolean(
      ctxReadOnly ||
      (editor &&
        (getEditorReadOnlyState(editor) ||
          getEditorViewingState(editor) ||
          editor.state.readOnly ||
          isEditorViewing(editor)))
    )
  );
  const coordinator = (
    options as
      | {
          readonly coordinator?: {
            readonly canRedo?: () => boolean;
            readonly canUndo?: () => boolean;
            readonly pending?: () => 'redo' | 'undo' | null;
            readonly redo: () => unknown;
            readonly subscribe?: (listener: () => void) => () => void;
            readonly undo: () => unknown;
          } | null;
        }
      | undefined
  )?.coordinator;
  const optionsRef = useLatestRef(options);

  const [coordTick, setCoordTick] = useState(0);
  useEffect(() => {
    if (!coordinator?.subscribe) return undefined;
    return coordinator.subscribe(() => {
      setCoordTick((n) => n + 1);
    });
  }, [coordinator]);

  const [mountedRootTick, setMountedRootTick] = useState(0);
  useEffect(() => {
    if (!editor) return undefined;
    return subscribeMountedRoots(editor, () => {
      setMountedRootTick((n) => n + 1);
    });
  }, [editor]);

  const historyFilter = (
    options as
      | {
          readonly filter?: Readonly<Record<string, unknown>>;
        }
      | undefined
  )?.filter;
  const historyFilterKey = historyFilter ? JSON.stringify(historyFilter) : '';
  const historyFilterOpts = historyFilter
    ? { filter: historyFilter }
    : undefined;
  const subscribeEditorHistory = useCallback(
    (onStoreChange: () => void) =>
      subscribeEditorHistoryChannels(editor, onStoreChange),
    [editor]
  );
  const editorCanState = useCachedExternalStore(
    subscribeEditorHistory,
    () => {
      if (!editor) {
        return {
          canRedo: false,
          canUndo: false,
          pending: null as 'redo' | 'undo' | null,
        };
      }
      const port = getEditorHistoryPort(editor) as
        | (ReturnType<typeof getEditorHistoryPort> & {
            readonly pending?: () => 'redo' | 'undo' | null;
          })
        | undefined;
      const rawPort = editor.getPort(HistoryReplayPort) as
        | { readonly pending?: () => 'redo' | 'undo' | null }
        | undefined;
      const portPending = port?.pending?.() ?? rawPort?.pending?.() ?? null;
      const rawUndo =
        portPending === null && (port?.canUndo?.(historyFilterOpts) ?? false);
      const rawRedo =
        portPending === null && (port?.canRedo?.(historyFilterOpts) ?? false);
      return {
        canRedo: rawRedo && isTopEntryVisibleInMountedRoots(editor, 'redo'),
        canUndo: rawUndo && isTopEntryVisibleInMountedRoots(editor, 'undo'),
        pending: portPending,
      };
    },
    (a, b) =>
      a.canUndo === b.canUndo &&
      a.canRedo === b.canRedo &&
      a.pending === b.pending,
    editor,
    historyFilterKey
  );

  const pending: 'redo' | 'undo' | null =
    coordTick >= 0 && coordinator
      ? (coordinator.pending?.() ?? null)
      : editorCanState.pending;
  const canUndo =
    !isReadOnly &&
    pending === null &&
    (coordTick >= 0 && mountedRootTick >= 0 && coordinator
      ? (coordinator.canUndo?.() ?? false)
      : Boolean(
          editor &&
          mountedRootTick >= 0 &&
          editorCanState.canUndo &&
          isTopEntryVisibleInMountedRoots(editor, 'undo')
        ));
  const canRedo =
    !isReadOnly &&
    pending === null &&
    (coordTick >= 0 && mountedRootTick >= 0 && coordinator
      ? (coordinator.canRedo?.() ?? false)
      : Boolean(
          editor &&
          mountedRootTick >= 0 &&
          editorCanState.canRedo &&
          isTopEntryVisibleInMountedRoots(editor, 'redo')
        ));

  const [undo, redo] = useMemo(() => {
    const run = (direction: 'redo' | 'undo'): boolean => {
      if (isReadOnly) return false;
      const target = coordinator ?? getEditorHistoryPort(editor);
      if (!target) return false;
      const opts = optionsRef.current;
      const focusPolicy = opts?.focusPolicy;
      const fixedRoot =
        typeof opts?.root === 'string' && opts.root.length > 0
          ? opts.root
          : undefined;
      let restoreTarget: {
        readonly editable: HTMLElement;
        readonly rootKey: string;
      } | null = null;
      let prevSelForTarget: Selection | null = null;
      let topTouchedRoots: ReadonlySet<string> | null = null;
      if (focusPolicy !== 'preserve' && editor) {
        if (fixedRoot) {
          const el = getMountedRootEditable(editor, fixedRoot);
          if (el) restoreTarget = { editable: el, rootKey: fixedRoot };
        } else {
          const last = getLastFocusedRootEditable(editor);
          if (last && last.editable.isConnected) {
            restoreTarget = last;
          } else {
            const viewDomEl = EDITOR_DOM_RUNTIME.get(editor)?.editableElement;
            if (viewDomEl && viewDomEl.isConnected) {
              restoreTarget = {
                editable: viewDomEl,
                rootKey: editor.state.root ?? 'main',
              };
            } else {
              const mainEl = getMountedRootEditable(editor, 'main');
              if (mainEl) restoreTarget = { editable: mainEl, rootKey: 'main' };
            }
          }
        }
        if (restoreTarget) {
          const curSel = selectionGet(editor);
          prevSelForTarget =
            curSel && (curSel.root ?? 'main') === restoreTarget.rootKey
              ? curSel
              : getSavedRootSelection(editor, restoreTarget.rootKey);
          topTouchedRoots = getTopEntryTouchedRoots(editor, direction);
        }
      }
      const filterOpts = (
        opts as
          | { readonly filter?: Readonly<Record<string, unknown>> }
          | undefined
      )?.filter
        ? {
            filter: (
              opts as { readonly filter: Readonly<Record<string, unknown>> }
            ).filter,
          }
        : undefined;
      const ok = isHistoryReplayAccepted(
        (
          target as {
            readonly redo: (o?: Readonly<Record<string, unknown>>) => unknown;
            readonly undo: (o?: Readonly<Record<string, unknown>>) => unknown;
          }
        )[direction](filterOpts)
      );
      if (ok) {
        if (focusPolicy !== 'preserve' && editor) {
          const selAfter = selectionGet(editor);
          const selAfterRoot = selAfter?.root ?? 'main';
          const effectiveTarget =
            !fixedRoot &&
            restoreTarget &&
            topTouchedRoots !== null &&
            topTouchedRoots.size > 0 &&
            !topTouchedRoots.has(restoreTarget.rootKey)
              ? (() => {
                  const replayedEditable = getMountedRootEditable(
                    editor,
                    selAfterRoot
                  );
                  const isContentRootJump = Boolean(
                    replayedEditable &&
                    replayedEditable.isConnected &&
                    (restoreTarget.editable.contains(replayedEditable) ||
                      replayedEditable.contains(restoreTarget.editable) ||
                      replayedEditable.closest(
                        '[data-editor-content-root-key]'
                      ) !== null ||
                      restoreTarget.editable.closest(
                        '[data-editor-content-root-key]'
                      ) !== null)
                  );
                  return isContentRootJump && replayedEditable
                    ? { editable: replayedEditable, rootKey: selAfterRoot }
                    : restoreTarget;
                })()
              : restoreTarget;
          if (effectiveTarget && effectiveTarget.editable.isConnected) {
            const batchTouchedTarget =
              topTouchedRoots === null ||
              topTouchedRoots.has(effectiveTarget.rootKey);
            if (fixedRoot && !batchTouchedTarget && prevSelForTarget) {
              const clamped = clampSelectionToRoot(
                editor,
                effectiveTarget.rootKey,
                prevSelForTarget
              );
              if (clamped) {
                editor.tx(
                  (tx) => {
                    tx.setSelection(clamped);
                  },
                  { origin: 'history:preserve-root-selection', save: false }
                );
              }
            }
            const activeEl =
              typeof document !== 'undefined' ? document.activeElement : null;
            const activeInBoardSurface =
              activeEl instanceof Element &&
              (activeEl.closest('[data-board-focus], [data-board-root]') !==
                null ||
                (selAfterRoot.startsWith('board:') &&
                  activeEl !== document.body &&
                  activeEl !== effectiveTarget.editable));
            if (!activeInBoardSurface) {
              effectiveTarget.editable.focus({ preventScroll: true });
              setLastFocusedEditor(editor);
              recordFocusedRootEditable(
                editor,
                effectiveTarget.rootKey,
                effectiveTarget.editable
              );
              const selToWrite = selectionGet(editor);
              if (
                selToWrite &&
                (selToWrite.root ?? 'main') === effectiveTarget.rootKey
              ) {
                writeSelectionToMountedEditable(
                  editor,
                  effectiveTarget.rootKey,
                  effectiveTarget.editable,
                  selToWrite
                );
              }
            }
          }
        }
        optionsRef.current?.onReplay?.({ direction });
      }
      return ok;
    };
    return [() => run('undo'), () => run('redo')] as const;
  }, [coordinator, editor, isReadOnly, optionsRef]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      const isRedo =
        matchShortcut('Mod+Shift+z', event) || matchShortcut('Mod+y', event);
      if (!isRedo && !matchShortcut('Mod+z', event)) return;
      const didRun = isRedo ? redo() : undo();
      if (didRun) {
        // native-override: prevent native browser undo or redo after editor history command executes
        event.preventDefault();
      }
    },
    [redo, undo]
  );

  return useMemo(
    () => ({
      canRedo,
      canUndo,
      onKeyDown,
      pending,
      redo,
      undo,
    }),
    [canRedo, canUndo, onKeyDown, pending, redo, undo]
  );
}
