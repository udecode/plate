import { useEffect, useLayoutEffect } from 'react';

import type { Range } from '../../../core';
import { provide, selectionGet, slotFacet } from '../../../core';
import {
  FormatPainterPlugin as CoreFormatPainterPlugin,
  formatPainterArm,
  formatPainterCapture,
  formatPainterCopy,
  formatPainterDisarm,
  formatPainterPaintFromPointer,
  formatPainterPaste,
  getFormatPainterViewStore,
  resolveDocumentEdgePoint,
} from '../../../features/basic-styles/format-painter';
import { useEditor } from '../../../react/controller';
import type { EditableSiblingProps } from '../../../react/element';
import { withReactExtensions } from '../../../react/react-facets';
import { useEditorReadOnly } from '../../../react/selectors';
import { useViewStore } from '../../store/react/hooks';

export {
  formatPainterArm,
  formatPainterCapture,
  formatPainterCopy,
  formatPainterDisarm,
  formatPainterPaintFromPointer,
  formatPainterPaste,
};

export type {
  CapturedFormat,
  FormatPainterRangeAnchor,
  FormatPainterViewState,
} from '../../../features/basic-styles/format-painter';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const FORMAT_PAINTER_ATTRIBUTE = 'data-editor-format-painter';
const mountedHosts =
  /*#__PURE__*/
  new WeakMap<object, number>();

function FormatPainterHostAttribute({ editableRef }: EditableSiblingProps) {
  useFormatPainter(CoreFormatPainterPlugin, editableRef);
  return null;
}

function useFormatPainter(
  plugin: typeof CoreFormatPainterPlugin,
  editableRef: EditableSiblingProps['editableRef']
) {
  const editor = useEditor();
  const armed = useViewStore(plugin, (state) => state.armed);
  const readOnly = useEditorReadOnly();

  useIsomorphicLayoutEffect(() => {
    const scopeKey = getFormatPainterViewStore(editor);
    mountedHosts.set(scopeKey, (mountedHosts.get(scopeKey) ?? 0) + 1);
    return () => {
      const remaining = (mountedHosts.get(scopeKey) ?? 1) - 1;
      if (remaining > 0) {
        mountedHosts.set(scopeKey, remaining);
      } else {
        mountedHosts.delete(scopeKey);
        formatPainterDisarm(editor);
      }
    };
  }, [editor]);

  useIsomorphicLayoutEffect(() => {
    const host = editableRef.current;
    if (!host) return undefined;
    if (readOnly || armed === 'off') {
      host.removeAttribute(FORMAT_PAINTER_ATTRIBUTE);
      return undefined;
    }

    host.setAttribute(FORMAT_PAINTER_ATTRIBUTE, armed);

    const ownerDoc = host.ownerDocument;
    const ownerWin = ownerDoc.defaultView ?? window;
    let pointerActive = false;
    const selectedText = () => {
      const selection = ownerDoc.getSelection();
      if (
        !selection ||
        selection.isCollapsed ||
        !host.contains(selection.anchorNode) ||
        !host.contains(selection.focusNode)
      ) {
        return null;
      }
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      return { anchorNode, anchorOffset, focusNode, focusOffset };
    };
    let touchSelection: ReturnType<typeof selectedText> = null;
    let paintTimer: ReturnType<typeof setTimeout> | null = null;

    const detachWindowListeners = () => {
      touchSelection = null;
      ownerWin.removeEventListener('pointerup', onPointerUp, false);
      ownerWin.removeEventListener('pointercancel', onPointerCancel, false);
      ownerWin.removeEventListener('mouseup', onMouseUp, false);
    };

    const finishPaint = () => {
      if (!pointerActive) return;
      pointerActive = false;
      detachWindowListeners();

      if (paintTimer !== null) {
        clearTimeout(paintTimer);
      }

      // Wait for mouseup default selection collapse / browser selectionchange
      // to settle before syncing and painting.
      paintTimer = setTimeout(() => {
        paintTimer = null;
        if (!host.isConnected) return;
        const domSel = ownerDoc.getSelection?.();
        let overrideRange: Range | null = null;

        if (domSel && domSel.anchorNode && domSel.focusNode) {
          const anchorInHost = host.contains(domSel.anchorNode);
          const focusInHost = host.contains(domSel.focusNode);
          if (anchorInHost && focusInHost) {
            ownerDoc.dispatchEvent(new Event('selectionchange'));
          } else if (anchorInHost && !focusInHost) {
            ownerDoc.dispatchEvent(new Event('selectionchange'));
            const curSel = selectionGet(editor);
            if (curSel?.kind === 'text') {
              const pos = host.compareDocumentPosition(domSel.focusNode);
              const edgePt =
                pos & host.DOCUMENT_POSITION_FOLLOWING
                  ? resolveDocumentEdgePoint(editor, 'end', curSel.root)
                  : pos & host.DOCUMENT_POSITION_PRECEDING
                    ? resolveDocumentEdgePoint(editor, 'start', curSel.root)
                    : null;
              if (edgePt) {
                overrideRange = {
                  anchor: curSel.anchor,
                  focus: edgePt,
                };
              }
            }
          }
        }

        formatPainterPaintFromPointer(editor, overrideRange);
      }, 0);
    };

    const onPointerUp = () => finishPaint();
    const onMouseUp = () => finishPaint();
    const onPointerCancel = (event: PointerEvent) => {
      const selection = event.pointerType === 'touch' ? selectedText() : null;
      // Android cancels the pointer when a long press selects a word.
      if (
        selection &&
        (!touchSelection ||
          selection.anchorNode !== touchSelection.anchorNode ||
          selection.focusNode !== touchSelection.focusNode ||
          selection.anchorOffset !== touchSelection.anchorOffset ||
          selection.focusOffset !== touchSelection.focusOffset)
      ) {
        finishPaint();
        return;
      }
      pointerActive = false;
      detachWindowListeners();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || readOnly) return;
      if (
        event.target instanceof ownerWin.Element &&
        event.target.closest(
          '[contenteditable="false"], input, button, select, textarea'
        )
      ) {
        return;
      }
      touchSelection = event.pointerType === 'touch' ? selectedText() : null;
      pointerActive = true;
      // For mouse input, wait for mouseup (which runs after click-collapse of
      // an existing selection); for touch/pen, listen to pointerup.
      if (event.pointerType === 'mouse') {
        ownerWin.addEventListener('mouseup', onMouseUp, false);
      } else {
        ownerWin.addEventListener('pointerup', onPointerUp, false);
      }
      ownerWin.addEventListener('pointercancel', onPointerCancel, false);
    };

    const onEscapeKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      if (formatPainterDisarm(editor)) {
        // native-override: consume Escape when disarming the active format painter brush
        event.preventDefault();
      }
    };

    host.addEventListener('pointerdown', onPointerDown, true);
    ownerDoc.addEventListener('keydown', onEscapeKeyDown, false);

    return () => {
      if (paintTimer !== null) {
        clearTimeout(paintTimer);
        paintTimer = null;
      }
      host.removeAttribute(FORMAT_PAINTER_ATTRIBUTE);
      host.removeEventListener('pointerdown', onPointerDown, true);
      ownerDoc.removeEventListener('keydown', onEscapeKeyDown, false);
      detachWindowListeners();
    };
  }, [armed, editableRef, editor, plugin, readOnly]);
}

/**
 * Copy the look of one piece of text onto another. Arm the brush on a
 * selection, then make a pointer selection: the brush paints it, or the word
 * under a click or tap, and a once brush goes down.
 */
export const FormatPainterPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreFormatPainterPlugin, () => [
    provide(slotFacet, {
      component: FormatPainterHostAttribute,
      name: 'afterEditable',
      pluginKey: CoreFormatPainterPlugin.key,
    }),
  ]);
