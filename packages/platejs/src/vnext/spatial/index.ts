export interface SpatialRect {
  readonly height: number;
  readonly id: string;
  readonly width: number;
  readonly x: number;
  readonly y: number;
  readonly zIndex?: number;
}

export interface SpatialViewport {
  readonly height: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export function rectsIntersect(a: SpatialRect, b: SpatialRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export class SpatialIndex {
  private readonly items = new Map<string, SpatialRect>();

  upsert(rect: SpatialRect): void {
    this.items.set(rect.id, rect);
  }

  remove(id: string): void {
    this.items.delete(id);
  }

  queryViewport(viewport: SpatialViewport): SpatialRect[] {
    const box: SpatialRect = {
      height: viewport.height / Math.max(0.01, viewport.zoom),
      id: '__vp__',
      width: viewport.width / Math.max(0.01, viewport.zoom),
      x: viewport.x,
      y: viewport.y,
    };
    const hits: SpatialRect[] = [];
    for (const item of this.items.values()) {
      if (rectsIntersect(item, box)) hits.push(item);
    }
    return hits;
  }

  hitTest(x: number, y: number): SpatialRect | null {
    let best: SpatialRect | null = null;
    let bestZ = Number.NEGATIVE_INFINITY;
    for (const item of this.items.values()) {
      if (
        x >= item.x &&
        x <= item.x + item.width &&
        y >= item.y &&
        y <= item.y + item.height
      ) {
        const z = item.zIndex ?? 0;
        if (z >= bestZ) {
          best = item;
          bestZ = z;
        }
      }
    }
    return best;
  }
}
