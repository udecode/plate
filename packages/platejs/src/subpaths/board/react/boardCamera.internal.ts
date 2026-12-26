import type { BoardPlace, BoardSize } from '../../../features/board';
import type {
  BoardBox,
  BoardIndex,
  BoardShapeLayout,
} from '../../../features/board/boardIndex.internal';
import { isDOMElement } from './boardWindow.internal';

/** Where a board view looks: the board point at its top left corner, and its zoom. */
export type BoardCamera = Readonly<{ x: number; y: number; zoom: number }>;

export type BoardToolbarClearance = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
const ZOOM_STEPS = [MIN_ZOOM, 0.25, 0.5, 1, 2, 4, MAX_ZOOM];
const WHEEL_STEP_ZOOM = 100;
const FIT_PADDING = 32;

const percentOf = (zoom: number) => Math.round(zoom * 100);

const clampZoom = (zoom: number) =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

const scrollsBy = (
  delta: number,
  overflow: string,
  at: number,
  shown: number,
  total: number
) =>
  (overflow === 'auto' || overflow === 'scroll') &&
  (delta > 0 ? Math.ceil(at + shown) < total : delta < 0 && at > 0);

const toolbarScrollsWith = (host: HTMLElement, event: WheelEvent) => {
  const bar = host.querySelector(':scope > [data-board-toolbar]');
  const { target } = event;

  if (!bar || !isDOMElement(target) || !bar.contains(target)) {
    return false;
  }

  const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
  const view = host.ownerDocument.defaultView ?? globalThis;

  for (
    let at: globalThis.Element | null = target;
    at && at !== bar;
    at = at.parentElement
  ) {
    const { overflowX, overflowY } = view.getComputedStyle(at);

    if (
      vertical
        ? scrollsBy(
            event.deltaY,
            overflowY,
            at.scrollTop,
            at.clientHeight,
            at.scrollHeight
          )
        : scrollsBy(
            event.deltaX,
            overflowX,
            at.scrollLeft,
            at.clientWidth,
            at.scrollWidth
          )
    ) {
      return true;
    }
  }

  return false;
};

export const createBoardCamera = ({
  camera,
  index,
  onAfterCamera,
  onCamera,
  onRefresh,
  onSettleCheck,
  onZoomChange,
}: Readonly<{
  camera: () => BoardCamera;
  index: BoardIndex;
  onAfterCamera: () => void;
  onCamera: (camera: BoardCamera) => void;
  onRefresh: (force?: boolean) => void;
  onSettleCheck: () => void;
  onZoomChange: (percent: number) => void;
}>) => {
  let size: BoardSize = { height: 0, width: 0 };
  let corner: BoardPlace = { x: 0, y: 0 };
  let frame = 0;
  let moved = false;
  let identityAnimation: Animation | null = null;
  let drawnZoom = camera().zoom;
  let layer: HTMLElement | null = null;
  let zoomLayer: HTMLElement | null = null;
  let surface: HTMLElement | null = null;

  const viewBox = (): BoardBox => {
    const { x, y, zoom } = camera();

    return { height: size.height / zoom, width: size.width / zoom, x, y };
  };

  // The promoted layer translates in screen pixels, and a child of it scales
  // to the drawn zoom. WebKit redraws every mounted shape when the child's
  // scale changes, so a zoom scales the promoted layer by its change from the
  // drawn zoom while the view moves, and moves into the child once it stops.
  const paintCamera = () => {
    const { x, y, zoom } = camera();
    const pan = `translate(${-x * zoom}px, ${-y * zoom}px)`;

    if (layer) {
      layer.style.transform =
        zoom === drawnZoom ? pan : `${pan} scale(${zoom / drawnZoom})`;
    }
    if (zoomLayer) zoomLayer.style.transform = `scale(${drawnZoom})`;
  };

  const tick = () => {
    const moving = moved;

    moved = false;
    frame = moving ? requestAnimationFrame(tick) : 0;
    if (!moving) {
      identityAnimation?.cancel();
      identityAnimation = null;
      drawnZoom = camera().zoom;
      paintCamera();
    }
    onRefresh();
    if (frame === 0) onSettleCheck();
  };

  // Blink relayerizes every paint chunk on each change to a layer's transform
  // unless the layer runs a transform animation, about 6.5 ms a frame with
  // 4,000 shapes in view. An additive identity animation keeps the camera's
  // own transform and lets Blink update the compositor's copy directly.
  const setCamera = (next: BoardCamera) => {
    onCamera(next);
    paintCamera();
    moved = true;
    frame ||= requestAnimationFrame(tick);
    identityAnimation ??=
      layer?.animate(
        [
          { transform: 'translate(0px, 0px)' },
          { transform: 'translate(0px, 0px)' },
        ],
        {
          composite: 'add',
          duration: 1000,
          iterations: Number.POSITIVE_INFINITY,
        }
      ) ?? null;
    onAfterCamera();
  };

  const clearOfToolbar = (): BoardToolbarClearance => {
    const clear = { bottom: size.height, left: 0, right: size.width, top: 0 };
    const toolbar = surface?.querySelector(':scope > [data-board-toolbar]');

    if (!surface || !toolbar) return clear;

    const rect = surface.getBoundingClientRect();
    const edge = {
      x: rect.left + surface.clientLeft,
      y: rect.top + surface.clientTop,
    };

    for (const child of toolbar.children) {
      const dock = child.getAttribute('data-board-dock');
      const box = child.getBoundingClientRect();

      if (dock === 'left' || dock === 'right') {
        const from = box.left - edge.x;
        const to = box.right - edge.x;

        if (to <= 0 || from >= size.width) continue;
        if (dock === 'left') clear.left = Math.max(clear.left, to);
        else clear.right = Math.min(clear.right, from);
        continue;
      }

      const from = box.top - edge.y;
      const to = box.bottom - edge.y;

      if (to <= 0 || from >= size.height) continue;
      if (from + to > size.height) clear.bottom = Math.min(clear.bottom, from);
      else clear.top = Math.max(clear.top, to);
    }

    return clear;
  };

  const measure = () => {
    if (!surface) return;

    const rect = surface.getBoundingClientRect();

    corner = {
      x: rect.left + surface.clientLeft,
      y: rect.top + surface.clientTop,
    };
    if (rect.width === size.width && rect.height === size.height) return;
    const prev = size;
    const unmeasured = prev.width <= 0 || prev.height <= 0;

    size = { height: rect.height, width: rect.width };
    if (!unmeasured && size.width > 0 && size.height > 0) {
      const current = camera();

      setCamera({
        x: current.x - (size.width - prev.width) / (2 * current.zoom),
        y: current.y - (size.height - prev.height) / (2 * current.zoom),
        zoom: current.zoom,
      });
    }
    onRefresh(unmeasured && size.width > 0 && size.height > 0);
  };

  const boardPointAt = (client: BoardPlace): BoardPlace => {
    const current = camera();

    return {
      x: current.x + (client.x - corner.x) / current.zoom,
      y: current.y + (client.y - corner.y) / current.zoom,
    };
  };

  const viewCenter = (): BoardPlace => {
    const { height, width, x, y } = viewBox();

    return { x: x + width / 2, y: y + height / 2 };
  };

  const reveal = (
    path: readonly number[],
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => {
    const layout = index.layout(index.entries()[path[0] ?? -1]?.key ?? '');

    if (!layout) return false;
    measure();
    if (size.width <= 0 || size.height <= 0) return false;

    const { box } = layout;
    const { x, y, zoom } = camera();
    const clear =
      align === 'auto'
        ? clearOfToolbar()
        : { bottom: size.height, left: 0, right: size.width, top: 0 };

    if (
      align === 'auto' &&
      box.x >= x + clear.left / zoom &&
      box.y >= y + clear.top / zoom &&
      box.x + box.width <= x + clear.right / zoom &&
      box.y + box.height <= y + clear.bottom / zoom
    ) {
      return true;
    }

    setCamera({
      x: box.x + box.width / 2 - (clear.left + clear.right) / 2 / zoom,
      y: box.y + box.height / 2 - (clear.top + clear.bottom) / 2 / zoom,
      zoom,
    });
    onRefresh();

    return true;
  };

  const sayZoomFrom = (before: number) => {
    const current = camera().zoom;

    if (current !== before) onZoomChange(percentOf(current));
  };

  const zoomTo = (zoom: number) => {
    const before = camera().zoom;
    const center = viewCenter();

    setCamera({
      x: center.x - size.width / 2 / zoom,
      y: center.y - size.height / 2 / zoom,
      zoom,
    });
    sayZoomFrom(before);
  };

  const zoomStep = (direction: -1 | 1) => {
    const said = percentOf(camera().zoom);
    const next =
      direction > 0
        ? ZOOM_STEPS.find((step) => percentOf(step) > said)
        : ZOOM_STEPS.findLast((step) => percentOf(step) < said);

    if (next !== undefined) zoomTo(next);
  };

  const fit = () => {
    const boxes = [...index.layouts()].map(({ box }) => box);

    if (boxes.length === 0 || size.width === 0 || size.height === 0) return;

    const before = camera().zoom;
    const minX = Math.min(...boxes.map(({ x }) => x));
    const minY = Math.min(...boxes.map(({ y }) => y));
    const maxX = Math.max(...boxes.map(({ width, x }) => x + width));
    const maxY = Math.max(...boxes.map(({ height, y }) => y + height));
    const midX = minX / 2 + maxX / 2;
    const midY = minY / 2 + maxY / 2;
    const along = (from: number, to: number, whole: number, span: number) => {
      const [start, end] =
        (to - from) / (span + 2 * FIT_PADDING) >= MIN_ZOOM
          ? [from, to]
          : [0, whole];

      return {
        center: (start + end) / 2,
        zoom: (end - start) / (span + 2 * FIT_PADDING),
      };
    };
    const clear = clearOfToolbar();
    const horizontal = along(clear.left, clear.right, size.width, maxX - minX);
    const vertical = along(clear.top, clear.bottom, size.height, maxY - minY);
    const zoom = clampZoom(Math.min(1, horizontal.zoom, vertical.zoom));
    const x = midX - horizontal.center / zoom;
    const y = midY - vertical.center / zoom;

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom)) {
      return;
    }

    setCamera({ x, y, zoom });
    sayZoomFrom(before);
  };

  const pan = (viewFraction: BoardPlace) => {
    const current = camera();

    setCamera({
      ...current,
      x: current.x + (viewFraction.x * size.width) / current.zoom,
      y: current.y + (viewFraction.y * size.height) / current.zoom,
    });
  };

  const inView = ({ box }: BoardShapeLayout) => {
    const shown = viewBox();

    return (
      box.x >= shown.x &&
      box.y >= shown.y &&
      box.x + box.width <= shown.x + shown.width &&
      box.y + box.height <= shown.y + shown.height
    );
  };

  const onWheel = (event: WheelEvent) => {
    const host = surface;

    if (!host || event.defaultPrevented) return;

    const zooms = event.ctrlKey || event.metaKey;

    if (!zooms && toolbarScrollsWith(host, event)) return;
    // native-override: board camera owns wheel panning and Mod+wheel zoom outside scrollable toolbar controls
    event.preventDefault();
    measure();

    const current = camera();

    if (zooms) {
      const zoom = clampZoom(
        current.zoom * 2 ** (-event.deltaY / WHEEL_STEP_ZOOM)
      );
      const at = boardPointAt({ x: event.clientX, y: event.clientY });

      setCamera({
        x: at.x - (event.clientX - corner.x) / zoom,
        y: at.y - (event.clientY - corner.y) / zoom,
        zoom,
      });
    } else {
      setCamera({
        ...current,
        x: current.x + event.deltaX / current.zoom,
        y: current.y + event.deltaY / current.zoom,
      });
    }
  };

  const attach = (host: HTMLElement, nextLayer: HTMLElement) => {
    layer = nextLayer;
    const firstChild = nextLayer.firstElementChild;

    zoomLayer =
      isDOMElement(firstChild) && 'style' in firstChild
        ? (firstChild as HTMLElement)
        : null;
    surface = host;
    paintCamera();
    measure();
  };

  const detach = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    identityAnimation?.cancel();
    identityAnimation = null;
    layer = null;
    zoomLayer = null;
    surface = null;
  };

  return {
    attach,
    boardPointAt,
    clearOfToolbar,
    detach,
    fit,
    inView,
    isAnimating: () => frame !== 0,
    measure,
    onWheel,
    pan,
    reveal,
    setCamera,
    size: () => size,
    surface: () => surface,
    viewBox,
    viewCenter,
    zoomLayer: () => zoomLayer,
    zoomStep,
    zoomTo,
  };
};
