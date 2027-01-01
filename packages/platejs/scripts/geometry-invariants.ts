import assert from 'node:assert/strict';

import { Window } from 'happy-dom';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import {
  cutViewportRect,
  cutViewportRects,
  domRectToViewportRect,
  measureElementOrRangeGeometry,
  readContainerFrame,
  readElementClipRect,
  requestMeasure,
  resolveAnchorElement,
  setNamedAnchor,
  subscribeNamedAnchors,
  unionViewportRects,
} from '../src/subpaths/anchors/react/geometry';
import type { ViewportRect } from '../src/subpaths/anchors/react/types';
import { createEditor, ParagraphPlugin } from '../src/subpaths/root';

const createViewportRect = (
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect =>
  domRectToViewportRect({
    bottom,
    height: Math.max(0, bottom - top),
    left,
    right,
    top,
    width: Math.max(0, right - left),
  });

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

if (seedFlag && !Number.isFinite(selectedSeed)) {
  console.error(`Invalid --seed value: ${seedFlag}`);
  process.exit(2);
}

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 1;

  return {
    int: (maxExclusive: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) % maxExclusive;
    },
  };
};

let casesRun = 0;

const runCase = (name: string, fn: () => void) => {
  if (selectedCase && !name.includes(selectedCase)) return;
  casesRun += 1;
  fn();
};

const referenceCutRect = (
  rect: Readonly<{ bottom: number; left: number; right: number; top: number }>,
  clip: ViewportRect
): ViewportRect | null => {
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);
  if (right < left || bottom < top) return null;
  return createViewportRect(left, top, right, bottom);
};

const assertRectMatch = (
  lawId: string,
  actual: ViewportRect | null,
  expected: ViewportRect | null
) => {
  if (actual === null && expected === null) return;
  assert.ok(
    actual && expected,
    `[${lawId}] mismatch: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`
  );
  assert.equal(actual.left, expected.left, `[${lawId}] left`);
  assert.equal(actual.top, expected.top, `[${lawId}] top`);
  assert.equal(actual.right, expected.right, `[${lawId}] right`);
  assert.equal(actual.bottom, expected.bottom, `[${lawId}] bottom`);
  assert.equal(actual.width, expected.width, `[${lawId}] width`);
  assert.equal(actual.height, expected.height, `[${lawId}] height`);
  assert.equal(Object.isFrozen(actual), true, `[${lawId}] frozen ViewportRect`);
};

const mockRect = (
  left: number,
  top: number,
  width: number,
  height: number
): DOMRectReadOnly => ({
  bottom: top + height,
  height,
  left,
  right: left + width,
  toJSON: () => ({
    bottom: top + height,
    height,
    left,
    right: left + width,
    top,
    width,
    x: left,
    y: top,
  }),
  top,
  width,
  x: left,
  y: top,
});

runCase('cut-rect-reference-oracle', () => {
  const rng = createRng(selectedSeed ?? 20_261_220);
  const trials = isLight ? 150 : 600;
  let reachedCaretOnEdge = false;
  let reachedDisjoint = false;
  let reachedFilteredBatch = false;

  const fixedCases: Array<
    readonly [
      Readonly<{ bottom: number; left: number; right: number; top: number }>,
      ViewportRect,
    ]
  > = [
    [
      { bottom: 50, left: 10, right: 10, top: 30 },
      createViewportRect(10, 20, 100, 80),
    ],
    [
      { bottom: 50, left: 110, right: 130, top: 30 },
      createViewportRect(10, 20, 100, 80),
    ],
    [
      { bottom: 30, left: 10, right: 10, top: 30 },
      createViewportRect(10, 20, 100, 80),
    ],
  ];

  for (const [box, clip] of fixedCases) {
    const actual = cutViewportRect(box, clip);
    const expected = referenceCutRect(box, clip);
    assertRectMatch('cut-rect-fixed', actual, expected);
    if (box.left === box.right && box.bottom > box.top && actual !== null) {
      reachedCaretOnEdge = true;
    }
    if (box.left > clip.right && actual === null) {
      reachedDisjoint = true;
    }
    if (box.left === box.right && box.top === box.bottom) {
      const batch = cutViewportRects([box], clip);
      assert.equal(batch.length, 0);
      reachedFilteredBatch = true;
    }
  }

  for (let i = 0; i < trials; i += 1) {
    const clipLeft = rng.int(80) - 20;
    const clipTop = rng.int(80) - 20;
    const clipWidth = rng.int(120) + 1;
    const clipHeight = rng.int(120) + 1;
    const clip = createViewportRect(
      clipLeft,
      clipTop,
      clipLeft + clipWidth,
      clipTop + clipHeight
    );

    const boxLeft = rng.int(160) - 40;
    const boxTop = rng.int(160) - 40;
    const boxWidth = rng.int(5) === 0 ? 0 : rng.int(60);
    const boxHeight = rng.int(5) === 0 ? 0 : rng.int(60);
    const box = {
      bottom: boxTop + boxHeight,
      left: boxLeft,
      right: boxLeft + boxWidth,
      top: boxTop,
    };

    const actual = cutViewportRect(box, clip);
    const expected = referenceCutRect(box, clip);
    assertRectMatch(`cut-rect-trial-${i}`, actual, expected);

    const batch = cutViewportRects([box], clip);
    const expectedKept =
      expected && (expected.width > 0 || expected.height > 0) ? expected : null;
    assert.equal(batch.length, expectedKept ? 1 : 0);
    if (expectedKept) {
      assertRectMatch(`cut-rects-batch-${i}`, batch[0] ?? null, expectedKept);
    }
  }

  assertReached('caret-on-clip-edge', reachedCaretOnEdge);
  assertReached('disjoint-rect-returns-null', reachedDisjoint);
  assertReached('zero-area-filtered-by-batch', reachedFilteredBatch);
  assertCalibration(
    'cut-rect-rejects-wrong-edge',
    'cut-rect-calibration',
    () => {
      assertRectMatch(
        'cut-rect-calibration',
        createViewportRect(100, 20, 100, 40),
        referenceCutRect(
          { bottom: 40, left: 110, right: 120, top: 20 },
          createViewportRect(10, 10, 100, 80)
        )
      );
    }
  );
});

runCase('container-frame-projection-and-union-invariants', () => {
  const win = new Window({ innerHeight: 600, innerWidth: 800 });
  const prevHTMLElement = globalThis.HTMLElement;
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement =
    win.HTMLElement;
  try {
    const doc = win.document;
    const container = doc.createElement('div') as unknown as HTMLElement;
    container.style.borderLeftWidth = '5px';
    container.style.borderTopWidth = '10px';
    container.getBoundingClientRect = () => mockRect(20, 30, 400, 150);
    Object.defineProperties(container, {
      offsetHeight: { configurable: true, value: 300 },
      offsetWidth: { configurable: true, value: 200 },
      scrollLeft: { configurable: true, value: 12 },
      scrollTop: { configurable: true, value: 8 },
    });
    doc.body.append(container);

    const frame = readContainerFrame(container);
    assert.equal(frame.scaleX, 2);
    assert.equal(frame.scaleY, 0.5);
    assert.equal(frame.paddingOriginLeft, 30);
    assert.equal(frame.paddingOriginTop, 35);
    assert.equal(frame.scrollLeft, 12);
    assert.equal(frame.scrollTop, 8);
    assert.equal(Object.isFrozen(frame), true);

    const target = doc.createElement('div') as unknown as HTMLElement;
    target.getBoundingClientRect = () => mockRect(130, 85, 100, 50);
    target.getClientRects = () =>
      [mockRect(130, 85, 100, 50)] as unknown as DOMRectList;
    container.append(target);

    const geom = measureElementOrRangeGeometry(target, container);
    assert.ok(geom);
    assertRectMatch(
      'relative-rect-scaled',
      geom.relativeRect,
      createViewportRect(62, 108, 112, 208)
    );
    assert.equal(geom.visible, true);
    assert.equal(Object.isFrozen(geom), true);

    const merged = unionViewportRects([
      domRectToViewportRect(mockRect(10, 20, 30, 15)),
      createViewportRect(5, 30, 80, 60),
    ]);
    assertRectMatch('union-rects', merged, createViewportRect(5, 20, 80, 60));
    assert.equal(unionViewportRects([]), null);
  } finally {
    (globalThis as unknown as { HTMLElement: unknown }).HTMLElement =
      prevHTMLElement;
    win.happyDOM?.close();
  }
});

runCase('element-clip-rect-and-disconnected-invariants', () => {
  const win = new Window({ innerHeight: 600, innerWidth: 800 });
  try {
    const doc = win.document;
    const detached = doc.createElement('div') as unknown as HTMLElement;
    detached.getBoundingClientRect = () => mockRect(10, 10, 100, 100);
    assert.equal(readElementClipRect(detached), null);
    assert.equal(readElementClipRect(null), null);

    const box = doc.createElement('div') as unknown as HTMLElement;
    box.getBoundingClientRect = () => mockRect(-20, 50, 900, 700);
    doc.body.append(box);

    const clip = readElementClipRect(box);
    assertRectMatch(
      'viewport-clamped-clip',
      clip,
      createViewportRect(0, 50, 800, 600)
    );
  } finally {
    win.happyDOM?.close();
  }
});

runCase('named-anchors-and-request-measure-invariants', () => {
  const win = new Window({ innerHeight: 500, innerWidth: 700 });
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevHTMLElement = globalThis.HTMLElement;
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement =
    win.HTMLElement;
  try {
    const editor = createEditor({
      initialValue: [{ children: [{ text: 'Anchor' }], type: 'paragraph' }],
      plugins: [ParagraphPlugin],
    });
    const el = win.document.createElement('div') as unknown as HTMLElement;
    win.document.body.append(el);

    let notifications = 0;
    const unsubscribe = subscribeNamedAnchors(editor, () => {
      notifications += 1;
    });

    setNamedAnchor(editor, 'callout-1', el);
    assert.equal(notifications, 1);
    assert.equal(resolveAnchorElement(editor, 'callout-1', null), el);
    assert.equal(
      resolveAnchorElement(editor, { id: 'callout-1', kind: 'named' }, null),
      el
    );

    setNamedAnchor(editor, 'callout-1', null);
    assert.equal(notifications, 2);
    assert.equal(resolveAnchorElement(editor, 'callout-1', null), null);

    unsubscribe();
    setNamedAnchor(editor, 'callout-1', el);
    assert.equal(notifications, 2);

    let scheduledCb: FrameRequestCallback | null = null;
    let cancelledId: number | null = null;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      scheduledCb = cb;
      return 7;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      cancelledId = id;
      scheduledCb = null;
    };

    let written: number | null = null;
    const cancel1 = requestMeasure(
      () => 42,
      (v) => {
        written = v;
      }
    );
    assert.ok(scheduledCb);
    cancel1();
    assert.equal(cancelledId, 7);
    assert.equal(written, null);

    requestMeasure(
      () => 99,
      (v) => {
        written = v;
      }
    );
    assert.ok(scheduledCb);
    (scheduledCb as FrameRequestCallback)(16);
    assert.equal(written, 99);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
    (globalThis as unknown as { HTMLElement: unknown }).HTMLElement =
      prevHTMLElement;
    win.happyDOM?.close();
  }
});

assert.ok(
  casesRun > 0,
  `No geometry invariant cases matched --case=${selectedCase ?? '<all>'}`
);
console.log(
  `geometry-invariants: ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
