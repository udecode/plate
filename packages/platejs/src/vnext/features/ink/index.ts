import { definePlugin } from '../../core';

export interface InkPoint {
  readonly pressure?: number;
  readonly x: number;
  readonly y: number;
}

export interface InkStroke {
  readonly color: string;
  readonly id: string;
  readonly points: readonly InkPoint[];
  readonly width: number;
}

/**
 * Zero-DOM SVG path serializer for ink strokes.
 */
export function strokeToSvgPath(points: readonly InkPoint[]): string {
  if (points.length === 0) return '';
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i += 1) {
    d += ` L ${points[i].x} ${points[i].y}`;
  }
  return d;
}

export const InkPlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    return {
      listStrokes: (canvasId: string): InkStroke[] => {
        const recs = ed.read.records();
        const key = `ink:${canvasId}`;
        const col = Object.hasOwn(recs, key) ? recs[key] : {};
        return Object.values(col) as InkStroke[];
      },
      toSvgPath: strokeToSvgPath,
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      addStroke: (canvasId: string, stroke: InkStroke) => {
        ed.tx((tx) => {
          tx.setRecord(`ink:${canvasId}`, stroke.id, stroke);
        });
      },
      removeStroke: (canvasId: string, strokeId: string) => {
        ed.tx((tx) => {
          tx.deleteRecord(`ink:${canvasId}`, strokeId);
        });
      },
    };
  },
  dom: {
    element: () => ({
      attrs: { 'data-foreign-surface': 'foreign-widget' },
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  key: 'ink',
  node: { type: 'ink', void: true },
  renderStatic: () => '<figure data-ink-canvas="true"></figure>',
});
