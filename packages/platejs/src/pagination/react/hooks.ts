import {
  type CSSProperties,
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { NodeKey, Point } from '../../core';
import { resolvePaginationFlow } from '../../core/page-flow';
import { required } from '../../dom/layout';
import { useOptionalEditor } from '../../react/context';
import type {
  LayoutIntrospector,
  PageBlockLocation,
  PageLayoutSnapshot,
  PageRunningMarkerPolicy,
} from '../page-settings';
import { type Desk, shelfOf } from './desk';
import { onSizes } from './screen';

export const NEVER = () => () => {};
export const GET_NULL = () => null;

export const DeskContext =
  /*#__PURE__*/
  createContext<Desk | null>(null);
export const useDeskLayout = (desk: Desk | null): PageLayoutSnapshot | null =>
  useSyncExternalStore(
    desk?.subscribe ?? NEVER,
    () => desk?.shown?.layout ?? null,
    GET_NULL
  );

/** The pages around a component, or those of the first view of the editor around it that shows some. */
export function useDesk(): Desk | null {
  const own = useContext(DeskContext);
  const editor = useOptionalEditor();
  const shelf = editor ? shelfOf(editor) : null;
  const shown = useSyncExternalStore(
    shelf?.subscribe ?? NEVER,
    () => shelf?.get('desks')[0] ?? null,
    GET_NULL
  );
  return own ?? shown;
}

/** Returns whether the component renders inside of pages, as a header does. */
export const useIsInsidePagination = (): boolean => !!useContext(DeskContext);

/** Returns all pages as they lie on the desk, or null while the editor shows none. */
export const usePageLayout = (): PageLayoutSnapshot | null =>
  useDeskLayout(useDesk());

/** The value of the first or the last marker on a page, or of the last one before it. */
function markerOf(
  { mounted, paged }: Desk,
  index: number,
  kind: string,
  policy: PageRunningMarkerPolicy = 'last'
) {
  if (!mounted || !paged) return null;
  const { book } = paged;
  const { layout, laid, pages, state } = book;
  const sheet = layout.sheets[index];
  if (!sheet || !state) return null;
  const { markers } = resolvePaginationFlow(mounted.editor);
  const next = pages[sheet.last + 1]?.start;
  let i = next
    ? next.block - (next.unit || next.part ? 0 : 1)
    : laid.length - 1;
  let found: string | null = null;
  for (; i >= 0; i -= 1) {
    const isBefore = layout.homes[i] < sheet.first;
    if (isBefore && found !== null) break;
    const value = book.valueOf(state, laid[i]);
    const own = value
      ? markers(value)?.filter((marker) => marker.kind === kind)
      : undefined;
    if (!own?.length) continue;
    const isFirst = policy === 'first' && !isBefore;
    found = required(own.at(isFirst ? 0 : -1)).value;
    if (!isFirst) break;
  }
  return found;
}

/** Returns what tells where pages, blocks and points lie, or null while the editor shows no pages. */
export function useLayoutIntrospector(): LayoutIntrospector | null {
  const desk = useDesk();
  const own = useSyncExternalStore(
    desk?.subscribe ?? NEVER,
    () => desk?.shown?.introspector ?? null,
    GET_NULL
  );
  return useMemo(
    () =>
      desk &&
      own &&
      Object.freeze({
        ...own,
        getRunningMarker: (
          page: number,
          kind: string,
          policy?: PageRunningMarkerPolicy
        ) => markerOf(desk, page, kind, policy),
      }),
    [desk, own]
  );
}

/** Returns the pages that a block lies on, or null when no page shows it. The object is the same one while it says the same. */
export function usePageOfBlock(
  key?: NodeKey | string | null
): PageBlockLocation | null {
  const desk = useDesk();
  const said = useSyncExternalStore(
    desk?.subscribe ?? NEVER,
    () => JSON.stringify(key && desk?.shown?.introspector.getPageOfBlock(key)),
    GET_NULL
  );
  return useMemo(() => (said ? JSON.parse(said) : null), [said]);
}

/** Returns the index of the page that a point is drawn on, or null when no page shows it. */
export function usePageOfPoint(at?: Point | null): number | null {
  const desk = useDesk();
  return useSyncExternalStore(
    desk?.subscribe ?? NEVER,
    () => (at && desk?.shown?.introspector.pageOfPoint(at)) ?? null,
    GET_NULL
  );
}

/** Options for `useVisiblePageNumber`. */
export type UseVisiblePageNumberOptions = Readonly<{ enabled?: boolean }>;

/** Returns the printed number of the page that fills most of the screen, or null while the editor shows no pages. */
export function useVisiblePageNumber({
  enabled = true,
}: UseVisiblePageNumberOptions = {}): number | null {
  const desk = useDesk();
  return useSyncExternalStore(
    (enabled && desk?.subscribe) || NEVER,
    () =>
      enabled && desk?.shown
        ? desk.shown.introspector.getDisplayPageNumber(desk.sight[2])
        : null,
    GET_NULL
  );
}

/** Options for `usePaginationZoom`. */
export type UsePaginationZoomOptions = Readonly<{
  canvasRef?: RefObject<HTMLDivElement | null>;
  contentRef?: RefObject<HTMLDivElement | null>;
  defaultZoom?: number;
  fitHorizontalGutter?: number;
  fitToContainer?: boolean;
  maxZoom?: number;
  minZoom?: number;
  onZoomChange?: (zoom: number) => void;
  zoom?: number;
}>;

/** The zoom of pages, with the refs and styles that apply it. */
export type PaginationZoomState = Readonly<{
  canvasRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  contentStyle: CSSProperties | undefined;
  effectiveZoom: number;
  fitZoom: number;
  setZoom: (zoom: number | ((prev: number) => number)) => void;
  sizerStyle: CSSProperties | undefined;
  zoom: number;
}>;

/** The width that pages can take, and the height that they have. */
export function useSizes(
  canvasRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>
) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const [canvas, content] = [canvasRef.current, contentRef.current];
    const els = [canvas, content].filter((el) => el !== null);
    if (!els[0]) return undefined;
    let now = '';
    const read = () => {
      const width = canvas?.clientWidth ?? 0;
      const height = content?.offsetHeight ?? 0;
      const next = `${width},${height}`;
      if (now === next) return false;
      now = next;
      setSize({ width, height });
      return true;
    };
    read();
    return onSizes(els[0], () => els, read).stop;
  }, [canvasRef, contentRef]);
  return size;
}
/** How much smaller pages have to be for a width, with some space beside them. */
export const fitOf = (width: number, pageWidth: number, gutter = 16) =>
  width > 0 && width < pageWidth + gutter
    ? Math.min(1, Math.max(0.2, (width - gutter) / pageWidth))
    : 1;

/** Zooms pages, and makes them smaller when they are wider than the canvas. */
export function usePaginationZoom({
  canvasRef: ownCanvasRef,
  contentRef: ownContentRef,
  defaultZoom = 1,
  fitHorizontalGutter: gutter = 16,
  fitToContainer = true,
  maxZoom: most = 2,
  minZoom = 0.5,
  onZoomChange,
  zoom: ownZoom,
}: UsePaginationZoomOptions = {}): PaginationZoomState {
  const pages = usePageLayout()?.pages;
  const innerCanvasRef = useRef<HTMLDivElement | null>(null);
  const innerContentRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = ownCanvasRef ?? innerCanvasRef;
  const contentRef = ownContentRef ?? innerContentRef;
  const maxZoom = Math.max(minZoom, most);
  const clamp = (value: number) =>
    Number.isFinite(value) ? Math.min(maxZoom, Math.max(minZoom, value)) : 1;
  const [innerZoom, setInnerZoom] = useState(() => clamp(defaultZoom));
  const { width, height } = useSizes(canvasRef, contentRef);
  const zoom = clamp(ownZoom ?? innerZoom);
  const isPaged = !!pages;
  const pageWidth = pages
    ? Math.max(...pages.map((page) => page.left + page.width)) -
      Math.min(...pages.map((page) => page.left))
    : 0;

  const fitZoom =
    isPaged && fitToContainer ? fitOf(width, pageWidth, gutter) : 1;
  const effectiveZoom = isPaged
    ? Math.min(maxZoom, Math.max(0.2, fitZoom * zoom))
    : 1;
  const setZoom = useCallback(
    (next: number | ((prev: number) => number)) => {
      const value = Math.min(
        maxZoom,
        Math.max(minZoom, typeof next === 'function' ? next(zoom) : next)
      );
      if (ownZoom === undefined) setInnerZoom(value);
      onZoomChange?.(value);
    },
    [maxZoom, minZoom, onZoomChange, ownZoom, zoom]
  );
  const state = {
    canvasRef,
    contentRef,
    contentStyle: undefined,
    effectiveZoom,
    fitZoom,
    setZoom,
    sizerStyle: undefined,
    zoom,
  };
  if (Math.abs(effectiveZoom - 1) <= 1e-4) return state;
  // Pages that are larger than the canvas get some space beside them. The others stay in its middle.
  const isWithin = zoom <= 1;
  const least = isWithin
    ? pageWidth
    : pageWidth + (fitZoom < 1 ? Math.floor(gutter / effectiveZoom) : 48);
  const unscaled = width
    ? Math.max(
        least,
        Math.floor((width - (isWithin ? 0.5 : 0)) / effectiveZoom)
      )
    : pageWidth;
  const scaled = unscaled * effectiveZoom;
  return {
    ...state,
    contentStyle: {
      left: 0,
      position: 'absolute',
      top: 0,
      transform: `scale(${effectiveZoom})`,
      transformOrigin: 'top left',
      width: unscaled,
    },
    sizerStyle: {
      height: height ? Math.ceil(height * effectiveZoom) : undefined,
      width: `max(100%, ${
        width && isWithin && scaled <= width + 1
          ? Math.min(width, Math.floor(scaled))
          : Math.ceil(scaled)
      }px)`,
    },
  };
}
