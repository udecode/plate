import { expect } from '@playwright/test';

import { FAST_POLL_OPTIONS } from './constants';
import type {
  EditorRoot,
  DOMSelectionLocationSnapshot,
  RenderedBlockDOMShapeSnapshot,
  RenderedDOMShapeExpectation,
} from './types';

type DOMSelectionLocationReader = (
  root: EditorRoot
) => Promise<DOMSelectionLocationSnapshot | null>;

export const getRenderedBlockDOMShapes = async (
  root: EditorRoot
): Promise<RenderedBlockDOMShapeSnapshot[]> =>
  root.evaluate((element: HTMLElement) => {
    const normalizeText = (text: string) => text.replace(/\uFEFF/g, '');
    const countLineBoxes = (block: Element) => {
      const { ownerDocument } = block;
      const range = ownerDocument.createRange();

      range.selectNodeContents(block);

      const tops = new Set<number>();

      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width === 0 && rect.height === 0) {
          continue;
        }

        tops.add(Math.round(rect.top));
      }

      return tops.size;
    };

    return Array.from(element.querySelectorAll('[data-editor-node="element"]'))
      .filter((block) => {
        if (block.closest('[data-editor-node="value"]') !== element) {
          return false;
        }
        const parentElement = block.parentElement?.closest(
          '[data-editor-node="element"]'
        );

        return (
          !parentElement ||
          parentElement.closest('[data-editor-node="value"]') !== element
        );
      })
      .map((block, index) => {
        const textContent = normalizeText(block.textContent ?? '');
        const innerText = normalizeText(
          block instanceof HTMLElement
            ? (block.innerText ?? block.textContent ?? '')
            : (block.textContent ?? '')
        );
        const zeroWidthNodes = Array.from(
          block.querySelectorAll('[data-editor-zero-width]')
        ).map((zeroWidth, zeroWidthIndex) => ({
          hasBr: !!zeroWidth.querySelector('br'),
          hasFEFF: zeroWidth.textContent?.includes('\uFEFF') ?? false,
          html: zeroWidth.innerHTML,
          index: zeroWidthIndex,
          kind: zeroWidth.getAttribute('data-editor-zero-width'),
          length: zeroWidth.getAttribute('data-editor-length'),
          textContent: zeroWidth.textContent ?? '',
        }));

        return {
          index,
          innerText,
          lineBoxCount: countLineBoxes(block),
          textContent,
          unexpectedZeroWidthBreaks: zeroWidthNodes.filter(
            (zeroWidth) => textContent !== '' && zeroWidth.hasBr
          ),
          zeroWidthNodes,
        };
      });
  });

const getRenderedBlockDOMShape = async (
  root: EditorRoot,
  blockIndex: number
): Promise<RenderedBlockDOMShapeSnapshot> => {
  const shapes = await getRenderedBlockDOMShapes(root);
  const shape = shapes[blockIndex];

  if (!shape) {
    throw new Error(`Missing rendered block DOM shape for index ${blockIndex}`);
  }

  return shape;
};

export const assertRenderedBlockText = async (
  root: EditorRoot,
  blockIndex: number,
  text: string
) => {
  await expect
    .poll(async () => {
      const shape = await getRenderedBlockDOMShape(root, blockIndex);

      return shape.textContent;
    }, FAST_POLL_OPTIONS)
    .toBe(text);
};

export const assertNoUnexpectedZeroWidthBreaks = async (
  root: EditorRoot,
  blockIndex: number
) => {
  await expect
    .poll(async () => {
      const shape = await getRenderedBlockDOMShape(root, blockIndex);

      return shape.unexpectedZeroWidthBreaks;
    }, FAST_POLL_OPTIONS)
    .toEqual([]);
};

export const assertRenderedDOMShape = async (
  root: EditorRoot,
  expected: RenderedDOMShapeExpectation,
  readDOMSelectionLocation?: DOMSelectionLocationReader
) => {
  const blockIndex = expected.blockIndex ?? 0;

  await expect
    .poll(() => getRenderedBlockDOMShape(root, blockIndex), FAST_POLL_OPTIONS)
    .toEqual(
      expect.objectContaining({
        ...(expected.innerText == null
          ? {}
          : { innerText: expected.innerText }),
        ...(expected.textContent == null
          ? {}
          : { textContent: expected.textContent }),
      })
    );

  const shape = await getRenderedBlockDOMShape(root, blockIndex);

  if (expected.zeroWidthCount != null) {
    expect(shape.zeroWidthNodes).toHaveLength(expected.zeroWidthCount);
  }

  if (expected.zeroWidthBreakCount != null) {
    expect(shape.zeroWidthNodes.filter((node) => node.hasBr)).toHaveLength(
      expected.zeroWidthBreakCount
    );
  }

  if (expected.noUnexpectedZeroWidthBreaks) {
    await assertNoUnexpectedZeroWidthBreaks(root, blockIndex);
  }

  if (typeof expected.lineBoxCount === 'number') {
    expect(shape.lineBoxCount).toBe(expected.lineBoxCount);
  } else if (expected.lineBoxCount) {
    if (expected.lineBoxCount.min != null) {
      expect(shape.lineBoxCount).toBeGreaterThanOrEqual(
        expected.lineBoxCount.min
      );
    }

    if (expected.lineBoxCount.max != null) {
      expect(shape.lineBoxCount).toBeLessThanOrEqual(expected.lineBoxCount.max);
    }
  }

  if (expected.domSelectionTarget) {
    if (!readDOMSelectionLocation) {
      throw new Error(
        'DOM selection target assertions require a DOM selection location reader'
      );
    }

    await expect
      .poll(() => readDOMSelectionLocation(root), FAST_POLL_OPTIONS)
      .toMatchObject(expected.domSelectionTarget);
  }
};
