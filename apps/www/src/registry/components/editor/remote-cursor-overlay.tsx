'use client';

import { cn } from 'cn';
import type { EditableSiblingProps } from 'platejs/react';
import {
  SyncReactPlugin,
  useSyncRemoteCursor,
  useSyncRemoteCursorGeometry,
  useSyncRemoteCursorIds,
} from 'platejs/sync/react';
import React from 'react';

import { Avatar, AvatarImage } from '@/components/ui/avatar';
import { useUser } from '@/registry/components/editor/user-directory';

type CursorEditor = Parameters<typeof useSyncRemoteCursor>[1];

const CURSOR_PALETTE = [
  '#7C3AED',
  '#0891B2',
  '#DB2777',
  '#4F46E5',
  '#059669',
  '#D97706',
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

const resolveRemoteCursorStyle = (actor: string) => {
  const color = hashActorColor(actor);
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
    selectionBackground: `rgba(${r}, ${g}, ${b}, 0.2)`,
  };
};

/** Creates native sync collaboration with copied selection, caret, and label UI. */
export const CollaborationPlugin = SyncReactPlugin.map(({ api, editor }) => ({
  decorate: {
    attributes: ({ decoration }) => {
      const peerAttr = decoration.attributes?.['data-remote-peer'];
      const peer = typeof peerAttr === 'string' ? peerAttr : decoration.key;
      const cursor = api.remoteCursor(peer);

      return {
        style: {
          backgroundColor: resolveRemoteCursorStyle(cursor?.actor ?? peer)
            .selectionBackground,
        },
      };
    },
  },
  slots: {
    afterEditable: ({ editableRef }) => (
      <RemoteCursorOverlay editableRef={editableRef} editor={editor} />
    ),
  },
}));

const LABEL_INSET = 4;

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
  const labelRef = React.useRef<HTMLSpanElement>(null);
  const [labelSize, setLabelSize] = React.useState({ height: 0, width: 0 });
  const name = user?.name?.trim() || cursor?.actor || peer;
  const clipRect =
    cursor?.selection && geometry?.visible?.focusRect
      ? geometry.clipRect
      : null;

  React.useLayoutEffect(() => {
    const label = labelRef.current;

    if (!label) return;

    const { height, width } = label.getBoundingClientRect();

    setLabelSize((current) =>
      current.height === height && current.width === width
        ? current
        : { height, width }
    );
  }, [name, user?.avatarUrl, clipRect?.width]);

  if (!cursor || !clipRect || !geometry?.focusRect) return null;

  const { focusRect } = geometry;
  const { color, labelColor } = resolveRemoteCursorStyle(cursor.actor);
  const caretTop = focusRect.top - clipRect.top;
  const caretLeft = focusRect.left - clipRect.left;
  const caretHeight = Math.max(focusRect.height, 16);
  const labelAbove = caretTop >= labelSize.height;
  const labelLeft = Math.min(
    Math.max(caretLeft, LABEL_INSET),
    Math.max(LABEL_INSET, clipRect.width - labelSize.width - LABEL_INSET)
  );

  return (
    <div
      className="pointer-events-none fixed overflow-hidden"
      data-remote-cursor-clip=""
      style={{
        height: clipRect.height,
        left: clipRect.left,
        top: clipRect.top,
        width: clipRect.width,
      }}
    >
      <span
        className="absolute w-0.5"
        data-remote-actor={cursor.actor}
        data-remote-caret=""
        data-remote-peer={peer}
        style={{
          backgroundColor: color,
          height: caretHeight,
          left: caretLeft,
          top: caretTop,
        }}
      />
      <span
        ref={labelRef}
        className={cn(
          'absolute inline-flex items-center gap-1 truncate px-1.5 py-0.5 text-xs',
          labelAbove
            ? 'rounded-t-sm [border-bottom-right-radius:var(--radius-sm)]'
            : 'rounded-b-sm [border-top-right-radius:var(--radius-sm)]'
        )}
        data-remote-actor={cursor.actor}
        data-remote-cursor-label=""
        data-remote-peer={peer}
        style={{
          backgroundColor: color,
          color: labelColor,
          left: labelLeft,
          maxWidth: clipRect.width - 2 * LABEL_INSET,
          top: labelAbove
            ? caretTop - labelSize.height
            : caretTop + caretHeight,
        }}
      >
        {user?.avatarUrl && (
          <Avatar className="size-3.5 shrink-0">
            <AvatarImage alt="" src={user.avatarUrl} />
          </Avatar>
        )}
        <span className="truncate">{name}</span>
      </span>
    </div>
  );
}

export function RemoteCursorOverlay({
  editableRef,
  editor,
}: EditableSiblingProps & { readonly editor?: CursorEditor }) {
  const peerIds = useSyncRemoteCursorIds(editor);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0"
      data-remote-cursor-overlay=""
    >
      {peerIds.map((peer) => (
        <RemoteCursor
          editableRef={editableRef}
          editor={editor}
          key={peer}
          peer={peer}
        />
      ))}
    </div>
  );
}
