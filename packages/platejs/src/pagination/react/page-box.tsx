/** @jsxRuntime automatic */
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import { rangeOf, selectionOf } from '../../core';
import { type MountedHost, mountedHostOf } from '../../core/mounted';
import { required } from '../../dom/layout';
import { useOptionalEditor, ViewContext } from '../../react/context';
import type { NormalizedPageMargins } from '../page-settings';
import type { Desk } from './desk';
import {
  GET_NULL,
  NEVER,
  useDesk,
  usePageOfBlock,
  usePageOfPoint,
} from './hooks';
import { type Rect, screenOf } from './screen';

type ViewportRect = Readonly<Omit<DOMRectReadOnly, 'toJSON'>>;

/** A page and its text as they lie on the screen now, or the whole editor while it shows no pages. */
export type PageBox = Readonly<{
  /** The part of the screen that the editor can show in. */
  clipRect: ViewportRect | null;
  contentRect: ViewportRect;
  effectiveScale: number;
  margins: NormalizedPageMargins;
  mode: 'paged' | 'pageless';
  pageIndex: number;
  pageRect: ViewportRect;
  scaleX: number;
  scaleY: number;
  /** Something around the editor is transformed, so a fixed element in there does not follow the screen. */
  trapped: boolean;
  visibleContentRect?: ViewportRect | null;
  visiblePageRect?: ViewportRect | null;
}>;

/** Options for `usePageBox`. */
export type UsePageBoxOptions = Readonly<{
  enabled?: boolean;
  /** A page, the one with the focus of the selection, or the one that fills most of the screen. */
  pageIndex?: number | 'active' | 'visible';
}>;

/** Which measured box a `PageOverlay` aligns and bounds itself to. */
export type PageOverlayAnchor =
  | 'content'
  | 'page'
  | 'visible-content'
  | 'visible-page';

/** Props for `PageOverlay`. */
export type PageOverlayProps = Readonly<{
  anchor?: PageOverlayAnchor;
  children: ReactNode | ((box: PageBox) => ReactNode);
  className?: string;
  dataSlot?: string;
  enabled?: boolean;
  pageIndex?: number | 'active' | 'visible';
  style?: CSSProperties;
}> &
  Readonly<Record<`data-${string}`, string | undefined>>;

const rectOf = ({ left, top, right, bottom }: Rect): ViewportRect => ({
  bottom,
  height: Math.max(0, bottom - top),
  left,
  right,
  top,
  width: Math.max(0, right - left),
  x: left,
  y: top,
});
const seen = (rect: Rect, clip: Rect) => {
  const part = rectOf({
    left: Math.max(rect.left, clip.left),
    top: Math.max(rect.top, clip.top),
    right: Math.min(rect.right, clip.right),
    bottom: Math.min(rect.bottom, clip.bottom),
  });
  return part.width && part.height ? part : null;
};
/** Whether something around an element is transformed, so that a fixed element in there does not follow the screen. */
function isTrapped(el: Element): boolean {
  const around =
    el.assignedSlot ??
    el.parentElement ??
    (el.getRootNode() as ShadowRoot).host;
  if (!around || around.matches('html,body')) return false;
  const { contain, filter, perspective, transform } = getComputedStyle(around);
  return (
    [transform, filter, perspective].some((v) => v && v !== 'none') ||
    /layout|paint|strict|content/.test(contain) ||
    isTrapped(around)
  );
}
const round = (scale: number) => Math.round(scale * 1e4) / 1e4 || 1;

/** Reads the box of a page. Null for one that does not exist. */
function read(
  { host }: MountedHost<HTMLElement>,
  desk: Desk | null,
  clipOf: () => Rect,
  index: number | null
): PageBox | null {
  const { left: start, top: head, right: end, bottom: foot } = clipOf();
  const clip: Rect = {
    left: start,
    top: head,
    right: Math.max(start, end),
    bottom: Math.max(head, foot),
  };
  const shown = desk?.mounted?.host === host ? desk.shown : null;
  let page: Rect;
  let content: Rect;
  let scale: readonly [x: number, y: number];
  const pageIndex = index ?? (shown ? required(desk).sight[2] : 0);
  if (shown) {
    const at = shown.layout.pages[pageIndex];
    if (!at) return null;
    page = required(desk?.paged).places.onScreen(at);
    const { zoom } = shown.layout;
    const { left, top, width, height } = at.contentRect;
    content = {
      left: page.left + left * zoom,
      top: page.top + top * zoom,
      right: page.left + (left + width) * zoom,
      bottom: page.top + (top + height) * zoom,
    };
    scale = [zoom, zoom];
  } else {
    page = host.getBoundingClientRect();
    if (pageIndex || page.right <= page.left || page.bottom <= page.top) {
      return null;
    }
    scale = [
      (page.right - page.left) / host.offsetWidth || 1,
      (page.bottom - page.top) / host.offsetHeight || 1,
    ];
    const style = getComputedStyle(host);
    const pad = (side: 'Bottom' | 'Left' | 'Right' | 'Top') =>
      Number.parseFloat(style[`padding${side}`]) || 0;
    content = {
      left: page.left + pad('Left') * scale[0],
      top: page.top + pad('Top') * scale[1],
      right: page.right - pad('Right') * scale[0],
      bottom: page.bottom - pad('Bottom') * scale[1],
    };
  }
  return {
    clipRect: rectOf(clip),
    contentRect: rectOf(content),
    effectiveScale: round(scale[0]),
    margins: {
      bottom: page.bottom - content.bottom,
      left: content.left - page.left,
      right: page.right - content.right,
      top: content.top - page.top,
    },
    mode: shown ? 'paged' : 'pageless',
    pageIndex,
    pageRect: rectOf(page),
    scaleX: round(scale[0]),
    scaleY: round(scale[1]),
    trapped: isTrapped(host),
    visibleContentRect: seen(content, clip),
    visiblePageRect: seen(page, clip),
  };
}

/** Follows where a page lies on the screen. Null while the editor is not on the page or `enabled` is false. */
export function usePageBox({
  enabled = true,
  pageIndex = 'visible',
}: UsePageBoxOptions = {}): PageBox | null {
  const editor = useOptionalEditor();
  const view = useContext(ViewContext);
  const desk = useDesk();
  const isActive = enabled && pageIndex === 'active';
  const active = useSyncExternalStore(
    useCallback(
      (changed) => (isActive && editor ? editor.subscribe(changed) : NEVER()),
      [editor, isActive]
    ),
    useCallback(() => {
      const selection = isActive && editor ? selectionOf(editor) : null;
      return selection?.kind === 'node'
        ? (selection.keys[0] ?? null)
        : (rangeOf(selection)?.focus ?? null);
    }, [editor, isActive]),
    GET_NULL
  );
  const isPoint = typeof active === 'object';
  const ofPoint = usePageOfPoint(isPoint ? active : null);
  const ofBlock = usePageOfBlock(isPoint ? null : active);
  const index =
    typeof pageIndex === 'number'
      ? pageIndex
      : (ofPoint ?? ofBlock?.pageIndex ?? null);
  const [box, setBox] = useState<PageBox | null>(null);
  // A view that is mounted later draws this again through its pages, or with the component around it.
  const mounted = (desk?.mounted ??
    view?.mounted ??
    (editor && mountedHostOf(editor))) as MountedHost<HTMLElement> | null;
  useLayoutEffect(() => {
    const say = (next: PageBox | null) =>
      setBox((now) =>
        JSON.stringify(now) === JSON.stringify(next) ? now : next
      );
    if (!enabled || !mounted) {
      say(null);
      return undefined;
    }
    const update = () => say(read(mounted, desk, clipOf, index));
    const life = new AbortController();
    const clipOf = screenOf(mounted.host, update, life.signal);
    update();
    const stop = desk?.subscribe(update);
    return () => {
      life.abort();
      stop?.();
    };
  }, [desk, enabled, index, mounted]);
  return box;
}

/** Lays something over a page, wherever that is on the screen. */
export function PageOverlay({
  anchor = 'page',
  children,
  className,
  dataSlot = 'page-overlay',
  enabled = true,
  pageIndex,
  style,
  ...rest
}: PageOverlayProps): ReactNode {
  const box = usePageBox({ enabled, pageIndex });
  if (!box) return null;
  const rect = {
    content: box.contentRect,
    page: box.pageRect,
    'visible-content': box.visibleContentRect,
    'visible-page': box.visiblePageRect,
  }[anchor];
  const content = typeof children === 'function' ? children(box) : children;
  if (!rect || content === null || content === undefined) return null;
  const { height, left, top, width } = rect;
  const overlay = (
    <div
      {...rest}
      className={className}
      data-page-overlay="true"
      data-page-overlay-anchor={anchor}
      data-page-overlay-portaled={box.trapped ? 'true' : undefined}
      data-slot={dataSlot}
      style={{ height, left, position: 'fixed', top, width, ...style }}
    >
      {content}
    </div>
  );
  return box.trapped ? createPortal(overlay, document.body) : overlay;
}
