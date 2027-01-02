export type ChatScrollMetrics = Readonly<{
  clientHeight: number;
  reversed?: boolean;
  scrollHeight: number;
  scrollTop: number;
}>;

export const DEFAULT_CHAT_SCROLL_END_THRESHOLD = 24;

/** Returns whether a chat scroll container is currently pinned to its latest end. */
export function isChatScrollAtEnd({
  clientHeight,
  reversed = false,
  scrollHeight,
  scrollTop,
  threshold = DEFAULT_CHAT_SCROLL_END_THRESHOLD,
}: ChatScrollMetrics & Readonly<{ threshold?: number }>): boolean {
  if (scrollHeight <= clientHeight) return true;
  if (reversed) return Math.abs(scrollTop) <= threshold;

  return scrollHeight - clientHeight - scrollTop <= threshold;
}

/** Returns the `scrollTop` offset that lands at the latest end of a chat list. */
export function getChatScrollEndTop({
  clientHeight,
  reversed = false,
  scrollHeight,
}: Omit<ChatScrollMetrics, 'scrollTop'>): number {
  return reversed ? 0 : Math.max(0, scrollHeight - clientHeight);
}

export type ChatResizeScrollPinController = Readonly<{
  dispose: () => void;
  isFollowingEnd: () => boolean;
  onContentResize: (width: number, height: number) => void;
  onInsetChange: (inset: number, contentVersion: number) => void;
  onScroll: () => void;
  onViewportResize: (width: number, height: number) => void;
  setActive: (active: boolean) => void;
}>;

/**
 * Tracks live-follow state across viewport/panel resizes and bottom-inset
 * shrinks, coalescing instant end-pins in a microtask so narrowing a chat
 * column or collapsing a drawer never jumps a followed turn to earlier history.
 */
export function createChatResizeScrollPinController({
  active = false,
  cancelFrame = (id) => {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
  },
  getMetrics,
  onPinEnd,
  reversed = false,
  scheduleFrame = (callback) =>
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(callback)
      : 0,
  scheduleMicrotask = (callback) => queueMicrotask(callback),
  threshold = DEFAULT_CHAT_SCROLL_END_THRESHOLD,
}: Readonly<{
  active?: boolean;
  cancelFrame?: (id: number) => void;
  getMetrics: () => ChatScrollMetrics | null;
  onPinEnd: () => void;
  reversed?: boolean;
  scheduleFrame?: (callback: () => void) => number;
  scheduleMicrotask?: (callback: () => void) => void;
  threshold?: number;
}>): ChatResizeScrollPinController {
  let isActive = active;
  let followingEnd = true;
  let disposed = false;
  let viewportSize: Readonly<{ height: number; width: number }> | null = null;
  let laneWidth: number | null = null;
  let layoutResized = false;
  let layoutResizeFrame: number | null = null;
  let pendingResizePin = false;
  let lastInset: number | null = null;
  let insetShrinkVersion: number | null = null;
  let currentContentVersion = 0;

  const markLayoutResized = () => {
    layoutResized = true;
    if (layoutResizeFrame !== null) {
      cancelFrame(layoutResizeFrame);
    }
    layoutResizeFrame = scheduleFrame(() => {
      layoutResizeFrame = null;
      layoutResized = false;
    });
  };

  const canPinForResize = (previousHeight?: number): boolean => {
    const metrics = getMetrics();
    if (!metrics) return false;
    if (followingEnd) return true;
    if (
      previousHeight !== undefined &&
      isChatScrollAtEnd({
        ...metrics,
        clientHeight: previousHeight,
        reversed,
        threshold,
      })
    ) {
      return true;
    }

    return isChatScrollAtEnd({ ...metrics, reversed, threshold });
  };

  const schedulePin = (previousHeight?: number) => {
    if (disposed || pendingResizePin) return;
    if (!canPinForResize(previousHeight)) return;
    pendingResizePin = true;
    scheduleMicrotask(() => {
      pendingResizePin = false;
      if (disposed) return;
      onPinEnd();
      followingEnd = true;
    });
  };

  return {
    dispose: () => {
      disposed = true;
      if (layoutResizeFrame !== null) {
        cancelFrame(layoutResizeFrame);
        layoutResizeFrame = null;
      }
      viewportSize = null;
      laneWidth = null;
      layoutResized = false;
    },
    isFollowingEnd: () => followingEnd,
    onContentResize: (width) => {
      if (disposed) return;
      let widthChanged = false;
      if (width > 0) {
        if (laneWidth !== null && laneWidth !== width) {
          widthChanged = true;
          markLayoutResized();
        }
        laneWidth = width;
      }
      const insetSettling =
        insetShrinkVersion !== null &&
        insetShrinkVersion === currentContentVersion;
      if (layoutResized || widthChanged || insetSettling || isActive) {
        schedulePin();
      }
    },
    onInsetChange: (inset, contentVersion) => {
      currentContentVersion = contentVersion;
      if (lastInset !== null && inset < lastInset) {
        insetShrinkVersion = contentVersion;
        markLayoutResized();
        schedulePin();
      } else if (
        insetShrinkVersion !== null &&
        insetShrinkVersion !== contentVersion
      ) {
        insetShrinkVersion = null;
      }
      lastInset = inset;
    },
    onScroll: () => {
      if (disposed || pendingResizePin) return;
      const metrics = getMetrics();
      if (!metrics) return;
      followingEnd = isChatScrollAtEnd({ ...metrics, reversed, threshold });
    },
    onViewportResize: (width, height) => {
      if (disposed) return;
      const previous = viewportSize;
      viewportSize = { height, width };
      if (
        previous === null ||
        (previous.width === width && previous.height === height)
      ) {
        return;
      }
      markLayoutResized();
      schedulePin(previous.height);
    },
    setActive: (nextActive) => {
      isActive = nextActive;
    },
  };
}
