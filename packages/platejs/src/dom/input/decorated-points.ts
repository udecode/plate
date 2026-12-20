import type { Path, Point } from '../../core';
import {
  clampOffset,
  ATTR_DECORATED_CONTENT,
  ATTR_DECORATION_WIDGET,
  ATTR_DECORATION_REPLACE,
  ATTR_LEAF_SLICE,
  getAttr,
  hasAttr,
} from '../dom-tree';
import { findEnclosingBlockEl } from '../input-helpers';
import { decoratedPoints } from './points';

const ATTR_LEAF_REL_PATH = 'data-editor-leaf-rel-path';

function parseSliceRange(raw: string | null): readonly [number, number] | null {
  if (!raw) return null;
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const start = Number(raw.slice(0, colon));
  const end = Number(raw.slice(colon + 1));
  return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
}

function parseRelPath(raw: string | null): Path {
  if (!raw) return [0];
  const parts = raw.split(',').map(Number);
  return parts.length > 0 && parts.every(Number.isFinite) ? parts : [0];
}

const toDecoratedDOMPoint = (
  decoratedRoot: HTMLElement,
  relPath: Path,
  offset: number,
  preferAfterBoundary = false
): readonly [Node, number] | null => {
  const relKey = relPath.join(',');
  const slices = Array.from(
    decoratedRoot.querySelectorAll<HTMLElement>(`[${ATTR_LEAF_SLICE}]`)
  ).filter((el) => (el.getAttribute(ATTR_LEAF_REL_PATH) ?? '0') === relKey);
  let bestFallback: readonly [Node, number] | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < slices.length; i += 1) {
    const sliceEl = slices[i];
    const bounds = parseSliceRange(sliceEl.getAttribute(ATTR_LEAF_SLICE));
    if (!bounds) continue;
    const [start, end] = bounds;
    const tn = sliceEl.ownerDocument
      .createTreeWalker(sliceEl, NodeFilter.SHOW_TEXT)
      .nextNode() as Text | null;
    if (offset >= start && offset <= end) {
      if (preferAfterBoundary && offset === end && i + 1 < slices.length) {
        const nextBounds = parseSliceRange(
          slices[i + 1].getAttribute(ATTR_LEAF_SLICE)
        );
        if (nextBounds && nextBounds[0] === end) continue;
      }
      return tn ? [tn, clampOffset(offset - start, tn.length)] : [sliceEl, 0];
    }
    const dist = offset < start ? start - offset : offset - end;
    if (dist < bestDist) {
      bestDist = dist;
      const clamped = offset < start ? 0 : tn ? tn.data.length : 0;
      bestFallback = tn ? [tn, clamped] : [sliceEl, 0];
    }
  }
  return bestFallback;
};

/** Maps an offset inside a decorated leaf slice back to its model point. */
export function resolveDecoratedDOMPoint(
  editable: HTMLElement,
  node: Node | null,
  offset: number
): Point | null {
  if (!node || !editable.contains(node)) return null;
  const startEl =
    node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
  if (!startEl) return null;
  const decoratedRoot = startEl.closest<HTMLElement>(
    `[${ATTR_DECORATED_CONTENT}="true"]`
  );
  if (!decoratedRoot || !editable.contains(decoratedRoot)) return null;
  const index = findEnclosingBlockEl(editable, decoratedRoot)?.__edBlockIdx;
  if (index === undefined) return null;
  const target =
    node === decoratedRoot
      ? decoratedRoot.childNodes[
          Math.min(offset, decoratedRoot.childNodes.length - 1)
        ]
      : startEl;
  if (!target || target.nodeType !== 1) return null;
  const part = (target as HTMLElement).closest<HTMLElement>(
    `[${ATTR_LEAF_SLICE}],[${ATTR_DECORATION_REPLACE}],[${ATTR_DECORATION_WIDGET}]`
  );
  if (!part || !decoratedRoot.contains(part)) return null;
  const path = [index, ...parseRelPath(getAttr(part, ATTR_LEAF_REL_PATH))];
  const end =
    node === decoratedRoot ? offset >= node.childNodes.length : offset > 0;
  const range = parseSliceRange(getAttr(part, ATTR_LEAF_SLICE));
  if (range) {
    const [a, b] = range;
    return {
      path,
      offset:
        node.nodeType === 3
          ? Math.max(a, Math.min(b, a + offset))
          : end
            ? b
            : a,
    };
  }
  const value = Number(
    getAttr(
      part,
      hasAttr(part, ATTR_DECORATION_WIDGET)
        ? 'data-editor-decoration-offset'
        : end
          ? 'data-editor-replace-end'
          : 'data-editor-replace-start'
    )
  );
  return Number.isFinite(value) ? { path, offset: value } : null;
}

const mapping = {
  fromDOM: resolveDecoratedDOMPoint,
  toDOM: toDecoratedDOMPoint,
};

/** The inline overlay owns the slice offsets until its DOM is detached. */
export function bindDecoratedPoints(host: HTMLElement) {
  const editable = host.closest<HTMLElement>('[data-editor="true"]');
  const block = editable && findEnclosingBlockEl(editable, host);
  if (!block) return undefined;
  decoratedPoints.set(block, mapping);
  return () => {
    decoratedPoints.delete(block);
  };
}
