import type { RefObject } from 'react';

import { type EditorCommit, SelectionApi } from '../..';
import { getLastDeliveredCommitVersion } from '../../core/commit-observers';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { getPlacementGeneration } from '../../core/view-carets';
import { flushEditorViewState } from '../../core/view-state';
import { containsShadowAware } from '../../dom';
import {
  type DOMRootSelectionExportOptions,
  focusedElementOnPage,
} from '../../dom/internal';
import { isInactivePageFocus } from '../../dom/plugin/dom-root-runtime';
import { isDOMHTMLElement } from '../../dom/utils/dom';
import { ReactEditor } from '../plugin/react-editor';
import { recordPliteReactRender } from '../render-profiler';
import { snapSelectionOutOfAtomicRanges } from './atomic-range-navigation';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import type { EditableSurfaceLiveProps } from './editable-surface-controller';
import {
  clearEditableUserGesture,
  getDeferredSelectionWriteStatus,
} from './input-state';
import {
  getSelection as getEditorSelection,
  getSelectionDOMRange,
  registerEditorSurface,
  subscribeEditorViewState,
} from './runtime-editor-api';
import type { EditableRepairRuntime } from './runtime-repair-engine';
import { connectEditableRootSelectionAttributes } from './runtime-root-selection-attributes';
import { subscribeSelectionOnlyDOMExport } from './selection-runtime';

export const createEditableSurfaceSlots = ({
  getProps,
  repair,
  runtime,
  schedulePendingInsertionMarksSync,
  syncDOMSelectionToEditor,
}: {
  getProps: () => EditableSurfaceLiveProps;
  repair: EditableRepairRuntime;
  runtime: EditableDOMRuntime;
  schedulePendingInsertionMarksSync: () => void;
  syncDOMSelectionToEditor: (
    options?: DOMRootSelectionExportOptions
  ) => boolean;
}) => {
  const { domPhaseScheduler, editor, inputController } = runtime;
  const slots = new Map<
    string,
    { deps: readonly unknown[]; dispose: () => void }
  >();

  const syncSlot = (
    name: string,
    deps: readonly unknown[],
    setup: () => (() => void) | null
  ) => {
    const cur = slots.get(name);
    if (
      cur &&
      cur.deps.length === deps.length &&
      cur.deps.every((v, i) => Object.is(v, deps[i]))
    ) {
      return;
    }
    cur?.dispose();
    const dispose = setup();
    if (dispose) slots.set(name, { deps, dispose });
    else slots.delete(name);
  };

  const sync = () => {
    const props = getProps();

    const hadSurface = slots.has('surface');
    syncSlot('surface', [props.readOnlyProp], () => {
      const stop = registerEditorSurface(editor, props.readOnlyProp);
      if (hadSurface) flushEditorViewState(editor);
      return stop;
    });

    const { decorationStore, usesNativeBlockFlow: notifyExternalText } = props;
    syncSlot('deco', [decorationStore, notifyExternalText], () => {
      runtime.setDecorationStore(decorationStore);
      if (notifyExternalText) {
        runtime.externalText.setDecorationStore(decorationStore);
      }
      if (!decorationStore) {
        return () => runtime.setDecorationStore(null);
      }
      if (decorationStore.hasSources() && !runtime.isInteractive) {
        runtime.ensureInteractive();
      }
      const unsubOwner = decorationStore.subscribeOwnerSources(() => {
        if (decorationStore.hasSources() && !runtime.isInteractive) {
          runtime.ensureInteractive();
        }
      });
      const unsub = decorationStore.subscribe((changedNodeKeys) => {
        if (changedNodeKeys.length > 0 && !runtime.isInteractive) {
          runtime.ensureInteractive();
        }
        if (notifyExternalText) {
          runtime.externalText.decorationsChanged(changedNodeKeys);
        }
        if (runtime.state.isComposing || changedNodeKeys.length === 0) return;
        const hasStructuralChange =
          decorationStore.hasStructuralDecorations() &&
          changedNodeKeys.some((key) =>
            decorationStore.hasTextStructuralDecoration(key)
          );
        if (
          !hasStructuralChange &&
          !runtime.hasMountedUnretainedDecorationNodeKey(changedNodeKeys)
        ) {
          return;
        }
        repair.requestEditableRepair({
          forceRender: true,
          kind: 'force-render',
          selectionSourceTransition: {
            preferModelSelection: true,
            reason: 'decoration-refresh',
            selectionSource: 'model-owned',
          },
        });
        runtime.requestSelectionExportAfterDOMCommit();
      });
      const unsubStructural = decorationStore.subscribeStructural(() => {
        if (runtime.state.isComposing) return;
        const intervals = decorationStore.getAtomicIntervals();
        if (intervals.length > 0) {
          const selection = editor.read((s) => s.selection.value());
          if (selection && SelectionApi.isText(selection)) {
            const snapped = snapSelectionOutOfAtomicRanges(
              selection,
              intervals
            );
            if (snapped !== selection) {
              editor.update((tx) => {
                tx.tags.add('history-skip');
                tx.selection.set(snapped);
              });
            }
          } else if (selection && SelectionApi.isMultiRange(selection)) {
            let changed = false;
            const snappedRanges = selection.ranges.map((range) => {
              const snapped = snapSelectionOutOfAtomicRanges(range, intervals);
              if (snapped !== range) changed = true;
              return snapped;
            });
            if (changed) {
              editor.update((tx) => {
                tx.tags.add('history-skip');
                tx.selection.set(
                  SelectionApi.multiRange(
                    snappedRanges as unknown as readonly [
                      (typeof snappedRanges)[number],
                      ...Array<(typeof snappedRanges)[number]>,
                    ],
                    { primaryIndex: selection.primaryIndex }
                  )
                );
              });
            }
          }
        }
        runtime.requestSelectionExportAfterDOMCommit();
      });
      return () => {
        unsubOwner();
        unsub();
        unsubStructural();
        runtime.setDecorationStore(null);
      };
    });

    syncSlot('sel', [props.contentRootOwner, props.selectorContext], () => {
      const disposeExport = runtime.installDisposable(
        'selection-export',
        subscribeSelectionOnlyDOMExport({
          addSelectorEventListener: props.selectorContext.addEventListener,
          getDOMSelectionProjection: (selection) =>
            getSelectionDOMRange(editor, selection),
          getModelSelection: () => {
            const selection = getEditorSelection(editor);
            if (selection !== null && !runtime.isInteractive) {
              runtime.ensureInteractive();
            }
            return selection;
          },
          inputController,
          scheduleDOMExport: (callback) => {
            clearEditableUserGesture(inputController);
            const receipt = getPlacementGeneration(editor);
            return domPhaseScheduler.schedule(
              'selection-repair',
              'selection-dom-export',
              () => {
                if (
                  getDeferredSelectionWriteStatus({
                    editable: runtime.rootElement,
                    editor,
                    holdOn: 'gesture',
                    inputController,
                    receipt,
                  }) !== 'ready'
                ) {
                  return;
                }
                callback();
              },
              { key: 'selection-dom-export', timing: 'animation-frame' }
            );
          },
          shouldSkipDOMExport: (selection) =>
            !ReactEditor.isFocused(editor) ||
            runtime.isViewportBackedSelection(selection),
          syncDOMSelectionToEditor: (options) => {
            syncDOMSelectionToEditor(options);
            runtime.renderContract.nominateSelection();
          },
        })
      );
      const disposeAttrs = connectEditableRootSelectionAttributes({
        addSelectorEventListener: props.selectorContext.addEventListener,
        contentRootOwner: props.contentRootOwner,
        runtime,
      });
      const disposeMarks = props.selectorContext.addEventListener(() => {
        schedulePendingInsertionMarksSync();
      });
      return () => {
        disposeMarks();
        disposeAttrs();
        disposeExport();
      };
    });

    syncSlot('fence', [props.usesNativeBlockFlow], () => {
      if (!props.usesNativeBlockFlow) return null;
      runtime.externalText.setDecorationStore(props.decorationStore);
      runtime.completeReactCommit();

      let lastDeliveredVersion = getLastDeliveredCommitVersion(
        getEditorRuntimeOwner(editor)
      );
      const unsubscribeFence = getEditorRuntime(editor).subscribeFence(
        (commit: EditorCommit) => {
          if (commit.version <= lastDeliveredVersion) return;
          lastDeliveredVersion = commit.version;
          runtime.externalText.commit(commit);
          if (runtime.tryImperativeRootCommit(commit)) {
            recordPliteReactRender({
              id: 'commit-fence-skip',
              kind: 'runtime-time',
            });
            return;
          }
          runtime.notifyIslandCommitFence(commit);
        }
      );
      const unsubscribeView = subscribeEditorViewState(editor, (change) => {
        if (change === 'authored') runtime.externalText.refreshAll();
      });

      return () => {
        unsubscribeView();
        unsubscribeFence();
      };
    });
  };

  const drainDisposers = (): Array<() => void> => {
    const disposers = [...slots.values()].map((slot) => slot.dispose);
    slots.clear();
    return disposers;
  };

  return { drainDisposers, sync };
};

const STRICT_REMOUNT_FOCUS = new WeakMap<
  RefObject<HTMLDivElement | null>,
  HTMLElement
>();

// Release focus only on actual unmount while the root is still connected so
// React 19 clears SelectEventPlugin.activeElementInst without blurring
// reused slots on editor swaps or dropping focus across StrictMode replays.
export const connectEditableUnmountFocus = (
  mountedRootRef: RefObject<HTMLDivElement | null>
) => {
  const restore = STRICT_REMOUNT_FOCUS.get(mountedRootRef);

  STRICT_REMOUNT_FOCUS.delete(mountedRootRef);
  if (
    restore?.isConnected &&
    isInactivePageFocus(restore, focusedElementOnPage(restore))
  ) {
    restore.focus({ preventScroll: true });
  }

  return () => {
    const root = mountedRootRef.current;

    if (!root?.isConnected) return;

    const active = focusedElementOnPage(root);

    if (isDOMHTMLElement(active) && containsShadowAware(root, active)) {
      STRICT_REMOUNT_FOCUS.set(mountedRootRef, active);
      queueMicrotask(() => {
        if (STRICT_REMOUNT_FOCUS.get(mountedRootRef) === active) {
          STRICT_REMOUNT_FOCUS.delete(mountedRootRef);
        }
      });
      active.blur();
    }
  };
};
