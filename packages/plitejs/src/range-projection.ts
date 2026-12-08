import { childAtPathIndex, rootNodesOf } from './core/change/document-index';
import type {
  Descendant,
  EditorSnapshot,
  NodeKey,
  Path,
  Range,
} from './interfaces';
import { NodeApi } from './interfaces/node';
import { PathApi } from './interfaces/path';
import { RangeApi } from './interfaces/range';

export type ProjectedRangeSegment = Readonly<{
  path: Path;
  key: NodeKey;
  start: number;
  end: number;
}>;

// One result bounds retained queries per immutable historical snapshot.
const lastProjection = new WeakMap<
  EditorSnapshot,
  { range: Range; segments: readonly ProjectedRangeSegment[] }
>();

const getDescendantInRoot = (
  children: ReturnType<typeof rootNodesOf<Descendant, 'children'>>,
  path: Path
): Descendant | null => {
  if (path.length === 0) return null;
  let node: Descendant | null = childAtPathIndex(children, path[0]) ?? null;

  for (let i = 1; i < path.length; i += 1) {
    if (!node || !NodeApi.isElement(node)) return null;
    node = node.children[path[i]] ?? null;
  }

  return node;
};

export const projectRangeInSnapshot = (
  snapshot: EditorSnapshot,
  range: Range
): readonly ProjectedRangeSegment[] => {
  const cached = lastProjection.get(snapshot);
  if (cached && RangeApi.equals(cached.range, range)) return cached.segments;
  const [start, end] = RangeApi.edges(range);
  const children = rootNodesOf(snapshot, 'children');

  for (const point of [start, end]) {
    const node = getDescendantInRoot(children, point.path);

    if (!NodeApi.isText(node)) {
      throw new Error('Cannot project a range outside the committed snapshot');
    }
    if (point.offset < 0 || point.offset > node.text.length) {
      throw new Error(
        `Point offset ${
          point.offset
        } is outside text bounds for ${point.path.join('.')}`
      );
    }
  }

  const segments: ProjectedRangeSegment[] = [];
  const fromTop = start.path[0] ?? 0;
  const toTop = Math.min(end.path[0] ?? fromTop, children.length - 1);

  for (let topIndex = fromTop; topIndex <= toTop; topIndex += 1) {
    const topNode = childAtPathIndex(children, topIndex);

    if (!topNode) continue;
    for (const [node, relPath] of NodeApi.texts(topNode, {
      from: topIndex === fromTop ? start.path.slice(1) : undefined,
      to: topIndex === toTop ? end.path.slice(1) : undefined,
    })) {
      const path = [topIndex, ...relPath];
      const key = snapshot.index.keyAt(path);

      if (!key) {
        throw new Error(`Missing node key for text path ${path.join('.')}`);
      }

      segments.push(
        Object.freeze({
          key,
          path: Object.freeze(path),
          start: PathApi.equals(path, start.path) ? start.offset : 0,
          end: PathApi.equals(path, end.path) ? end.offset : node.text.length,
        })
      );
    }
  }

  const projected = Object.freeze(segments);
  lastProjection.set(snapshot, {
    range: {
      anchor: { ...range.anchor, path: [...range.anchor.path] },
      focus: { ...range.focus, path: [...range.focus.path] },
    },
    segments: projected,
  });
  return projected;
};
