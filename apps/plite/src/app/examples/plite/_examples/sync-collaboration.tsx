import {
  ContentSlice,
  type Editor as CoreEditor,
  createEditor,
  defineEditorSchema,
  definePluginCompartment,
  type Descendant,
  type EditorUpdateTransaction,
  type EditorValueFromPlugins,
  type ElementIn,
  NodeApi,
  type Path,
  type PluginCompartmentValue,
  property,
  type Range,
  RangeApi,
  schema,
  TextApi,
} from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  EditorRoot,
  type Editor as ReactViewEditor,
  type RenderElementProps,
  type RenderLeafProps,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import { sync } from 'platejs/sync';
import {
  useSyncKept,
  useSyncRemoteCursor,
  useSyncRemoteCursorIds,
  useSyncStatus,
} from 'platejs/sync/react';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from 'platejs/sync/server';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';

type NamedSchemaIdentity = Extract<
  ReturnType<CoreEditor['read']['schema']['identity']>,
  { kind: 'named' }
>;

type PeerId = 'a' | 'b' | 'c' | 'd';

type PeerDefinition = Readonly<{
  appendText: string;
  id: PeerId;
  name: string;
  replacementText: string;
}>;

const PEERS: readonly PeerDefinition[] = [
  {
    appendText: ' Ada',
    id: 'a',
    name: 'Ada',
    replacementText: 'Ada canonical snapshot.',
  },
  {
    appendText: ' Lin',
    id: 'b',
    name: 'Lin',
    replacementText: 'Lin canonical snapshot.',
  },
  {
    appendText: ' Ken',
    id: 'c',
    name: 'Ken',
    replacementText: 'Ken canonical snapshot.',
  },
  {
    appendText: ' Eve',
    id: 'd',
    name: 'Eve',
    replacementText: 'Eve canonical snapshot.',
  },
] as const;

const ROOM_NAME = 'sync-collaboration-example';
const schemaSlot = definePluginCompartment('sync-collaboration-schema');

const createCollaborationSchema = (version: number) =>
  defineEditorSchema('syncCollaborationExampleSchema', {
    elements: {
      'block-quote': {
        content: schema.content.type('paragraph', {
          default: { type: 'paragraph' },
          min: 1,
        }),
      },
      paragraph: {
        content: schema.content.text({ default: 'text', min: 1 }),
      },
    },
    id: 'sync-collaboration-example',
    properties: [
      schema.textProperty(
        'bold',
        property.boolean({ default: false, omitDefault: true })
      ),
    ],
    root: schema.content.types(['block-quote', 'paragraph'], {
      default: { type: 'paragraph' },
      min: 1,
    }),
    unknown: 'preserve',
    version,
  });

type CollaborationValue = EditorValueFromPlugins<
  readonly [ReturnType<typeof createCollaborationSchema>]
>;
type CollaborationElement = ElementIn<CollaborationValue>;

const HistoryPlugin = history();

const INITIAL_VALUE: CollaborationValue = [
  {
    children: [{ text: 'Hello world!' }],
    type: 'paragraph',
  },
];

const cloneValue = <T,>(value: T): T => structuredClone(value);

const paragraph = (text: string): CollaborationElement => ({
  children: [{ text }],
  type: 'paragraph',
});

const createRoomServer = () =>
  createSyncServer({
    authorize: (request) => ({
      access: 'edit',
      actor: request.token || 'guest',
      decide: false,
    }),
    editor: () =>
      createEditor({
        initialValue: cloneValue(INITIAL_VALUE),
        plugins: [schemaSlot.of(createCollaborationSchema(1))],
      }),
    storage: memoryStorage(),
  });

type RoomServer = ReturnType<typeof createRoomServer>;

type SyncEditor = ReactViewEditor<
  CollaborationValue,
  readonly [
    typeof HistoryPlugin,
    PluginCompartmentValue<
      'sync-collaboration-schema',
      ReturnType<typeof createCollaborationSchema>
    >,
    ReturnType<typeof sync>,
  ]
>;

type PeerCommandTx =
  SyncEditor extends CoreEditor<infer V, infer TPlugins>
    ? EditorUpdateTransaction<V, TPlugins>
    : never;

type PeerCommand = (tx: PeerCommandTx) => void;

type ExampleRoom = Readonly<{
  destroy: () => void;
  roomSchemaIdentity: NamedSchemaIdentity;
  server: RoomServer;
}>;

const createExampleRoom = (): ExampleRoom => {
  const probe = createEditor({
    initialValue: cloneValue(INITIAL_VALUE),
    plugins: [schemaSlot.of(createCollaborationSchema(1))],
  });
  const identity = probe.read.schema.identity();

  probe.destroy();

  if (identity?.kind !== 'named') {
    throw new Error(
      'The sync collaboration example requires a named schema identity.'
    );
  }

  const server = createRoomServer();

  return {
    destroy: () => {},
    roomSchemaIdentity: identity,
    server,
  };
};

type TextEntry = Readonly<{
  path: Path;
  text: string;
}>;

const hasDescendantChildren = (
  node: Descendant
): node is Descendant & { children: readonly Descendant[] } =>
  'children' in node && Array.isArray(node.children);

const findFirstTextEntryInNode = (
  node: Descendant,
  path: Path
): TextEntry | null => {
  if (TextApi.isText(node)) {
    return { path, text: node.text };
  }
  if (!hasDescendantChildren(node)) {
    return null;
  }

  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];

    if (!child) continue;

    const entry = findFirstTextEntryInNode(child, [...path, index]);

    if (entry) return entry;
  }

  return null;
};

const findLastTextEntryInNode = (
  node: Descendant,
  path: Path
): TextEntry | null => {
  if (TextApi.isText(node)) {
    return { path, text: node.text };
  }
  if (!hasDescendantChildren(node)) {
    return null;
  }

  for (let index = node.children.length - 1; index >= 0; index -= 1) {
    const child = node.children[index];

    if (!child) continue;

    const entry = findLastTextEntryInNode(child, [...path, index]);

    if (entry) return entry;
  }

  return null;
};

const getFirstBlockTextEntry = (
  value: readonly Descendant[],
  position: 'first' | 'last'
) => {
  const [block] = value;

  if (!block) return null;

  return position === 'first'
    ? findFirstTextEntryInNode(block, [0])
    : findLastTextEntryInNode(block, [0]);
};

const runPeerCommand = (editor: SyncEditor, command: PeerCommand) => {
  editor.update({ history: 'new-batch' }, command);
  editor.api.dom.focus({ retries: 1 });
};

const selectHello = (editor: SyncEditor) => {
  const entry = getFirstBlockTextEntry(editor.read.children(), 'first');

  if (!entry) return;

  const length = Math.min(5, entry.text.length);

  editor.update((tx) => {
    tx.selection.set({
      anchor: { offset: 0, path: entry.path },
      focus: { offset: length, path: entry.path },
    });
  });
};

const appendText = (peer: PeerDefinition, tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(tx.value().children, 'last');

  if (!entry) return;

  const offset = entry.text.length + peer.appendText.length;

  tx.text.insert(peer.appendText, {
    at: { offset: entry.text.length, path: entry.path },
  });
  tx.selection.set({
    anchor: { offset, path: entry.path },
    focus: { offset, path: entry.path },
  });
};

const insertExclamation = (tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(tx.value().children, 'last');

  if (!entry) return;

  const offset = entry.text.length + 1;

  tx.text.insert('!', {
    at: { offset: entry.text.length, path: entry.path },
  });
  tx.selection.set({
    anchor: { offset, path: entry.path },
    focus: { offset, path: entry.path },
  });
};

const toggleBold = (tx: PeerCommandTx) => {
  const selection = tx.selection();

  if (!selection || RangeApi.isCollapsed(selection)) {
    const entry = getFirstBlockTextEntry(tx.value().children, 'first');

    if (entry) {
      tx.selection.set({
        anchor: { offset: 0, path: entry.path },
        focus: { offset: Math.min(5, entry.text.length), path: entry.path },
      });
    }
  }

  tx.marks.toggle('bold');
};

const replaceDocument = (peer: PeerDefinition, tx: PeerCommandTx) => {
  const selection = {
    anchor: { offset: peer.replacementText.length, path: [0, 0] },
    focus: { offset: peer.replacementText.length, path: [0, 0] },
  } satisfies Range;

  tx.nodes.replaceChildren([paragraph(peer.replacementText)], { at: [] });
  tx.selection.set(selection);
};

const splitFirstText = (tx: PeerCommandTx) => {
  const [block] = tx.value().children;

  if (!block) return;

  const entry = findFirstTextEntryInNode(block, [0]);

  if (!entry || entry.text.length < 2) return;

  const offset = Math.max(1, Math.floor(entry.text.length / 2));

  tx.selection.set({
    anchor: { offset, path: entry.path },
    focus: { offset, path: entry.path },
  });
  tx.break.insert();
};

const wrapFirstBlock = (tx: PeerCommandTx) => {
  tx.selection.set(null);
  tx.nodes.wrap({ children: [], type: 'block-quote' }, { at: [0] });
  tx.selection.set(null);
};

const removeSecondBlock = (tx: PeerCommandTx) => {
  if (tx.value().children.length < 2) return;

  tx.nodes.remove({ at: [1] });
};

const mergeSecondBlock = (tx: PeerCommandTx) => {
  if (tx.value().children.length < 2) return;

  tx.nodes.merge({ at: [1] });
};

const moveFirstBlockDown = (tx: PeerCommandTx) => {
  const count = tx.value().children.length;

  for (let index = count; index < 2; index += 1) {
    tx.nodes.insert(paragraph(`block ${index + 1}`), { at: [index] });
  }

  tx.nodes.move({ at: [0], to: [1] });
};

const setFirstBlockRole = (tx: PeerCommandTx) => {
  tx.nodes.set({ role: 'title' }, { at: [0] });
};

const unsetFirstBlockRole = (tx: PeerCommandTx) => {
  const [firstBlock] = tx.value().children;

  if (!firstBlock || !('role' in firstBlock)) return;

  tx.nodes.unset('role', { at: [0] });
};

const firstBlockIsQuote = (tx: PeerCommandTx) => {
  const [firstBlock] = tx.value().children;

  return (
    firstBlock !== undefined &&
    'type' in firstBlock &&
    firstBlock.type === 'block-quote'
  );
};

const unwrapFirstBlock = (tx: PeerCommandTx) => {
  if (!firstBlockIsQuote(tx)) return;

  tx.nodes.unwrap({ at: [0] });
};

const liftFirstWrappedBlock = (tx: PeerCommandTx) => {
  const [firstBlock] = tx.value().children;

  if (
    !firstBlock ||
    !('type' in firstBlock) ||
    firstBlock.type !== 'block-quote'
  ) {
    return;
  }

  if (hasDescendantChildren(firstBlock) && firstBlock.children.length > 1) {
    tx.nodes.move({ at: [0, 0], to: [0] });
    return;
  }

  tx.nodes.unwrap({ at: [0] });
};

const insertFragmentText = (peer: PeerDefinition, tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(tx.value().children, 'last');

  if (!entry) return;

  tx.selection.set({
    anchor: { offset: entry.text.length, path: entry.path },
    focus: { offset: entry.text.length, path: entry.path },
  });
  tx.slice.replace(ContentSlice.closed([{ text: `${peer.name} fragment` }]));
};

const moveFirstBlockAfterSecond = (tx: PeerCommandTx) => {
  if (tx.value().children.length < 2) return;

  tx.nodes.move({ at: [0], to: [1] });
};

const deleteFirstFragment = (tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(tx.value().children, 'first');

  if (!entry) return;

  const length = Math.min(5, entry.text.length);

  if (length === 0) return;

  tx.selection.set({
    anchor: { offset: 0, path: entry.path },
    focus: { offset: length, path: entry.path },
  });
  tx.slice.delete();
};

const deleteBackwardFromFirstBlockEnd = (tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(tx.value().children, 'last');

  if (!entry || entry.text.length === 0) return;

  tx.selection.set({
    anchor: { offset: entry.text.length, path: entry.path },
    focus: { offset: entry.text.length, path: entry.path },
  });
  tx.text.deleteBackward({ unit: 'character' });
};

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
    editor.api.history.redo();
  } else {
    editor.api.history.undo();
  }

  return true;
};

const handleCommandClick = (
  event: MouseEvent<HTMLButtonElement>,
  command: () => void
) => {
  if (event.detail === 0) command();
};

const handleCommandPointerDown = (
  event: PointerEvent<HTMLButtonElement>,
  command: () => void
) => {
  event.preventDefault();
  command();
};

const Element = ({ attributes, children, element }: RenderElementProps) => {
  switch (element.type) {
    case 'block-quote': {
      return (
        <blockquote
          {...attributes}
          className="border-l-2 border-border pl-3 text-muted-foreground"
        >
          {children}
        </blockquote>
      );
    }
    default: {
      return <p {...attributes}>{children}</p>;
    }
  }
};

Element.domSpec = ({ element }: { element: { readonly type: string } }) =>
  element.type === 'paragraph' ? { tag: 'p' } : null;

const Leaf = ({
  attributes,
  children: initialChildren,
  leaf,
}: RenderLeafProps) => {
  let children = initialChildren;

  if (leaf.bold) {
    children = <strong>{children}</strong>;
  }

  return <span {...attributes}>{children}</span>;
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

const CommandButton = ({
  children,
  className,
  disabled,
  onRun,
  testId,
}: {
  children: string;
  className?: string;
  disabled?: boolean;
  onRun: () => void;
  testId: string;
}) => (
  <Button
    className={cn('h-8 rounded-md px-2 text-xs', className)}
    data-test-id={testId}
    disabled={disabled}
    onClick={(event) => {
      handleCommandClick(event, onRun);
    }}
    onMouseDown={(event) => event.preventDefault()}
    onPointerDown={(event) => {
      handleCommandPointerDown(event, onRun);
    }}
    size="sm"
    type="button"
    variant="outline"
  >
    {children}
  </Button>
);

type IncompatibleJoinResult = Readonly<{
  error: string;
  localText: string;
}>;

const attemptIncompatibleJoin = async (
  server: RoomServer
): Promise<IncompatibleJoinResult> => {
  const initialValue = [paragraph('Candidate local')];
  const candidate = createEditor({
    initialValue,
    plugins: [
      schemaSlot.of(createCollaborationSchema(2)),
      sync({
        actor: 'candidate-v2',
        room: ROOM_NAME,
        transport: loopbackTransport(server, {
          room: ROOM_NAME,
          token: 'candidate-v2',
        }),
      }),
    ],
  });

  try {
    const finalStatus = await new Promise<
      ReturnType<typeof candidate.api.sync.status>
    >((resolve) => {
      const check = () => {
        const current = candidate.api.sync.status();

        if (
          current.connection === 'connected' ||
          current.connection === 'stopped'
        ) {
          stop();
          resolve(current);
        }
      };
      const stop = candidate.api.sync.subscribeStatus(check);

      check();
    });

    return {
      error:
        finalStatus.connection === 'stopped' &&
        (finalStatus.stoppedReason === 'protocol' ||
          finalStatus.stoppedReason === 'unservable')
          ? 'protocol mismatch'
          : 'accepted',
      localText: candidate.read
        .children()
        .map((node) => NodeApi.string(node))
        .join('\n'),
    };
  } finally {
    candidate.destroy();
  }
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
  const editor = useEditor() as SyncEditor;
  const status = useSyncStatus(editor);
  const kept = useSyncKept(editor);
  const [incompatibleJoin, setIncompatibleJoin] =
    useState<IncompatibleJoinResult | null>(null);
  const [reconfigureError, setReconfigureError] = useState<string | null>(null);

  const { canRedo, canUndo } = useEditorHistory({ editor });
  const historyDepths = useEditorSelector(editor, (current) => {
    const { redos, undos } = current.read.history();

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
                    void editor.api.sync.decide(item.id, 'apply');
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Apply
                </Button>
                <Button
                  onClick={() => {
                    void editor.api.sync.decide(item.id, 'discard');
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

      {peer.id === 'a' && (
        <div className="grid gap-2 border-b border-border px-3 py-2 text-xs">
          <div className="flex flex-wrap gap-1.5">
            <CommandButton
              onRun={() => {
                void attemptIncompatibleJoin(room.server).then(
                  setIncompatibleJoin
                );
              }}
              testId="sync-schema-incompatible-join"
            >
              Join with schema v2
            </CommandButton>
            <CommandButton
              onRun={() => {
                try {
                  editor.update.plugins.reconfigure(
                    schemaSlot,
                    createCollaborationSchema(2)
                  );
                  setReconfigureError('accepted');
                } catch (error) {
                  setReconfigureError(
                    error instanceof Error ? error.message : String(error)
                  );
                }
              }}
              testId="sync-schema-incompatible-reconfigure"
            >
              Reconfigure to v2
            </CommandButton>
          </div>
          <output data-test-id="sync-schema-incompatible-join-status">
            {incompatibleJoin
              ? `error:${incompatibleJoin.error};local:${incompatibleJoin.localText}`
              : 'not-run'}
          </output>
          <output data-test-id="sync-schema-incompatible-reconfigure-status">
            {reconfigureError ? `error:${reconfigureError}` : 'not-run'}
          </output>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 border-b border-border px-3 py-2">
        <CommandButton
          onRun={() => {
            selectHello(editor);
          }}
          testId={`sync-peer-${peer.id}-select`}
        >
          Select
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, toggleBold);
          }}
          testId={`sync-peer-${peer.id}-mark-bold`}
        >
          Bold
        </CommandButton>
        <CommandButton
          onRun={() => {
            editor.api.sync.setOnline(false);
          }}
          testId={`sync-peer-${peer.id}-disconnect`}
        >
          Offline
        </CommandButton>
        <CommandButton
          onRun={() => {
            editor.api.sync.setOnline(true);
          }}
          testId={`sync-peer-${peer.id}-connect`}
        >
          Online
        </CommandButton>
        <CommandButton
          disabled={!canUndo}
          onRun={() => {
            editor.api.history.undo();
          }}
          testId={`sync-peer-${peer.id}-undo`}
        >
          Undo
        </CommandButton>
        <CommandButton
          disabled={!canRedo}
          onRun={() => {
            editor.api.history.redo();
          }}
          testId={`sync-peer-${peer.id}-redo`}
        >
          Redo
        </CommandButton>
        <CommandButton
          onRun={onRemount}
          testId={`sync-peer-${peer.id}-remount`}
        >
          Remount
        </CommandButton>
      </div>

      <div className="flex flex-wrap gap-1.5 border-b border-border px-3 py-2">
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, (tx) => appendText(peer, tx));
          }}
          testId={`sync-peer-${peer.id}-append`}
        >
          Append
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, (tx) => replaceDocument(peer, tx));
          }}
          testId={`sync-peer-${peer.id}-replace`}
        >
          Replace
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, removeSecondBlock);
          }}
          testId={`sync-peer-${peer.id}-remove-node`}
        >
          Remove
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, splitFirstText);
          }}
          testId={`sync-peer-${peer.id}-split-node`}
        >
          Split
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, mergeSecondBlock);
          }}
          testId={`sync-peer-${peer.id}-merge-node`}
        >
          Merge
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, moveFirstBlockDown);
          }}
          testId={`sync-peer-${peer.id}-move-down`}
        >
          Down
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, setFirstBlockRole);
          }}
          testId={`sync-peer-${peer.id}-set-node`}
        >
          Set Role
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, unsetFirstBlockRole);
          }}
          testId={`sync-peer-${peer.id}-unset-node`}
        >
          Unset Role
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, wrapFirstBlock);
          }}
          testId={`sync-peer-${peer.id}-wrap-node`}
        >
          Wrap
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, unwrapFirstBlock);
          }}
          testId={`sync-peer-${peer.id}-unwrap`}
        >
          Unwrap
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, liftFirstWrappedBlock);
          }}
          testId={`sync-peer-${peer.id}-lift`}
        >
          Lift
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, (tx) => insertFragmentText(peer, tx));
          }}
          testId={`sync-peer-${peer.id}-insert-fragment`}
        >
          Fragment
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, deleteFirstFragment);
          }}
          testId={`sync-peer-${peer.id}-delete-slice`}
        >
          Delete
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, deleteBackwardFromFirstBlockEnd);
          }}
          testId={`sync-peer-${peer.id}-delete-backward`}
        >
          Back
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, insertExclamation);
          }}
          testId={`sync-peer-${peer.id}-insert-text`}
        >
          Insert !
        </CommandButton>
        <CommandButton
          onRun={() => {
            runPeerCommand(editor, moveFirstBlockAfterSecond);
          }}
          testId={`sync-peer-${peer.id}-move`}
        >
          Move
        </CommandButton>
      </div>

      <div
        className="min-h-40 px-3 py-3"
        id={`sync-peer-${peer.id}-editor-surface`}
        onKeyDownCapture={(event) => handleHistoryKeyDown(event, editor)}
      >
        <EditorContent
          aria-busy={!ready}
          autoFocus={peer.id === 'a'}
          className="min-h-28 rounded-md border border-border bg-muted/50 px-3 py-2 text-sm leading-6 outline-none focus:border-ring focus:bg-card"
          placeholder="Start typing"
          readOnly={!ready}
          stages={[
            registryWidgetAdapter({ renderElement: Element, renderLeaf: Leaf }),
          ]}
          spellCheck={false}
        />
      </div>
    </section>
  );
};

const PeerPanel = ({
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

const SyncCollaborationExample = () => {
  const [room, setRoom] = useState<ExampleRoom | null>(null);
  const [mounts, setMounts] = useState<Record<string, number>>({});

  useEffect(() => {
    const nextRoom = createExampleRoom();
    let active = true;

    queueMicrotask(() => {
      if (active) setRoom(nextRoom);
    });

    return () => {
      active = false;
      nextRoom.destroy();
    };
  }, []);

  if (!room) {
    return (
      <output className="flex min-h-screen items-center justify-center bg-muted text-sm text-muted-foreground">
        Starting a local collaboration room…
      </output>
    );
  }

  return (
    <main className="min-h-screen bg-muted px-4 py-5 text-foreground">
      <div className="mx-auto mb-4 max-w-7xl rounded-lg border border-border bg-card px-3 py-2 text-sm shadow-sm">
        <span className="font-medium">Claimed room schema: </span>
        <output
          data-schema-fingerprint={room.roomSchemaIdentity.fingerprint}
          data-test-id="sync-schema-room-claim"
        >
          {room.roomSchemaIdentity.id}@{room.roomSchemaIdentity.version}
        </output>
      </div>
      <div className="mx-auto grid max-w-7xl gap-4 lg:grid-cols-2">
        {PEERS.map((peer) => (
          <PeerPanel
            key={`${peer.id}:${mounts[peer.id] ?? 0}`}
            onRemount={() => {
              setMounts((current) => ({
                ...current,
                [peer.id]: (current[peer.id] ?? 0) + 1,
              }));
            }}
            peer={peer}
            room={room}
          />
        ))}
      </div>
    </main>
  );
};

export default SyncCollaborationExample;
