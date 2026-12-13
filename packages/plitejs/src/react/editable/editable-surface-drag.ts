import type { DragEvent } from 'react';

import { NodeApi } from '../..';
import { closestShadowAware, containsShadowAware, isDOMNode } from '../../dom';
import { createDOMGeometryKernel } from '../../dom/internal';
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
import type { EditableDOMRuntime } from './editable-dom-runtime';
import type { EditableSurfaceLiveProps } from './editable-surface-controller';
import { prepareEditableClipboardKernel } from './editing-kernel';
import { recordEditableInputIntent } from './input-state';
import {
  isInline as editorIsInline,
  isVoid as editorIsVoid,
} from './runtime-editor-api';
import type { EditableKernelTraceRuntime } from './runtime-kernel-trace';
import type { EditableRepairRuntime } from './runtime-repair-engine';

type DropCursorRect = {
  height: number;
  left: number;
  top: number;
  width: number;
};

const DROP_CURSOR_THICKNESS = 2;

export const getDropCursorTargetElement = (target: EventTarget | null) => {
  if (!isDOMNode(target)) {
    return null;
  }

  return target.nodeType === 1 ? (target as HTMLElement) : target.parentElement;
};

const getElementTransformScale = (
  element: HTMLElement,
  rect: Pick<DOMRectReadOnly, 'height' | 'width'>
) => {
  const axis = (rendered: number, layout: number) => {
    const scale = layout > 0 ? rendered / layout : 1;

    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  };

  return {
    x: axis(rect.width, element.offsetWidth),
    y: axis(rect.height, element.offsetHeight),
  };
};

const getEditableDropCursorRect = ({
  editor,
  event,
  rootElement,
}: {
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  rootElement: HTMLElement;
}): DropCursorRect | null => {
  const targetElement = getDropCursorTargetElement(event.nativeEvent.target);

  if (!targetElement) {
    return null;
  }

  const voidElement = closestShadowAware(
    targetElement,
    '[data-editor-node][data-editor-void="true"]'
  ) as HTMLElement | null;
  const editorNode = editor.api.dom.resolveNode(voidElement ?? targetElement);
  const isVoidTarget =
    !!voidElement ||
    (!!editorNode &&
      NodeApi.isElement(editorNode) &&
      editorIsVoid(editor, editorNode));

  const rootRect = rootElement.getBoundingClientRect();
  const { x: scaleX, y: scaleY } = getElementTransformScale(
    rootElement,
    rootRect
  );
  const localX = (value: number) =>
    (value - rootRect.left) / scaleX +
    rootElement.scrollLeft -
    rootElement.clientLeft;
  const localY = (value: number) =>
    (value - rootRect.top) / scaleY +
    rootElement.scrollTop -
    rootElement.clientTop;

  if (!isVoidTarget) {
    const geometry = createDOMGeometryKernel({
      root: rootElement,
      target: targetElement,
    });
    const point = geometry.pointAtCoordinates({
      x: event.nativeEvent.clientX,
      y: event.nativeEvent.clientY,
    });
    const caretRect = point
      ? geometry.pointRect(point.point, {
          association: point.association,
        })
      : null;

    if (!caretRect || caretRect.height <= 0) {
      return null;
    }

    const thickness = DROP_CURSOR_THICKNESS / scaleX;

    return {
      height: caretRect.height / scaleY,
      left: localX(caretRect.left) - thickness / 2,
      top: localY(caretRect.top),
      width: thickness,
    };
  }

  const targetRect =
    voidElement?.getBoundingClientRect() ??
    (editorNode
      ? editor.api.dom.resolveDOMNode(editorNode)?.getBoundingClientRect()
      : null) ??
    targetElement.getBoundingClientRect();

  if (targetRect.width <= 0 || targetRect.height <= 0) {
    return null;
  }

  const isInlineVoid =
    voidElement?.getAttribute('data-editor-inline') === 'true' ||
    (!!editorNode &&
      NodeApi.isElement(editorNode) &&
      editorIsInline(editor, editorNode));
  const thickness = DROP_CURSOR_THICKNESS / (isInlineVoid ? scaleX : scaleY);
  const isBefore = isInlineVoid
    ? event.nativeEvent.clientX - targetRect.left <
      targetRect.right - event.nativeEvent.clientX
    : event.nativeEvent.clientY - targetRect.top <
      targetRect.bottom - event.nativeEvent.clientY;

  return isInlineVoid
    ? {
        height: targetRect.height / scaleY,
        left:
          localX(isBefore ? targetRect.left : targetRect.right) - thickness / 2,
        top: localY(targetRect.top),
        width: thickness,
      }
    : {
        height: thickness,
        left: localX(targetRect.left),
        top:
          localY(isBefore ? targetRect.top : targetRect.bottom) - thickness / 2,
        width: targetRect.width / scaleX,
      };
};

const clearEditableDropCursor = (rootElement: HTMLElement) => {
  rootElement.querySelector('[data-editor-drop-cursor]')?.remove();
};

const updateEditableDropCursor = (
  rootElement: HTMLElement,
  rect: DropCursorRect | null
) => {
  if (!rect) {
    clearEditableDropCursor(rootElement);
    return;
  }

  let cursor = rootElement.querySelector<HTMLElement>(
    '[data-editor-drop-cursor]'
  );

  if (!cursor) {
    cursor = rootElement.ownerDocument.createElement('span');
    cursor.setAttribute('aria-hidden', 'true');
    cursor.setAttribute('contenteditable', 'false');
    cursor.setAttribute('data-editor-drop-cursor', 'true');
    cursor.setAttribute('data-editor-root-chrome-ignore', 'true');
    rootElement.appendChild(cursor);
  }

  Object.assign(cursor.style, {
    display: 'block',
    height: `${rect.height}px`,
    left: `${rect.left}px`,
    margin: '0',
    pointerEvents: 'none',
    position: 'absolute',
    top: `${rect.top}px`,
    width: `${rect.width}px`,
  });
};

export const createEditableSurfaceDragHandlers = ({
  getProps,
  getTrace,
  repair,
  runtime,
}: {
  getProps: () => EditableSurfaceLiveProps;
  getTrace: () => EditableKernelTraceRuntime;
  repair: EditableRepairRuntime;
  runtime: EditableDOMRuntime;
}) => {
  const { editor, inputController, state } = runtime;

  const prepareDragDecision = (event: DragEvent<HTMLDivElement>) => {
    if (!runtime.isInteractive) runtime.ensureInteractive();
    const decision = prepareEditableClipboardKernel({
      editor,
      event,
      inputController,
    });
    recordEditableInputIntent(inputController, decision.intent);
    return decision;
  };

  const traceDrag = (
    family: 'dragend' | 'dragover' | 'dragstart',
    event: DragEvent<HTMLDivElement>
  ) => {
    const decision = prepareDragDecision(event);
    getTrace().recordKernelEventTrace(
      family,
      decision.intent,
      event.target,
      decision.ownership
    );
  };

  return {
    onDragEnd: (e: DragEvent<HTMLDivElement>) => {
      const props = getProps();
      traceDrag('dragend', e);
      applyEditableDragEnd({
        editor,
        event: e,
        onDragEnd: props.callbacks.onDragEnd,
        readOnly: props.readOnly,
        state,
      });
      clearEditableDropCursor(e.currentTarget);
    },
    onDragEnter: (e: DragEvent<HTMLDivElement>) => {
      if (!runtime.isInteractive) runtime.ensureInteractive();
      const props = getProps();
      props.callbacks.onDragEnter?.(e);
      applyEditableDragEnter({ editor, event: e, readOnly: props.readOnly });
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      const { relatedTarget } = e;
      const leftRoot =
        !isDOMNode(relatedTarget) ||
        !containsShadowAware(e.currentTarget, relatedTarget);

      if (leftRoot) {
        editor.api.dom.drag.indicate(null);
        clearDragScrollRepaint(e.currentTarget.ownerDocument, editor);
        cancelDragRest(e.currentTarget.ownerDocument, editor);
      }
      getProps().callbacks.onDragLeave?.(e);
      if (leftRoot) clearEditableDropCursor(e.currentTarget);
    },
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      const props = getProps();
      traceDrag('dragover', e);
      const shouldHandleDragOver = applyEditableDragOver({
        editor,
        event: e,
        onDragOver: props.callbacks.onDragOver,
        readOnly: props.readOnly,
        state,
      });

      if (shouldHandleDragOver === false || shouldHandleDragOver === 'block') {
        clearEditableDropCursor(e.currentTarget);
        return;
      }

      updateEditableDropCursor(
        e.currentTarget,
        getEditableDropCursorRect({
          editor,
          event: e,
          rootElement: e.currentTarget,
        })
      );
    },
    onDragStart: (e: DragEvent<HTMLDivElement>) => {
      const props = getProps();
      traceDrag('dragstart', e);
      applyEditableDragStart({
        editor,
        event: e,
        onDragStart: props.callbacks.onDragStart,
        readOnly: props.readOnly,
        state,
      });
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      const props = getProps();
      const trace = getTrace();
      const decision = prepareDragDecision(e);
      trace.beginKernelEventFrame('drop', decision.intent, e.target);
      const dropResult = applyEditableDrop({
        editor,
        event: e,
        onDrop: props.callbacks.onDrop,
        readOnly: props.readOnly,
        reportDrop: runtime.reportDrop,
        runDrop: runtime.runDrop,
      });
      if (dropResult.repair) repair.requestEditableRepair(dropResult.repair);
      trace.recordKernelEventTrace(
        'drop',
        decision.intent,
        e.target,
        decision.ownership,
        dropResult.command
      );
      clearEditableDropCursor(e.currentTarget);
    },
  };
};
