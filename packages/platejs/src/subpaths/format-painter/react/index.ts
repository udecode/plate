import { useEffect, useLayoutEffect } from 'react';

import {
  allBlocks,
  definePlugin,
  point,
  rangeOf,
  selectionOf,
  type Span,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import {
  FormatPainterPlugin as CoreFormatPainterPlugin,
  formatPainterArm,
  formatPainterCapture,
  formatPainterCopy,
  formatPainterDisarm,
  formatPainterPaintFromPointer,
  formatPainterPaste,
  getFormatPainterViewStore,
} from '../../../features/basic-styles/format-painter';
import { useEditor } from '../../../react/context';
import { slotView } from '../../../react/elements';
import type { SlotProps } from '../../../react/plate-view';
import { useEditorReadOnly, useViewStore } from '../../../react/selectors';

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
const mountedHosts = new WeakMap<object, number>();

function FormatPainterHostAttribute({ mounted }: SlotProps) {
  useFormatPainter(CoreFormatPainterPlugin, mounted?.host ?? null);
  return null;
}

function useFormatPainter(
  plugin: typeof CoreFormatPainterPlugin,
  host: HTMLElement | null
) {
  const editor = useEditor();
  const armed = useViewStore(plugin, (state) => {
    const rec = state as Readonly<{ armed?: string }>;
    return rec.armed ?? 'off';
  });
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
      if (paintTimer !== null) clearTimeout(paintTimer);

      paintTimer = setTimeout(() => {
        paintTimer = null;
        if (!host.isConnected) return;
        const domSel = ownerDoc.getSelection?.();
        let overrideRange: Span | null = null;

        if (domSel && domSel.anchorNode && domSel.focusNode) {
          const anchorInHost = host.contains(domSel.anchorNode);
          const focusInHost = host.contains(domSel.focusNode);
          if (anchorInHost && focusInHost) {
            ownerDoc.dispatchEvent(new Event('selectionchange'));
          } else if (anchorInHost && !focusInHost) {
            ownerDoc.dispatchEvent(new Event('selectionchange'));
            const range = rangeOf(selectionOf(editor));
            if (range) {
              const rangeRoot = selectionRoot(range);
              const blocks = allBlocks(editor, rangeRoot);
              const pos = host.compareDocumentPosition(domSel.focusNode);
              const edgeBlock =
                pos & host.DOCUMENT_POSITION_FOLLOWING
                  ? blocks.at(-1)
                  : pos & host.DOCUMENT_POSITION_PRECEDING
                    ? blocks[0]
                    : undefined;
              if (edgeBlock) {
                const edgePos =
                  pos & host.DOCUMENT_POSITION_FOLLOWING
                    ? edgeBlock.end
                    : edgeBlock.start;
                overrideRange = {
                  anchor: range.anchor,
                  focus: point(edgePos, rangeRoot),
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
        // native-override: Escape disarms an active format painter brush without leaving editor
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
  }, [armed, editor, host, readOnly]);
}

/**
 * Copy the look of one piece of text onto another. Arm the brush on a
 * selection, then make a pointer selection: the brush paints it, or the word
 * under a click or tap, and a once brush goes down.
 */
export const FormatPainterPlugin = definePlugin({
  build: () => [slotView('afterEditable', FormatPainterHostAttribute)],
  key: CoreFormatPainterPlugin.key,
  requires: [CoreFormatPainterPlugin],
});
