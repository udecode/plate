'use client';

import { cn } from 'cn';
import { rangeIsBackward, rangeIsExpanded, selectionRoot } from 'platejs';
import type { EditableSiblingProps } from 'platejs/react';
import {
  SyncReactPlugin,
  useSyncRemoteCursor,
  useSyncRemoteCursorGeometry,
  useSyncRemoteCursorIds,
} from 'platejs/sync/react';
import React from 'react';
import { createPortal } from 'react-dom';

import { Avatar, AvatarImage } from '@/components/ui/avatar';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useUser } from '@/registry/components/editor/user-directory';
import { observeResize } from '@/registry/lib/resize-observer';

type CursorEditor = Parameters<typeof useSyncRemoteCursor>[1];

const AI_STATE_LABELS: Readonly<Record<string, string>> = {
  idle: 'Online',
  reading: 'Reading',
  thinking: 'Thinking',
  writing: 'Writing',
};

const AI_TOOL_LABELS: Readonly<Record<string, string>> = {
  read_ink: 'Reviewing ink',
};

const resolveAIStatus = (
  meta: Readonly<Record<string, unknown>> | undefined
): Readonly<{ isAI: boolean; state?: string; statusLabel?: string }> => {
  if (!meta || meta.ai !== true) return { isAI: false };

  const rawState = typeof meta.state === 'string' ? meta.state : undefined;
  const rawTool = typeof meta.tool === 'string' ? meta.tool : undefined;
  const customLabel =
    typeof meta.label === 'string' && meta.label.trim().length > 0
      ? meta.label.trim()
      : undefined;
  const statusLabel =
    customLabel ??
    (rawTool ? AI_TOOL_LABELS[rawTool] : undefined) ??
    (rawState ? AI_STATE_LABELS[rawState] : undefined);

  return {
    isAI: true,
    ...(rawState ? { state: rawState } : {}),
    ...(statusLabel ? { statusLabel } : {}),
  };
};

const AI_CURSOR_COLOR = '#7C3AED';

const CURSOR_PALETTE = [
  '#2563EB',
  '#0E7490',
  '#DB2777',
  '#4F46E5',
  '#047857',
  '#B45309',
] as const;

const COMPACT_LABEL_MAX_WIDTH = 440;
const COMPACT_REVEAL_MS = 2200;

const LABEL_LUMINANCE_THRESHOLD = Math.sqrt(1.05 * 0.05) - 0.05;

const hashActorColor = (actor: string): string => {
  let hash = 0x81_1c_9d_c5;

  for (let i = 0; i < actor.length; i += 1) {
    hash = Math.imul(hash ^ actor.charCodeAt(i), 0x01_00_01_93);
  }

  return CURSOR_PALETTE[(hash >>> 0) % CURSOR_PALETTE.length];
};

const srgbToLinear = (channel: number) => {
  const value = channel / 255;

  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

export const resolveRemoteCursorStyle = (
  actor: string,
  options?: Readonly<{ isAI?: boolean }>
) => {
  const color = options?.isAI ? AI_CURSOR_COLOR : hashActorColor(actor);
  const r = Number.parseInt(color.slice(1, 3), 16);
  const g = Number.parseInt(color.slice(3, 5), 16);
  const b = Number.parseInt(color.slice(5, 7), 16);
  const luminance =
    0.2126 * srgbToLinear(r) +
    0.7152 * srgbToLinear(g) +
    0.0722 * srgbToLinear(b);

  return {
    color,
    labelColor: luminance > LABEL_LUMINANCE_THRESHOLD ? '#000000' : '#FFFFFF',
    selectionBackground: `rgba(${r}, ${g}, ${b}, ${options?.isAI ? 0.16 : 0.2})`,
  };
};

/** Creates native sync collaboration with copied selection, caret, and label UI. */
export const CollaborationPlugin = SyncReactPlugin.map(
  ({
    api,
    editor,
  }: {
    readonly api: {
      readonly remoteCursor: (peer: string) =>
        | {
            readonly actor?: string;
            readonly meta?: Readonly<Record<string, unknown>>;
          }
        | null
        | undefined;
    };
    readonly editor: CursorEditor;
  }) => ({
    decorate: {
      attributes: ({
        decoration,
      }: {
        readonly decoration: {
          readonly attributes?: Readonly<Record<string, unknown>>;
          readonly key: string;
        };
      }) => {
        const peerAttr = decoration.attributes?.['data-remote-peer'];
        const peer = typeof peerAttr === 'string' ? peerAttr : decoration.key;
        const cursor = api.remoteCursor(peer);

        return {
          style: {
            backgroundColor: resolveRemoteCursorStyle(cursor?.actor ?? peer, {
              isAI: resolveAIStatus(cursor?.meta).isAI,
            }).selectionBackground,
          },
        };
      },
    },
    slots: {
      afterEditable: ({ editableRef }: EditableSiblingProps) => (
        <RemoteCursorOverlay
          editableRef={editableRef}
          editor={editor ?? undefined}
        />
      ),
    },
  })
);

const LABEL_INSET = 4;

const CURSOR_KEYFRAMES =
  '@keyframes remote-caret-blink{0%,55%{opacity:1}62%,93%{opacity:0.2}100%{opacity:1}}';

const CURSOR_GLIDE =
  'motion-safe:group-data-motion/cursor:transition-[transform,height] motion-safe:group-data-motion/cursor:duration-[90ms] motion-safe:group-data-motion/cursor:ease-[cubic-bezier(0.22,1,0.36,1)]';

const CURSOR_PULSE = 'motion-safe:animate-pulse';

const getSelectionKey = (
  selection: NonNullable<ReturnType<typeof useSyncRemoteCursor>>['selection']
): string | null => {
  if (!selection) return null;

  return `${selectionRoot(selection) ?? ''}:${selection.anchor.path.join(',')}:${selection.anchor.offset}-${selection.focus.path.join(',')}:${selection.focus.offset}`;
};

function RemoteCursor({
  editableRef,
  editor,
  peer,
}: EditableSiblingProps & {
  readonly editor: CursorEditor;
  readonly peer: string;
}) {
  const cursor = useSyncRemoteCursor(peer, editor);
  const geometry = useSyncRemoteCursorGeometry(peer, {
    editableRef,
    editor,
  });
  const user = useUser(cursor?.actor);
  const clipRef = React.useRef<HTMLDivElement>(null);
  const lastMotionRef = React.useRef<{
    pendingGlide: boolean;
    posKey: string | null;
    selectionKey: string | null;
  }>({
    pendingGlide: false,
    posKey: null,
    selectionKey: null,
  });
  const [compactExpanded, setCompactExpanded] = React.useState(false);
  const [prevIsCompact, setPrevIsCompact] = React.useState(false);
  const revealTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const prevSelectionKeyRef = React.useRef<string | null>(null);
  const name = user?.name?.trim() || cursor?.actor || peer;
  const { isAI, state: aiState, statusLabel } = resolveAIStatus(cursor?.meta);
  const isStreaming = isAI && aiState === 'writing';
  const isWorking = isAI && (aiState === 'thinking' || aiState === 'reading');
  const focusRect = geometry?.focusRect ?? null;
  const clipRect =
    cursor?.selection && geometry?.visible?.focusRect
      ? geometry.clipRect
      : null;
  const isCompact = Boolean(
    clipRect && clipRect.width < COMPACT_LABEL_MAX_WIDTH && !isAI
  );

  if (prevIsCompact !== isCompact) {
    setPrevIsCompact(isCompact);
    if (!isCompact && compactExpanded) {
      setCompactExpanded(false);
    }
  }

  const showLabel = !isCompact || compactExpanded;
  const selectionKey =
    clipRect && focusRect ? getSelectionKey(cursor?.selection ?? null) : null;
  const caretPosKey =
    clipRect && focusRect
      ? `${focusRect.left - clipRect.left}:${focusRect.top - clipRect.top}:${focusRect.height}`
      : null;

  const scheduleCompactCollapse = React.useCallback(() => {
    if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
    setCompactExpanded(true);
    revealTimerRef.current = setTimeout(() => {
      revealTimerRef.current = null;
      setCompactExpanded(false);
    }, COMPACT_REVEAL_MS);
  }, []);

  React.useEffect(() => {
    if (!isCompact && revealTimerRef.current) {
      clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  }, [isCompact]);

  React.useEffect(() => {
    const prev = prevSelectionKeyRef.current;
    prevSelectionKeyRef.current = selectionKey;

    if (!isCompact || !selectionKey || prev === null || prev === selectionKey) {
      return undefined;
    }

    scheduleCompactCollapse();
    return undefined;
  }, [isCompact, scheduleCompactCollapse, selectionKey]);

  React.useEffect(
    () => () => {
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
    },
    []
  );

  // Glide only on remote selection changes; initial paint and local scroll/resize snap in place.
  React.useLayoutEffect(() => {
    const clip = clipRef.current;
    const prev = lastMotionRef.current;

    if (!clip || !selectionKey || !caretPosKey) {
      lastMotionRef.current = {
        pendingGlide: false,
        posKey: null,
        selectionKey: null,
      };
      return undefined;
    }

    let shouldGlide = false;
    let nextPending = false;

    if (prev.selectionKey === null) {
      shouldGlide = false;
    } else if (prev.selectionKey !== selectionKey) {
      shouldGlide = true;
      nextPending = prev.posKey === caretPosKey;
    } else if (prev.posKey !== caretPosKey) {
      shouldGlide = prev.pendingGlide;
    } else {
      shouldGlide = 'motion' in clip.dataset;
    }

    if (shouldGlide) {
      clip.dataset.motion = '';
    } else {
      delete clip.dataset.motion;
    }

    lastMotionRef.current = {
      pendingGlide: nextPending,
      posKey: caretPosKey,
      selectionKey,
    };

    if (!nextPending) return undefined;

    const frame = requestAnimationFrame(() => {
      lastMotionRef.current.pendingGlide = false;
    });

    return () => cancelAnimationFrame(frame);
  }, [caretPosKey, selectionKey]);

  if (!cursor || !clipRect || !focusRect) return null;

  const { color, labelColor } = resolveRemoteCursorStyle(cursor.actor, {
    isAI,
  });
  const caretTop = focusRect.top - clipRect.top;
  const caretLeft = focusRect.left - clipRect.left;
  const caretHeight = Math.max(focusRect.height, 16);
  const isForwardSelection =
    cursor.selection !== null &&
    rangeIsExpanded(cursor.selection) &&
    !rangeIsBackward(cursor.selection);
  const capSize = 6;
  const capLeft = Math.min(
    Math.max(caretLeft - (capSize - 2) / 2, 1),
    Math.max(1, clipRect.width - capSize - 1)
  );
  const capTop = Math.max(0, caretTop - capSize + 2);

  return (
    <div
      ref={clipRef}
      className="group/cursor pointer-events-none fixed overflow-hidden"
      data-remote-cursor-clip=""
      style={{
        height: clipRect.height,
        left: clipRect.left,
        top: clipRect.top,
        width: clipRect.width,
      }}
    >
      <span
        className={cn(
          'absolute top-0 left-0 rounded-full',
          CURSOR_GLIDE,
          isStreaming
            ? 'w-[2.5px]'
            : 'w-0.5 motion-safe:animate-[remote-caret-blink_1.05s_linear_infinite]'
        )}
        data-ai-cursor={isAI ? '' : undefined}
        data-ai-state={aiState}
        data-remote-actor={cursor.actor}
        data-remote-caret=""
        data-remote-peer={peer}
        data-streaming={isStreaming ? '' : undefined}
        style={{
          backgroundColor: color,
          boxShadow: isStreaming ? `0 0 8px 1px ${color}88` : undefined,
          height: caretHeight,
          transform: `translate3d(${caretLeft}px, ${caretTop}px, 0)`,
        }}
      />
      {showLabel ? (
        <RemoteCursorLabel
          actor={cursor.actor}
          aiState={aiState}
          avatarUrl={user?.avatarUrl}
          caretHeight={caretHeight}
          caretLeft={caretLeft}
          caretTop={caretTop}
          clipHeight={clipRect.height}
          clipWidth={clipRect.width}
          color={color}
          isAI={isAI}
          isStreaming={isStreaming}
          isWorking={isWorking}
          labelColor={labelColor}
          name={name}
          peer={peer}
          preferBelow={isForwardSelection || isAI}
          statusLabel={statusLabel}
        />
      ) : (
        <button
          aria-label={name}
          className={cn(
            'pointer-events-auto absolute top-0 left-0 size-1.5 rounded-full border-0 p-0 shadow-xs extend-touch-target',
            CURSOR_GLIDE
          )}
          data-remote-actor={cursor.actor}
          data-remote-cursor-cap=""
          data-remote-peer={peer}
          onClick={scheduleCompactCollapse}
          style={{
            backgroundColor: color,
            transform: `translate3d(${capLeft}px, ${capTop}px, 0)`,
          }}
          tabIndex={-1}
          title={name}
          type="button"
        />
      )}
    </div>
  );
}

function RemoteCursorLabel({
  actor,
  aiState,
  avatarUrl,
  caretHeight,
  caretLeft,
  caretTop,
  clipHeight,
  clipWidth,
  color,
  isAI,
  isStreaming,
  isWorking,
  labelColor,
  name,
  peer,
  preferBelow,
  statusLabel,
}: Readonly<{
  actor: string;
  aiState?: string;
  avatarUrl?: string | null;
  caretHeight: number;
  caretLeft: number;
  caretTop: number;
  clipHeight: number;
  clipWidth: number;
  color: string;
  isAI: boolean;
  isStreaming: boolean;
  isWorking: boolean;
  labelColor: string;
  name: string;
  peer: string;
  preferBelow: boolean;
  statusLabel?: string;
}>) {
  const labelRef = React.useRef<HTMLSpanElement>(null);
  const [labelSize, setLabelSize] = React.useState({ height: 0, width: 0 });

  React.useLayoutEffect(() => {
    const label = labelRef.current;

    if (!label) return undefined;

    const measure = () => {
      const { height, width } = label.getBoundingClientRect();

      setLabelSize((current) =>
        current.height === height && current.width === width
          ? current
          : { height, width }
      );
    };

    measure();

    return observeResize(label, measure);
  }, [name, avatarUrl, clipWidth, isAI, statusLabel]);

  const canPlaceBelow = caretTop + caretHeight + labelSize.height <= clipHeight;
  // Place labels below the focus caret on forward selections and AI cursors so
  // the badge never covers the highlighted or preceding lines being edited.
  const labelAbove =
    preferBelow && canPlaceBelow ? false : caretTop >= labelSize.height;
  const labelLeft = Math.min(
    Math.max(caretLeft, LABEL_INSET),
    Math.max(LABEL_INSET, clipWidth - labelSize.width - LABEL_INSET)
  );
  const labelTop = labelAbove
    ? caretTop - labelSize.height
    : caretTop + caretHeight;

  return (
    <span
      ref={labelRef}
      className={cn(
        'absolute top-0 left-0 inline-flex items-center gap-1 truncate px-1.5 py-0.5 text-xs font-medium',
        CURSOR_GLIDE,
        labelAbove
          ? 'rounded-t-sm [border-bottom-right-radius:var(--radius-sm)]'
          : 'rounded-b-sm [border-top-right-radius:var(--radius-sm)]'
      )}
      data-ai-cursor={isAI ? '' : undefined}
      data-ai-state={aiState}
      data-remote-actor={actor}
      data-remote-cursor-label=""
      data-remote-peer={peer}
      style={{
        backgroundColor: color,
        color: labelColor,
        maxWidth: clipWidth - 2 * LABEL_INSET,
        transform: `translate3d(${labelLeft}px, ${labelTop}px, 0)`,
      }}
    >
      {avatarUrl ? (
        <Avatar className="size-3.5 shrink-0">
          <AvatarImage alt="" src={avatarUrl} />
        </Avatar>
      ) : isAI ? (
        <PlateAiIcon
          aria-hidden
          className="size-3 shrink-0"
          state={isStreaming ? 'writing' : isWorking ? 'thinking' : 'idle'}
        />
      ) : null}
      <span className="truncate">{name}</span>
      {statusLabel && (
        <span
          className={cn('shrink-0 opacity-90', isWorking && CURSOR_PULSE)}
          data-remote-cursor-status=""
        >
          · {statusLabel}
        </span>
      )}
    </span>
  );
}

function RemoteOnlinePill({
  editor,
  peer,
}: {
  readonly editor: CursorEditor;
  readonly peer: string;
}) {
  const cursor = useSyncRemoteCursor(peer, editor);
  const user = useUser(cursor?.actor);

  if (!cursor || cursor.selection !== null) return null;

  const { isAI, state: aiState, statusLabel } = resolveAIStatus(cursor.meta);

  if (!isAI) return null;

  const name = user?.name?.trim() || cursor.actor || peer;
  const { color, labelColor } = resolveRemoteCursorStyle(cursor.actor, {
    isAI: true,
  });
  const isWorking = aiState === 'thinking' || aiState === 'reading';

  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs shadow-xs"
      data-ai-cursor=""
      data-ai-state={aiState}
      data-remote-actor={cursor.actor}
      data-remote-cursor-pill=""
      data-remote-peer={peer}
      style={{
        backgroundColor: color,
        color: labelColor,
      }}
    >
      <PlateAiIcon
        aria-hidden
        className="size-3 shrink-0"
        state={
          aiState === 'writing' ? 'writing' : isWorking ? 'thinking' : 'idle'
        }
      />
      <span className="truncate">{name}</span>
      {statusLabel && (
        <span
          className={cn('shrink-0 opacity-85', isWorking && CURSOR_PULSE)}
          data-remote-cursor-status=""
        >
          · {statusLabel}
        </span>
      )}
    </span>
  );
}

const FIXED_CONTAIN_RE = /\b(?:content|layout|paint|strict)\b/;
const FIXED_WILL_CHANGE_RE =
  /\b(?:backdrop-filter|filter|perspective|transform)\b/;

const isFixedContainingBlock = (element: HTMLElement): boolean => {
  const view = element.ownerDocument.defaultView;
  const computed = view?.getComputedStyle?.(element);
  const transform = computed?.transform || element.style.transform;

  if (transform && transform !== 'none') return true;

  const perspective = computed?.perspective || element.style.perspective;

  if (perspective && perspective !== 'none') return true;

  const filter = computed?.filter || element.style.filter;

  if (filter && filter !== 'none') return true;

  const backdropFilter =
    computed?.backdropFilter || element.style.backdropFilter;

  if (backdropFilter && backdropFilter !== 'none') return true;

  const contain = computed?.contain || element.style.contain;

  if (contain && FIXED_CONTAIN_RE.test(contain)) return true;

  const willChange = computed?.willChange || element.style.willChange;

  return Boolean(willChange && FIXED_WILL_CHANGE_RE.test(willChange));
};

const resolveFixedPortalTarget = (
  element: HTMLElement | null
): Element | DocumentFragment | null => {
  if (!element) return null;

  const doc = element.ownerDocument;
  const view = doc.defaultView;
  let hasTrap = false;

  for (
    let parent = element.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    if (isFixedContainingBlock(parent)) {
      hasTrap = true;
      break;
    }
  }

  if (!hasTrap) return null;

  const root = element.getRootNode();

  if (view && root instanceof view.ShadowRoot) {
    return root;
  }

  return doc.body ?? null;
};

export function RemoteCursorOverlay({
  editableRef,
  editor,
}: EditableSiblingProps & { readonly editor?: CursorEditor }) {
  const peerIds = useSyncRemoteCursorIds(editor);
  const [portalTarget, setPortalTarget] = React.useState<
    Element | DocumentFragment | null
  >(null);
  const [editableRect, setEditableRect] = React.useState<Readonly<{
    left: number;
    top: number;
    width: number;
  }> | null>(null);

  React.useLayoutEffect(() => {
    const element = editableRef.current;

    if (!element || peerIds.length === 0) {
      return undefined;
    }

    const syncPortalTarget = () => {
      const next = resolveFixedPortalTarget(element);

      setPortalTarget((current) => (current === next ? current : next));
    };

    const measure = () => {
      syncPortalTarget();
      const rect = element.getBoundingClientRect();

      if (rect.width <= 0 || rect.height <= 0) {
        setEditableRect(null);

        return;
      }

      setEditableRect((current) =>
        current &&
        current.left === rect.left &&
        current.top === rect.top &&
        current.width === rect.width
          ? current
          : { left: rect.left, top: rect.top, width: rect.width }
      );
    };

    measure();
    const stopResize = observeResize(element, measure);

    // Ancestor transforms (such as zoom wrappers) trap `position: fixed` without resizing `element`.
    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver(syncPortalTarget)
        : null;

    if (mutationObserver) {
      const doc = element.ownerDocument;

      for (
        let parent = element.parentElement;
        parent && parent !== doc.body && parent !== doc.documentElement;
        parent = parent.parentElement
      ) {
        mutationObserver.observe(parent, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
    }

    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, {
      capture: true,
      passive: true,
    });

    return () => {
      stopResize();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [editableRef, peerIds.length]);

  const overlay = (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 print:hidden"
      data-remote-cursor-overlay=""
    >
      {peerIds.length > 0 && <style>{CURSOR_KEYFRAMES}</style>}
      {peerIds.map((peer) => (
        <RemoteCursor
          editableRef={editableRef}
          editor={editor}
          key={peer}
          peer={peer}
        />
      ))}
      {editableRect && peerIds.length > 0 && (
        <div
          className="pointer-events-none fixed flex flex-wrap justify-end gap-1.5 p-2"
          data-remote-cursor-pills=""
          style={{
            left: editableRect.left,
            top: editableRect.top,
            width: editableRect.width,
          }}
        >
          {peerIds.map((peer) => (
            <RemoteOnlinePill editor={editor} key={peer} peer={peer} />
          ))}
        </div>
      )}
    </div>
  );

  const activePortalTarget = peerIds.length > 0 ? portalTarget : null;

  return activePortalTarget
    ? createPortal(overlay, activePortalTarget)
    : overlay;
}
