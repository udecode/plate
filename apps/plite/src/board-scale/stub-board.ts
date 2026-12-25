import {
  createEditor as createPlateEditor,
  createEditor as createPliteEditor,
  type DocumentValue,
  rootGet,
  selectionSet,
  textInsert,
  type Transaction,
  valueGet,
} from 'platejs';
import { authored, authoredChanges, authoredSetView } from 'platejs/authored';

import { toShippedValue, toStubLayout } from './stub-board-layout.ts';
import { plateBoardPlugins, pliteSchema } from './stub-board-schema.ts';
import type {
  AuthoredChanges,
  BoardDriver,
  BoardEditor,
  BoardIntent,
  BoardLayer,
  BoardValue,
  StoredValue,
  TextTarget,
} from './stub-board-types.ts';

export { buildBoardFixture } from './stub-board-fixture.ts';
export {
  buildFlatFixture,
  shiftBoardFixture,
  toShippedStorage,
  toStubLayout,
} from './stub-board-layout.ts';
export {
  expectedReadback,
  readBoardWorkload,
  readIntent,
} from './stub-board-readback.ts';
export {
  type BoardComponents,
  NOTE_TARGETS,
  plateBoardPlugins,
  stubBoardPlugins,
} from './stub-board-schema.ts';
export {
  type AuthoredChanges,
  BASE62,
  type BoardCamera,
  type BoardDriver,
  type BoardEditor,
  type BoardFault,
  type BoardFixture,
  type BoardIntent,
  type BoardLayer,
  type BoardPoint,
  type BoardReadback,
  type BoardValue,
  type BoardWorkload,
  type PendingPlacement,
  type SeededCrossing,
  type StoredNode,
  type StoredValue,
  type TextTarget,
  type TypedPosition,
  type TypedTarget,
  VIEWPORT,
} from './stub-board-types.ts';

export const pendingShapesOf = (
  stored: StoredValue,
  changes: AuthoredChanges
) => {
  const shapes: string[] = [];
  let cursor: string | undefined;

  do {
    const page = changes({ cursor, limit: 200 });

    for (const change of page.items) {
      const anchor = change.ranges[0]?.anchor as
        | { path: readonly number[]; root?: string }
        | undefined;
      const shapeId = anchor?.root
        ? stored.roots?.[anchor.root]?.[anchor.path[0]]?.shapeId
        : undefined;

      if (shapeId) shapes.push(shapeId);
    }
    cursor = page.cursor ?? undefined;
  } while (cursor);

  return shapes;
};

export const collapsedAt = (at: TextTarget, offset = 0) => {
  const point = {
    offset,
    path: [...at.path],
    ...(at.root ? { root: at.root } : {}),
  };

  return { anchor: point, focus: point };
};

const driverOf = (editor: BoardEditor): BoardDriver => {
  const update = editor.update as (run: (tx: Transaction) => void) => void;
  const stored = (): StoredValue =>
    toStubLayout(JSON.parse(JSON.stringify(valueGet(editor))));

  return {
    editor,
    pendingShapes: () =>
      pendingShapesOf(stored(), (query) => authoredChanges(editor, query)),
    rootChildren: (root) => rootGet(editor, root),
    select: (at, offset) =>
      update((tx) => selectionSet(tx, collapsedAt(at, offset))),
    stored,
    type: (input) => update((tx) => textInsert(tx, input)),
  };
};

export const createBoardDriver = (
  layer: BoardLayer,
  value: BoardValue,
  intent: BoardIntent = 'plain'
): BoardDriver => {
  const editor =
    layer === 'plite'
      ? createPliteEditor({
          initialValue: value as unknown as DocumentValue,
          plugins: [pliteSchema, authored({ authorId: 'board-scale' })],
        })
      : createPlateEditor({
          initialValue: (layer === 'composed'
            ? toShippedValue(value)
            : value) as unknown as DocumentValue,
          plugins: plateBoardPlugins(layer),
        });

  if (intent === 'suggesting') {
    authoredSetView(editor, { intent: 'propose' });
  }

  return driverOf(editor);
};
