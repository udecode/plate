import { cloneValue } from './clone';
import { mapPoint } from './steps';
import type { Point, Step } from './types';

export interface AnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => Point | null;
  readonly root?: string;
}

export interface RangeAnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => { readonly anchor: Point; readonly focus: Point } | null;
  readonly root?: string;
}

interface AnchorEntry {
  readonly id: number;
  point: Point | null;
  readonly root?: string;
}

interface RangeAnchorEntry {
  anchor: Point | null;
  focus: Point | null;
  readonly id: number;
  readonly root?: string;
}

export class AnchorRegistry {
  private nextId = 1;
  private readonly points = new Map<number, AnchorEntry>();
  private readonly ranges = new Map<number, RangeAnchorEntry>();

  createPoint(point: Point, root?: string): AnchorHandle {
    const id = this.nextId;
    this.nextId += 1;
    const entry: AnchorEntry = { id, point: cloneValue(point), root };
    this.points.set(id, entry);
    return {
      destroy: () => {
        this.points.delete(id);
      },
      id,
      read: () => (entry.point ? cloneValue(entry.point) : null),
      root,
    };
  }

  createRange(anchor: Point, focus: Point, root?: string): RangeAnchorHandle {
    const id = this.nextId;
    this.nextId += 1;
    const entry: RangeAnchorEntry = {
      anchor: cloneValue(anchor),
      focus: cloneValue(focus),
      id,
      root,
    };
    this.ranges.set(id, entry);
    return {
      destroy: () => {
        this.ranges.delete(id);
      },
      id,
      read: () =>
        entry.anchor && entry.focus
          ? {
              anchor: cloneValue(entry.anchor),
              focus: cloneValue(entry.focus),
            }
          : null,
      root,
    };
  }

  mapSteps(steps: readonly Step[]): void {
    if (this.points.size === 0 && this.ranges.size === 0) return;
    for (const step of steps) {
      for (const entry of this.points.values()) {
        if (entry.point) {
          entry.point = mapPoint(entry.point, step, entry.root);
        }
      }
      for (const entry of this.ranges.values()) {
        if (entry.anchor) {
          entry.anchor = mapPoint(entry.anchor, step, entry.root);
        }
        if (entry.focus) {
          entry.focus = mapPoint(entry.focus, step, entry.root);
        }
      }
    }
  }

  clear(): void {
    this.points.clear();
    this.ranges.clear();
  }
}
