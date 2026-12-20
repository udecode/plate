import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Window } from 'happy-dom';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import {
  bindGeometryDOMObservers,
  createViewportRect,
  cutViewportRect,
  cutViewportRects,
  getFlatTreeParentElement,
  projectViewportRectToContainer,
  readElementBoundingRect,
  readElementClipRect,
  readElementClipResult,
  scheduleOwnerWindowRaf,
  unionViewportRects,
  type ViewportRect,
  withGeometryFrameReadCache,
} from '../src/dom/geometry';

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
  if (clip.right <= clip.left || clip.bottom <= clip.top) return null;

  const axisOutside = (
    start: number,
    end: number,
    clipStart: number,
    clipEnd: number
  ) =>
    start === end
      ? start < clipStart || start > clipEnd
      : end <= clipStart || start >= clipEnd;

  if (
    axisOutside(rect.left, rect.right, clip.left, clip.right) ||
    axisOutside(rect.top, rect.bottom, clip.top, clip.bottom)
  ) {
    return null;
  }

  return createViewportRect(
    Math.max(rect.left, clip.left),
    Math.max(rect.top, clip.top),
    Math.min(rect.right, clip.right),
    Math.min(rect.bottom, clip.bottom)
  );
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
  let reachedSpanTouchingEdge = false;
  let reachedDegenerateClip = false;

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
      { bottom: 50, left: 100, right: 120, top: 30 },
      createViewportRect(10, 20, 100, 80),
    ],
    [
      { bottom: 50, left: 20, right: 40, top: 30 },
      createViewportRect(50, 20, 50, 80),
    ],
  ];

  for (const [box, clip] of fixedCases) {
    const actual = cutViewportRect(box, clip);
    const expected = referenceCutRect(box, clip);
    assertRectMatch('cut-rect-fixed', actual, expected);
    if (box.left === box.right && actual !== null) reachedCaretOnEdge = true;
    if (box.left === clip.right && box.right > box.left && actual === null) {
      reachedSpanTouchingEdge = true;
    }
    if (clip.right <= clip.left && actual === null) {
      reachedDegenerateClip = true;
    }
  }

  for (let i = 0; i < trials; i += 1) {
    const clipLeft = rng.int(80) - 20;
    const clipTop = rng.int(80) - 20;
    const clipWidth = rng.int(120) - 10;
    const clipHeight = rng.int(120) - 10;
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
    assert.equal(batch.length, expected ? 1 : 0);
    if (expected) {
      assertRectMatch(`cut-rects-batch-${i}`, batch[0] ?? null, expected);
    }
  }

  assertReached('caret-on-clip-edge', reachedCaretOnEdge);
  assertReached('span-touching-clip-edge', reachedSpanTouchingEdge);
  assertReached('degenerate-clip-drops-all', reachedDegenerateClip);
  assertCalibration(
    'cut-rect-rejects-wrong-edge',
    'cut-rect-calibration',
    () => {
      assertRectMatch(
        'cut-rect-calibration',
        createViewportRect(100, 20, 100, 40),
        referenceCutRect(
          { bottom: 40, left: 100, right: 120, top: 20 },
          createViewportRect(10, 10, 100, 80)
        )
      );
    }
  );
});

runCase('projection-and-union-invariants', () => {
  const projected = projectViewportRectToContainer(
    createViewportRect(120, 80, 220, 130),
    {
      left: 20,
      paddingOriginLeft: 20,
      paddingOriginTop: 30,
      scaleX: 2,
      scaleY: 0.5,
      top: 30,
    }
  );
  assertRectMatch(
    'project-scale',
    projected,
    createViewportRect(50, 100, 100, 200)
  );

  const merged = unionViewportRects([
    createViewportRect(10, 20, 40, 35),
    createViewportRect(5, 30, 80, 60),
  ]);
  assertRectMatch('union-rects', merged, createViewportRect(5, 20, 80, 60));
  assert.equal(unionViewportRects([]), null);
});

runCase('clip-chain-containing-blocks-scale-and-shadow-dom', () => {
  const win = new Window({ innerHeight: 600, innerWidth: 800 });
  try {
    const doc = win.document;
    Object.defineProperties(doc.documentElement, {
      clientHeight: { configurable: true, value: 600 },
      clientWidth: { configurable: true, value: 800 },
    });

    const outer = doc.createElement('div') as unknown as HTMLElement;
    outer.style.overflowY = 'auto';
    outer.style.overflowX = 'hidden';
    outer.getBoundingClientRect = () => mockRect(20, 40, 400, 300);
    Object.defineProperties(outer, {
      clientHeight: { configurable: true, value: 140 },
      clientLeft: { configurable: true, value: 5 },
      clientTop: { configurable: true, value: 10 },
      clientWidth: { configurable: true, value: 190 },
      offsetHeight: { configurable: true, value: 150 },
      offsetWidth: { configurable: true, value: 200 },
    });
    doc.body.append(outer);

    const host = doc.createElement('div') as unknown as HTMLElement;
    outer.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const shadowWrap = doc.createElement('div') as unknown as HTMLElement;
    shadowWrap.style.overflowY = 'clip';
    shadowWrap.getBoundingClientRect = () => mockRect(0, 100, 500, 180);
    Object.defineProperties(shadowWrap, {
      clientHeight: { configurable: true, value: 180 },
      clientLeft: { configurable: true, value: 0 },
      clientTop: { configurable: true, value: 0 },
      clientWidth: { configurable: true, value: 500 },
      offsetHeight: { configurable: true, value: 180 },
      offsetWidth: { configurable: true, value: 500 },
    });
    shadow.append(shadowWrap);

    const editable = doc.createElement('div') as unknown as HTMLElement;
    shadowWrap.append(editable);

    assert.equal(getFlatTreeParentElement(editable), shadowWrap);
    assert.equal(getFlatTreeParentElement(shadowWrap), host);

    // outer has scaleX=2, scaleY=2 => clipLeft = 20 + 5*2 = 30, clipRight = 30 + 190*2 = 410,
    // clipTop = 40 + 10*2 = 60, clipBottom = 60 + 140*2 = 340.
    // shadowWrap clips Y to [100, 280].
    const clip = readElementClipRect(editable);
    assertRectMatch(
      'shadow-scaled-clip',
      clip,
      createViewportRect(30, 100, 410, 280)
    );

    // Fixed element escapes non-containing clip ancestor.
    editable.style.position = 'fixed';
    const fixedClip = readElementClipRect(editable);
    assertRectMatch(
      'fixed-escapes-clip',
      fixedClip,
      createViewportRect(0, 0, 800, 600)
    );

    // Transform on shadowWrap establishes a containing block for fixed descendants.
    shadowWrap.style.transform = 'translateZ(0)';
    const trappedClip = readElementClipRect(editable);
    assertRectMatch(
      'fixed-trapped-by-transform',
      trappedClip,
      createViewportRect(30, 100, 410, 280)
    );

    // display: none hides clip when checkHidden is true (default).
    shadowWrap.style.display = 'none';
    assert.equal(readElementClipRect(editable), null);
    const unchecked = readElementClipResult(editable, { checkHidden: false });
    assert.equal(unchecked.kind, 'bounded');
  } finally {
    win.happyDOM?.close();
  }
});

runCase('frame-read-cache-single-read-and-raf-batching', () => {
  const win = new Window({ innerHeight: 500, innerWidth: 700 });
  try {
    const doc = win.document;
    Object.defineProperties(doc.documentElement, {
      clientHeight: { configurable: true, value: 500 },
      clientWidth: { configurable: true, value: 700 },
    });

    let rectReads = 0;
    const scroller = doc.createElement('div') as unknown as HTMLElement;
    scroller.style.overflowY = 'auto';
    scroller.getBoundingClientRect = () => {
      rectReads += 1;
      return mockRect(10, 20, 300, 200);
    };
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 200 },
      clientLeft: { configurable: true, value: 0 },
      clientTop: { configurable: true, value: 0 },
      clientWidth: { configurable: true, value: 300 },
      offsetHeight: { configurable: true, value: 200 },
      offsetWidth: { configurable: true, value: 300 },
    });
    const editable = doc.createElement('div') as unknown as HTMLElement;
    scroller.append(editable);
    doc.body.append(scroller);

    withGeometryFrameReadCache(() => {
      const a = readElementClipRect(editable);
      const b = readElementClipRect(editable);
      const c = readElementBoundingRect(scroller);
      assertRectMatch('cache-clip-a', a, createViewportRect(0, 20, 700, 220));
      assert.equal(a, b);
      assert.equal(c.top, 20);
    });
    assert.equal(
      rectReads,
      1,
      'GeometryFrameReadCache must deduplicate getBoundingClientRect within one frame'
    );

    // Owner-window rAF batching shares one frame cache across all callbacks.
    rectReads = 0;
    let scheduledCb: FrameRequestCallback | null = null;
    const rafWindow = win as unknown as globalThis.Window;
    rafWindow.requestAnimationFrame = (cb: FrameRequestCallback) => {
      scheduledCb = cb;
      return 1;
    };
    rafWindow.cancelAnimationFrame = () => {
      scheduledCb = null;
    };

    let calls = 0;
    scheduleOwnerWindowRaf(rafWindow, () => {
      calls += 1;
      readElementClipRect(editable);
    });
    scheduleOwnerWindowRaf(rafWindow, () => {
      calls += 1;
      readElementClipRect(editable);
    });
    assert.ok(scheduledCb, 'expected one rAF callback to be queued');
    (scheduledCb as FrameRequestCallback)(16);
    assert.equal(calls, 2);
    assert.equal(
      rectReads,
      1,
      'scheduleOwnerWindowRaf must run all callbacks inside one shared GeometryFrameReadCache'
    );
  } finally {
    win.happyDOM?.close();
  }
});

runCase('cross-realm-shadow-observers-and-pooled-resize-teardown', () => {
  const win = new Window({ innerHeight: 500, innerWidth: 700 });
  try {
    const doc = win.document;
    let resizeConstructs = 0;
    let resizeDisconnects = 0;
    const observedElements = new Set<Element>();
    let resizeCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeConstructs += 1;
        resizeCallback = cb;
      }
      disconnect() {
        resizeDisconnects += 1;
        observedElements.clear();
      }
      observe(el: Element) {
        observedElements.add(el);
      }
      unobserve(el: Element) {
        observedElements.delete(el);
      }
    }
    const fakeResizeCtor: typeof ResizeObserver = FakeResizeObserver;
    (
      win as unknown as { ResizeObserver: typeof ResizeObserver }
    ).ResizeObserver = fakeResizeCtor;

    const host = doc.createElement('div') as unknown as HTMLElement;
    doc.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const editable = doc.createElement('div') as unknown as HTMLElement;
    shadow.append(editable);

    let hitsA = 0;
    let hitsB = 0;
    let selectionHits = 0;

    const stopA = bindGeometryDOMObservers({
      editable,
      includeSelection: true,
      onChange: () => {
        hitsA += 1;
      },
      onSelectionChange: () => {
        selectionHits += 1;
      },
    });
    const stopB = bindGeometryDOMObservers({
      editable,
      onChange: () => {
        hitsB += 1;
      },
    });

    assert.equal(
      resizeConstructs,
      1,
      'Multiple geometry observers on the same realm must share one pooled ResizeObserver'
    );
    assert.ok(observedElements.has(editable));

    // ShadowRoot scroll fires both observers.
    shadow.dispatchEvent(new win.Event('scroll'));
    assert.equal(hitsA, 1);
    assert.equal(hitsB, 1);

    // Owner-document selectionchange fires selection listener without touching global document.
    doc.dispatchEvent(new win.Event('selectionchange'));
    assert.equal(selectionHits, 1);

    // ResizeObserver notification dispatches to both listeners.
    assert.ok(resizeCallback);
    (resizeCallback as ResizeObserverCallback)(
      [{ target: editable } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    assert.equal(hitsA, 2);
    assert.equal(hitsB, 2);

    stopA();
    stopB();
    assert.equal(
      resizeDisconnects,
      1,
      'Pooled ResizeObserver must fully disconnect and clean up on teardown'
    );
    assert.equal(observedElements.size, 0);

    // Post-teardown events must not fire.
    shadow.dispatchEvent(new win.Event('scroll'));
    doc.dispatchEvent(new win.Event('selectionchange'));
    assert.equal(hitsA, 2);
    assert.equal(hitsB, 2);
    assert.equal(selectionHits, 1);
  } finally {
    win.happyDOM?.close();
  }
});

runCase('static-single-authority-geometry-invariants', () => {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const srcRoot = path.resolve(scriptDir, '../src');
  const canonicalFiles = new Set([
    path.resolve(srcRoot, 'dom/clip-rect.ts'),
    path.resolve(srcRoot, 'dom/geometry.ts'),
  ]);

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.(?:ts|tsx)$/u.test(entry.name) &&
        !/\.(?:spec|test)\.(?:ts|tsx)$/u.test(entry.name)
      ) {
        files.push(full);
      }
    }
  };
  walk(srcRoot);

  const violations: string[] = [];

  for (const file of files) {
    if (canonicalFiles.has(file)) continue;
    const rel = path.relative(srcRoot, file).replaceAll('\\', '/');
    const source = fs.readFileSync(file, 'utf-8');

    if (
      /\bfunction\s+get(?:Sync)?FlatTreeParent(?:Element|ForClip)?\s*\(/u.test(
        source
      )
    ) {
      violations.push(
        `${rel}: duplicates getFlatTreeParent* (import getFlatTreeParentElement from dom/geometry.ts)`
      );
    }

    if (
      /\b(?:function\s+(?:computeEditableClipRect|computeEditableOverlayClipRect|computeSyncClipRect|computeOverflowClipRect|readElementClipResult)|const\s+(?:computeOverflowClipRect|PV_CLIPPING_OVERFLOW_RE|SYNC_CLIPPING_OVERFLOW_PATTERN))\b/u.test(
        source
      )
    ) {
      violations.push(
        `${rel}: duplicates clip-chain walker (import readElementClipRect/readElementClipResult from dom/geometry.ts)`
      );
    }

    if (
      /\bfunction\s+(?:cutViewportRect|cutViewportRects|isRectVisibleInClip|attachSyncDomObservers|bindGeometryObservers)\s*\(/u.test(
        source
      )
    ) {
      violations.push(
        `${rel}: duplicates rect cutter or DOM observer binder (import from dom/geometry.ts)`
      );
    }
  }

  // Verify geometry hooks in subpaths/react/index.ts and subpaths/sync/react/index.ts
  // do not reintroduce local unpooled ResizeObserver or bare window/document rAF pools.
  const reactSubpath = fs.readFileSync(
    path.resolve(srcRoot, 'subpaths/react/index.ts'),
    'utf-8'
  );
  if (
    /\b(?:sharedReactResizePools|sharedWindowRafQueues)\b/u.test(reactSubpath)
  ) {
    violations.push(
      'subpaths/react/index.ts: duplicates shared resize/rAF pool (import from dom/geometry.ts)'
    );
  }

  assert.equal(
    violations.length,
    0,
    `Geometry single-authority invariant violations:\n${violations.join('\n')}`
  );
});

assert.ok(
  casesRun > 0,
  `No geometry invariant cases matched --case=${selectedCase ?? '<all>'}`
);
console.log(
  `geometry-invariants: ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
