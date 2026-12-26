import type { EditorBrowserDom } from './browser-ops-dom';
import type { readBlockTextWithLengths } from './dom-eval-helpers';
import type {
  BrowserTextPathRangeClickOptions,
  PlaceholderShape,
  RenderedBlockDOMShapeSnapshot,
} from './types';

// Self-contained factory embedded into runEditorInspectOp; keep all helpers
// inside so Playwright serializes it with zero external closures.
export function createEditorInspectHelpers(
  element: HTMLElement,
  dom: EditorBrowserDom,
  readBlockText: typeof readBlockTextWithLengths
) {
  const readBlockTexts = (): string[] =>
    Array.from(element.querySelectorAll('[data-editor-node="element"]'))
      .filter((block) => {
        for (
          let node = block.parentElement;
          node && node !== element;
          node = node.parentElement
        ) {
          if (node.matches('[data-editor-node="element"]')) return false;
        }
        return true;
      })
      .map(readBlockText);

  const readRenderedBlocks = (
    targetIndex?: number
  ): RenderedBlockDOMShapeSnapshot[] => {
    const blocks = Array.from(
      element.querySelectorAll('[data-editor-node="element"]')
    ).filter((block) => {
      if (block.closest('[data-editor-node="value"]') !== element) {
        return false;
      }
      const parent = block.parentElement?.closest(
        '[data-editor-node="element"]'
      );
      return (
        !parent || parent.closest('[data-editor-node="value"]') !== element
      );
    });
    const mapBlock = (
      block: Element,
      index: number
    ): RenderedBlockDOMShapeSnapshot => {
      const range = block.ownerDocument.createRange();
      range.selectNodeContents(block);
      const tops = new Set<number>();
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width !== 0 || rect.height !== 0) {
          tops.add(Math.round(rect.top));
        }
      }
      const textContent = dom.normalizeText(block.textContent ?? '');
      const innerText = dom.normalizeText(
        block instanceof HTMLElement
          ? (block.innerText ?? block.textContent ?? '')
          : (block.textContent ?? '')
      );
      const zeroWidthNodes = Array.from(
        block.querySelectorAll('[data-editor-zero-width]')
      ).map((zw, zwIndex) => ({
        hasBr: Boolean(zw.querySelector('br')),
        hasFEFF: zw.textContent?.includes('\uFEFF') ?? false,
        html: zw.innerHTML,
        index: zwIndex,
        kind: zw.getAttribute('data-editor-zero-width'),
        length: zw.getAttribute('data-editor-length'),
        textContent: zw.textContent ?? '',
      }));
      return {
        index,
        innerText,
        lineBoxCount: tops.size,
        textContent,
        unexpectedZeroWidthBreaks: zeroWidthNodes.filter(
          (zw) => textContent !== '' && zw.hasBr
        ),
        zeroWidthNodes,
      };
    };

    if (typeof targetIndex === 'number') {
      const block = blocks[targetIndex];
      return block ? [mapBlock(block, targetIndex)] : [];
    }
    return blocks.map(mapBlock);
  };

  const readPlaceholderShape = (
    selector = '[data-editor-zero-width]'
  ): PlaceholderShape | null => {
    const zw = element.querySelector(selector);
    return zw
      ? {
          hasBr: Boolean(zw.querySelector('br')),
          hasFEFF: zw.textContent?.includes('\uFEFF') ?? false,
          kind: zw.getAttribute('data-editor-zero-width'),
        }
      : null;
  };

  const resolveClickTextOffsetPoint = (path: number[], offset: number) => {
    const resolvedPoint = dom.handle?.resolveDOMPoint?.({ offset, path });
    const textElement = dom.findTextElement(path, {
      fallbackByIndex: true,
      ownRootOnly: false,
    });
    const stringElement = textElement?.querySelector(
      '[data-editor-string], [data-editor-zero-width]'
    );
    const resolvedElement =
      resolvedPoint?.[0].nodeType === Node.ELEMENT_NODE
        ? (resolvedPoint[0] as Element)
        : resolvedPoint?.[0].parentElement;
    (resolvedElement ?? stringElement ?? textElement)?.scrollIntoView({
      block: 'center',
      inline: 'nearest',
    });
    let targetNode: Node | null = resolvedPoint?.[0] ?? null;
    let targetOffset = resolvedPoint?.[1] ?? 0;
    if (!targetNode && textElement) {
      const resolved = dom.resolveOffsetInTextElement(textElement, offset, {
        fallbackToContainer: false,
      });
      if (resolved) {
        targetNode = resolved.node;
        targetOffset = resolved.offset;
      }
    }
    if (!targetNode) {
      throw new Error(`Missing DOM target for ${path.join('.')}`);
    }
    const range = element.ownerDocument.createRange();
    range.setStart(targetNode, targetOffset);
    range.collapse(true);
    const caretRect = range.getBoundingClientRect();
    const caretClientRect = Array.from(range.getClientRects())[0];
    let probeRect: DOMRect | null = null;
    if (targetNode.nodeType === Node.TEXT_NODE) {
      const textLength = targetNode.textContent?.length ?? 0;
      const probeRange = element.ownerDocument.createRange();
      const probeStart =
        targetOffset >= textLength
          ? Math.max(0, textLength - 1)
          : Math.max(0, targetOffset);
      const probeEnd = Math.min(textLength, probeStart + 1);
      if (probeEnd > probeStart) {
        probeRange.setStart(targetNode, probeStart);
        probeRange.setEnd(targetNode, probeEnd);
        probeRect = probeRange.getBoundingClientRect();
      }
    }
    const rect =
      caretClientRect ??
      (caretRect.height > 0 || caretRect.width > 0 ? caretRect : null) ??
      probeRect ??
      (stringElement ?? textElement)?.getBoundingClientRect();
    if (!rect) {
      throw new Error(`Cannot resolve click rect for ${path.join('.')}`);
    }
    const x =
      probeRect && targetNode.nodeType === Node.TEXT_NODE
        ? targetOffset >= (targetNode.textContent?.length ?? 0)
          ? probeRect.right -
            Math.min(Math.max(probeRect.width * 0.25, 1), probeRect.width / 2)
          : probeRect.left
        : rect.left + Math.min(Math.max(rect.width / 2, 1), 4);
    const view = element.ownerDocument.defaultView;
    return {
      isTopFrame: !view || view === view.top,
      x,
      y: rect.top + rect.height / 2,
    };
  };

  const resolveClickTextPathRangePoint = (
    path: number[],
    startOffset: number,
    endOffset: number,
    xAffinity: NonNullable<BrowserTextPathRangeClickOptions['xAffinity']>
  ) => {
    const textElement = dom.findTextElement(path);
    if (!textElement) {
      throw new Error(`Missing DOM text node for ${path.join('.')}`);
    }
    const range = element.ownerDocument.createRange();
    const start = dom.resolveOffsetInTextElement(textElement, startOffset);
    const end = dom.resolveOffsetInTextElement(textElement, endOffset);
    if (!start || !end) {
      throw new Error(
        `Missing DOM offset for ${path.join('.')} ${startOffset}-${endOffset}`
      );
    }
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      throw new Error(
        `Text range has no selectable rect: ${path.join('.')} ${startOffset}-${endOffset}`
      );
    }
    const view = element.ownerDocument.defaultView;
    return {
      isTopFrame: !view || view === view.top,
      x:
        xAffinity === 'center'
          ? rect.left + rect.width / 2
          : xAffinity === 'end'
            ? Math.max(rect.left + 1, rect.right - 1)
            : rect.left,
      y: rect.top + rect.height / 2,
    };
  };

  return {
    readBlockTexts,
    readPlaceholderShape,
    readRenderedBlocks,
    resolveClickTextOffsetPoint,
    resolveClickTextPathRangePoint,
  };
}
