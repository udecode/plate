import { useContext } from 'react';

import { SelectionApi } from '../..';
import { DecorationContext } from '../decoration-context';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { snapSelectionOutOfAtomicRanges } from './atomic-range-navigation';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import type { EditableRepairRequest } from './mutation-controller';

export const useDecorationDOMRepairBridge = ({
  runtime,
  requestEditableRepair,
}: {
  runtime: EditableDOMRuntime;
  requestEditableRepair: (request: EditableRepairRequest) => void;
}) => {
  const decorationStore =
    useContext(DecorationContext)?.decorationManager ?? null;

  useIsomorphicLayoutEffect(() => {
    runtime.setDecorationStore(decorationStore);

    if (!decorationStore) return undefined;

    const unsubscribe = decorationStore.subscribe((changedNodeKeys) => {
      if (runtime.state.isComposing || changedNodeKeys.length === 0) {
        return;
      }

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

      requestEditableRepair({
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

    const unsubscribeStructural = decorationStore.subscribeStructural(() => {
      if (runtime.state.isComposing) return;

      const intervals = decorationStore.getAtomicIntervals();

      if (intervals.length > 0) {
        const selection = runtime.editor.read((state) =>
          state.selection.value()
        );

        if (selection && SelectionApi.isText(selection)) {
          const snapped = snapSelectionOutOfAtomicRanges(selection, intervals);

          if (snapped !== selection) {
            runtime.editor.update((tx) => {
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
            const next = SelectionApi.multiRange(
              snappedRanges as unknown as readonly [
                (typeof snappedRanges)[number],
                ...Array<(typeof snappedRanges)[number]>,
              ],
              { primaryIndex: selection.primaryIndex }
            );

            runtime.editor.update((tx) => {
              tx.tags.add('history-skip');
              tx.selection.set(next);
            });
          }
        }
      }

      runtime.requestSelectionExportAfterDOMCommit();
    });

    return () => {
      unsubscribe();
      unsubscribeStructural();
      runtime.setDecorationStore(null);
    };
  }, [decorationStore, requestEditableRepair, runtime]);
};
