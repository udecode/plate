import { getSurfaceRuntime } from './commit-pipeline';
import type {
  DOMRectLike,
  Editor,
  ResolvedDOMElement,
  ResolvedDOMRange,
} from './editor-types';
import { revealTarget } from './plugin-points';
import { isFunction, isObj } from './plugin-utils';
import { DOMHostPort, type DOMHostPortApi } from './ports';
import type { Range } from './tree-api';
import type { Transaction } from './tx-types';
import type { Descendant, Path, Point, Selection } from './types';

const NOOP = () => {};

export const domPortOf = (
  editor: Editor,
  rt = editor ? getSurfaceRuntime(editor) : undefined
): DOMHostPortApi | undefined =>
  !editor || rt?.isDestroyed() || !isFunction(editor.getPort)
    ? undefined
    : editor.getPort(DOMHostPort);

export const domCall = <T>(
  editor: Editor,
  key: keyof DOMHostPortApi,
  ...args: unknown[]
): T | null =>
  ((
    domPortOf(editor) as unknown as
      | Record<string, ((...a: unknown[]) => unknown) | undefined>
      | undefined
  )?.[key]?.(...args) as T | null | undefined) ?? null;

interface DOMDragPort {
  readonly autoScroll?: (options: Record<string, unknown>) => unknown;
  readonly indicate?: (target: unknown) => unknown;
  readonly isDragging?: () => boolean;
  readonly resolveTarget?: (
    coordsOrEvent: unknown,
    options?: Record<string, unknown>
  ) => unknown;
  readonly start?: (
    payload: unknown,
    options?: Record<string, unknown>
  ) => unknown;
}

const domDragOf = (editor: Editor): DOMDragPort | undefined =>
  domPortOf(editor)?.drag as DOMDragPort | undefined;

/** Focuses the mounted editable surface for `editor`. */
export const focusEditor = (
  editor: Editor,
  options?: Record<string, unknown>
): boolean => {
  const rt = getSurfaceRuntime(editor);
  if (rt?.isDestroyed()) return false;
  const ok = domPortOf(editor, rt)?.focus(options) ?? true;
  if (ok) rt?.setFocused(true);
  return ok;
};

/** Blurs the mounted editable surface for `editor`. */
export const blurEditor = (editor: Editor): void => {
  const rt = getSurfaceRuntime(editor);
  domPortOf(editor, rt)?.blur();
  rt?.setFocused(false);
};

/** Clears the active selection on `editor`. */
export const deselectEditor = (editor: Editor): void => {
  const rt = getSurfaceRuntime(editor);
  if (rt && !rt.isWriteBlocked()) rt.tx((t) => t.setSelection(null));
};

/** Selects a target in the mounted DOM surface for `editor`. */
export const selectEditorDOM = (editor: Editor, target: unknown): void => {
  const rt = getSurfaceRuntime(editor);
  if (rt?.isWriteBlocked()) return;
  const port = domPortOf(editor, rt);
  if (port) port.select(target);
  else if (rt && (target === null || (isObj(target) && 'kind' in target))) {
    rt.tx((t) => t.setSelection(target as Selection | null));
  }
};

/** Returns true when `editor`'s DOM surface is currently composing IME text. */
export const isEditorComposing = (editor: Editor): boolean =>
  domPortOf(editor)?.isComposing() ?? false;

/** Returns the editable host element for `editor`, or `null` if unmounted. */
export const getEditableElement = (
  editor: Editor,
  root?: string | null
): ResolvedDOMElement | null => domCall(editor, 'editable', root);

/** Returns the outer root DOM element for `editor`, or `null` if unmounted. */
export const getEditorRootElement = (
  editor: Editor,
  root?: string | null
): ResolvedDOMElement | null => domCall(editor, 'root', root);

/** Scrolls the active selection or target into view in `editor`'s mounted surface. */
export const scrollEditorIntoView = (
  editor: Editor,
  target?: unknown,
  options?: boolean | Record<string, unknown>
): (() => void) =>
  domPortOf(editor)?.scrollIntoView(target, options as any) ?? NOOP;

/** Runs an editor update and scrolls the resulting selection into view. */
export const autoScrollUpdate = <T>(
  editor: Editor,
  fn: (tx: Transaction) => T
): [T] extends [void] ? import('./types').Commit | boolean | null : T => {
  const result = editor.update(fn);
  scrollEditorIntoView(editor);
  return result;
};

/** Reveals a hidden or collapsed target in `editor` and its mounted DOM surface. */
export const revealEditorTarget = (
  editor: Editor,
  target?: unknown,
  options?: Record<string, unknown>
): boolean => {
  const revealed = revealTarget(editor, target);
  return Boolean(domPortOf(editor)?.reveal(target, options) || revealed);
};

/** Resolves the mounted DOM element for a Plate node, key, or path. */
export function resolveDOMNode<T = ResolvedDOMElement>(
  editor: Editor,
  node: unknown
): T | null {
  return domCall<T>(editor, 'resolveDOMNode', node);
}

/** Resolves a Plate point to a DOM `[node, offset]` tuple. */
export const resolveDOMPoint = (
  editor: Editor,
  point: unknown
): readonly [Node, number] | null => domCall(editor, 'resolveDOMPoint', point);

/** Resolves a Plate range or selection to a browser `Range`, or `null`. */
export const resolveDOMRange = (
  editor: Editor,
  range: unknown
): ResolvedDOMRange | null => domCall(editor, 'resolveDOMRange', range);

/** Resolves a DOM event to an editor range, or `null`. */
export const resolveEventRange = (
  editor: Editor,
  event: unknown
): Range | null => domCall(editor, 'resolveEventRange', event);

/** Finds the editor range corresponding to a DOM event. */
export const findEventRange = (editor: Editor, event: unknown): Range | null =>
  domCall(editor, 'findEventRange', event);

/** Resolves a DOM node to its owning Plate model node. */
export const resolveNode = (
  editor: Editor,
  domNode: unknown
): Descendant | null => domCall(editor, 'resolveNode', domNode);

/** Resolves a DOM node and offset to a Plate `Point`. */
export const resolvePoint = (
  editor: Editor,
  domNode: unknown,
  offset = 0
): Point | null => domCall(editor, 'resolvePoint', domNode, offset);

/** Resolves a DOM range to a Plate range. */
export const resolveRange = (editor: Editor, domRange: unknown): Range | null =>
  domCall(editor, 'resolveRange', domRange);

/** Computes the bounding `DOMRect` for a Plate range. */
export const resolveRangeRect = (
  editor: Editor,
  range: unknown
): DOMRectLike | null => domCall(editor, 'resolveRangeRect', range);

/** Resolves the `Window` owning `editor`'s mounted DOM surface. */
export const resolveWindow = (
  editor: Editor
): (Window & typeof globalThis) | null => domCall(editor, 'resolveWindow');

/** Converts a Plate node to its mounted DOM element, or `null`. */
export const toDOMNode = (
  editor: Editor,
  node: unknown
): ResolvedDOMElement | null => domCall(editor, 'toDOMNode', node);

/** Converts a Plate range to a browser `Range`, or `null`. */
export const toDOMRange = (
  editor: Editor,
  range: unknown
): ResolvedDOMRange | null => domCall(editor, 'toDOMRange', range);

/** Converts a browser `Range` to a Plate editor range. */
export const toEditorRange = (
  editor: Editor,
  domRange: unknown
): Range | null => domCall(editor, 'toEditorRange', domRange);

/** Converts a DOM node to its Plate model `Descendant`, or `null`. */
export const toNode = (editor: Editor, domNode: unknown): Descendant | null =>
  domCall(editor, 'toNode', domNode);

/** Converts a DOM node or model node to its Plate `Path`, or `null`. */
export const toPath = (editor: Editor, domNode: unknown): Path | null =>
  domCall(editor, 'toPath', domNode);

/** Returns the visible clipped rect of `element` within `editor`'s scroll container. */
export const visibleRect = (
  editor: Editor,
  element: ResolvedDOMElement
): DOMRectLike | null => domCall(editor, 'visibleRect', element);

/** Triggers a DOM redraw for the specified mounted blocks. */
export const redrawEditorBlocks = (
  editor: Editor,
  keys?: ReadonlyArray<string | number>
): void => {
  domPortOf(editor)?.redrawBlocks?.(keys);
};

/** Returns the scroll container element for `editor`'s mounted DOM surface, or `null`. */
export const scrollEditor = (editor: Editor): ResolvedDOMElement | null =>
  domCall(editor, 'scroll');

/** Returns true when `editor`'s mounted DOM host exposes drag targeting hooks. */
export const hasEditorDrag = (editor: Editor): boolean =>
  typeof domDragOf(editor)?.resolveTarget === 'function';

/** Returns true when an editor drag session is currently active on `editor`. */
export const isEditorDragging = (editor: Editor): boolean =>
  Boolean(domDragOf(editor)?.isDragging?.());

/** Starts an editor drag session on the mounted DOM host. */
export const startEditorDrag = (
  editor: Editor,
  payload: unknown,
  options?: Record<string, unknown>
): unknown => domDragOf(editor)?.start?.(payload, options) ?? null;

/** Updates the active editor drag drop indicator on the mounted DOM host. */
export const indicateEditorDrag = (editor: Editor, target: unknown): void => {
  domDragOf(editor)?.indicate?.(target);
};

/** Resolves a drag drop target from pointer coordinates on the mounted DOM host. */
export const resolveEditorDragTarget = (
  editor: Editor,
  coordsOrEvent: unknown,
  options?: Record<string, unknown>
): unknown =>
  domDragOf(editor)?.resolveTarget?.(coordsOrEvent, options) ?? null;

/** Drives auto-scrolling during an active drag gesture on `editor`'s mounted DOM host. */
export const autoScrollEditorDrag = (
  editor: Editor,
  options: Record<string, unknown>
): unknown => domDragOf(editor)?.autoScroll?.(options);
