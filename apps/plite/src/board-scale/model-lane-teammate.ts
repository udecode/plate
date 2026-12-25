import {
  createView,
  type Editor,
  nodesInsert,
  nodesRemove,
  nodesSet,
  selectionSet,
  type Transaction,
} from 'platejs';
import { sync, syncStatus } from 'platejs/sync';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from 'platejs/sync/server';

import type { Hear, ModelLaneLayer } from './model-lane-config.ts';
import {
  type BoardDriver,
  type BoardFixture,
  collapsedAt,
  createBoardDriver,
  type StoredNode,
  type TextTarget,
} from './stub-board.ts';

type ViewTx = Transaction;
type PeerTx = Transaction;

export const lettersIn = (
  nodes: readonly StoredNode[] | undefined,
  letter: string
): number =>
  (nodes ?? []).reduce(
    (sum, node) =>
      sum +
      (typeof node.text === 'string'
        ? node.text.split(letter).length - 1
        : lettersIn(node.children, letter)),
    0
  );

export const createTeammate = async ({
  cohort,
  driver,
  fail,
  fixture,
  hear,
  layer,
}: Readonly<{
  cohort: string;
  driver: BoardDriver;
  fail: (message: string) => never;
  fixture: BoardFixture;
  hear: Hear;
  layer: ModelLaneLayer;
}>) => {
  const room = `board-scale-${Date.now()}`;
  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token || 'peer',
      decide: true,
    }),
    editor: () => createBoardDriver(layer, fixture.value).editor as never,
    storage: memoryStorage(),
  });
  driver.editor.install(
    sync({
      actor: 'peer-a',
      room,
      transport: loopbackTransport(server, { room, token: 'peer-a' }),
    })
  );
  const peer = createBoardDriver(layer, fixture.value);
  peer.editor.install(
    sync({
      actor: 'peer-b',
      room,
      transport: loopbackTransport(server, { room, token: 'peer-b' }),
    })
  );
  const statusOf = (ed: unknown) =>
    syncStatus(ed as Editor) as {
      connection: string;
      unsent: number;
      version: number | null;
    };
  const settle = async () => {
    const deadline = Date.now() + 5000;

    while (true) {
      const a = statusOf(driver.editor);
      const b = statusOf(peer.editor);

      if (
        a.connection === 'connected' &&
        b.connection === 'connected' &&
        a.unsent === 0 &&
        b.unsent === 0 &&
        a.version !== null &&
        a.version === b.version
      ) {
        return;
      }
      if (Date.now() > deadline) {
        throw new Error('board-scale model-lane sync settle timed out');
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 2);
      });
    }
  };

  await settle();
  const { root } = fixture.typed;
  const [typedIndex] = fixture.typed.textPath;
  const shapes = driver.rootChildren(root) as ReadonlyArray<{ type?: string }>;
  const notes = shapes.flatMap((shape, index) =>
    shape.type === 'boardNote' && index !== typedIndex ? [index] : []
  );
  const far = notes[Math.floor(notes.length / 4)];
  const roundNotes = [
    typedIndex,
    ...notes.filter((index) => index > typedIndex).slice(0, 4),
  ];
  const peerView = createView(peer.editor, {
    root,
  }) as unknown as {
    update: (run: (tx: ViewTx) => void) => void;
  };
  const typingUpdate = driver.editor.update as (
    run: (tx: PeerTx) => void
  ) => void;
  const peerSelect: Partial<Record<Hear, TextTarget & { offset: number }>> = {
    elsewhere: { offset: 0, path: [far, 1, 0], root },
    'other-line': { offset: 0, path: [typedIndex, 2, 0], root },
    'same-line': {
      offset: 'First item'.length,
      path: [typedIndex, 1, 0],
      root,
    },
    three: { offset: 0, path: [far, 1, 0], root },
    touch: { offset: 0, path: [typedIndex, 1, 0], root },
  };
  const placed = peerSelect[hear];

  if (placed) peer.select(placed, placed.offset);
  let heard = 0;
  let observed = 0;
  let peerLetters = 0;
  const shapeCount = shapes.length;
  const heardLetters = (indexes: readonly number[]) => {
    const children = driver.rootChildren(root);

    return lettersIn(
      indexes.map((index) => children[index] as StoredNode),
      'q'
    );
  };

  return {
    toB: () => settle(),
    hear: async (key: number): Promise<TextTarget | null> => {
      heard += 1;
      if (hear === 'none') return null;
      if (
        hear === 'elsewhere' ||
        hear === 'other-line' ||
        hear === 'same-line' ||
        hear === 'touch' ||
        hear === 'three'
      ) {
        const count = hear === 'three' ? 3 : 1;

        for (let typed = 0; typed < count; typed++) peer.type('q');
        peerLetters += count;
        await settle();
        const got = heardLetters([placed?.path[0] ?? typedIndex]);

        if (got !== peerLetters) {
          fail(
            `cohort ${cohort}: the typing peer read back ${got} of the teammate's letters before key ${key}, but H ${hear} sent ${peerLetters}`
          );
        }
        observed += 1;

        return null;
      }
      if (hear === 'drop') {
        const place = { x: 10_000 + key, y: 10_000 };
        peerView.update((tx) => nodesSet(tx, { place }, { at: [far] }));
        await settle();
        const got = (driver.rootChildren(root)[far] as { place?: unknown })
          ?.place;

        if (JSON.stringify(got) !== JSON.stringify(place)) {
          fail(
            `cohort ${cohort}: the typing peer read back place ${JSON.stringify(got)} on shape ${far} before key ${key}, but the teammate dropped it at ${JSON.stringify(place)}`
          );
        }
        observed += 1;

        return null;
      }
      if (hear === 'add-remove') {
        const at = shapeCount;

        if (heard % 2 === 1) {
          peerView.update((tx) =>
            nodesInsert(
              tx,
              {
                children: [
                  { children: [{ text: 'Added' }], type: 'paragraph' },
                ],
                place: { x: 0, y: 0 },
                shapeId: `h1-added-${key}`,
                size: { height: 10, width: 10 },
                type: 'boardGeo',
                zIndex: 'd0000',
              },
              { at: [at] }
            )
          );
        } else {
          peerView.update((tx) => nodesRemove(tx, { at: [at] }));
        }
        await settle();
        const got = driver.rootChildren(root).length;
        const want = shapeCount + (heard % 2);

        if (got !== want) {
          fail(
            `cohort ${cohort}: the typing peer read back ${got} shapes before key ${key}, but the teammate's add and remove leave ${want}`
          );
        }
        observed += 1;

        return null;
      }

      const note =
        hear === 'rounds-five'
          ? roundNotes[key % roundNotes.length]
          : typedIndex;
      const start = { offset: 2, path: [note, 1, 0], root };

      typingUpdate((tx) => {
        tx.history.newBatch();
        selectionSet(tx, collapsedAt(start, 2));
      });
      for (let typed = 0; typed < 5; typed++) driver.type('k');
      await settle();
      peer.select(start, 2);
      peer.type('q');
      peerLetters += 1;
      await settle();
      const got = heardLetters(roundNotes);

      if (got !== peerLetters) {
        fail(
          `cohort ${cohort}: the typing peer read back ${got} of the teammate's letters before round ${key}, but H ${hear} sent ${peerLetters}`
        );
      }
      observed += 1;

      return start;
    },
    observed: () => observed,
    agree: async () => {
      await settle();
      const a = JSON.stringify(driver.stored());
      const b = JSON.stringify(peer.stored());

      return a === b;
    },
  };
};
