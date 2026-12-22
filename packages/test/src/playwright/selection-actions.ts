import type { Locator, Page } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import type {
  BrowserDoubleClickDragTextRangeOptions,
  BrowserDragTextRangeOptions,
  BrowserScenarioStep,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

export const setSelection = async (
  root: Locator,
  selection: SelectionSnapshot
) => {
  await root.evaluate((element: HTMLElement, expected) => {
    const textNodes = Array.from(
      element.querySelectorAll('[data-editor-node="text"]')
    ).filter((node) => node.closest('[data-editor="true"]') === element);
    const comparePoint = (left: SelectionPoint, right: SelectionPoint) => {
      const count = Math.max(left.path.length, right.path.length);
      for (let index = 0; index < count; index += 1) {
        const diff = (left.path[index] ?? -1) - (right.path[index] ?? -1);
        if (diff !== 0) return diff;
      }
      return left.offset - right.offset;
    };
    const resolvePoint = (point: SelectionPoint) => {
      if (point.path.length === 0) {
        throw new Error('Cannot resolve an empty editor path');
      }
      const owner = textNodes[point.path[0]];
      if (!owner) {
        throw new Error(`Cannot resolve editor path ${point.path.join('.')}`);
      }
      if (
        owner.querySelector('[data-editor-zero-width]') &&
        point.offset === 0
      ) {
        const textLeaf = document
          .createTreeWalker(owner, NodeFilter.SHOW_TEXT)
          .nextNode();
        if (textLeaf && (textLeaf.textContent?.length ?? 0) <= 1) {
          return { node: textLeaf, offset: 1 };
        }
      }
      let remaining = point.offset;
      const walker = document.createTreeWalker(owner, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      let lastTextNode: Node | null = null;
      while (current) {
        lastTextNode = current;
        const length = current.textContent?.length ?? 0;
        if (remaining <= length) return { node: current, offset: remaining };
        remaining -= length;
        current = walker.nextNode();
      }
      return lastTextNode
        ? { node: lastTextNode, offset: lastTextNode.textContent?.length ?? 0 }
        : { node: owner, offset: owner.childNodes.length };
    };

    const anchor = resolvePoint(expected.anchor);
    const focus = resolvePoint(expected.focus);
    const rootNode = element.getRootNode() as Document | ShadowRoot;
    const innerSelection =
      'getSelection' in rootNode
        ? rootNode.getSelection()
        : element.ownerDocument.getSelection();
    if (!innerSelection) throw new Error('Cannot access window selection');

    const cmp = comparePoint(expected.anchor, expected.focus);
    innerSelection.removeAllRanges();
    if (cmp === 0) {
      innerSelection.collapse(anchor.node, anchor.offset);
      return;
    }
    if (cmp > 0 && typeof innerSelection.extend === 'function') {
      const range = element.ownerDocument.createRange();
      range.setStart(focus.node, focus.offset);
      range.setEnd(focus.node, focus.offset);
      innerSelection.addRange(range);
      innerSelection.extend(anchor.node, anchor.offset);
      return;
    }
    const range = element.ownerDocument.createRange();
    range.setStart(anchor.node, anchor.offset);
    range.setEnd(focus.node, focus.offset);
    innerSelection.addRange(range);
  }, selection);
};

export const setDOMSelection = (root: Locator, selection: SelectionSnapshot) =>
  evaluateBrowserOp(root, { op: 'setDOMSelection', selection });

export const dragTextSelection = async (
  page: Page,
  step: Extract<BrowserScenarioStep, { kind: 'dragTextSelection' }>
) => {
  const locator = page.locator(step.selector).nth(step.index ?? 0);
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(
      `Expected selectable text to have a bounding box: ${step.selector}`
    );
  }
  const startXOffset = step.startXOffset ?? 5;
  const endXOffset = step.endXOffset ?? Math.min(box.width - 5, 260);
  const y = box.y + (step.yOffset ?? box.height / 2);

  await page.mouse.move(box.x + startXOffset, y);
  await page.mouse.down();
  await page.mouse.move(box.x + Math.min(box.width - 5, endXOffset), y, {
    steps: step.steps ?? 12,
  });
  await page.mouse.up();
};

const resolveTextDragPoints = (
  root: Locator,
  payload: {
    endAffinity: 'after' | 'inside';
    endOffset: number;
    endText: string;
    endTextNodeIndex: number;
    mode: 'double-click' | 'drag';
    startOffset: number;
    text: string;
    textNodeIndex: number;
  }
) =>
  root.evaluate((element: HTMLElement, arg) => {
    const { ownerDocument } = element;
    const walker = ownerDocument.createTreeWalker(
      element,
      NodeFilter.SHOW_TEXT
    );
    const allTextNodes: Node[] = [];
    while (walker.nextNode()) allTextNodes.push(walker.currentNode);

    const findTextNode = (targetText: string, targetIndex: number) => {
      const target = allTextNodes.filter(
        (node) => node.textContent === targetText
      )[targetIndex];
      if (!target) {
        throw new Error(
          arg.mode === 'double-click'
            ? `Text node not found for double-click drag: ${targetText}`
            : `Text node not found for drag range: ${targetText}`
        );
      }
      return target;
    };

    const startNode = findTextNode(arg.text, arg.textNodeIndex);
    const endNode = findTextNode(arg.endText, arg.endTextNodeIndex);
    if (
      arg.mode === 'drag' &&
      startNode === endNode &&
      arg.startOffset > arg.endOffset
    ) {
      throw new Error('dragTextRange expects startOffset <= endOffset');
    }

    for (const node of [startNode, endNode]) {
      const target =
        node.nodeType === Node.TEXT_NODE
          ? node.parentElement
          : node instanceof Element
            ? node
            : null;
      target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    }

    const pointAt = (
      node: Node,
      offset: number,
      affinity: 'anchor' | 'end' | 'start'
    ) => {
      const textLength = node.textContent?.length ?? 0;
      if (textLength === 0) {
        throw new Error(
          arg.mode === 'double-click'
            ? 'Cannot double-click drag an empty text node'
            : 'Text range has no selectable rect'
        );
      }
      const clamped = Math.max(0, Math.min(offset, textLength));
      const charIndex =
        affinity === 'end'
          ? Math.max(0, Math.min(clamped - 1, textLength - 1))
          : Math.max(0, Math.min(clamped, textLength - 1));
      const range = ownerDocument.createRange();
      range.setStart(node, charIndex);
      range.setEnd(node, Math.min(textLength, charIndex + 1));

      const measure = () =>
        range.getClientRects()[0] ?? range.getBoundingClientRect();
      let rect = measure();
      const view = ownerDocument.defaultView;
      if (arg.mode === 'drag' && view) {
        const margin = 24;
        const deltaY =
          rect.top < margin
            ? rect.top - view.innerHeight / 2
            : rect.bottom > view.innerHeight - margin
              ? rect.bottom - view.innerHeight / 2
              : 0;
        const deltaX =
          rect.left < margin
            ? rect.left - view.innerWidth / 2
            : rect.right > view.innerWidth - margin
              ? rect.right - view.innerWidth / 2
              : 0;
        if (deltaX || deltaY) {
          view.scrollBy(deltaX, deltaY);
          rect = measure();
        }
      }
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        throw new Error(
          arg.mode === 'double-click'
            ? `Text offset has no selectable rect: ${arg.text} @ ${offset}`
            : 'Text range has no selectable rect'
        );
      }
      const x =
        affinity === 'anchor'
          ? rect.left + rect.width / 2
          : affinity === 'start'
            ? rect.left + 1
            : arg.endAffinity === 'after' && offset >= textLength
              ? rect.right + 2
              : Math.max(rect.left + 1, rect.right - 1);
      return { x, y: rect.top + rect.height / 2 };
    };

    if (arg.mode === 'double-click') {
      const forward = arg.endOffset >= arg.startOffset;
      const start = pointAt(startNode, arg.startOffset, 'anchor');
      const end = pointAt(endNode, arg.endOffset, forward ? 'end' : 'start');
      return { end, start };
    }

    const start = pointAt(startNode, arg.startOffset, 'start');
    const end = pointAt(endNode, arg.endOffset, 'end');
    return { end, start };
  }, payload);

export const dragTextRange = async (
  root: Locator,
  {
    direction = 'forward',
    endAffinity = 'inside',
    endOffset,
    endText,
    endTextNodeIndex,
    settleMs = 0,
    startOffset,
    steps = 16,
    text,
    textNodeIndex = 0,
  }: BrowserDragTextRangeOptions
) => {
  await root
    .getByText(text, { exact: true })
    .nth(textNodeIndex)
    .scrollIntoViewIfNeeded();

  if (endText && endText !== text) {
    await root
      .getByText(endText, { exact: true })
      .nth(endTextNodeIndex ?? textNodeIndex)
      .scrollIntoViewIfNeeded();
  }

  const points = await resolveTextDragPoints(root, {
    endAffinity,
    endOffset,
    endText: endText ?? text,
    endTextNodeIndex: endTextNodeIndex ?? textNodeIndex,
    mode: 'drag',
    startOffset,
    text,
    textNodeIndex,
  });
  const page = root.page();
  const startPoint = direction === 'backward' ? points.end : points.start;
  const endPoint = direction === 'backward' ? points.start : points.end;

  await page.mouse.move(startPoint.x, startPoint.y);
  await page.mouse.down();
  await page.mouse.move(endPoint.x, endPoint.y, { steps });
  if (settleMs > 0) await page.waitForTimeout(settleMs);
  await page.mouse.up();
};

export const doubleClickDragTextRange = async (
  root: Locator,
  {
    doubleClickOffset,
    endOffset,
    gestureDelayMs = 35,
    steps = 16,
    text,
    textNodeIndex = 0,
  }: BrowserDoubleClickDragTextRangeOptions
) => {
  const points = await resolveTextDragPoints(root, {
    endAffinity: 'inside',
    endOffset,
    endText: text,
    endTextNodeIndex: textNodeIndex,
    mode: 'double-click',
    startOffset: doubleClickOffset,
    text,
    textNodeIndex,
  });
  const page = root.page();

  await page.mouse.move(points.start.x, points.start.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(gestureDelayMs);
  await page.mouse.down({ clickCount: 2 });
  await page.waitForTimeout(gestureDelayMs);
  await page.mouse.move(points.end.x, points.end.y, { steps });
  await page.mouse.up({ clickCount: 2 });
};
