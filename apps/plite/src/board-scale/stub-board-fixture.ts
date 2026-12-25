import {
  crossingPlaces,
  gridOf,
  gridPlace,
  paragraphNode,
  spanOf,
  textLeaf,
} from './stub-board-layout.ts';
import {
  BASE62,
  type BoardFault,
  type BoardFixture,
  type BoardPoint,
  type BoardWorkload,
  boardRootName,
  LEAD_PARAGRAPHS,
  PITCH,
  type SeededCrossing,
  SIZE,
  typedIndexOf,
  VIEWPORT,
} from './stub-board-types.ts';

type Kind = 'note' | 'geo' | 'arrow';

const stackingKey = (index: number) => {
  let digits = '';
  let rest = index;

  for (let place = 0; place < 3; place++) {
    digits = BASE62[rest % 62] + digits;
    rest = Math.floor(rest / 62);
  }

  return `c${digits}`;
};

const pendingMark = (
  slot: number,
  key: string,
  before: string,
  after: string
) => {
  const hex = slot.toString(16).padStart(12, '0');

  return {
    at: 1_700_000_000_000,
    author: 'board-scale-peer',
    before,
    change: `00000000-0000-4000-8000-${hex}`,
    id: hex,
    key,
    kind: 'format',
    write: { kind: 'set', value: after },
  };
};

const shapeKinds = (
  count: number,
  typedIndex: number,
  notesFirst: number
): Kind[] => {
  const kinds = Array.from({ length: count }, (_value, index): Kind => {
    if (index < notesFirst) return 'note';

    const slot = index % 10;

    if (slot < 7) return 'note';

    return slot < 9 ? 'geo' : 'arrow';
  });

  if (typedIndex >= 0 && kinds[typedIndex] !== 'note') {
    const swap = kinds.indexOf('note');
    kinds[swap] = kinds[typedIndex];
    kinds[typedIndex] = 'note';
  }

  return kinds;
};

export const buildBoardFixture = (
  workload: BoardWorkload,
  fault?: BoardFault
): BoardFixture => {
  const typedBoard = Math.floor(workload.boards / 2);
  const typedId = `b${typedBoard}-typed`;
  const frameId = `b${typedBoard}-frame`;
  const seededCrossings: SeededCrossing[] = [];
  const boards = Array.from({ length: workload.boards }, (_board, board) => {
    const count =
      fault === 'B'
        ? board === 0
          ? workload.shapes * workload.boards
          : 0
        : fault === 'N' && board === typedBoard
          ? Math.min(50, workload.shapes)
          : workload.shapes;
    const holdsTyped =
      count > 0 && (fault === 'B' ? board === 0 : board === typedBoard);
    const position =
      fault === 'position'
        ? workload.position === 'middle'
          ? 'last'
          : 'middle'
        : workload.position;
    const typedIndex = holdsTyped
      ? typedIndexOf(count, { ...workload, position })
      : -1;
    const placement =
      fault === 'placement'
        ? workload.placement === 'head'
          ? 'spread'
          : 'head'
        : workload.placement;
    const kinds = shapeKinds(
      count,
      typedIndex,
      holdsTyped && placement === 'head' ? workload.pending : 0
    );
    const grid = gridOf(count, workload.dense);
    const ids = kinds.map((_kind, index) =>
      index === typedIndex ? typedId : `b${board}-s${index}`
    );
    const frameSlot =
      holdsTyped && workload.frameMembers > 0 ? (typedIndex === 0 ? 1 : 0) : -1;
    const idAt = (slot: number) => (slot === frameSlot ? frameId : ids[slot]);
    const otherSlot = (slot: number) =>
      slot % count === typedIndex ? (slot + 1) % count : slot % count;
    const suggesting = new Set<number>();

    if (holdsTyped && workload.pending > 0) {
      const eligible = kinds.flatMap((kind, index) =>
        kind === 'arrow' || index === frameSlot || index === typedIndex
          ? []
          : [index]
      );
      const stride =
        placement === 'head'
          ? 1
          : Math.max(2, Math.floor(eligible.length / workload.pending));

      for (const index of eligible.filter((_index, at) => at % stride === 0)) {
        if (suggesting.size < workload.pending) suggesting.add(index);
      }
    }

    const arrowSlots = kinds.flatMap((kind, index) =>
      kind === 'arrow' ? [index] : []
    );
    const spareSlots = kinds.flatMap((kind, index) =>
      kind === 'geo' &&
      index !== typedIndex &&
      index !== frameSlot &&
      !suggesting.has(index)
        ? [index]
        : []
    );
    const crossingRows = [
      {
        center:
          gridPlace(holdsTyped ? typedIndex : Math.floor(count / 2), grid).y +
          SIZE.height / 2,
        view: 'typed',
      },
      { center: VIEWPORT.height / 2, view: 'origin' },
    ] as const;
    const rowCenters = crossingRows.map((row) => row.center);
    const crossings =
      arrowSlots.length >= workload.arrowsToTyped + rowCenters.length &&
      spareSlots.length >= 2 * rowCenters.length
        ? arrowSlots.slice(-rowCenters.length).map((arrow, row) => ({
            arrow,
            left: spareSlots.at(-2 * row - 2) ?? -1,
            right: spareSlots.at(-2 * row - 1) ?? -1,
          }))
        : [];
    if (holdsTyped) {
      for (const [row, { arrow }] of crossings.entries()) {
        seededCrossings.push({
          shapeId: idAt(arrow),
          view: crossingRows[row].view,
        });
      }
    }
    const moved = new Map<number, BoardPoint>();

    crossingPlaces(rowCenters, grid).forEach((place, at) => {
      const crossing = crossings[Math.floor(at / 2)];

      if (crossing) {
        moved.set(at % 2 === 0 ? crossing.left : crossing.right, place);
      }
    });

    const frameOrigin = frameSlot >= 0 ? gridPlace(frameSlot, grid) : null;
    const frameOf = new Map<number, string>();
    const places = kinds.map((kind, index): BoardPoint => {
      const place = moved.get(index) ?? gridPlace(index, grid);

      if (index === frameSlot || kind === 'arrow' || !frameOrigin) return place;
      const joinsFrame =
        holdsTyped &&
        !moved.has(index) &&
        (index === typedIndex || frameOf.size < workload.frameMembers - 1) &&
        frameOf.size < workload.frameMembers;

      if (!joinsFrame) return place;
      frameOf.set(index, fault === 'F' ? `${frameId}-gone` : frameId);

      return { x: place.x + frameOrigin.x, y: place.y + frameOrigin.y };
    });
    const frameSize = { height: PITCH.y * 4, width: PITCH.x * 4 };
    const anchored = (slot: number, anchor: readonly [number, number]) => {
      const origin = places[slot];
      const size =
        slot === frameSlot ? frameSize : kinds[slot] === 'arrow' ? null : SIZE;

      return {
        x: origin.x + (size?.width ?? 0) * anchor[0],
        y: origin.y + (size?.height ?? 0) * anchor[1],
      };
    };
    const end = (slot: number, shape = idAt(slot)) => ({
      anchor: [0, 0.5],
      shape,
      ...anchored(slot, [0, 0.5]),
    });
    const start = (slot: number, shape = idAt(slot)) => ({
      anchor: [1, 0.5],
      shape,
      ...anchored(slot, [1, 0.5]),
    });
    let boundArrows = 0;

    return kinds.map((kind, index) => {
      const shapeId = idAt(index);
      const zIndex = stackingKey(index);
      const place = places[index];
      const frame = frameOf.get(index);
      const member = frame ? { frame } : {};

      if (index === frameSlot) {
        return {
          children: textLeaf(''),
          name: 'Frame',
          place,
          shapeId,
          size: frameSize,
          type: 'boardFrame',
          zIndex,
        };
      }
      if (kind === 'arrow') {
        const crossing = crossings.find((each) => each.arrow === index);
        const bindTyped =
          !crossing && holdsTyped && boundArrows < workload.arrowsToTyped;
        boundArrows += bindTyped ? 1 : 0;
        const head = end(crossing ? crossing.right : otherSlot(index + 3));
        const tail = crossing
          ? start(crossing.left)
          : bindTyped
            ? start(typedIndex, fault === 'A' ? `missing-${index}` : typedId)
            : start(otherSlot(index + 1));

        return {
          children: [paragraphNode('')],
          end: head,
          ...spanOf(tail, head),
          shapeId,
          start: tail,
          type: 'boardArrow',
          zIndex,
        };
      }

      const suggests = suggesting.has(index);
      const suggest = (key: string, before: string, after: string) =>
        suggests && fault !== 'S'
          ? {
              [key]: after,
              authored: [
                pendingMark(board * 100_000 + index, key, before, after),
              ],
            }
          : { [key]: before };

      if (kind === 'geo') {
        return {
          children: [paragraphNode(`Label ${index}`)],
          ...member,
          geo: 'rectangle',
          place,
          shapeId,
          size: SIZE,
          type: 'boardGeo',
          zIndex,
          ...suggest('fill', 'blue', 'red'),
        };
      }

      return {
        ...suggest('fill', 'yellow', 'blue'),
        children: [
          { children: textLeaf(`Note ${index}`), level: 2, type: 'heading' },
          {
            children: textLeaf('First item'),
            indent: 1,
            listType: 'bulleted',
            type: 'paragraph',
          },
          {
            children: textLeaf('Second item'),
            indent: 1,
            listType: 'bulleted',
            type: 'paragraph',
          },
        ],
        ...member,
        place,
        shapeId,
        size: SIZE,
        type: 'boardNote',
        zIndex,
      };
    });
  });
  const typedBoardIndex = fault === 'B' ? 0 : typedBoard;
  const typedShapes = boards[typedBoardIndex];
  const typedIndex = typedShapes.findIndex(
    (shape) => shape.shapeId === typedId
  );
  const grid = gridOf(typedShapes.length, workload.dense);
  const rows = Math.ceil(typedShapes.length / grid.columns);
  const camera = workload.dense
    ? {
        x: 0,
        y: 0,
        zoom: Math.min(
          VIEWPORT.width / (grid.columns * grid.pitch.x),
          VIEWPORT.height / (rows * grid.pitch.y)
        ),
      }
    : { x: 0, y: 0, zoom: 1 };

  return {
    camera,
    crossings: seededCrossings,
    typed: {
      board: LEAD_PARAGRAPHS + typedBoardIndex,
      root: boardRootName(typedBoardIndex),
      shapeId: typedId,
      textPath: [typedIndex, 1, 0],
    },
    value: {
      children: [
        ...Array.from({ length: LEAD_PARAGRAPHS }, (_v, index) =>
          paragraphNode(`Before ${index}`)
        ),
        ...boards.map((_shapes, board) => ({
          childRoots: { shapes: boardRootName(board) },
          children: textLeaf(''),
          height: VIEWPORT.height,
          type: 'board',
        })),
        ...Array.from({ length: LEAD_PARAGRAPHS }, (_v, index) =>
          paragraphNode(`After ${index}`)
        ),
      ],
      roots: Object.fromEntries(
        boards.map((shapes, board) => [boardRootName(board), shapes])
      ),
    },
  };
};
