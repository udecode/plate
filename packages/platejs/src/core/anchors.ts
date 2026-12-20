import { cloneValue } from './clone';
import { isCrossRootMovedPath, mapPoint } from './step-mapping';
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
  anchor: Point | null;
  focus: Point | null | undefined;
  root?: string;
}

function invalidate(entry: AnchorEntry) {
  entry.anchor = null;
  entry.focus = null;
}

function mapEntry(entry: AnchorEntry, step: Step): boolean {
  const { anchor, focus, root } = entry;
  if (!anchor || focus === null) return false;
  const moved = isCrossRootMovedPath(anchor.path, step, root);
  if (focus && moved !== isCrossRootMovedPath(focus.path, step, root)) {
    return false;
  }
  entry.anchor = mapPoint(anchor, step, root);
  if (focus) entry.focus = mapPoint(focus, step, root);
  if (!entry.anchor || entry.focus === null) return false;
  if (moved && step.kind === 'moveNode') entry.root = step.toRoot;
  return true;
}

/** Session-owned registry updating point and range anchors on commit. */
export class AnchorRegistry {
  private nextId = 1;
  private readonly entries = new Map<number, AnchorEntry>();

  private register<T>(
    anchor: Point,
    focus: Point | null | undefined,
    root: string | undefined,
    read: (entry: AnchorEntry) => T
  ) {
    const id = this.nextId;
    this.nextId += 1;
    const entry: AnchorEntry = {
      anchor: cloneValue(anchor),
      focus: focus && cloneValue(focus),
      root,
    };
    this.entries.set(id, entry);
    return {
      destroy: () => {
        invalidate(entry);
        this.entries.delete(id);
      },
      id,
      read: () => read(entry),
      get root() {
        return entry.root;
      },
    };
  }

  createPoint(point: Point, root?: string): AnchorHandle {
    return this.register(point, undefined, root, (entry) =>
      entry.anchor ? cloneValue(entry.anchor) : null
    );
  }

  createRange(anchor: Point, focus: Point, root?: string): RangeAnchorHandle {
    return this.register(anchor, focus ?? null, root, (entry) =>
      entry.anchor && entry.focus
        ? { anchor: cloneValue(entry.anchor), focus: cloneValue(entry.focus) }
        : null
    );
  }

  mapSteps(steps: readonly Step[]): void {
    if (!this.entries.size) return;
    for (const step of steps) {
      for (const [id, entry] of this.entries) {
        if (mapEntry(entry, step)) continue;
        invalidate(entry);
        this.entries.delete(id);
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      invalidate(entry);
    }
    this.entries.clear();
  }
}
