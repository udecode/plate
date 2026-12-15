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
  const valid: InkPoint[] = [];
  for (const pt of points) {
    if (
      pt &&
      typeof pt.x === 'number' &&
      typeof pt.y === 'number' &&
      Number.isFinite(pt.x) &&
      Number.isFinite(pt.y)
    ) {
      valid.push(pt);
    }
  }
  if (valid.length === 0) return '';
  let d = `M ${valid[0].x} ${valid[0].y}`;
  for (let i = 1; i < valid.length; i += 1) {
    d += ` L ${valid[i].x} ${valid[i].y}`;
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
      foreignSurface: 'foreign-widget',
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  key: 'ink',
  node: { type: 'ink', void: true },
  renderStatic: () => '<figure data-ink-canvas="true"></figure>',
});
