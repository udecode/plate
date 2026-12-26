import {
  definePlugin,
  type Editor,
  getPluginStore,
  hasPlugin,
  mapSelection,
  type Path,
  pathEquals,
  pluginStoreFacet,
  type Point,
  provide,
  scrollEditorIntoView,
  type Selection,
  type Step,
  type Transaction,
} from '../core';
import { getOrInit } from '../core/plugin-utils';
import {
  getFlatTreeParentElement,
  intersectClipBoxes,
  walkClipChain,
} from './clip-rect';
import type { MountScrollIntoViewOptions } from './mount-scroll';

interface AutoScrollOptions {
  readonly changes?: { readonly structure?: boolean; readonly text?: boolean };
  readonly mode?: 'first' | 'latest';
  readonly scrollOptions?: MountScrollIntoViewOptions;
}

const initialState = {
  active: false,
  scrollChanges: { structure: true, text: true },
  scrollMode: 'latest' as 'first' | 'latest',
  scrollOptions: { scrollMode: 'if-needed' } as MountScrollIntoViewOptions,
};

const scrollTarget = (
  step: Step,
  before: Selection | null,
  changes: typeof initialState.scrollChanges
): Path | Point | undefined => {
  if (step.kind === 'spliceChildren' && changes.structure) {
    const path = [...step.path, step.index];
    return step.root ? { path, offset: 0, root: step.root } : path;
  }
  if (step.kind !== 'spliceText' || !changes.text) return undefined;
  if (
    before?.kind === 'text' &&
    before.root === step.root &&
    pathEquals(before.focus.path, step.path) &&
    before.focus.offset === step.offset
  ) {
    return { ...before.focus, offset: step.offset + step.insert.length };
  }
  return step.root
    ? { path: step.path, offset: step.offset, root: step.root }
    : step.path;
};

function scrollChanges(
  editor: Editor,
  steps: readonly Step[],
  initialSelection: Selection | null,
  options: typeof initialState
) {
  let selection = initialSelection;
  let first: Path | Point | undefined;
  for (const step of steps) {
    const target = scrollTarget(step, selection, options.scrollChanges);
    if (target) {
      first ??= target;
      const resolvedTarget = options.scrollMode === 'first' ? first : target;
      scrollEditorIntoView(editor, resolvedTarget, options.scrollOptions);
    }
    selection =
      step.kind === 'setSelection' ? step.next : mapSelection(selection, step);
  }
}

/** Returns whether `editor` is currently inside a `domAutoScroll` scope. */
export function domIsAutoScrolling(editor: Editor): boolean {
  return hasPlugin(editor, DOMPlugin)
    ? Boolean(
        getPluginStore<typeof initialState>(editor, DOMPlugin).get().active
      )
    : false;
}

/** Runs `fn(tx)` while automatically scrolling edited DOM targets into view. */
export function domAutoScroll(
  editor: Editor,
  tx: Transaction,
  fn: (tx: Transaction) => void,
  options: AutoScrollOptions = {}
): void {
  const store = hasPlugin(editor, DOMPlugin)
    ? getPluginStore<typeof initialState>(editor, DOMPlugin)
    : undefined;
  const previous = store ? store.get() : initialState;
  const start = tx.steps.length;
  const selection = tx.selection();
  const nextState = {
    active: true,
    scrollChanges: { ...previous.scrollChanges, ...options.changes },
    scrollMode: options.mode ?? previous.scrollMode,
    scrollOptions:
      typeof options.scrollOptions === 'boolean'
        ? options.scrollOptions
        : { scrollMode: 'if-needed' as const, ...options.scrollOptions },
  };
  try {
    store?.set(nextState);
    fn(tx);
    scrollChanges(
      editor,
      tx.steps.slice(start),
      selection,
      store ? store.get() : nextState
    );
  } finally {
    store?.set(previous);
  }
}

/** Scopes automatic scrolling to the edits made inside a transaction callback. */
export const DOMPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(pluginStoreFacet, {
        initialState,
        key: 'autoScroll',
      }),
    ],
    key: 'autoScroll',
  });

export interface EdgeAutoScrollState {
  direction: -1 | 0 | 1;
  lastTime: number;
  remainder: number;
}

export function getElementVisibleClipRect(
  element: Element,
  verticalOnly = false
) {
  const doc = element.ownerDocument;
  const view = doc?.defaultView;
  const rect = view && element.getBoundingClientRect?.();
  if (!view || !rect || rect.height <= 0) return null;
  const boxes = walkClipChain(element, false, false, false);
  if (!boxes) return null;
  const { clientHeight, clientWidth } = doc.documentElement;
  return intersectClipBoxes(
    verticalOnly ? boxes.map(([el, , y]) => [el, false, y] as const) : boxes,
    verticalOnly ? 0 : Math.max(rect.left, 0),
    Math.max(rect.top, 0),
    verticalOnly
      ? 1
      : Math.min(rect.right, clientWidth || view.innerWidth || rect.right),
    Math.min(rect.bottom, clientHeight || view.innerHeight || rect.bottom)
  );
}

export function computeEdgeAutoScrollDelta(
  state: EdgeAutoScrollState,
  direction: -1 | 1,
  intensity: number,
  now: number
): number {
  const elapsed =
    state.direction === direction && state.lastTime > 0
      ? now - state.lastTime
      : Infinity;
  const cont = elapsed > 0 && elapsed <= 200;
  const exact =
    direction *
      intensity *
      (28 * 60) *
      ((cont ? Math.min(elapsed, 64) : 1000 / 60) / 1000) +
    (cont ? state.remainder : 0);
  const trunc = Math.trunc(exact);
  state.direction = direction;
  state.lastTime = now;
  state.remainder = trunc === 0 ? 0 : exact - trunc;
  return trunc === 0 ? direction : trunc;
}

export function resolveEdgeScrollHit(
  clientY: number,
  top: number,
  bottom: number,
  canUp: boolean,
  canDown: boolean
) {
  const edge = Math.min(48, (bottom - top) / 2);
  if (edge <= 0) return null;
  const up = clientY - top < edge && canUp;
  const down = !up && bottom - clientY < edge && canDown;
  if (!up && !down) return null;
  const dist = up ? clientY - top : bottom - clientY;
  const direction: -1 | 1 = up ? -1 : 1;
  return {
    clampedY: up ? Math.max(top + 4, clientY) : Math.min(bottom - 4, clientY),
    direction,
    intensity: 1 - Math.max(0, dist) / edge,
  };
}

const ELEMENT_EDGE_STATES =
  /*#__PURE__*/
  new WeakMap<Element, EdgeAutoScrollState>();

export function stepElementEdgeAutoScroll(
  rootElement: HTMLElement,
  point: Readonly<{ x: number; y: number }>
): number {
  const doc = rootElement.ownerDocument;
  const win = doc.defaultView;
  if (!win) return 0;
  const tl = doc.timeline?.currentTime;
  const now =
    typeof tl === 'number' && tl > 0
      ? tl
      : (win.performance?.now() ?? Date.now());
  const tryScroller = (
    el: Element,
    box: Readonly<{ bottom: number; left: number; right: number; top: number }>,
    scrollBy: (d: number) => void
  ) => {
    if (point.x < box.left || point.x > box.right) return null;
    const cur = el.scrollTop;
    const hit = resolveEdgeScrollHit(
      point.y,
      box.top,
      box.bottom,
      cur > 0,
      cur < el.scrollHeight - el.clientHeight
    );
    if (!hit) return null;
    const st = getOrInit<Element, EdgeAutoScrollState>(
      ELEMENT_EDGE_STATES,
      el,
      () => ({ direction: 0, lastTime: 0, remainder: 0 })
    );
    scrollBy(computeEdgeAutoScrollDelta(st, hit.direction, hit.intensity, now));
    return el.scrollTop - cur;
  };
  for (
    let p: Element | null = rootElement;
    p;
    p = getFlatTreeParentElement(p)
  ) {
    const ov = win.getComputedStyle(p).overflowY ?? '';
    if (!/(auto|scroll|overlay)/.test(ov) || p.scrollHeight <= p.clientHeight) {
      continue;
    }
    const box = getElementVisibleClipRect(p);
    const moved = box ? tryScroller(p, box, (d) => (p.scrollTop += d)) : null;
    if (moved !== null) return moved;
  }
  const sc = doc.scrollingElement;
  if (!sc || sc.scrollHeight <= sc.clientHeight) return 0;
  const { clientHeight, clientWidth } = doc.documentElement;
  const vp = {
    bottom: clientHeight || win.innerHeight,
    left: 0,
    right: clientWidth || win.innerWidth,
    top: 0,
  };
  return tryScroller(sc, vp, (d) => win.scrollBy(0, d)) ?? 0;
}
