import { definePlugin, type Path } from '../../core';

export const DndPlugin = definePlugin({
  commands: ({ editor, state }) => {
    const ed = editor;
    return {
      cancelDrag: () => {
        state.set('draggingPath', null);
      },
      dropBlock: (targetIndex: number) => {
        const from = state.get('draggingPath');
        state.set('draggingPath', null);
        if (!from || from.length === 0) return false;
        const fromIdx = from[0];
        if (fromIdx === targetIndex) return false;
        const commit = ed.tx(
          (tx) => {
            tx.moveNode(from, [targetIndex]);
          },
          { merge: false, origin: 'dnd:drop' }
        );
        return commit !== null;
      },
      startDrag: (path: Path) => {
        state.set('draggingPath', path);
      },
    };
  },
  key: 'dnd',
  stateFields: () => ({
    draggingPath: null as Path | null,
  }),
});
