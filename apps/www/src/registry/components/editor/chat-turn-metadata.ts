import { stripPromptTokens } from 'platejs/ai/prompt';

/** Attachment summary parsed from a serialized user turn envelope. */
export type PromptMessageAttachment = Readonly<{
  body?: string;
  mimeType?: string;
  name: string;
  sizeLabel?: string;
  truncated?: boolean;
}>;

/** Leading composer tags and trailing attachment blocks extracted from a user turn. */
export type ParsedPromptTurnMetadata = Readonly<{
  attachments: readonly PromptMessageAttachment[];
  body: string;
  reviewComment: boolean;
  skills: readonly string[];
  webSearch: boolean;
}>;

const LEADING_TURN_TAG_RE =
  /^\s*\[(web-search|review-comment|skills:[^\r\n\]]+)\](?:[ \t]+|\r?\n|$)/i;

const ATTACHMENT_HEADER_RE = /(?:^|\r?\n\r?\n)\[attachment:\s*([^\r\n\]]+)\]/g;

const ATTACHMENT_SIZE_RE = /^\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)$/i;

/**
 * Extracts leading composer mode tags (`[web-search]`, `[skills:...]`,
 * `[review-comment]`) and trailing `[attachment: name · mime · size]` blocks
 * from a serialized user turn so chat UIs can render compact tool/file chips.
 */
export function parsePromptTurnMetadata(
  message: string
): ParsedPromptTurnMetadata {
  let rest = message;
  let webSearch = false;
  let reviewComment = false;
  const skillSet = new Set<string>();

  for (;;) {
    const match = LEADING_TURN_TAG_RE.exec(rest);
    if (!match) break;

    const tag = match[1] ?? '';
    const lower = tag.toLowerCase();

    if (lower === 'web-search') {
      webSearch = true;
    } else if (lower === 'review-comment') {
      reviewComment = true;
    } else if (lower.startsWith('skills:')) {
      for (const item of tag.slice('skills:'.length).split(',')) {
        const name = item.trim();
        if (name) skillSet.add(name);
      }
    }

    rest = rest.slice(match[0].length);
  }

  const headers: Array<{ end: number; header: string; index: number }> = [];

  for (const match of rest.matchAll(ATTACHMENT_HEADER_RE)) {
    const header = match[1]?.trim();
    if (!header) continue;

    headers.push({
      end: match.index + match[0].length,
      header,
      index: match.index,
    });
  }

  if (headers.length === 0) {
    return {
      attachments: [],
      body: rest.trim(),
      reviewComment,
      skills: [...skillSet],
      webSearch,
    };
  }

  const body = rest.slice(0, headers[0].index).trim();
  const attachments: PromptMessageAttachment[] = headers.map((entry, idx) => {
    const nextStart = headers[idx + 1]?.index ?? rest.length;
    const rawParts = entry.header
      .split(/\s*·\s*/u)
      .map((part) => part.trim())
      .filter(Boolean);
    const name = rawParts[0] || 'Attachment';
    let mimeType: string | undefined;
    let sizeLabel: string | undefined;

    if (rawParts.length >= 3) {
      mimeType = rawParts[1];
      sizeLabel = rawParts[2];
    } else if (rawParts.length === 2) {
      if (ATTACHMENT_SIZE_RE.test(rawParts[1])) {
        sizeLabel = rawParts[1];
      } else {
        mimeType = rawParts[1];
      }
    }

    let rawBody = rest.slice(entry.end, nextStart);
    if (rawBody.startsWith('\r\n')) {
      rawBody = rawBody.slice(2);
    } else if (rawBody.startsWith('\n')) {
      rawBody = rawBody.slice(1);
    }

    let truncated = false;
    const trimmedBody = rawBody.trimEnd();
    let finalBody = trimmedBody;

    if (finalBody.endsWith('\n…(truncated)')) {
      truncated = true;
      finalBody = finalBody.slice(0, -'\n…(truncated)'.length).trimEnd();
    } else if (finalBody.endsWith('…(truncated)')) {
      truncated = true;
      finalBody = finalBody.slice(0, -'…(truncated)'.length).trimEnd();
    }

    return {
      ...(finalBody ? { body: finalBody } : {}),
      ...(mimeType ? { mimeType } : {}),
      name,
      ...(sizeLabel ? { sizeLabel } : {}),
      ...(truncated ? { truncated: true } : {}),
    };
  });

  return {
    attachments,
    body,
    reviewComment,
    skills: [...skillSet],
    webSearch,
  };
}

/**
 * Formats a prompt into a readable plain-text thread title, stripping mention
 * and cite markup (preserving `@`/`#`/`$` sigils), HTML space entities,
 * blockquote prefixes, and inline Markdown emphasis markers.
 */
export function formatPromptTitle(message: string): string {
  const meta = parsePromptTurnMetadata(message);
  const source = meta.body || meta.attachments[0]?.name || '';

  return stripPromptTokens(source)
    .replaceAll('&#x20;', ' ')
    .replace(/^\s*(?:>\s*)+/gm, '')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(
      /(^|[^\w\\])([*_`])([^\s*_`][\s\S]*?[^\s*_`]|[^\s*_`])\2(?=$|[^\w])/g,
      '$1$3'
    )
    .replace(/\s+/g, ' ')
    .trim();
}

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
