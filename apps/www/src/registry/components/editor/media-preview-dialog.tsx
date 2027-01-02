'use client';

import { cn } from 'cn';
import { ArrowLeft, ArrowRight, Download, Minus, Plus, X } from 'lucide-react';
import type { Editor, ElementNode, NodeKey } from 'platejs';
import {
  definePlugin,
  elementOf,
  getPluginViewStore,
  hasPlugin,
  isElementNode,
  pluginElementType,
  pluginStoreFacet,
  provide,
  select,
  span,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  isHotkey,
  resolveWindow,
} from 'platejs/dom';
import { ImagePlugin } from 'platejs/media';
import {
  slotView,
  type SlotProps,
  useEditor,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';

import {
  isInertRemoteMedia,
  isPendingRemoteMediaNode,
} from './inert-remote-media';

function useComposedRef<T>(
  refA?: React.Ref<T>,
  refB?: React.Ref<T>,
  refC?: React.Ref<T>
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      const cleanups: Array<() => void> = [];
      for (const ref of [refA, refB, refC]) {
        if (!ref) continue;
        if (typeof ref === 'function') {
          const cleanup = ref(node);
          if (typeof cleanup === 'function') cleanups.push(cleanup);
        } else {
          ref.current = node;
          cleanups.push(() => {
            ref.current = null;
          });
        }
      }
      if (cleanups.length > 0) {
        return () => {
          for (const cleanup of cleanups) cleanup();
        };
      }
      return undefined;
    },
    [refA, refB, refC]
  );
}

const SCROLL_SPEED = 4;
const DEFAULT_DOWNLOAD_FILENAME = 'image';
const MIN_SCALE = 0.5;
const MAX_SCALE = 2;
const PINCH_WHEEL_DELTA_LIMIT = 25;
const PINCH_WHEEL_SENSITIVITY = 100;
const ZOOM_LEVELS = [0.5, 1, 1.5, 2];

const clampScale = (scale: number) =>
  Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

type PreviewItem = {
  key: NodeKey;
  url: string;
};

type ImagePreviewState = {
  boundingClientRect: DOMRect | null;
  currentPreview: PreviewItem | null;
  /** The Editable that opened the preview; only its dialog mounts. */
  host: HTMLElement | null;
  isEditingScale: boolean;
  previewList: readonly PreviewItem[];
  scale: number;
  translate: { x: number; y: number };
};

const createInitialPreviewState = (): ImagePreviewState => ({
  boundingClientRect: null,
  currentPreview: null,
  host: null,
  isEditingScale: false,
  previewList: [],
  scale: 1,
  translate: { x: 0, y: 0 },
});

const findPreviewIndex = ({
  currentPreview,
  previewList,
}: {
  currentPreview: PreviewItem | null;
  previewList: readonly PreviewItem[];
}) =>
  currentPreview
    ? previewList.findIndex(
        (item) =>
          item.url === currentPreview.url && item.key === currentPreview.key
      )
    : -1;

const resetZoom = {
  boundingClientRect: null,
  isEditingScale: false,
  scale: 1,
  translate: { x: 0, y: 0 },
};

/** A full-screen preview of the images of one view, opened from an image. */
const BaseMediaPreviewPlugin = definePlugin({
  key: 'mediaPreview',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'mediaPreview',
        initialViewState: () => createInitialPreviewState(),
      }),
      slotView('afterEditable', MediaPreviewDialog),
    ];
  },
});

export const MediaPreviewPlugin =
  BaseMediaPreviewPlugin as typeof BaseMediaPreviewPlugin & {
    readonly __viewStore?: ImagePreviewState;
  };

export function closeMediaPreview(editor: Editor): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const currentPreview = viewStore.get('currentPreview');

  viewStore.set(createInitialPreviewState());

  if (currentPreview && !editor.readOnly) {
    const entry = elementOf(editor, currentPreview.key);

    if (entry) {
      editor.update((tx) => {
        select(tx, {
          kind: 'node',
          keys: [currentPreview.key],
          mode: 'object',
        });
      });
    }
  }

  const editable = getEditableElement(editor);

  editable?.ownerDocument.getSelection()?.removeAllRanges();
  if (editable?.isConnected) {
    editable.focus({ preventScroll: true });
  } else {
    focusEditor(editor);
  }
  editable?.ownerDocument.getSelection()?.removeAllRanges();
}

export function nextMediaPreview(editor: Editor): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const preview = viewStore.get();
  const index = findPreviewIndex(preview);

  if (index >= 0 && index < preview.previewList.length - 1) {
    viewStore.set({
      ...resetZoom,
      currentPreview: preview.previewList[index + 1],
    });
  }
}

// The dialog fetches every listed URL, so it skips remote images that
// are pending suggestions from someone else.
export function openMediaPreview(
  editor: Editor,
  currentKey: NodeKey,
  resolvedUrl: string
): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const imageType = pluginElementType(editor, ImagePlugin);
  const current = elementOf(editor, currentKey);
  const blocked = (url: unknown, node: ElementNode) =>
    isInertRemoteMedia(editor, url) ||
    isPendingRemoteMediaNode(editor, node, editor.userId);

  if (
    !current ||
    current.node.type !== imageType ||
    blocked(resolvedUrl, current.node)
  ) {
    return;
  }

  const previewList: PreviewItem[] = [];
  for (const [key, , node] of editor.doc.nodes(
    span(0, editor.doc.size(current.root), current.root)
  )) {
    if (!isElementNode(node) || node.type !== imageType) continue;
    const url = 'url' in node && typeof node.url === 'string' ? node.url : '';
    if (!url) continue;
    if (key !== currentKey && blocked(url, node)) continue;
    previewList.push({
      key,
      url: key === currentKey ? resolvedUrl : url,
    });
  }

  viewStore.set({
    ...createInitialPreviewState(),
    currentPreview: { key: currentKey, url: resolvedUrl },
    host: getEditableElement(editor),
    previewList,
  });
}

export function previousMediaPreview(editor: Editor): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const index = findPreviewIndex(viewStore.get());

  if (index > 0) {
    viewStore.set({
      ...resetZoom,
      currentPreview: viewStore.get('previewList')[index - 1],
    });
  }
}

export function setMediaPreviewBoundingClientRect(
  editor: Editor,
  boundingClientRect: DOMRect
): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  getPluginViewStore(editor, MediaPreviewPlugin).set({ boundingClientRect });
}

export function setMediaPreviewEditingScale(
  editor: Editor,
  isEditingScale: boolean
): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  getPluginViewStore(editor, MediaPreviewPlugin).set({ isEditingScale });
}

export function setMediaPreviewScale(
  editor: Editor,
  scaleOrUpdater: number | ((current: number) => number)
): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const next =
    typeof scaleOrUpdater === 'function'
      ? scaleOrUpdater(viewStore.get('scale'))
      : scaleOrUpdater;

  if (!Number.isFinite(next)) return;

  const scale = clampScale(next);

  viewStore.set(scale <= 1 ? { ...resetZoom, scale } : { scale });
}

export function setMediaPreviewTranslate(
  editor: Editor,
  translate: { x: number; y: number }
): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  getPluginViewStore(editor, MediaPreviewPlugin).set({ translate });
}

export function zoomInMediaPreview(editor: Editor): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const current = viewStore.get('scale');
  const scale = ZOOM_LEVELS.find((target) => current < target);

  if (scale !== undefined) viewStore.set({ scale });
}

export function zoomOutMediaPreview(editor: Editor): void {
  if (!hasPlugin(editor, MediaPreviewPlugin)) return;
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const current = viewStore.get('scale');
  const scale = [...ZOOM_LEVELS].reverse().find((target) => current > target);

  if (scale !== undefined) {
    viewStore.set(scale <= 1 ? { ...resetZoom, scale } : { scale });
  }
}

export function MediaPreviewDialog({ mounted }: SlotProps) {
  const editor = useEditor();
  const host = mounted?.host ?? null;
  // Each Editable of the view mounts this slot; only the one that opened the
  // preview shows it.
  const isOpen = useViewStore(
    MediaPreviewPlugin,
    (state) =>
      state.currentPreview !== null &&
      state.host !== null &&
      host === state.host
  );

  React.useEffect(
    () => () => {
      if (
        host !== null &&
        hasPlugin(editor, MediaPreviewPlugin) &&
        getPluginViewStore(editor, MediaPreviewPlugin).get('host') === host
      ) {
        getPluginViewStore(editor, MediaPreviewPlugin).set(
          createInitialPreviewState()
        );
      }
    },
    [editor, host]
  );

  if (!isOpen) return null;

  return <MediaPreviewDialogContent />;
}

function MediaPreviewDialogContent() {
  const editor = useEditor();
  const viewStore = getPluginViewStore(editor, MediaPreviewPlugin);
  const currentPreview = useViewStore(
    MediaPreviewPlugin,
    (state) => state.currentPreview
  );
  const isEditingScale = useViewStore(
    MediaPreviewPlugin,
    (state) => state.isEditingScale
  );
  const scale = useViewStore(MediaPreviewPlugin, (state) => state.scale);
  const navState = useViewStore(
    MediaPreviewPlugin,
    (state) => {
      const index = state.currentPreview ? findPreviewIndex(state) : null;
      const total = state.previewList.length;

      return {
        index,
        nextDisabled: index === null || index < 0 || index >= total - 1,
        prevDisabled: index === null || index <= 0,
        total,
      };
    },
    (a, b) =>
      a.index === b.index &&
      a.total === b.total &&
      a.prevDisabled === b.prevDisabled &&
      a.nextDisabled === b.nextDisabled
  );
  const {
    index: currentPreviewIndex,
    nextDisabled,
    prevDisabled,
    total,
  } = navState;
  const zoomOutDisabled = scale <= MIN_SCALE;
  const zoomInDisabled = scale >= MAX_SCALE;
  const downloadDisabled = !currentPreview?.url;

  React.useEffect(() => {
    const win = resolveWindow(editor);

    if (!win) return undefined;

    let gestureScale = 1;

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) {
        event.preventDefault();

        if (!Number.isFinite(event.deltaY)) return;

        const clampedDeltaY = Math.max(
          -PINCH_WHEEL_DELTA_LIMIT,
          Math.min(PINCH_WHEEL_DELTA_LIMIT, event.deltaY)
        );
        const factor = Math.exp(-clampedDeltaY / PINCH_WHEEL_SENSITIVITY);

        setMediaPreviewScale(editor, (current) => current * factor);

        return;
      }

      const currentScale = viewStore.get('scale');
      const boundingClientRect = viewStore.get('boundingClientRect');

      if (currentScale <= 1 || !boundingClientRect) return;

      event.preventDefault();

      const { deltaX, deltaY } = event;
      const { x, y } = viewStore.get('translate');
      const { bottom, left, right, top } = boundingClientRect;
      let nextX = x - deltaX / SCROLL_SPEED;
      let nextY = y - deltaY / SCROLL_SPEED;

      if (left - deltaX / SCROLL_SPEED > win.innerWidth / 2 && deltaX < 0) {
        nextX = x;
      }
      if (right - deltaX / SCROLL_SPEED < win.innerWidth / 2 && deltaX > 0) {
        nextX = x;
      }
      if (top - deltaY / SCROLL_SPEED > win.innerHeight / 2 && deltaY < 0) {
        nextY = y;
      }
      if (bottom - deltaY / SCROLL_SPEED < win.innerHeight / 2 && deltaY > 0) {
        nextY = y;
      }

      setMediaPreviewTranslate(editor, { x: nextX, y: nextY });
    };

    const onGesture = (event: Event) => {
      event.preventDefault();

      if (event.type === 'gestureend') {
        gestureScale = 1;

        return;
      }

      const nextScale = (event as Event & { scale?: number }).scale;

      if (
        typeof nextScale !== 'number' ||
        !Number.isFinite(nextScale) ||
        nextScale <= 0
      ) {
        return;
      }

      if (event.type === 'gesturechange') {
        const ratio = nextScale / gestureScale;

        setMediaPreviewScale(editor, (current) => current * ratio);
      }

      gestureScale = nextScale;
    };

    // React wheel listeners are passive and React has no Safari gesture events,
    // so native { passive: false } listeners prevent viewport pinch-zoom.
    win.document.addEventListener('wheel', onWheel, { passive: false });
    win.document.addEventListener('gesturestart', onGesture, {
      passive: false,
    });
    win.document.addEventListener('gesturechange', onGesture, {
      passive: false,
    });
    win.document.addEventListener('gestureend', onGesture, {
      passive: false,
    });

    return () => {
      win.document.removeEventListener('wheel', onWheel);
      win.document.removeEventListener('gesturestart', onGesture);
      win.document.removeEventListener('gesturechange', onGesture);
      win.document.removeEventListener('gestureend', onGesture);
    };
  }, [editor, viewStore]);

  React.useEffect(() => {
    const win = resolveWindow(editor);

    if (!win) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (isHotkey('escape', event)) {
        event.preventDefault();
        event.stopPropagation();

        if (isEditingScale) {
          setMediaPreviewEditingScale(editor, false);
        } else {
          closeMediaPreview(editor);
        }

        return;
      }

      if (isEditingScale) return;

      if (isHotkey('left', event)) {
        event.preventDefault();
        event.stopPropagation();
        previousMediaPreview(editor);
      } else if (isHotkey('right', event)) {
        event.preventDefault();
        event.stopPropagation();
        nextMediaPreview(editor);
      }
    };

    // Capture so an editor or popover handler cannot swallow Escape first.
    win.document.addEventListener('keydown', onKeyDown, true);

    return () => {
      win.document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [editor, isEditingScale]);

  const handleDownload = () => {
    const win = resolveWindow(editor);

    if (!currentPreview?.url || !win) return;

    const link = win.document.createElement('a');
    link.download = getImageDownloadFilename(
      currentPreview.url,
      win.location.href
    );
    link.href = currentPreview.url;
    link.rel = 'noopener noreferrer';
    win.document.body.append(link);
    link.click();
    link.remove();
  };

  const win = resolveWindow(editor);

  if (!win) return null;

  // Portal to the body so no ancestor stacking context or overlay covers it.
  return createPortal(
    <div
      className="fixed start-0 top-0 z-50 h-dvh w-screen select-none print:hidden"
      onContextMenu={(e) => {
        e.stopPropagation();
      }}
    >
      <button
        aria-label="Close preview"
        className="absolute inset-0 size-full border-0 bg-black/85 p-0 backdrop-blur-sm"
        onClick={() => closeMediaPreview(editor)}
        type="button"
      />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="relative flex max-h-dvh w-full items-center justify-center">
          <PreviewImage
            className={cn(
              'mx-auto block max-h-[calc(100dvh-10rem)] w-auto max-w-[calc(100vw-2rem)] object-contain transition-transform'
            )}
          />
          <div className="pointer-events-auto fixed inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit items-center gap-1 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
            {total > 1 ? (
              <>
                <Button
                  aria-label="Previous image"
                  disabled={prevDisabled}
                  onClick={() => previousMediaPreview(editor)}
                  size="icon-sm"
                  variant="ghost"
                >
                  <ArrowLeft className="[&:dir(rtl)]:rotate-180" />
                </Button>
                <span className="min-w-10 text-center text-sm text-muted-foreground tabular-nums">
                  {(currentPreviewIndex ?? 0) + 1} / {total}
                </span>
                <Button
                  aria-label="Next image"
                  disabled={nextDisabled}
                  onClick={() => nextMediaPreview(editor)}
                  size="icon-sm"
                  variant="ghost"
                >
                  <ArrowRight className="[&:dir(rtl)]:rotate-180" />
                </Button>
                <Separator
                  className="mx-1 data-[orientation=vertical]:h-5"
                  orientation="vertical"
                />
              </>
            ) : null}
            <Button
              aria-label="Zoom out"
              disabled={zoomOutDisabled}
              onClick={() => zoomOutMediaPreview(editor)}
              size="icon-sm"
              variant="ghost"
            >
              <Minus />
            </Button>
            {isEditingScale ? (
              <div className="flex items-center gap-1 px-1 text-sm">
                <ScaleInput
                  key={scale}
                  className="h-7 w-12 rounded-md border bg-transparent px-1.5 text-center text-base tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
                  scale={scale}
                  onBlur={() => {
                    setMediaPreviewEditingScale(editor, false);
                  }}
                  onCommit={(nextScale) => {
                    setMediaPreviewScale(editor, nextScale);
                    setMediaPreviewEditingScale(editor, false);
                  }}
                />
                %
              </div>
            ) : (
              <Button
                aria-label="Set zoom level"
                className="min-w-14 tabular-nums"
                onClick={() => {
                  setMediaPreviewEditingScale(editor, true);
                }}
                size="sm"
                variant="ghost"
              >
                {`${Math.round(scale * 100)}%`}
              </Button>
            )}
            <Button
              aria-label="Zoom in"
              disabled={zoomInDisabled}
              onClick={() => zoomInMediaPreview(editor)}
              size="icon-sm"
              variant="ghost"
            >
              <Plus />
            </Button>
            <Separator
              className="mx-1 data-[orientation=vertical]:h-5"
              orientation="vertical"
            />
            <Button
              aria-label="Download image"
              disabled={downloadDisabled}
              onClick={handleDownload}
              size="icon-sm"
              variant="ghost"
            >
              <Download />
            </Button>
            <Button
              aria-label="Close preview"
              onClick={() => closeMediaPreview(editor)}
              size="icon-sm"
              variant="ghost"
            >
              <X />
            </Button>
          </div>
        </div>
      </div>
    </div>,
    win.document.body
  );
}

// Removing an <img> leaves its network download running; React can reattach the
// ref within the same commit, so defer cancellation to a microtask.
function cancelDetachedImage(image: HTMLImageElement | null) {
  if (!image) return undefined;

  return () => {
    if (image.complete) return;

    queueMicrotask(() => {
      if (!image.isConnected && !image.complete) {
        image.removeAttribute('src');
      }
    });
  };
}

function PreviewImage({
  alt = '',
  ref,
  ...props
}: React.ComponentPropsWithRef<'img'>) {
  const editor = useEditor();
  const preview = useViewStore(MediaPreviewPlugin, (state) => state);
  const imageRef = React.useRef<HTMLImageElement>(null);
  const isZoomIn = preview.scale <= 1;

  React.useEffect(() => {
    if (preview.scale <= 1) return;

    const boundingClientRect = imageRef.current?.getBoundingClientRect();

    if (!boundingClientRect) return;

    setMediaPreviewBoundingClientRect(editor, boundingClientRect);
  }, [editor, preview.scale, preview.translate.x, preview.translate.y]);

  return (
    <button
      aria-label={isZoomIn ? 'Zoom in preview image' : 'Zoom out preview image'}
      className="pointer-events-auto block border-0 bg-transparent p-0"
      onClick={(event) => {
        event.stopPropagation();
        if (isZoomIn) zoomInMediaPreview(editor);
        else zoomOutMediaPreview(editor);
      }}
      type="button"
    >
      {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] The preview owns a runtime URL, imperative ref, and live CSS transform that Next Image cannot preserve. */}
      <img
        alt={alt}
        ref={useComposedRef(imageRef, ref, cancelDetachedImage)}
        draggable={false}
        src={preview.currentPreview?.url}
        style={{
          cursor: isZoomIn ? 'zoom-in' : 'zoom-out',
          transform: `translate(${preview.translate.x}px, ${preview.translate.y}px) scale(${preview.scale})`,
        }}
        {...props}
      />
    </button>
  );
}

function ScaleInput({
  onCommit,
  scale,
  ...props
}: React.ComponentProps<'input'> & {
  scale: number;
  onCommit: (scale: number) => void;
}) {
  const [value, setValue] = React.useState(`${Math.round(scale * 100)}`);

  return (
    <input
      autoFocus
      value={value}
      onChange={(event) => {
        setValue(event.target.value);
      }}
      onFocus={(event) => {
        event.currentTarget.select();
      }}
      onKeyDown={(event) => {
        if (!isHotkey('enter', event)) return;

        event.preventDefault();

        const percentage = Number(value);

        if (!Number.isFinite(percentage)) return;

        const nextScale = clampScale(percentage / 100);

        onCommit(Number(nextScale.toFixed(2)));
      }}
      {...props}
    />
  );
}

function getImageDownloadFilename(url: string, baseHref: string) {
  try {
    const { pathname } = new URL(url, baseHref);
    const filename = pathname.split('/').reverse().find(Boolean);

    return filename || DEFAULT_DOWNLOAD_FILENAME;
  } catch {
    return DEFAULT_DOWNLOAD_FILENAME;
  }
}
