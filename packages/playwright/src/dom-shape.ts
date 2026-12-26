import { expect } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import { FAST_POLL_OPTIONS } from './constants';
import type {
  DOMSelectionLocationSnapshot,
  EditorRoot,
  RenderedBlockDOMShapeSnapshot,
  RenderedDOMShapeExpectation,
} from './types';

type DOMSelectionLocationReader = (
  root: EditorRoot
) => Promise<DOMSelectionLocationSnapshot | null>;

export const getRenderedBlockDOMShapes = (
  root: EditorRoot
): Promise<RenderedBlockDOMShapeSnapshot[]> =>
  evaluateBrowserOp(root, { op: 'renderedBlocks' });

const getRenderedBlockDOMShape = async (
  root: EditorRoot,
  blockIndex: number
): Promise<RenderedBlockDOMShapeSnapshot> => {
  const shapes = await evaluateBrowserOp(root, {
    blockIndex,
    op: 'renderedBlocks',
  });
  const shape = shapes[0];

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
  let capturedShape: RenderedBlockDOMShapeSnapshot | undefined;

  await expect
    .poll(async () => {
      capturedShape = await getRenderedBlockDOMShape(root, blockIndex);
      return capturedShape;
    }, FAST_POLL_OPTIONS)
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

  const shape =
    capturedShape ?? (await getRenderedBlockDOMShape(root, blockIndex));

  if (expected.zeroWidthCount != null) {
    expect(shape.zeroWidthNodes).toHaveLength(expected.zeroWidthCount);
  }

  if (expected.zeroWidthBreakCount != null) {
    expect(shape.zeroWidthNodes.filter((node) => node.hasBr)).toHaveLength(
      expected.zeroWidthBreakCount
    );
  }

  if (
    expected.noUnexpectedZeroWidthBreaks &&
    shape.unexpectedZeroWidthBreaks.length > 0
  ) {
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
