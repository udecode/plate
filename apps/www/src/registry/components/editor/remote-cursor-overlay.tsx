'use client';

import { cn } from 'cn';
import {
  contributionFacet,
  cutRange,
  decoration,
  definePlugin,
  type Editor,
  facet,
  getPluginStore,
  isCollapsed,
  span,
} from 'platejs';
import { resolveRangeRect } from 'platejs/dom';
import { type SlotProps, slotView } from 'platejs/react';
import {
  type SyncOptions,
  type SyncPeer,
  syncPeerSelection,
  SyncPlugin,
} from 'platejs/sync';
import {
  SyncReactPlugin,
  useSyncPeers,
  useSyncSelection,
} from 'platejs/sync/react';
import React from 'react';
import { createPortal } from 'react-dom';

import { Avatar, AvatarImage } from '@/components/ui/avatar';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useUser } from '@/registry/components/editor/user-directory';
import { observeResize } from '@/registry/lib/resize-observer';

const AI_STATE_LABELS: Readonly<Record<string, string>> = {
  idle: 'Online',
  reading: 'Reading',
  thinking: 'Thinking',
  writing: 'Writing',
};

const AI_TOOL_LABELS: Readonly<Record<string, string>> = {
  read_ink: 'Reviewing ink',
};

const peerMetaOf = (
  peer: SyncPeer
): Readonly<Record<string, unknown>> | undefined =>
  peer.data && typeof peer.data === 'object' && !Array.isArray(peer.data)
    ? (peer.data as Readonly<Record<string, unknown>>)
    : undefined;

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

const CURSOR_KEYFRAMES =
  '@keyframes remote-caret-blink{0%,55%{opacity:1}62%,93%{opacity:0.2}100%{opacity:1}}';
const CURSOR_PULSE = 'motion-safe:animate-pulse';
const CARET_BLINK_CLASS =
  'motion-safe:[animation:remote-caret-blink_1.1s_linear_infinite]';

type SyncPresenceContribution = (editor: Editor) => Readonly<{
  subscribeRemotePointers: (listener: () => void) => () => void;
}>;

const subscribeSyncPresence = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const stops: Array<() => void> = [
    getPluginStore(editor, SyncPlugin).subscribe(listener),
  ];
  const presenceEntry = facet(editor, contributionFacet).find(
    (entry) => entry.id === 'sync.presence'
  );
  if (typeof presenceEntry?.value === 'function') {
    const api = (presenceEntry.value as SyncPresenceContribution)(editor);
    if (typeof api?.subscribeRemotePointers === 'function') {
      stops.push(api.subscribeRemotePointers(listener));
    }
  }
  return () => {
    for (const stop of stops) stop();
  };
};

type CaretLayout = Readonly<{
  height: number;
  left: number;
  peer: SyncPeer;
  top: number;
}>;

function CollaborationPeerCaret({
  caret,
  editableRect,
  peer,
}: Readonly<{
  caret: Readonly<{ height: number; left: number; top: number }>;
  editableRect: Readonly<{ left: number; top: number; width: number }>;
  peer: SyncPeer;
}>) {
  const user = useUser(peer.user);
  const meta = peerMetaOf(peer);
  const { isAI, state: aiState, statusLabel } = resolveAIStatus(meta);
  const isStreaming = isAI && aiState === 'writing';
  const isWorking = isAI && (aiState === 'thinking' || aiState === 'reading');
  const metaName =
    typeof meta?.name === 'string' && meta.name.trim()
      ? meta.name.trim()
      : undefined;
  const name = user?.name?.trim() || metaName || peer.user || peer.writer;
  const { color, labelColor } = resolveRemoteCursorStyle(peer.user, { isAI });
  const caretHeight = Math.max(caret.height, 16);
  const isRight = caret.left - editableRect.left > editableRect.width / 2;
  const labelBelow = caret.top - editableRect.top < 24;

  return (
    <span
      className={cn(
        'pointer-events-none fixed left-0 top-0 rounded-full',
        !isStreaming && CARET_BLINK_CLASS
      )}
      data-ai-cursor={isAI ? '' : undefined}
      data-ai-state={isAI ? aiState : undefined}
      data-remote-actor={peer.user}
      data-remote-caret={peer.writer}
      data-remote-peer={peer.writer}
      data-streaming={isStreaming ? '' : undefined}
      style={{
        backgroundColor: color,
        ...(isStreaming ? { boxShadow: `0 0 8px 1px ${color}` } : {}),
        height: caretHeight,
        transform: `translate3d(${caret.left}px, ${caret.top}px, 0)`,
        width: 2,
      }}
    >
      <span
        className="absolute inline-flex max-w-44 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] leading-none font-medium whitespace-nowrap shadow-xs"
        data-ai-cursor={isAI ? '' : undefined}
        data-ai-state={isAI ? aiState : undefined}
        data-remote-actor={peer.user}
        data-remote-cursor-label=""
        style={{
          backgroundColor: color,
          ...(labelBelow ? { top: '100%' } : { bottom: '100%' }),
          color: labelColor,
          ...(isRight ? { right: 0 } : { left: 0 }),
        }}
      >
        {user?.avatarUrl && !isAI ? (
          <Avatar className="size-3.5 shrink-0">
            <AvatarImage alt={name} src={user.avatarUrl} />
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
    </span>
  );
}

function RemoteOnlinePill({
  editor,
  peer,
}: Readonly<{
  editor: Editor;
  peer: SyncPeer;
}>) {
  const selection = useSyncSelection(peer.writer, editor);
  const user = useUser(peer.user);
  const meta = peerMetaOf(peer);
  const { isAI, state: aiState, statusLabel } = resolveAIStatus(meta);

  if (selection !== null || !isAI) return null;

  const metaName =
    typeof meta?.name === 'string' && meta.name.trim()
      ? meta.name.trim()
      : undefined;
  const name = user?.name?.trim() || metaName || peer.user || peer.writer;
  const { color, labelColor } = resolveRemoteCursorStyle(peer.user, {
    isAI: true,
  });
  const isWorking = aiState === 'thinking' || aiState === 'reading';

  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs shadow-xs"
      data-ai-cursor=""
      data-ai-state={aiState}
      data-remote-actor={peer.user}
      data-remote-cursor-pill=""
      data-remote-peer={peer.writer}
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

export function RemoteCursorOverlay({ editor, mounted }: SlotProps) {
  const peers = useSyncPeers(editor);
  const [portalTarget, setPortalTarget] = React.useState<
    Element | DocumentFragment | null
  >(null);
  const [editableRect, setEditableRect] = React.useState<Readonly<{
    left: number;
    top: number;
    width: number;
  }> | null>(null);
  const [carets, setCarets] = React.useState<readonly CaretLayout[]>([]);

  React.useLayoutEffect(() => {
    const element = mounted?.host ?? null;

    if (!element || peers.length === 0) {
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
        setCarets((current) => (current.length === 0 ? current : []));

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

      const nextCarets: CaretLayout[] = [];
      for (const peer of peers) {
        const at = syncPeerSelection(editor, peer.writer)?.caret;
        if (!at || at.root !== mounted?.root) continue;
        const box = resolveRangeRect(editor, span(at.pos, undefined, at.root));
        if (!box) continue;
        const middle = box.top + box.height / 2;
        if (
          middle < rect.top ||
          middle > rect.bottom ||
          box.left < rect.left - 1 ||
          box.left > rect.right + 1
        ) {
          continue;
        }
        nextCarets.push({
          height: box.height,
          left: box.left,
          peer,
          top: box.top,
        });
      }
      setCarets((current) =>
        current.length === nextCarets.length &&
        current.every(
          (item, index) =>
            item.peer === nextCarets[index]?.peer &&
            item.left === nextCarets[index]?.left &&
            item.top === nextCarets[index]?.top &&
            item.height === nextCarets[index]?.height
        )
          ? current
          : nextCarets
      );
    };

    measure();
    const stopResize = observeResize(element, measure);
    const stopPresence = subscribeSyncPresence(editor, measure);
    const stopView = mounted?.view.subscribe(measure);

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
      stopPresence();
      stopView?.();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [editor, mounted, peers]);

  const overlay = (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 print:hidden"
      data-remote-cursor-overlay=""
    >
      {peers.length > 0 && <style>{CURSOR_KEYFRAMES}</style>}
      {editableRect &&
        peers.length > 0 &&
        carets.map(({ height, left, peer, top }) => (
          <CollaborationPeerCaret
            caret={{ height, left, top }}
            editableRect={editableRect}
            key={peer.writer}
            peer={peer}
          />
        ))}
      {editableRect && peers.length > 0 && (
        <div
          className="pointer-events-none fixed flex flex-wrap justify-end gap-1.5 p-2"
          data-remote-cursor-pills=""
          style={{
            left: editableRect.left,
            top: editableRect.top,
            width: editableRect.width,
          }}
        >
          {peers.map((peer) => (
            <RemoteOnlinePill editor={editor} key={peer.writer} peer={peer} />
          ))}
        </div>
      )}
    </div>
  );

  const activePortalTarget = peers.length > 0 ? portalTarget : null;

  return activePortalTarget
    ? createPortal(overlay, activePortalTarget)
    : overlay;
}

export type CollaborationPluginOptions = SyncOptions &
  Readonly<{
    delegatedActors?: readonly string[];
  }>;

const BaseCollaborationOverlayPlugin = definePlugin({
  key: 'collaborationOverlay',
  requires: [SyncReactPlugin],
  build: () => [
    decoration({
      pluginKey: 'collaborationOverlay',
      *nodes(state, { editor }) {
        const peers = getPluginStore(editor, SyncPlugin).get('peers');
        for (const peer of peers) {
          const selection = syncPeerSelection(editor, peer.writer);
          if (!selection) continue;
          const meta = peerMetaOf(peer);
          const { isAI } = resolveAIStatus(meta);
          const { selectionBackground } = resolveRemoteCursorStyle(peer.user, {
            isAI,
          });
          const spec = {
            attrs: {
              'data-remote-actor': peer.user,
              'data-remote-peer': peer.writer,
              'data-remote-selection': '',
              style: `background-color: ${selectionBackground}`,
            },
            tag: 'span',
          };
          for (const range of selection.ranges) {
            if (isCollapsed(range)) continue;
            for (const [blockKey, from, to] of cutRange(state, range)) {
              yield [blockKey, { kind: 'mark', from, to, spec }] as const;
            }
          }
        }
      },
      observe: ({ editor, refresh }) =>
        subscribeSyncPresence(editor, () => refresh([])),
    }),
    slotView('afterEditable', RemoteCursorOverlay),
  ],
});

/** Creates native sync collaboration with copied selection, caret, and label UI. */
export const CollaborationPlugin = Object.assign(
  BaseCollaborationOverlayPlugin,
  {
    create: (options: CollaborationPluginOptions = {}) => {
      const { delegatedActors: _delegatedActors, ...syncOptions } = options;
      return [
        SyncPlugin.configure(syncOptions),
        SyncReactPlugin.configure({ caret: null }),
        BaseCollaborationOverlayPlugin,
      ];
    },
  }
);
