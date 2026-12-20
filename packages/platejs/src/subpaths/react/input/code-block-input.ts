import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../../core';
import {
  findEnclosingBlockEl,
  isInsideNestedEditorRoot,
} from '../../../dom/input-helpers';
import type { InputPointerDragContext } from '../../../dom/input/pointer-types';
import { toDOMPoint } from '../../../dom/reconciler';
import { readDOMSelectionRange } from '../../../dom/selection-writes';
import type { MountedBlockSlotView } from '../../../dom/types';

export const resolveCodeBlockLineClickPoint: (params: {
  readonly blockIdx: number;
  readonly blockNode: ElementNode;
  readonly doc: Document;
  readonly getBlock: (index: number) => Descendant | null;
  readonly isCodeBlockType: (t: string) => boolean;
  readonly slotView: MountedBlockSlotView;
  readonly x: number;
  readonly y: number;
}) => Point | null = ({
  blockIdx,
  blockNode,
  doc,
  getBlock,
  isCodeBlockType,
  slotView,
  x,
  y,
}) => {
  if (!isCodeBlockType(blockNode.type)) return null;
  let leafPath: Path | null = null;
  let leafText = '';
  const findMultilineLeaf = (node: Descendant, path: Path): boolean => {
    if (isTextNode(node)) {
      if (node.text.includes('\n')) {
        leafPath = path;
        leafText = node.text;
        return true;
      }
      return false;
    }
    for (let i = 0; i < node.children.length; i += 1) {
      if (findMultilineLeaf(node.children[i], [...path, i])) return true;
    }
    return false;
  };
  if (!findMultilineLeaf(blockNode, [blockIdx]) || !leafPath) return null;
  const blockEl = slotView.getBlockElement(blockIdx);
  const textHost =
    blockEl?.querySelector<HTMLElement>(
      '[data-editor-text-flow-host="true"], [data-editor-node="text"]'
    ) ?? null;
  const domNodes: globalThis.Text[] = [];
  const domStarts: number[] = [];
  let totalDomLen = 0;
  let combinedDomText = '';
  if (textHost) {
    const walker = doc.createTreeWalker(textHost, 4);
    for (
      let cur = walker.nextNode() as globalThis.Text | null;
      cur;
      cur = walker.nextNode() as globalThis.Text | null
    ) {
      if (cur.data.length === 0) continue;
      domNodes.push(cur);
      domStarts.push(totalDomLen);
      totalDomLen += cur.data.length;
      combinedDomText += cur.data;
    }
  }
  if (domNodes.length === 0) {
    const startDom = toDOMPoint(
      slotView,
      { offset: 0, path: leafPath },
      null,
      getBlock
    );
    if (!startDom || startDom[0].nodeType !== 3) return null;
    const single = startDom[0] as globalThis.Text;
    domNodes.push(single);
    domStarts.push(0);
    totalDomLen = single.data.length;
    combinedDomText = single.data;
  }
  const domPointAt = (
    offset: number,
    preferEnd = false
  ): [globalThis.Text, number] => {
    const clamped = Math.max(0, Math.min(offset, totalDomLen));
    let lo = 0;
    let hi = domNodes.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const startAtMid = domStarts[mid];
      if (preferEnd ? startAtMid < clamped : startAtMid <= clamped) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const targetNode = domNodes[lo];
    const localOff = Math.max(
      0,
      Math.min(clamped - domStarts[lo], targetNode.data.length)
    );
    return [targetNode, localOff];
  };
  const lines: Array<{ readonly end: number; readonly start: number }> = [];
  let lineStart = 0;
  for (let i = 0; i <= leafText.length; i += 1) {
    if (i === leafText.length || leafText[i] === '\n') {
      lines.push({ end: i, start: lineStart });
      lineStart = i + 1;
    }
  }
  const measured: Array<{
    readonly bottom: number;
    readonly end: number;
    readonly isBlank: boolean;
    readonly right: number;
    readonly start: number;
    readonly top: number;
  } | null> = [];
  let lastMeasuredBottom = Number.NEGATIVE_INFINITY;
  for (const line of lines) {
    try {
      const r = doc.createRange();
      const s = Math.min(line.start, totalDomLen);
      const e = Math.min(line.end, totalDomLen);
      if (s < e) {
        const [startNode, startOff] = domPointAt(s, false);
        const [endNode, endOff] = domPointAt(e, true);
        r.setStart(startNode, startOff);
        r.setEnd(endNode, endOff);
        const rects = Array.from(r.getClientRects()).filter(
          (rc) => rc.height > 0 || rc.width > 0
        );
        const rowRects = rects.filter(
          (rc) => y >= rc.top - 2 && y <= rc.bottom + 2
        );
        if (rowRects.length > 0) {
          let minTop = Number.POSITIVE_INFINITY;
          let maxBottom = Number.NEGATIVE_INFINITY;
          let maxRight = Number.NEGATIVE_INFINITY;
          for (const rc of rowRects) {
            if (rc.top < minTop) minTop = rc.top;
            if (rc.bottom > maxBottom) maxBottom = rc.bottom;
            if (rc.right > maxRight) maxRight = rc.right;
          }
          measured.push({
            bottom: maxBottom,
            end: line.end,
            isBlank: false,
            right: maxRight,
            start: line.start,
            top: minTop,
          });
          lastMeasuredBottom = maxBottom;
          continue;
        }
        const fallbackRect = rects.at(-1);
        if (fallbackRect) {
          measured.push({
            bottom: fallbackRect.bottom,
            end: line.end,
            isBlank: false,
            right: fallbackRect.right,
            start: line.start,
            top: fallbackRect.top,
          });
          lastMeasuredBottom = fallbackRect.bottom;
          continue;
        }
      } else {
        let blankRect: DOMRect | null = null;
        if (s < totalDomLen && combinedDomText[s] === '\n') {
          const [startNode, startOff] = domPointAt(s, false);
          const [endNode, endOff] = domPointAt(s + 1, true);
          r.setStart(startNode, startOff);
          r.setEnd(endNode, endOff);
          const br = r.getClientRects()[0] ?? r.getBoundingClientRect();
          if (
            br &&
            br.height > 0 &&
            (lastMeasuredBottom === Number.NEGATIVE_INFINITY ||
              br.top >= lastMeasuredBottom - 2)
          ) {
            blankRect = br;
          }
        }
        if (!blankRect) {
          const [startNode, startOff] = domPointAt(s, false);
          r.setStart(startNode, startOff);
          r.collapse(true);
          const cr = r.getClientRects()[0] ?? r.getBoundingClientRect();
          if (
            cr &&
            cr.height > 0 &&
            (lastMeasuredBottom === Number.NEGATIVE_INFINITY ||
              cr.top >= lastMeasuredBottom - 2)
          ) {
            blankRect = cr;
          }
        }
        if (blankRect) {
          measured.push({
            bottom: blankRect.bottom,
            end: line.end,
            isBlank: true,
            right: blankRect.right,
            start: line.start,
            top: blankRect.top,
          });
          lastMeasuredBottom = blankRect.bottom;
          continue;
        }
      }
    } catch {
      // Ignore range measurement errors.
    }
    measured.push(null);
  }
  for (let i = 0; i < lines.length; i += 1) {
    const m = measured[i];
    if (m) {
      if (y >= m.top - 2 && y <= m.bottom + 2) {
        if (m.isBlank) return { offset: m.start, path: leafPath };
        if (x >= m.right + 1) return { offset: m.end, path: leafPath };
        return null;
      }
    } else if (lines[i].start === lines[i].end) {
      let prevIdx = i - 1;
      while (prevIdx >= 0 && !measured[prevIdx]) prevIdx -= 1;
      let nextIdx = i + 1;
      while (nextIdx < measured.length && !measured[nextIdx]) nextIdx += 1;
      const prevM = prevIdx >= 0 ? measured[prevIdx] : null;
      const nextM = nextIdx < measured.length ? measured[nextIdx] : null;
      const gapCount = nextIdx - prevIdx - 1;
      if (prevM && nextM && gapCount > 0) {
        const totalGap = nextM.top - prevM.bottom;
        if (totalGap > 0) {
          const slotH = totalGap / gapCount;
          const slotIdx = i - prevIdx - 1;
          const bandTop = prevM.bottom + slotIdx * slotH;
          const bandBottom = bandTop + slotH;
          if (y >= bandTop - 1 && y <= bandBottom + 1) {
            return { offset: lines[i].start, path: leafPath };
          }
        }
      }
    }
  }
  return null;
};

export function handleCodeBlockPointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent
): boolean {
  const {
    commitCollapsedSelection,
    editable,
    editor,
    foreignSurfaces,
    getBlock,
    getDomSel,
    getSelectionHintIdx,
    inEditable,
    isCodeBlockType,
    ps,
    syncSelectionToDOM,
  } = ctx;
  if (
    mouseEv.detail !== 1 ||
    mouseEv.shiftKey ||
    mouseEv.ctrlKey ||
    mouseEv.metaKey ||
    mouseEv.altKey ||
    !(event.target instanceof Node) ||
    !inEditable(event.target) ||
    foreignSurfaces.contains(event.target) ||
    isInsideNestedEditorRoot(editable, event.target)
  ) {
    return false;
  }
  if (mouseEv.button === 2) {
    const domSelNow = getDomSel();
    if (
      !domSelNow ||
      domSelNow.rangeCount === 0 ||
      domSelNow.isCollapsed ||
      !domSelNow.anchorNode ||
      !inEditable(domSelNow.anchorNode)
    ) {
      return false;
    }
    const domSelRange = readDOMSelectionRange(domSelNow);
    const rangeRects = domSelRange
      ? Array.from(domSelRange.getClientRects())
      : [];
    const insideExpanded = rangeRects.some(
      (r) =>
        mouseEv.clientX >= r.left &&
        mouseEv.clientX <= r.right &&
        mouseEv.clientY >= r.top &&
        mouseEv.clientY <= r.bottom
    );
    if (insideExpanded) return false;
  } else if (mouseEv.button !== 0) {
    return false;
  }
  const codeBlockEl = findEnclosingBlockEl(
    editable,
    event.target,
    getSelectionHintIdx()
  );
  if (!codeBlockEl || typeof codeBlockEl.__edBlockIdx !== 'number') {
    return false;
  }
  const codeBlockIdx = codeBlockEl.__edBlockIdx;
  const codeBlockNode = getBlock(codeBlockIdx);
  if (
    !codeBlockNode ||
    !isElementNode(codeBlockNode) ||
    !isCodeBlockType(codeBlockNode.type)
  ) {
    return false;
  }
  const snappedCodePt = resolveCodeBlockLineClickPoint({
    blockIdx: codeBlockIdx,
    blockNode: codeBlockNode,
    doc: ctx.doc,
    getBlock,
    isCodeBlockType,
    slotView: ctx.slotView,
    x: mouseEv.clientX,
    y: mouseEv.clientY,
  });
  if (!snappedCodePt) return false;
  ps.pointerDownInEditable = true;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = 0;
  if (mouseEv.button === 0) {
    // native-override: clicking past code-block line end snaps caret to logical line end in model
    mouseEv.preventDefault();
  }
  editor.tx(
    (tx) => {
      commitCollapsedSelection(tx, snappedCodePt);
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  syncSelectionToDOM();
  return true;
}
