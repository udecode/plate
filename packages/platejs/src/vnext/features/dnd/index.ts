import { definePlugin, type Path, pathEquals } from '../../core';

export const DndPlugin = definePlugin({
  commands: ({ editor, state }) => {
    const ed = editor;
    return {
      cancelDrag: () => {
        state.set('draggingPath', null);
      },
      dropBlock: (target: number | Path) => {
        const from = state.get('draggingPath');
        state.set('draggingPath', null);
        if (!from || from.length === 0) return false;
        const toPath: Path =
          typeof target === 'number' ? [target] : target.slice();
        if (toPath.length === 0 || pathEquals(from, toPath)) return false;
        const commit = ed.tx(
          (tx) => {
            tx.moveNode(from, toPath);
          },
          { merge: false, origin: 'dnd:drop' }
        );
        return commit !== null;
      },
      startDrag: (path: Path) => {
        state.set('draggingPath', path.slice());
      },
    };
  },
  key: 'dnd',
  stateFields: () => ({
    draggingPath: null as Path | null,
  }),
});
