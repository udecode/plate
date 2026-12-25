'use client';

import { historySnapshot, redo, undo } from 'platejs';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import { sync, syncDecide } from 'platejs/sync';
import {
  useSyncKept,
  useSyncRemoteCursor,
  useSyncRemoteCursorIds,
  useSyncStatus,
} from 'platejs/sync/react';
import { loopbackTransport } from 'platejs/sync/server';
import type { KeyboardEvent } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';

import type { SyncEditor } from './peer-commands';
import { PeerActionBars, PeerSchemaControls } from './peer-toolbar';
import {
  type ExampleRoom,
  HistoryPlugin,
  INITIAL_VALUE,
  type PeerDefinition,
  ROOM_NAME,
  cloneValue,
  createCollaborationSchema,
  schemaSlot,
} from './room';

const handleHistoryKeyDown = (
  event: KeyboardEvent<HTMLDivElement>,
  editor: SyncEditor
) => {
  const isModifier = event.metaKey || event.ctrlKey;

  if (
    !isModifier ||
    typeof event.key !== 'string' ||
    event.key.toLowerCase() !== 'z'
  ) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  event.nativeEvent.stopImmediatePropagation();

  if (event.shiftKey) {
    redo(editor);
  } else {
    undo(editor);
  }

  return true;
};

const CursorStatusItem = ({
  editor,
  index,
  peer,
}: {
  editor: SyncEditor;
  index: number;
  peer: string;
}) => {
  const cursor = useSyncRemoteCursor(peer, editor);

  if (!cursor) return null;

  const { selection } = cursor;
  const value = !selection
    ? `${cursor.actor}:null`
    : [
        cursor.actor,
        ':',
        selection.anchor.path.join('.'),
        ':',
        selection.anchor.offset,
        '-',
        selection.focus.path.join('.'),
        ':',
        selection.focus.offset,
      ].join('');

  return (
    <>
      {index === 0 ? '' : ' | '}
      {value}
    </>
  );
};

const CursorStatus = ({ editor }: { editor: SyncEditor }) => {
  const peerIds = useSyncRemoteCursorIds(editor);

  return (
    <span className="text-xs text-muted-foreground">
      {peerIds.length === 0
        ? 'remote:none'
        : peerIds.map((peer, index) => (
            <CursorStatusItem
              editor={editor}
              index={index}
              key={peer}
              peer={peer}
            />
          ))}
    </span>
  );
};

const SYNC_COLLABORATION_DOM_SPEC = {
  element: ({ type }: { type?: string }) =>
    type === 'block-quote'
      ? {
          tag: 'blockquote',
          className: 'border-l-2 border-border pl-3 text-muted-foreground',
        }
      : { tag: 'p' },
};

const PeerPanelContent = ({
  onRemount,
  peer,
  room,
}: {
  onRemount: () => void;
  peer: PeerDefinition;
  room: ExampleRoom;
}) => {
  const editor = useEditor();
  const status = useSyncStatus(editor);
  const kept = useSyncKept(editor);
  const { canRedo, canUndo } = useEditorHistory({ editor });
  const historyDepths = useEditorSelector(editor, (current) => {
    const { redos, undos } = historySnapshot(current);

    return `undo:${undos.length};redo:${redos.length}`;
  });
  const connected = status.connection === 'connected';
  const ready =
    status.connection !== 'opening' &&
    status.connection !== 'stopped' &&
    status.access !== 'read';
  const label = `Peer ${peer.id.toUpperCase()} (${peer.name})`;

  return (
    <section className="rounded-lg border border-border bg-card shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{label}</h2>
          <div className="mt-0.5" data-test-id={`sync-peer-${peer.id}-cursors`}>
            <CursorStatus editor={editor} />
          </div>
          <div
            className="mt-0.5 text-xs text-muted-foreground"
            data-test-id={`sync-peer-${peer.id}-history`}
          >
            {historyDepths}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'rounded-full px-2 py-1 text-xs font-medium',
              connected
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                : 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
            )}
            data-sync-status={status.connection}
          >
            {status.connection}
          </span>
          <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
            v{status.version ?? 0}
            {status.unsent > 0 ? ` (${status.unsent})` : ''}
          </span>
        </div>
      </div>

      {kept.length > 0 && (
        <div
          className="flex flex-col gap-1.5 border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
          data-test-id={`sync-peer-${peer.id}-kept`}
        >
          {kept.map((item) => (
            <div
              className="flex items-center justify-between gap-2"
              key={item.id}
            >
              <span className="truncate">
                Kept ({item.reason.kind}): {item.preview ?? 'edit'}
              </span>
              <div className="flex gap-1">
                <Button
                  onClick={() => {
                    void syncDecide(editor, item.id, 'apply');
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Apply
                </Button>
                <Button
                  onClick={() => {
                    void syncDecide(editor, item.id, 'discard');
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  Discard
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {peer.id === 'a' && <PeerSchemaControls editor={editor} room={room} />}

      <PeerActionBars
        canRedo={canRedo}
        canUndo={canUndo}
        editor={editor}
        onRemount={onRemount}
        peer={peer}
      />

      <div
        className="min-h-40 px-3 py-3"
        id={`sync-peer-${peer.id}-editor-surface`}
        onKeyDownCapture={(event) => handleHistoryKeyDown(event, editor)}
      >
        <EditorContent
          aria-busy={!ready}
          autoFocus={peer.id === 'a'}
          className="min-h-28 rounded-md border border-border bg-muted/50 px-3 py-2 text-sm leading-6 outline-none focus:border-ring focus:bg-card"
          domSpec={SYNC_COLLABORATION_DOM_SPEC}
          placeholder="Start typing"
          readOnly={!ready}
          spellCheck={false}
        />
      </div>
    </section>
  );
};

export const PeerPanel = ({
  onRemount,
  peer,
  room,
}: {
  onRemount: () => void;
  peer: PeerDefinition;
  room: ExampleRoom;
}) => {
  const editor = useCreateEditor({
    initialValue: cloneValue(INITIAL_VALUE),
    plugins: [
      HistoryPlugin,
      schemaSlot.of(createCollaborationSchema(1)),
      sync({
        actor: peer.name,
        room: ROOM_NAME,
        transport: loopbackTransport(room.server, {
          room: ROOM_NAME,
          token: peer.name,
        }),
      }),
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <PeerPanelContent onRemount={onRemount} peer={peer} room={room} />
    </EditorRoot>
  );
};
