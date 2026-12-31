import {
  type AABB,
  type Vec2,
  aabbContains,
  aabbEquals,
  boundsOf,
  aabbExpand,
  isFiniteAabb,
  polygonBounds,
  polygonMatches,
  segmentIntersectsAabb,
} from './geometry';

type Entry<T> = { id: T; bounds: AABB };
type Filter<T, P extends unknown[]> = {
  hitTest?: (id: T, ...args: [...P, AABB]) => boolean;
  mode?: 'intersect' | 'contain';
  tolerance?: number;
};
const check = (box: AABB) => {
  if (!isFiniteAabb(box)) throw new RangeError('Invalid spatial bounds');
};

// Each binary node occupies four links. Leaves hold a contiguous run of exact
// rectangles so a viewport scan needs no entry lookups or per-shape tree traversal.
const capacity = 12;
const pad = 18;
function copy({ minX, minY, maxX, maxY }: AABB) {
  return { minX, minY, maxX, maxY };
}
type Slot<T> = Entry<T> & { at: number; node: number };

export function createSpatialTree<T = string>(_options?: {
  maxEntries?: number;
}) {
  let index = new Map<T, Slot<T>>();
  const ids: Array<T | undefined> = [];
  let root = 0;
  let free = 0;
  let used = 0;
  let links = new Int32Array(128);
  let boxes = new Float64Array(128);
  let rects = new Float64Array(128 * capacity);
  // AVL height stays below 64 for every addressable Int32Array node.
  const stack = new Int32Array(64);

  function reserve(length: number) {
    if (length <= links.length) return;
    const next = new Int32Array(length);
    const bounds = new Float64Array(length);
    const data = new Float64Array(length * capacity);
    next.set(links);
    bounds.set(boxes);
    data.set(rects);
    links = next;
    boxes = bounds;
    rects = data;
  }

  function allocate() {
    let i = free;
    if (i) free = links[i];
    else {
      used += 4;
      i = used;
      if (i === links.length) reserve(i * 2);
    }
    links.fill(0, i, i + 4);
    return i;
  }

  function release(i: number) {
    links[i] = free;
    free = i;
  }

  function replace(parent: number, child: number, next: number) {
    if (!parent) root = next;
    else links[links[parent] === child ? parent : parent + 1] = next;
    links[next + 2] = parent;
  }

  function join(i: number, a: number, b: number) {
    links[i] = a;
    links[i + 1] = b;
    links[a + 2] = i;
    links[b + 2] = i;
    links[i + 3] = 1 + Math.max(links[a + 3], links[b + 3]);
    boxes[i] = Math.min(boxes[a], boxes[b]);
    boxes[i + 1] = Math.min(boxes[a + 1], boxes[b + 1]);
    boxes[i + 2] = Math.max(boxes[a + 2], boxes[b + 2]);
    boxes[i + 3] = Math.max(boxes[a + 3], boxes[b + 3]);
  }

  function refit(start: number) {
    let i = start;
    while (i) {
      const a = links[i];
      const b = links[i + 1];
      const skew = links[a + 3] - links[b + 3];
      const parent = links[i + 2];
      if (Math.abs(skew) > 1) {
        const high = skew > 0 ? a : b;
        const low = skew > 0 ? b : a;
        const x = links[high];
        const y = links[high + 1];
        const left = links[x + 3] > links[y + 3];
        replace(parent, i, high);
        join(i, low, left ? y : x);
        join(high, i, left ? x : y);
      } else join(i, a, b);
      i = parent;
    }
  }

  function remove(id: T, move = false) {
    const slot = index.get(id);
    if (!slot) return false;
    const { node: i, at } = slot;
    const end = links[i + 1] - 4;
    links[i + 1] = end;
    if (end !== at) {
      const last = ids[end / 4] as T;
      ids[at / 4] = last;
      const moved = index.get(last);
      if (moved) moved.at = at;
      rects.copyWithin(at, end, end + 4);
    }
    ids[end / 4] = undefined;
    if (end === i * capacity) {
      const p = links[i + 2];
      if (p) {
        const grand = links[p + 2];
        replace(grand, p, links[p] === i ? links[p + 1] : links[p]);
        release(p);
        refit(grand);
      } else root = 0;
      release(i);
    } else {
      // Shrink the old leaf after a relocation so it cannot cover abandoned space forever.
      const start = i * capacity;
      for (let j = start; j < end; j += 4) include(i, j, 0);
      refit(links[i + 2]);
    }
    return move || index.delete(id);
  }

  function write(at: number, { minX, minY, maxX, maxY }: AABB) {
    rects[at] = minX;
    rects[at + 1] = minY;
    rects[at + 2] = maxX;
    rects[at + 3] = maxY;
  }
  function growth(i: number, b: AABB) {
    return (
      Math.max(0, boxes[i] - b.minX) +
      Math.max(0, boxes[i + 1] - b.minY) +
      Math.max(0, b.maxX - boxes[i + 2]) +
      Math.max(0, b.maxY - boxes[i + 3])
    );
  }
  function add(i: number, slot: Slot<T>, padding: number) {
    const start = i * capacity;
    const at = links[i + 1] || start;
    slot.node = i;
    slot.at = at;
    links[i + 1] = at + 4;
    ids[at / 4] = slot.id;
    write(at, slot.bounds);
    include(i, at, padding);
  }
  function include(i: number, at: number, padding: number) {
    if (at === i * capacity) {
      boxes[i] = Infinity;
      boxes[i + 1] = Infinity;
      boxes[i + 2] = -Infinity;
      boxes[i + 3] = -Infinity;
    }
    boxes[i] = Math.min(boxes[i], rects[at] - padding);
    boxes[i + 1] = Math.min(boxes[i + 1], rects[at + 1] - padding);
    boxes[i + 2] = Math.max(boxes[i + 2], rects[at + 2] + padding);
    boxes[i + 3] = Math.max(boxes[i + 3], rects[at + 3] + padding);
  }
  function update(id: T, bounds: AABB) {
    check(bounds);
    const slot = index.get(id);
    if (slot) {
      const { at, node } = slot;
      if (aabbEquals(slot.bounds, bounds)) return false;
      if (!growth(node, bounds)) {
        write(at, bounds);
        slot.bounds = copy(bounds);
        return true;
      }
      remove(id, true);
    }
    const next = { id, bounds: copy(bounds), node: 0, at: 0 };
    index.set(id, next);
    let sibling = root;
    while (links[sibling]) {
      const a = links[sibling];
      const b = links[sibling + 1];
      sibling = growth(a, bounds) < growth(b, bounds) ? a : b;
    }
    if (sibling && links[sibling + 1] < (sibling + 4) * capacity) {
      add(sibling, next, pad);
      refit(links[sibling + 2]);
    } else {
      const i = allocate();
      add(i, next, pad);
      if (!root) root = i;
      else {
        const p = allocate();
        replace(links[sibling + 2], sibling, p);
        join(p, sibling, i);
        refit(links[p + 2]);
      }
    }
    return true;
  }
  function queryViewport({ minX, minY, maxX, maxY }: AABB, out: T[] = []) {
    const nodes = links;
    const areas = boxes;
    const data = rects;
    let count = 0;
    let sp = root ? 1 : 0;
    stack[0] = root;
    while (sp > 0) {
      sp -= 1;
      const i = stack[sp];
      if (
        areas[i] > maxX ||
        areas[i + 2] < minX ||
        areas[i + 1] > maxY ||
        areas[i + 3] < minY
      ) {
        continue;
      }
      if (nodes[i]) {
        stack[sp] = nodes[i];
        stack[sp + 1] = nodes[i + 1];
        sp += 2;
      } else {
        const end = nodes[i + 1];
        for (let j = i * capacity; j < end; j += 4) {
          if (
            data[j] <= maxX &&
            data[j + 2] >= minX &&
            data[j + 1] <= maxY &&
            data[j + 3] >= minY
          ) {
            out[count] = ids[j / 4] as T;
            count += 1;
          }
        }
      }
    }
    out.length = count;
    return out;
  }

  function load(items: Iterable<Entry<T>>) {
    const input = new Map<T, Slot<T>>();
    for (const { id, bounds } of items) {
      check(bounds);
      input.set(id, { id, bounds: copy(bounds), node: 0, at: 0 });
    }
    index = input;
    root = 0;
    used = 0;
    free = 0;
    ids.length = 0;
    const sorted = [...input.values()].sort(
      (a, b) => a.bounds.minX - b.bounds.minX
    );
    const n = sorted.length;
    if (!n) return;
    const width =
      capacity * 2 ** Math.floor(Math.log2(Math.max(1, n / capacity)) / 2);
    const nodes: number[] = [];
    reserve(Math.ceil(n / capacity) * 8);
    for (let i = 0; i < n; i += width) {
      const strip = sorted
        .slice(i, i + width)
        .sort((a, b) => a.bounds.minY - b.bounds.minY);
      for (let j = 0; j < strip.length; j += capacity) {
        const leaf = allocate();
        nodes.push(leaf);
        for (let k = j; k < Math.min(j + capacity, strip.length); k += 1) {
          add(leaf, strip[k], 0);
        }
      }
    }
    function pack(start: number, end: number): number {
      if (end - start === 1) return nodes[start];
      const mid = (start + end) >>> 1;
      const parent = allocate();
      join(parent, pack(start, mid), pack(mid, end));
      return parent;
    }
    root = pack(0, nodes.length);
  }
  function get(id: T) {
    const bounds = index.get(id)?.bounds;
    return bounds && Object.freeze(bounds);
  }
  function* entries() {
    for (const { id, bounds } of index.values()) {
      yield { id, bounds: Object.freeze(bounds) };
    }
  }
  function clone(): ReturnType<typeof createSpatialTree<T>> {
    const tree = createSpatialTree<T>();
    tree.load(entries());
    return tree;
  }
  function select(area: AABB, test: (id: T, box: AABB) => boolean) {
    const hits = queryViewport(area);
    let count = 0;
    for (const id of hits) {
      const box = get(id);
      if (box && test(id, box)) {
        hits[count] = id;
        count += 1;
      }
    }
    hits.length = count;
    return hits;
  }
  return {
    get size() {
      return index.size;
    },
    has: (id: T) => index.has(id),
    get,
    entries,
    clone,
    snapshot: () => {
      const {
        clear: _clear,
        load: _load,
        update: _update,
        insert: _insert,
        remove: _remove,
        snapshot: _snapshot,
        ...read
      } = clone();
      return Object.freeze(read);
    },
    clear: () => load([]),
    load,
    update,
    queryViewport,
    insert: (id: T, box: AABB) => {
      update(id, box);
    },
    remove: (id: T) => remove(id),
    bounds: () =>
      index.size ? boundsOf(index.values(), (slot) => slot.bounds) : null,
    queryMarquee(area: AABB, opts?: { mode?: 'contain' | 'intersect' }) {
      return opts?.mode === 'contain'
        ? select(area, (_, b) => aabbContains(area, b))
        : queryViewport(area);
    },
    queryPoint(p: Vec2, opts?: Filter<T, [Vec2]>) {
      const r = Math.max(0, opts?.tolerance ?? 0);
      return select(
        { minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r },
        (id, b) => {
          const x = Math.max(0, b.minX - p.x, p.x - b.maxX);
          const y = Math.max(0, b.minY - p.y, p.y - b.maxY);
          return x * x + y * y <= r * r && (opts?.hitTest?.(id, p, b) ?? true);
        }
      );
    },
    querySegment(a: Vec2, b: Vec2, opts?: Filter<T, [Vec2, Vec2]>) {
      const r = Math.max(0, opts?.tolerance ?? 0);
      return select(
        aabbExpand(polygonBounds([a, b]), r),
        (id, box) =>
          segmentIntersectsAabb(a, b, r ? aabbExpand(box, r) : box) &&
          (opts?.hitTest?.(id, a, b, box) ?? true)
      );
    },
    queryLasso(points: readonly Vec2[], opts?: Filter<T, [readonly Vec2[]]>) {
      return points.length < 3
        ? []
        : select(
            polygonBounds(points),
            (id, b) =>
              polygonMatches(points, b, opts?.mode === 'contain') &&
              (opts?.hitTest?.(id, points, b) ?? true)
          );
    },
  };
}
