import { definePlugin, escapeHtmlAttr } from '../../core';
import type { SpatialRect } from '../../spatial';

export interface BoardCard extends SpatialRect {
  readonly label: string;
}

export const BoardPlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    return {
      listCards: (boardId: string): BoardCard[] => {
        const recs = ed.read.records();
        const key = `board:${boardId}`;
        const col = Object.hasOwn(recs, key) ? recs[key] : {};
        return Object.values(col) as BoardCard[];
      },
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      moveCard: (boardId: string, cardId: string, x: number, y: number) => {
        const existing = ed.read.record(`board:${boardId}`, cardId) as
          | BoardCard
          | undefined;
        if (!existing) return;
        ed.tx((tx) => {
          tx.setRecord(`board:${boardId}`, cardId, { ...existing, x, y });
        });
      },
      upsertCard: (boardId: string, card: BoardCard) => {
        ed.tx((tx) => {
          tx.setRecord(`board:${boardId}`, card.id, card);
        });
      },
    };
  },
  dom: {
    element: () => ({
      foreignSurface: 'foreign-widget',
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  key: 'board',
  node: { type: 'board', void: true },
  renderStatic: (node) => {
    const { id } = node as Record<string, unknown>;
    return `<div data-board-id="${escapeHtmlAttr(typeof id === 'string' ? id : '')}"></div>`;
  },
});
