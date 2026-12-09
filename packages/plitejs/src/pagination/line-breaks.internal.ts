import type { PageLineBox } from './index';

const LINE_CLUSTER_TOLERANCE_PX = 3;

const isIgnoredNode = (node: Node, stopAt: HTMLElement): boolean => {
  let cur: Node | null = node;

  while (cur && cur !== stopAt) {
    if (cur.nodeType === 1) {
      const el = cur as Element;

      if (
        el.getAttribute('data-editor-root-chrome-ignore') === 'true' ||
        el.getAttribute('data-editor-page-line-break') === 'true' ||
        el.getAttribute('contenteditable') === 'false'
      ) {
        return true;
      }
    }
    cur = cur.parentNode;
  }

  return false;
};

/**
 * Measure intrinsic visual line boxes inside one mounted paragraph block using
 * DOM `Range.getClientRects()`, skipping non-editable/chrome/line-break widgets
 * and returning unzoomed block-relative coordinates plus UTF-16 text offsets.
 */
export const measureBlockLineBoxes = (
  blockEl: HTMLElement,
  zoom: number
): readonly PageLineBox[] => {
  const doc = blockEl.ownerDocument;

  if (!doc || typeof doc.createRange !== 'function') return [];

  const safeZoom = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
  const blockTop = blockEl.getBoundingClientRect().top;
  const range = doc.createRange();
  // NodeFilter.SHOW_TEXT === 4
  const walker = doc.createTreeWalker(blockEl, 4);
  const lines: Array<{
    bottom: number;
    breakOffset: number;
    top: number;
  }> = [];

  let offset = 0;
  let currentNode = walker.nextNode();

  while (currentNode) {
    const text = currentNode.nodeValue ?? '';
    const len = text.length;

    if (len > 0 && !isIgnoredNode(currentNode, blockEl)) {
      let charIdx = 0;

      while (charIdx < len) {
        // Probe word/segment chunks to cluster visual lines accurately while
        // keeping DOM calls bounded on long paragraphs.
        let nextIdx = charIdx + 1;

        while (
          nextIdx < len &&
          text[nextIdx] !== ' ' &&
          text[nextIdx] !== '\n'
        ) {
          nextIdx += 1;
        }
        if (nextIdx < len) nextIdx += 1;

        try {
          range.setStart(currentNode, charIdx);
          range.setEnd(currentNode, nextIdx);
          const rects = range.getClientRects();

          for (const rect of rects) {
            if (!rect || rect.height <= 0) continue;
            const relTop = (rect.top - blockTop) / safeZoom;
            const relBottom = (rect.bottom - blockTop) / safeZoom;
            const last = lines.at(-1);

            if (
              last &&
              Math.abs(relTop - last.top) <= LINE_CLUSTER_TOLERANCE_PX
            ) {
              last.top = Math.min(last.top, relTop);
              last.bottom = Math.max(last.bottom, relBottom);
            } else {
              lines.push({
                bottom: relBottom,
                breakOffset: offset + charIdx,
                top: relTop,
              });
            }
          }
        } catch {
          // Detached or invalid text node during teardown.
        }

        charIdx = nextIdx;
      }

      offset += len;
    }

    currentNode = walker.nextNode();
  }

  if (lines.length < 2) return [];

  return lines.map((line) =>
    Object.freeze({
      breakOffset: line.breakOffset,
      height: Math.max(1, line.bottom - line.top),
      top: Math.max(0, line.top),
    })
  );
};
