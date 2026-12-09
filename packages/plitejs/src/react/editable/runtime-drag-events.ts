import { type DragEvent, useCallback } from 'react';

import type { TransferOutcome } from '../..';
import { isDOMNode } from '../../dom';
import {
  cancelDragRest,
  clearDragScrollRepaint,
} from '../../dom/utils/drag-session';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import {
  applyEditableDragEnd,
  applyEditableDragEnter,
  applyEditableDragOver,
  applyEditableDragStart,
  applyEditableDrop,
} from './clipboard-input-strategy';
import { prepareEditableClipboardKernel } from './editing-kernel';
import {
  recordEditableInputIntent,
  type EditableInputController,
  type EditableInputControllerState,
} from './input-state';
import type { EditableEventRuntime } from './runtime-event-engine';

type DragHandler = (event: DragEvent<HTMLDivElement>) => boolean | void;

export const useRuntimeDragEvents = ({
  editor,
  inputController,
  onDragEnd,
  onDragEnter,
  onDragLeave,
  onDragOver,
  onDragStart,
  onDrop,
  readOnly,
  repair,
  reportDrop,
  runDrop,
  state,
  trace,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  onDragEnd?: DragHandler;
  onDragEnter?: DragHandler;
  onDragLeave?: DragHandler;
  onDragOver?: DragHandler;
  onDragStart?: DragHandler;
  onDrop?: DragHandler;
  readOnly: boolean;
  repair: EditableEventRuntime['repair'];
  reportDrop: (outcome: TransferOutcome) => void;
  runDrop: <T>(drop: () => T) => T;
  state: EditableInputControllerState;
  trace: EditableEventRuntime['trace'];
}) => {
  const handleDragEnter = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      onDragEnter?.(event);
      applyEditableDragEnter({ editor, event, readOnly });
    },
    [editor, onDragEnter, readOnly]
  );

  const handleDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>): boolean => {
      const { relatedTarget } = event;
      const leftRoot =
        !isDOMNode(relatedTarget) ||
        !event.currentTarget.contains(relatedTarget);

      if (leftRoot) {
        editor.api.dom.drag.indicate(null);
        clearDragScrollRepaint(event.currentTarget.ownerDocument, editor);
        cancelDragRest(event.currentTarget.ownerDocument, editor);
      }
      onDragLeave?.(event);

      return leftRoot;
    },
    [editor, onDragLeave]
  );

  const handleDragEnd = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const decision = prepareEditableClipboardKernel({
        editor,
        event,
        inputController,
      });
      recordEditableInputIntent(inputController, decision.intent);
      trace.recordKernelEventTrace({
        family: 'dragend',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
      applyEditableDragEnd({
        editor,
        event,
        onDragEnd,
        readOnly,
        state,
      });
    },
    [editor, inputController, onDragEnd, readOnly, state, trace]
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const decision = prepareEditableClipboardKernel({
        editor,
        event,
        inputController,
      });
      recordEditableInputIntent(inputController, decision.intent);
      trace.recordKernelEventTrace({
        family: 'dragover',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
      return applyEditableDragOver({
        editor,
        event,
        onDragOver,
        readOnly,
        state,
      });
    },
    [editor, inputController, onDragOver, readOnly, state, trace]
  );

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const decision = prepareEditableClipboardKernel({
        editor,
        event,
        inputController,
      });
      recordEditableInputIntent(inputController, decision.intent);
      trace.recordKernelEventTrace({
        family: 'dragstart',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
      applyEditableDragStart({
        editor,
        event,
        onDragStart,
        readOnly,
        state,
      });
    },
    [editor, inputController, onDragStart, readOnly, state, trace]
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const decision = prepareEditableClipboardKernel({
        editor,
        event,
        inputController,
      });
      recordEditableInputIntent(inputController, decision.intent);
      trace.beginKernelEventFrame({
        family: 'drop',
        intent: decision.intent,
        target: event.target,
      });
      const dropResult = applyEditableDrop({
        editor,
        event,
        onDrop,
        readOnly,
        reportDrop,
        runDrop,
      });
      if (dropResult.repair) {
        repair.requestEditableRepair(dropResult.repair);
      }
      trace.recordKernelEventTrace({
        command: dropResult.command,
        family: 'drop',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
    },
    [
      editor,
      inputController,
      onDrop,
      readOnly,
      repair,
      reportDrop,
      runDrop,
      trace,
    ]
  );

  return {
    onDragEnd: handleDragEnd,
    onDragEnter: handleDragEnter,
    onDragLeave: handleDragLeave,
    onDragOver: handleDragOver,
    onDragStart: handleDragStart,
    onDrop: handleDrop,
  };
};
