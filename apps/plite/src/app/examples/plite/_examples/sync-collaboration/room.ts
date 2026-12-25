import {
  createEditor,
  defineEditorSchema,
  definePluginCompartment,
  type EditorValueFromPlugins,
  type ElementIn,
  nodeText,
  property,
  schema,
  type schemaIdentity,
  childrenGet,
} from 'platejs';
import { history } from 'platejs/history';
import { sync, syncStatus, syncSubscribeStatus } from 'platejs/sync';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from 'platejs/sync/server';

export type NamedSchemaIdentity = Extract<
  ReturnType<typeof schemaIdentity>,
  { kind: 'named' }
>;

export type PeerId = 'a' | 'b' | 'c' | 'd';

export type PeerDefinition = Readonly<{
  appendText: string;
  id: PeerId;
  name: string;
  replacementText: string;
}>;

export const PEERS: readonly PeerDefinition[] = [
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

export const ROOM_NAME = 'sync-collaboration-example';
export const schemaSlot = definePluginCompartment('sync-collaboration-schema');

export const createCollaborationSchema = (version: number) =>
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

export type CollaborationValue = EditorValueFromPlugins<
  readonly [ReturnType<typeof createCollaborationSchema>]
>;
export type CollaborationElement = ElementIn<CollaborationValue>;

export const HistoryPlugin = history();

export const INITIAL_VALUE: CollaborationValue = [
  {
    children: [{ text: 'Hello world!' }],
    type: 'paragraph',
  },
];

export const cloneValue = <T>(value: T): T => structuredClone(value);

export const paragraph = (text: string): CollaborationElement => ({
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

export type RoomServer = ReturnType<typeof createRoomServer>;

export type ExampleRoom = Readonly<{
  destroy: () => void;
  roomSchemaIdentity: NamedSchemaIdentity;
  server: RoomServer;
}>;

export const createExampleRoom = (): ExampleRoom => {
  const probe = createEditor({
    initialValue: cloneValue(INITIAL_VALUE),
    plugins: [schemaSlot.of(createCollaborationSchema(1))],
  });
  const identity = probe.state.schema.identity();

  probe.destroy();

  if (identity?.kind !== 'named') {
    throw new Error(
      'The sync collaboration example requires a named schema identity.'
    );
  }

  return {
    destroy: () => {},
    roomSchemaIdentity: identity,
    server: createRoomServer(),
  };
};

export type IncompatibleJoinResult = Readonly<{
  error: string;
  localText: string;
}>;

export const attemptIncompatibleJoin = async (
  server: RoomServer
): Promise<IncompatibleJoinResult> => {
  const candidate = createEditor({
    initialValue: [paragraph('Candidate local')],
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
    const finalStatus = await new Promise<ReturnType<typeof syncStatus>>(
      (resolve) => {
        const check = () => {
          const current = syncStatus(candidate);

          if (
            current.connection === 'connected' ||
            current.connection === 'stopped'
          ) {
            stop();
            resolve(current);
          }
        };
        const stop = syncSubscribeStatus(candidate, check);

        check();
      }
    );

    return {
      error:
        finalStatus.connection === 'stopped' &&
        (finalStatus.stoppedReason === 'protocol' ||
          finalStatus.stoppedReason === 'unservable')
          ? 'protocol mismatch'
          : 'accepted',
      localText: childrenGet(candidate)
        .map((node) => nodeText(node))
        .join('\n'),
    };
  } finally {
    candidate.destroy();
  }
};
