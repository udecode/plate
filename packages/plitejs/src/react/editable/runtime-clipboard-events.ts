import {
  type ClipboardEvent as ReactClipboardEvent,
  useCallback,
  useEffect,
} from 'react';

import { SelectionApi } from '../..';
import { isModelOnlySelection } from '../../core/selection-protocol';
import { isElementFocused, observeRootBoundaryEvent } from '../../dom/internal';
import { markPlainTextPaste } from '../../dom/utils/dom';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
} from '../view-selection';
import {
  applyEditableCopy,
  applyEditableCut,
  applyEditablePaste,
} from './clipboard-input-strategy';
import { prepareEditableClipboardKernel } from './editing-kernel';
import {
  type EditableInputController,
  recordEditableInputIntent,
  takeEditablePlainPasteShortcut,
} from './input-state';
import type { EditableEventRuntime } from './runtime-event-engine';
import { readRuntimeSelection } from './runtime-selection-state';

type ClipboardHandler = (
  event: ReactClipboardEvent<HTMLDivElement>
) => boolean | void;

const routeClipboardEventToRoot = (
  event: globalThis.ClipboardEvent,
  root: HTMLDivElement
) => {
  let propagationStopped = false;

  return new Proxy(
    {},
    {
      get(_target, property) {
        if (property === 'currentTarget' || property === 'target') return root;
        if (property === 'isDefaultPrevented') {
          return () => event.defaultPrevented;
        }
        if (property === 'isPropagationStopped') {
          return () => propagationStopped;
        }
        if (property === 'nativeEvent') return event;
        if (property === 'persist') return () => {};
        if (property === 'stopPropagation') {
          return () => {
            propagationStopped = true;
            event.stopPropagation();
          };
        }

        const value = Reflect.get(event, property, event);

        return typeof value === 'function' ? value.bind(event) : value;
      },
    }
  ) as unknown as ReactClipboardEvent<HTMLDivElement>;
};

export const useRuntimeClipboardEvents = ({
  editor,
  inputController,
  flushPendingNativeTextInput,
  onCopy,
  onCut,
  onPaste,
  readOnly,
  repair,
  runPaste,
  setExplicitViewportBackedSelection,
  viewportBackedSelection,
  rootRef,
  trace,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  flushPendingNativeTextInput?: () => void;
  onCopy?: ClipboardHandler;
  onCut?: ClipboardHandler;
  onPaste?: ClipboardHandler;
  readOnly: boolean;
  repair: EditableEventRuntime['repair'];
  runPaste: <T>(paste: () => T) => T;
  setExplicitViewportBackedSelection: (nextValue: boolean) => void;
  viewportBackedSelection: boolean;
  rootRef: { current: HTMLDivElement | null };
  trace: EditableEventRuntime['trace'];
}) => {
  const handlePaste = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      runPaste(() => {
        flushPendingNativeTextInput?.();
        // A paste event carries no modifier keys, so the shortcut's key down
        // is the only sign that the user asked for no formatting.
        if (
          takeEditablePlainPasteShortcut(inputController) &&
          event.clipboardData
        ) {
          markPlainTextPaste(event.clipboardData);
        }
        const decision = prepareEditableClipboardKernel({
          editor,
          event,
          inputController,
        });
        recordEditableInputIntent(inputController, decision.intent);
        if (decision.internalTarget) {
          trace.recordKernelEventTrace({
            family: 'paste',
            intent: decision.intent,
            ownership: decision.ownership,
            target: event.target,
          });
          return;
        }
        trace.beginKernelEventFrame({
          family: 'paste',
          intent: decision.intent,
          target: event.target,
        });
        const pasteResult = applyEditablePaste({
          editor,
          event,
          onPaste,
          readOnly,
          viewportBackedSelection,
        });
        if (pasteResult.repair) {
          repair.requestEditableRepair(pasteResult.repair);
        }
        if (pasteResult.explicitViewportBackedSelection !== undefined) {
          setExplicitViewportBackedSelection(
            pasteResult.explicitViewportBackedSelection
          );
        }
        trace.recordKernelEventTrace({
          command: pasteResult.command,
          family: 'paste',
          intent: decision.intent,
          ownership: decision.ownership,
          target: event.target,
        });
      });
    },
    [
      editor,
      flushPendingNativeTextInput,
      inputController,
      onPaste,
      readOnly,
      repair,
      runPaste,
      setExplicitViewportBackedSelection,
      viewportBackedSelection,
      trace,
    ]
  );

  const handleCopy = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      flushPendingNativeTextInput?.();
      const decision = prepareEditableClipboardKernel({
        editor,
        event,
        inputController,
      });
      recordEditableInputIntent(inputController, decision.intent);
      trace.recordKernelEventTrace({
        family: 'copy',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
      if (decision.internalTarget) return;
      applyEditableCopy({
        editor,
        event,
        onCopy,
      });
    },
    [editor, flushPendingNativeTextInput, inputController, onCopy, trace]
  );

  const handleCut = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      flushPendingNativeTextInput?.();
      const decision = prepareEditableClipboardKernel({
        editor,
        event,
        inputController,
      });
      recordEditableInputIntent(inputController, decision.intent);
      if (decision.internalTarget) {
        trace.recordKernelEventTrace({
          family: 'cut',
          intent: decision.intent,
          ownership: decision.ownership,
          target: event.target,
        });
        return;
      }
      trace.beginKernelEventFrame({
        family: 'cut',
        intent: decision.intent,
        target: event.target,
      });
      const cutResult = applyEditableCut({
        editor,
        event,
        onCut,
        readOnly,
      });
      if (cutResult.repair) {
        repair.requestEditableRepair(cutResult.repair);
      }
      trace.recordKernelEventTrace({
        command: cutResult.command,
        family: 'cut',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
    },
    [
      editor,
      flushPendingNativeTextInput,
      inputController,
      onCut,
      readOnly,
      repair,
      trace,
    ]
  );

  useEffect(() => {
    const root = rootRef.current;

    if (!root) return undefined;

    const route = (event: globalThis.ClipboardEvent) => {
      const projected = readPliteViewSelection(editor);
      const currentSelection = readRuntimeSelection(editor);
      if (
        event.defaultPrevented ||
        !isElementFocused(root) ||
        (!isModelOnlySelection(currentSelection) &&
          !SelectionApi.isMultiRange(currentSelection) &&
          (!projected || isPliteViewSelectionCollapsed(projected)))
      ) {
        return;
      }

      const routedEvent = routeClipboardEventToRoot(event, root);

      if (event.type === 'copy') {
        handleCopy(routedEvent);
      } else if (event.type === 'cut') {
        handleCut(routedEvent);
      } else {
        handlePaste(routedEvent);
      }
    };

    const detachCopy = observeRootBoundaryEvent(root, 'copy', route, {
      capture: true,
      filter: 'outside',
      scope: 'document',
    });
    const detachCut = observeRootBoundaryEvent(root, 'cut', route, {
      capture: true,
      filter: 'outside',
      scope: 'document',
    });
    const detachPaste = observeRootBoundaryEvent(root, 'paste', route, {
      capture: true,
      filter: 'outside',
      scope: 'document',
    });

    return () => {
      detachCopy();
      detachCut();
      detachPaste();
    };
  }, [editor, handleCopy, handleCut, handlePaste, rootRef]);

  return {
    onCopy: handleCopy,
    onCut: handleCut,
    onPaste: handlePaste,
  };
};
