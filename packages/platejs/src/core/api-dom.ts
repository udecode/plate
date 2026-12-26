import { domPortOf } from './dom-focus';
import type {
  DOMRectLike,
  Editor,
  ResolvedDOMElement,
  ResolvedDOMRange,
} from './editor-types';
import { revealTarget } from './plugin-points';
import { isObj } from './plugin-utils';
import type { DOMHostPortApi } from './ports';
import { getSurfaceRuntime } from './surface-runtime';
import type { Range } from './tree';
import type { Transaction } from './tx-types';
import type * as T from './types';

type Rec = Record<string, unknown>;
type E = Editor;
type El = ResolvedDOMElement;
type Dr = ResolvedDOMRange;
type N<V> = V | null;
const NOOP = () => {};
const d = <R>(e: E, k: keyof DOMHostPortApi, ...a: unknown[]): N<R> =>
  ((
    domPortOf(e) as unknown as
      | Record<string, ((...x: unknown[]) => unknown) | undefined>
      | undefined
  )?.[k]?.(...a) as N<R> | undefined) ?? null;
interface DragPort {
  readonly autoScroll?: (o: Rec) => unknown;
  readonly indicate?: (t: unknown) => unknown;
  readonly isDragging?: () => boolean;
  readonly resolveTarget?: (c: unknown, o?: Rec) => unknown;
  readonly start?: (p: unknown, o?: Rec) => unknown;
}
const g = (e: E) => domPortOf(e)?.drag as DragPort | undefined;
/** Clears the active selection on `editor`. */
export const deselectEditor = (e: E): void => {
  const rt = getSurfaceRuntime(e);
  if (rt && !rt.isWriteBlocked()) rt.tx((t) => t.setSelection(null));
};
/** Selects a target in the mounted DOM surface for `editor`. */
export const selectEditorDOM = (e: E, target: unknown): void => {
  const rt = getSurfaceRuntime(e);
  if (rt?.isWriteBlocked()) return;
  const port = domPortOf(e, rt);
  if (port) port.select(target);
  else if (rt && (target === null || (isObj(target) && 'kind' in target))) {
    rt.tx((t) => t.setSelection(target as T.Selection | null));
  }
};
/** Returns true when `editor`'s DOM surface is currently composing IME text. */
export const isEditorComposing = (e: E): boolean =>
  domPortOf(e)?.isComposing() ?? false;
/** Returns the editable host element for `editor`, or `null` if unmounted. */
export const getEditableElement = (e: E, r?: N<string>): N<El> =>
  d(e, 'editable', r);
/** Returns the outer root DOM element for `editor`, or `null` if unmounted. */
export const getEditorRootElement = (e: E, r?: N<string>): N<El> =>
  d(e, 'root', r);
/** Scrolls the active selection or target into view in `editor`'s mounted surface. */
export const scrollEditorIntoView = (
  e: E,
  t?: unknown,
  o?: boolean | Rec
): (() => void) => domPortOf(e)?.scrollIntoView(t, o as any) ?? NOOP;
/** Runs an editor update and scrolls the resulting selection into view. */
export const autoScrollUpdate = <R>(
  e: E,
  fn: (tx: Transaction) => R
): [R] extends [void] ? T.Commit | boolean | null : R => {
  const res = e.update(fn);
  scrollEditorIntoView(e);
  return res;
};
/** Reveals a hidden or collapsed target in `editor` and its mounted DOM surface. */
export const revealEditorTarget = (e: E, t?: unknown, o?: Rec): boolean => {
  const rev = revealTarget(e, t);
  return Boolean(domPortOf(e)?.reveal(t, o) || rev);
};
/** Resolves the mounted DOM element for a Plate node, key, or path. */
export function resolveDOMNode<R = El>(e: E, n: unknown): N<R> {
  return d<R>(e, 'resolveDOMNode', n);
}
/** Resolves a Plate point to a DOM `[node, offset]` tuple. */
export const resolveDOMPoint = (e: E, p: unknown): N<readonly [Node, number]> =>
  d(e, 'resolveDOMPoint', p);
/** Resolves a Plate range or selection to a browser `Range`, or `null`. */
export const resolveDOMRange = (e: E, r: unknown): N<Dr> =>
  d(e, 'resolveDOMRange', r);
/** Resolves a DOM event to an editor range, or `null`. */
export const resolveEventRange = (e: E, ev: unknown): N<Range> =>
  d(e, 'resolveEventRange', ev);
/** Finds the editor range corresponding to a DOM event. */
export const findEventRange = (e: E, ev: unknown): N<Range> =>
  d(e, 'findEventRange', ev);
/** Resolves a DOM node to its owning Plate model node. */
export const resolveNode = (e: E, n: unknown): N<T.Descendant> =>
  d(e, 'resolveNode', n);
/** Resolves a DOM node and offset to a Plate `Point`. */
export const resolvePoint = (e: E, n: unknown, o = 0): N<T.Point> =>
  d(e, 'resolvePoint', n, o);
/** Resolves a DOM range to a Plate range. */
export const resolveRange = (e: E, r: unknown): N<Range> =>
  d(e, 'resolveRange', r);
/** Computes the bounding `DOMRect` for a Plate range. */
export const resolveRangeRect = (e: E, r: unknown): N<DOMRectLike> =>
  d(e, 'resolveRangeRect', r);
/** Resolves the `Window` owning `editor`'s mounted DOM surface. */
export const resolveWindow = (e: E): N<Window & typeof globalThis> =>
  d(e, 'resolveWindow');
/** Converts a Plate node to its mounted DOM element, or `null`. */
export const toDOMNode = (e: E, n: unknown): N<El> => d(e, 'toDOMNode', n);
/** Converts a Plate range to a browser `Range`, or `null`. */
export const toDOMRange = (e: E, r: unknown): N<Dr> => d(e, 'toDOMRange', r);
/** Converts a browser `Range` to a Plate editor range. */
export const toEditorRange = (e: E, r: unknown): N<Range> =>
  d(e, 'toEditorRange', r);
/** Converts a DOM node to its Plate model `Descendant`, or `null`. */
export const toNode = (e: E, n: unknown): N<T.Descendant> => d(e, 'toNode', n);
/** Converts a DOM node or model node to its Plate `Path`, or `null`. */
export const toPath = (e: E, n: unknown): N<T.Path> => d(e, 'toPath', n);
/** Returns the visible clipped rect of `element` within `editor`'s scroll container. */
export const visibleRect = (e: E, el: El): N<DOMRectLike> =>
  d(e, 'visibleRect', el);
/** Triggers a DOM redraw for the specified mounted blocks. */
export const redrawEditorBlocks = (
  e: E,
  keys?: ReadonlyArray<string | number>
): void => {
  domPortOf(e)?.redrawBlocks?.(keys);
};
/** Returns the scroll container element for `editor`'s mounted DOM surface, or `null`. */
export const scrollEditor = (e: E): N<El> => d(e, 'scroll');
/** Returns true when `editor`'s mounted DOM host exposes drag targeting hooks. */
export const hasEditorDrag = (e: E): boolean =>
  typeof g(e)?.resolveTarget === 'function';
/** Returns true when an editor drag session is currently active on `editor`. */
export const isEditorDragging = (e: E): boolean =>
  Boolean(g(e)?.isDragging?.());
/** Starts an editor drag session on the mounted DOM host. */
export const startEditorDrag = (e: E, p: unknown, o?: Rec): unknown =>
  g(e)?.start?.(p, o) ?? null;
/** Updates the active editor drag drop indicator on the mounted DOM host. */
export const indicateEditorDrag = (e: E, t: unknown): void => {
  g(e)?.indicate?.(t);
};
/** Resolved drop target returned by `resolveEditorDragTarget`. */
export interface ResolvedEditorDragTarget {
  readonly [key: string]: unknown;
  readonly axis: 'x' | 'y';
  readonly dropEdge?: 'after' | 'before' | 'inside';
  readonly edge: 'after' | 'before';
  readonly key: T.NodeKey;
  readonly line: Readonly<{
    height: number;
    width: number;
    x: number;
    y: number;
  }>;
  readonly path?: T.Path;
  readonly root?: string;
  readonly side?: 'end' | 'start';
  readonly targetIdx: number;
  readonly targetPath: T.Path;
}
/** Resolves a drag drop target from pointer coordinates on the mounted DOM host. */
export const resolveEditorDragTarget = (
  e: E,
  c: unknown,
  o?: Rec
): N<ResolvedEditorDragTarget> =>
  (g(e)?.resolveTarget?.(c, o) as N<ResolvedEditorDragTarget>) ?? null;
/** Drives auto-scrolling during an active drag gesture on `editor`'s mounted DOM host. */
export const autoScrollEditorDrag = (e: E, o: Rec): unknown =>
  g(e)?.autoScroll?.(o);
