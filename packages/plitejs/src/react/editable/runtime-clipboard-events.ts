import type { ClipboardEvent as ReactClipboardEvent } from 'react';

import { SelectionApi } from '../..';
import { isModelOnlySelection } from '../../core/selection-protocol';
import { isElementFocused, observeRootBoundaryEvent } from '../../dom/internal';
import { markPlainTextPaste } from '../../dom/utils/dom';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
} from '../view-selection';
import {
  applyEditableCopy,
  applyEditableCut,
  applyEditablePaste,
} from './clipboard-input-strategy';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import { prepareEditableClipboardKernel } from './editing-kernel';
import {
  recordEditableInputIntent,
  takeEditablePlainPasteShortcut,
} from './input-state';
import type { EditableKernelTraceRuntime } from './runtime-kernel-trace';
import type { EditableRepairRuntime } from './runtime-repair-engine';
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

export const createRuntimeClipboardEvents = (
  runtime: EditableDOMRuntime,
  repair: EditableRepairRuntime,
  trace: EditableKernelTraceRuntime,
  flushPendingNativeTextInput: (() => void) | undefined,
  getProps: () => {
    callbacks: {
      onCopy?: ClipboardHandler;
      onCut?: ClipboardHandler;
      onPaste?: ClipboardHandler;
    };
    readOnly: boolean;
    viewportBackedSelection: boolean;
  }
) => {
  const {
    editor,
    inputController,
    rootRef,
    runPaste,
    setExplicitViewportBackedSelection,
  } = runtime;
  const getCallbacks = () => getProps().callbacks;
  const getReadOnly = () => getProps().readOnly;
  const getViewportBackedSelection = () => getProps().viewportBackedSelection;
  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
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
        trace.recordKernelEventTrace(
          'paste',
          decision.intent,
          event.target,
          decision.ownership
        );
        return;
      }
      trace.beginKernelEventFrame('paste', decision.intent, event.target);
      const pasteResult = applyEditablePaste({
        editor,
        event,
        onPaste: getCallbacks().onPaste,
        readOnly: getReadOnly(),
        viewportBackedSelection: getViewportBackedSelection(),
      });
      if (pasteResult.repair) {
        repair.requestEditableRepair(pasteResult.repair);
      }
      if (pasteResult.explicitViewportBackedSelection !== undefined) {
        setExplicitViewportBackedSelection(
          pasteResult.explicitViewportBackedSelection
        );
      }
      trace.recordKernelEventTrace(
        'paste',
        decision.intent,
        event.target,
        decision.ownership,
        pasteResult.command
      );
    });
  };

  const handleCopy = (event: ReactClipboardEvent<HTMLDivElement>) => {
    flushPendingNativeTextInput?.();
    const decision = prepareEditableClipboardKernel({
      editor,
      event,
      inputController,
    });
    recordEditableInputIntent(inputController, decision.intent);
    trace.recordKernelEventTrace(
      'copy',
      decision.intent,
      event.target,
      decision.ownership
    );
    if (decision.internalTarget) return;
    applyEditableCopy({
      editor,
      event,
      onCopy: getCallbacks().onCopy,
    });
  };

  const handleCut = (event: ReactClipboardEvent<HTMLDivElement>) => {
    flushPendingNativeTextInput?.();
    const decision = prepareEditableClipboardKernel({
      editor,
      event,
      inputController,
    });
    recordEditableInputIntent(inputController, decision.intent);
    if (decision.internalTarget) {
      trace.recordKernelEventTrace(
        'cut',
        decision.intent,
        event.target,
        decision.ownership
      );
      return;
    }
    trace.beginKernelEventFrame('cut', decision.intent, event.target);
    const cutResult = applyEditableCut({
      editor,
      event,
      onCut: getCallbacks().onCut,
      readOnly: getReadOnly(),
    });
    if (cutResult.repair) {
      repair.requestEditableRepair(cutResult.repair);
    }
    trace.recordKernelEventTrace(
      'cut',
      decision.intent,
      event.target,
      decision.ownership,
      cutResult.command
    );
  };

  const connectOutsideClipboard = () => {
    let detach: (() => void) | null = null;
    const bind = (root: HTMLDivElement | null) => {
      detach?.();
      detach = null;
      if (!root) return;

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

      detach = () => {
        detachCopy();
        detachCut();
        detachPaste();
      };
    };

    bind(rootRef.current);
    const unsubRoot = runtime.subscribeRootChange(bind);

    return () => {
      unsubRoot();
      detach?.();
      detach = null;
    };
  };

  return {
    connectOutsideClipboard,
    onCopy: handleCopy,
    onCut: handleCut,
    onPaste: handlePaste,
  };
};
