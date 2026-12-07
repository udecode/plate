import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Window } from 'happy-dom';

import { createEditor, definePlugin, schema } from '../src';
import {
  createViewportRect,
  EDITOR_TO_ELEMENT,
  setEditorDOMRootElement,
  type ViewportRect,
} from '../src/dom/internal';
import { createDOMGeometryKernel } from '../src/dom/plugin/dom-geometry';
import {
  createDOMPhaseScheduler,
  installEditorDOMPhaseScheduler,
} from '../src/dom/plugin/dom-phase-scheduler';
import {
  bindGeometryDOMObservers,
  enqueueGeometryBatchTask,
  readElementClipResult,
} from '../src/react/geometry-frame.internal';
import { cutRect, cutRects } from '../src/react/range-geometry';
import { flushMeasure } from '../src/react/request-measure';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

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

/**
 * Independent reference oracle for `cutRect`: zero-size carets on a clip edge
 * stay inside, non-zero spans touching only the edge are outside, and
 * zero-width/zero-height or inverted clips always drop everything.
 */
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

const verifyCutRectMatch = (
  lawId: string,
  actual: ViewportRect | null,
  expected: ViewportRect | null
) => {
  if (actual === null && expected === null) return;
  if (!actual || !expected) {
    throw new Error(
      `[${lawId}] cutRect mismatch: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`
    );
  }
  if (
    actual.left !== expected.left ||
    actual.top !== expected.top ||
    actual.right !== expected.right ||
    actual.bottom !== expected.bottom
  ) {
    throw new Error(
      `[${lawId}] cutRect coordinates mismatch: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`
    );
  }
};

runCase('cut-rect-reference-oracle', () => {
  const rng = createRng(selectedSeed ?? 20_261_207);
  const trials = isLight ? 120 : 500;
  let reachedCaretOnEdge = false;
  let reachedSpanTouchingEdge = false;
  let reachedDegenerateClip = false;
  let reachedPartialOverlap = false;

  const edgeFixtures: Array<{
    clip: ViewportRect;
    rect: { bottom: number; left: number; right: number; top: number };
  }> = [
    // Zero-width caret directly on the left and right edges of clip
    {
      clip: createViewportRect(10, 20, 110, 120),
      rect: { bottom: 40, left: 10, right: 10, top: 20 },
    },
    {
      clip: createViewportRect(10, 20, 110, 120),
      rect: { bottom: 40, left: 110, right: 110, top: 20 },
    },
    // Non-zero span only touching right edge must be dropped
    {
      clip: createViewportRect(10, 20, 110, 120),
      rect: { bottom: 40, left: 110, right: 130, top: 20 },
    },
    // Degenerate zero-width clip must drop everything
    {
      clip: createViewportRect(50, 20, 50, 120),
      rect: { bottom: 40, left: 50, right: 50, top: 20 },
    },
  ];

  for (const fixture of edgeFixtures) {
    const actual = cutRect(fixture.rect, fixture.clip);
    const expected = referenceCutRect(fixture.rect, fixture.clip);

    verifyCutRectMatch('cut-rect-edge-rule', actual, expected);
    if (fixture.rect.left === fixture.rect.right && actual !== null) {
      reachedCaretOnEdge = true;
    }
    if (
      fixture.rect.right > fixture.rect.left &&
      fixture.rect.left === fixture.clip.right &&
      actual === null
    ) {
      reachedSpanTouchingEdge = true;
    }
    if (fixture.clip.left === fixture.clip.right && actual === null) {
      reachedDegenerateClip = true;
    }
  }

  for (let i = 0; i < trials; i += 1) {
    const clipLeft = rng.int(120) - 20;
    const clipTop = rng.int(120) - 20;
    const clipWidth = rng.int(10) === 0 ? 0 : rng.int(120);
    const clipHeight = rng.int(10) === 0 ? 0 : rng.int(120);
    const clip = createViewportRect(
      clipLeft,
      clipTop,
      clipLeft + clipWidth,
      clipTop + clipHeight
    );

    const rectLeft = rng.int(160) - 30;
    const rectTop = rng.int(160) - 30;
    const rectWidth = rng.int(6) === 0 ? 0 : rng.int(80);
    const rectHeight = rng.int(6) === 0 ? 0 : rng.int(80);
    const rect = {
      bottom: rectTop + rectHeight,
      left: rectLeft,
      right: rectLeft + rectWidth,
      top: rectTop,
    };

    const actual = cutRect(rect, clip);
    const expected = referenceCutRect(rect, clip);

    verifyCutRectMatch('cut-rect-differential', actual, expected);
    if (
      actual !== null &&
      (actual.left !== rect.left ||
        actual.right !== rect.right ||
        actual.top !== rect.top ||
        actual.bottom !== rect.bottom)
    ) {
      reachedPartialOverlap = true;
    }
  }

  const batch = cutRects(
    edgeFixtures.map((f) => f.rect),
    createViewportRect(10, 20, 110, 120)
  );

  assert.equal(batch.length, 3);

  assertReached('caret-on-edge', reachedCaretOnEdge);
  assertReached('span-touching-edge', reachedSpanTouchingEdge);
  assertReached('degenerate-clip', reachedDegenerateClip);
  assertReached('partial-overlap', reachedPartialOverlap);

  assertCalibration(
    'corrupted-edge-touch-accepted',
    'cut-rect-edge-rule',
    () => {
      const clip = createViewportRect(10, 20, 110, 120);
      const touchingSpan = { bottom: 40, left: 110, right: 130, top: 20 };

      verifyCutRectMatch(
        'cut-rect-edge-rule',
        createViewportRect(110, 20, 110, 40),
        referenceCutRect(touchingSpan, clip)
      );
    }
  );
});

runCase('bind-geometry-dom-observers-cross-realm-shadow', () => {
  const prevGlobalRO = (globalThis as Record<string, unknown>).ResizeObserver;
  const prevGlobalMO = (globalThis as Record<string, unknown>).MutationObserver;

  const PoisonResizeObserver = function PoisonResizeObserver() {
    throw new Error(
      '[cross-realm-observer-leak] global ResizeObserver was constructed instead of ownerDocument.defaultView.ResizeObserver'
    );
  };
  const PoisonMutationObserver = function PoisonMutationObserver() {
    throw new Error(
      '[cross-realm-observer-leak] global MutationObserver was constructed instead of ownerDocument.defaultView.MutationObserver'
    );
  };

  let realmROCount = 0;
  let realmRODisconnected = 0;
  let realmMOCount = 0;
  let realmMODisconnected = 0;
  let realmROCallback: (() => void) | null = null;
  let realmMOCallback: (() => void) | null = null;

  class RealmResizeObserver {
    constructor(cb: () => void) {
      realmROCount += 1;
      realmROCallback = cb;
    }
    disconnect() {
      realmRODisconnected += 1;
    }
    observe() {}
  }

  class RealmMutationObserver {
    constructor(cb: () => void) {
      realmMOCount += 1;
      realmMOCallback = cb;
    }
    disconnect() {
      realmMODisconnected += 1;
    }
    observe() {}
  }

  class FakeShadowRoot {
    host: Element;
    listeners = new Map<string, Set<() => void>>();

    constructor(host: Element) {
      this.host = host;
    }

    addEventListener(type: string, fn: () => void) {
      const set = this.listeners.get(type) ?? new Set();

      set.add(fn);
      this.listeners.set(type, set);
    }

    dispatch(type: string) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
    }

    removeEventListener(type: string, fn: () => void) {
      this.listeners.get(type)?.delete(fn);
    }
  }

  const createEmitter = () => {
    const listeners = new Map<string, Set<() => void>>();

    return {
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set();

        set.add(fn);
        listeners.set(type, set);
      },
      dispatch: (type: string) => {
        for (const fn of [...(listeners.get(type) ?? [])]) fn();
      },
      listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    };
  };

  const visualViewport = createEmitter();
  const winEmitter = createEmitter();
  const docEmitter = createEmitter();
  const fontsEmitter = createEmitter();

  const fakeWin = {
    MutationObserver: RealmMutationObserver,
    ResizeObserver: RealmResizeObserver,
    ShadowRoot: FakeShadowRoot,
    addEventListener: winEmitter.addEventListener,
    removeEventListener: winEmitter.removeEventListener,
    visualViewport,
  };
  const fakeDoc = {
    addEventListener: docEmitter.addEventListener,
    defaultView: fakeWin,
    fonts: {
      addEventListener: fontsEmitter.addEventListener,
      ready: Promise.resolve(),
      removeEventListener: fontsEmitter.removeEventListener,
    },
    removeEventListener: docEmitter.removeEventListener,
  };

  const outerHost = {
    assignedSlot: null,
    getRootNode: () => fakeDoc,
    nodeType: 1,
    ownerDocument: fakeDoc,
    parentElement: null,
  } as unknown as HTMLElement;
  const outerShadow = new FakeShadowRoot(outerHost);
  const innerHost = {
    assignedSlot: null,
    getRootNode: () => outerShadow,
    nodeType: 1,
    ownerDocument: fakeDoc,
    parentElement: null,
  } as unknown as HTMLElement;
  const innerShadow = new FakeShadowRoot(innerHost);
  const editable = {
    assignedSlot: null,
    getRootNode: () => innerShadow,
    nodeType: 1,
    ownerDocument: fakeDoc,
    parentElement: null,
  } as unknown as HTMLElement;

  (globalThis as Record<string, unknown>).ResizeObserver = PoisonResizeObserver;
  (globalThis as Record<string, unknown>).MutationObserver =
    PoisonMutationObserver;

  try {
    let layoutCalls = 0;
    let mutationCalls = 0;

    const dispose = bindGeometryDOMObservers({
      doc: fakeDoc as unknown as Document,
      mutationTargets: [{ element: editable, options: { attributes: true } }],
      onLayoutChange: () => {
        layoutCalls += 1;
      },
      onMutation: () => {
        mutationCalls += 1;
      },
      resizeTargets: [editable],
      shadowSeeds: [editable],
    });

    assert.equal(realmROCount, 1);
    assert.equal(realmMOCount, 1);
    assert.equal(innerShadow.listeners.get('scroll')?.size, 1);
    assert.equal(outerShadow.listeners.get('scroll')?.size, 1);

    innerShadow.dispatch('scroll');
    outerShadow.dispatch('scroll');
    docEmitter.dispatch('scroll');
    winEmitter.dispatch('resize');
    visualViewport.dispatch('scroll');
    fontsEmitter.dispatch('loadingdone');
    realmROCallback?.();
    assert.equal(layoutCalls, 7);

    realmMOCallback?.();
    assert.equal(mutationCalls, 1);

    dispose();
    assert.equal(realmRODisconnected, 1);
    assert.equal(realmMODisconnected, 1);
    assert.equal(innerShadow.listeners.get('scroll')?.size ?? 0, 0);
    assert.equal(outerShadow.listeners.get('scroll')?.size ?? 0, 0);
    assert.equal(docEmitter.listenerCount('scroll'), 0);
    assert.equal(winEmitter.listenerCount('resize'), 0);
    assert.equal(visualViewport.listenerCount('scroll'), 0);

    // Post-dispose events must not notify callbacks.
    innerShadow.dispatch('scroll');
    docEmitter.dispatch('scroll');
    assert.equal(layoutCalls, 7);

    assertReached('nested-shadow-scroll-observed', layoutCalls === 7);

    assertCalibration(
      'poison-global-observer-triggers',
      'cross-realm-observer-leak',
      () => {
        const instance =
          new (globalThis.ResizeObserver as unknown as new () => unknown)();

        void instance;
      }
    );
  } finally {
    (globalThis as Record<string, unknown>).ResizeObserver = prevGlobalRO;
    (globalThis as Record<string, unknown>).MutationObserver = prevGlobalMO;
  }
});

runCase('shared-geometry-frame-batch-and-cache', () => {
  const testPlugin = definePlugin('geometryBatchTest', {
    schema: {
      elements: {
        p: schema.element.textBlock(),
      },
    },
  });
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'hello' }], type: 'p' }],
    plugins: [testPlugin],
  });

  const win = new Window();
  const doc = win.document;
  const container = doc.createElement('div') as unknown as HTMLElement;
  const editable = doc.createElement('div') as unknown as HTMLElement;
  const block = doc.createElement('div') as unknown as HTMLElement;

  container.appendChild(editable);
  editable.appendChild(block);
  doc.body.appendChild(container);

  let containerRectReads = 0;
  let blockRectReads = 0;

  container.getBoundingClientRect = () => {
    containerRectReads += 1;

    return {
      bottom: 400,
      height: 400,
      left: 20,
      right: 620,
      toJSON: () => ({}),
      top: 10,
      width: 600,
      x: 20,
      y: 10,
    };
  };
  block.getBoundingClientRect = () => {
    blockRectReads += 1;

    return {
      bottom: 80,
      height: 30,
      left: 40,
      right: 340,
      toJSON: () => ({}),
      top: 50,
      width: 300,
      x: 40,
      y: 50,
    };
  };
  Object.defineProperty(container, 'offsetWidth', {
    configurable: true,
    value: 600,
  });
  Object.defineProperty(container, 'offsetHeight', {
    configurable: true,
    value: 400,
  });
  Object.defineProperty(container, 'clientWidth', {
    configurable: true,
    value: 600,
  });
  Object.defineProperty(container, 'clientHeight', {
    configurable: true,
    value: 400,
  });

  setEditorDOMRootElement(editor, editable);
  EDITOR_TO_ELEMENT.set(editor, editable);
  const scheduler = createDOMPhaseScheduler();

  installEditorDOMPhaseScheduler(editor, scheduler);

  const trace: string[] = [];
  const keyA = {};
  const keyB = {};
  const keyC = {};

  enqueueGeometryBatchTask(editor, keyA, {
    read: (cache) => {
      trace.push('read:anchor');
      const frame = cache.getContainerFrame(container);
      const clip = cache.getTargetClipResult(block);

      return { clip, frame };
    },
    write: () => {
      trace.push('write:anchor');
    },
  });
  enqueueGeometryBatchTask(editor, keyB, {
    read: (cache) => {
      trace.push('read:range');
      const frame = cache.getContainerFrame(container);
      const clip = cache.getTargetClipResult(block);

      return { clip, frame };
    },
    write: () => {
      trace.push('write:range');
    },
  });
  enqueueGeometryBatchTask(editor, keyC, {
    read: (cache) => {
      trace.push('read:linebox');
      const frame = cache.getContainerFrame(container);

      return { frame };
    },
    write: () => {
      trace.push('write:linebox');
    },
  });

  flushMeasure(editor);

  const assertReadBeforeWrite = (events: readonly string[]) => {
    let sawWrite = false;

    for (const event of events) {
      if (event.startsWith('write:')) {
        sawWrite = true;
      } else if (sawWrite && event.startsWith('read:')) {
        throw new Error(
          `[batch-read-before-write] interleaved read after write: ${events.join(', ')}`
        );
      }
    }
  };

  assertReadBeforeWrite(trace);
  assert.deepEqual(trace, [
    'read:anchor',
    'read:range',
    'read:linebox',
    'write:anchor',
    'write:range',
    'write:linebox',
  ]);
  const batchContainerReads = containerRectReads;

  assert.equal(
    batchContainerReads,
    1,
    `Expected container frame to be read once per frame across 3 owners, got ${batchContainerReads}`
  );

  // Verify readElementClipResult uses strict right > left && bottom > top
  // even when documentElement has 0x0 viewport (jsdom/happy-dom fallback).
  Object.defineProperty(doc.documentElement, 'clientWidth', {
    configurable: true,
    value: 0,
  });
  Object.defineProperty(doc.documentElement, 'clientHeight', {
    configurable: true,
    value: 0,
  });
  container.style.overflowX = 'hidden';
  container.style.overflowY = 'hidden';
  Object.defineProperty(container, 'clientWidth', {
    configurable: true,
    value: 0,
  });
  const zeroClip = readElementClipResult(block, { self: false });

  assert.equal(zeroClip.kind, 'bounded');
  assert.equal(
    zeroClip.clipRect,
    null,
    'Zero-width clip container must yield null clipRect consistently across all owners'
  );

  assertReached('single-frame-shared-cache', batchContainerReads === 1);
  assertReached('zero-width-clip-null', zeroClip.clipRect === null);

  assertCalibration(
    'interleaved-write-before-read-rejected',
    'batch-read-before-write',
    () => {
      assertReadBeforeWrite(['read:anchor', 'write:anchor', 'read:range']);
    }
  );

  void blockRectReads;
  void win.close();
});

runCase('dom-geometry-visual-row-line-edge-placement', () => {
  const win = new Window();
  const doc = win.document;
  const root = doc.createElement('div') as unknown as HTMLElement;
  const blockEl = doc.createElement('p') as unknown as HTMLElement;
  const leafEl = doc.createElement('span') as unknown as HTMLElement;
  const stringEl = doc.createElement('span') as unknown as HTMLElement;
  const textNode = doc.createTextNode('aa\nbb') as unknown as Text;

  root.setAttribute('data-editor', 'true');
  blockEl.setAttribute('data-editor-node', 'element');
  blockEl.setAttribute('data-editor-path', '0');
  leafEl.setAttribute('data-editor-node', 'text');
  leafEl.setAttribute('data-editor-path', '0,0');
  stringEl.setAttribute('data-editor-string', 'true');
  stringEl.appendChild(textNode);
  leafEl.appendChild(stringEl);
  blockEl.appendChild(leafEl);
  root.appendChild(blockEl);
  doc.body.appendChild(root);

  const makeRect = (
    left: number,
    top: number,
    width: number,
    height: number
  ): DOMRect => ({
    bottom: top + height,
    height,
    left,
    right: left + width,
    toJSON: () => ({}),
    top,
    width,
    x: left,
    y: top,
  });

  // Two visual rows inside one wrapped string:
  // Row 0 ('aa'): normal height [top=10, bottom=24]
  // Row 1 ('bb'): taller line box overlapping down from [top=22, bottom=56],
  //   with 'b' at [left=0..10, top=22..56] whose vertical distance to row 0's
  //   midpoint (y=17) is 5, while row 0's own characters have top=10..24.
  // Clicking to the left of row 0 (x=0, y=17) must resolve to row 0's start
  // (offset 0), and clicking to the right of row 0 (x=200, y=17) must resolve
  // to row 0's end (offset 2), never jumping onto row 1!
  const row0Rect = makeRect(20, 10, 20, 14);
  const row1Rect = makeRect(20, 22, 20, 34);

  root.getBoundingClientRect = () => makeRect(0, 0, 300, 100);
  blockEl.getBoundingClientRect = () => makeRect(20, 10, 200, 46);
  stringEl.getBoundingClientRect = () => makeRect(20, 10, 20, 46);
  stringEl.getClientRects = () =>
    [row0Rect, row1Rect] as unknown as DOMRectList;

  const origCreateRange = doc.createRange.bind(doc);

  doc.createRange = () => {
    const r = origCreateRange();

    r.getClientRects = () => {
      const start = r.startOffset;

      // Row 0 chars ('a', 'a') sit on row0 [10..24] (overlap 6 > 6/2) with
      // verticalDistance = 1 from row0 midpoint y = 17.
      if (start === 0) {
        return [makeRect(20, 10, 10, 6)] as unknown as DOMRectList;
      }
      if (start === 1) {
        return [makeRect(30, 10, 10, 6)] as unknown as DOMRectList;
      }
      // Row 1 taller chars ('b', 'b') span [17..56]: verticalDistance = 0 at
      // y = 17, but overlap with row0 [10..24] is 7 <= min(14, 39)/2 -> not on row 0.
      if (start === 3) {
        return [makeRect(20, 17, 10, 39)] as unknown as DOMRectList;
      }
      if (start === 4) {
        return [makeRect(30, 17, 10, 39)] as unknown as DOMRectList;
      }

      return [] as unknown as DOMRectList;
    };

    return r;
  };

  const verifyVisualRowLineEdge = (
    lawId: string,
    offset: number | undefined,
    expectedOffset: number
  ) => {
    if (offset !== expectedOffset) {
      throw new Error(
        `[${lawId}] mixed-height line-edge offset mismatch: got ${String(offset)}, expected ${expectedOffset}`
      );
    }
  };

  const geometry = createDOMGeometryKernel({ root });
  const endPoint = geometry.pointAtCoordinates({ x: 250, y: 17 });

  verifyVisualRowLineEdge('visual-row-line-edge', endPoint?.point[1], 2);

  const startPoint = geometry.pointAtCoordinates({ x: 5, y: 17 });

  verifyVisualRowLineEdge('visual-row-line-edge', startPoint?.point[1], 0);

  assertReached(
    'visual-row-edge-start-and-end',
    startPoint?.point[1] === 0 && endPoint?.point[1] === 2
  );

  assertCalibration(
    'wrong-line-edge-offset-rejected',
    'visual-row-line-edge',
    () => {
      verifyVisualRowLineEdge('visual-row-line-edge', 4, 2);
    }
  );

  void win.close();
});

runCase('geometry-source-structural-invariants', () => {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const reactDir = path.resolve(scriptDir, '../src/react');
  const guardedFiles = [
    'anchor-geometry.ts',
    'range-anchor-geometry.ts',
    'line-box-anchors.ts',
    'geometry-frame.internal.ts',
  ];

  const checkSource = (file: string, source: string) => {
    if (/\bconst\s+(?:toViewportRect|cutRect)\s*=/u.test(source)) {
      throw new Error(
        `[geometry-single-rect-owner] ${file} duplicates private toViewportRect/cutRect instead of importing from ./range-geometry`
      );
    }
    if (/(?<!\.)\bnew\s+(?:ResizeObserver|MutationObserver)\b/u.test(source)) {
      throw new Error(
        `[geometry-cross-realm-observer] ${file} constructs bare global ResizeObserver/MutationObserver instead of ownerDocument.defaultView`
      );
    }
    if (
      file === 'anchor-geometry.ts' &&
      /\bscheduleEditorDOMPhase\b/u.test(source)
    ) {
      throw new Error(
        `[geometry-single-frame-batch] anchor-geometry.ts bypasses enqueueGeometryBatchTask via scheduleEditorDOMPhase`
      );
    }
  };

  for (const file of guardedFiles) {
    const content = fs.readFileSync(path.join(reactDir, file), 'utf-8');

    checkSource(file, content);
  }

  assertReached(
    'all-guarded-geometry-sources-checked',
    guardedFiles.length === 4
  );

  assertCalibration(
    'global-observer-detected',
    'geometry-cross-realm-observer',
    () => {
      checkSource('range-anchor-geometry.ts', 'new ResizeObserver(() => {});');
    }
  );
  assertCalibration(
    'duplicate-cut-rect-detected',
    'geometry-single-rect-owner',
    () => {
      checkSource('anchor-geometry.ts', 'const cutRect = () => null;');
    }
  );
});

console.log(
  `geometry-invariants: ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
