import { cloneValue, pathEquals, pathIsAncestor } from './clone';
import { mapPoint } from './steps';
import type { Point, Step } from './types';

/** Live document point anchor that tracks edits across commits. */
export interface AnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => Point | null;
  readonly root?: string;
}

/** Live document range anchor tracking anchor and focus points across edits. */
export interface RangeAnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => { readonly anchor: Point; readonly focus: Point } | null;
  readonly root?: string;
}

interface AnchorEntry {
  readonly id: number;
  point: Point | null;
  root?: string;
}

interface RangeAnchorEntry {
  anchor: Point | null;
  focus: Point | null;
  readonly id: number;
  root?: string;
}

/** Session-owned registry updating point and range anchors on commit. */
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
        entry.point = null;
        this.points.delete(id);
      },
      id,
      read: () => (entry.point ? cloneValue(entry.point) : null),
      get root() {
        return entry.root;
      },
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
        entry.anchor = null;
        entry.focus = null;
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
      get root() {
        return entry.root;
      },
    };
  }

  mapSteps(steps: readonly Step[]): void {
    if (this.points.size === 0 && this.ranges.size === 0) return;
    for (const step of steps) {
      for (const [id, entry] of this.points) {
        if (!entry.point) {
          this.points.delete(id);
          continue;
        }
        const movedCrossRoot =
          step.kind === 'moveNode' &&
          step.fromRoot === entry.root &&
          step.fromRoot !== step.toRoot &&
          (pathEquals(entry.point.path, step.from) ||
            pathIsAncestor(step.from, entry.point.path));
        const mapped = mapPoint(entry.point, step, entry.root);
        if (mapped === null) {
          entry.point = null;
          this.points.delete(id);
        } else {
          entry.point = mapped;
          if (movedCrossRoot && step.kind === 'moveNode') {
            entry.root = step.toRoot;
          }
        }
      }
      for (const [id, entry] of this.ranges) {
        if (!entry.anchor || !entry.focus) {
          entry.anchor = null;
          entry.focus = null;
          this.ranges.delete(id);
          continue;
        }
        const anchorMovedCross =
          step.kind === 'moveNode' &&
          step.fromRoot === entry.root &&
          step.fromRoot !== step.toRoot &&
          (pathEquals(entry.anchor.path, step.from) ||
            pathIsAncestor(step.from, entry.anchor.path));
        const focusMovedCross =
          step.kind === 'moveNode' &&
          step.fromRoot === entry.root &&
          step.fromRoot !== step.toRoot &&
          (pathEquals(entry.focus.path, step.from) ||
            pathIsAncestor(step.from, entry.focus.path));
        if (anchorMovedCross !== focusMovedCross) {
          entry.anchor = null;
          entry.focus = null;
          this.ranges.delete(id);
          continue;
        }
        entry.anchor = mapPoint(entry.anchor, step, entry.root);
        entry.focus = mapPoint(entry.focus, step, entry.root);
        if (!entry.anchor || !entry.focus) {
          entry.anchor = null;
          entry.focus = null;
          this.ranges.delete(id);
        } else if (
          anchorMovedCross &&
          focusMovedCross &&
          step.kind === 'moveNode'
        ) {
          entry.root = step.toRoot;
        }
      }
    }
  }

  clear(): void {
    for (const entry of this.points.values()) {
      entry.point = null;
    }
    for (const entry of this.ranges.values()) {
      entry.anchor = null;
      entry.focus = null;
    }
    this.points.clear();
    this.ranges.clear();
  }
}
