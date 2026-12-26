import { isTextNode, type Point, blockCount, nodeGet } from '../../../core';
import { fromDOMPoint } from '../../../dom/input/controller';
import { caretPointFromCoords } from '../../../dom/pointer';
import {
  collectBlockTextClientRects,
  comparePoints,
  getBlockFirstPoint,
  getBlockLastPoint,
  getRootFirstPoint,
  getRootLastPoint,
  isEventOwnedByEditable,
} from '../../../react/plate-view-lazy-shared';
import {
  measureCaretRect,
  type UnmountedBoundaryEnv,
  type UnmountedBoundaryProjection,
} from './unmounted-boundary-types';

function probePointAtCoords(
  env: UnmountedBoundaryEnv,
  x: number,
  y: number,
  hintIdx?: number,
  owned = true
): Point | null {
  const { el } = env.ctx;
  const hit = caretPointFromCoords(env.doc, x, y);
  return hit &&
    el.contains(hit.node) &&
    (!owned || isEventOwnedByEditable(el, hit.node))
    ? fromDOMPoint(el, env.getBlock, hit.node, hit.offset, hintIdx)
    : null;
}

const clampNum = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(v, hi));

type VisualLine = {
  bottom: number;
  cy: number;
  left: number;
  right: number;
  top: number;
};

function groupVisualLines(blockEl: HTMLElement): VisualLine[] {
  const lines: VisualLine[] = [];
  for (const r of collectBlockTextClientRects(blockEl)) {
    const cy = r.top + r.height / 2;
    const hit = lines.find((l) => Math.abs(l.cy - cy) <= 6);
    if (hit) {
      hit.left = Math.min(hit.left, r.left);
      hit.right = Math.max(hit.right, r.right);
      hit.top = Math.min(hit.top, r.top);
      hit.bottom = Math.max(hit.bottom, r.bottom);
      hit.cy = (hit.top + hit.bottom) / 2;
    } else {
      lines.push({
        bottom: r.bottom,
        cy,
        left: r.left,
        right: r.right,
        top: r.top,
      });
    }
  }
  lines.sort((a, b) => a.top - b.top);
  return lines;
}

function nearestLineIndex(lines: readonly VisualLine[], y: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < lines.length; i += 1) {
    const d = Math.abs(lines[i].cy - y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export function resolveCoordsToPoint(
  env: UnmountedBoundaryEnv,
  x: number,
  y: number
): Point | null {
  const { editor, el, normViewRoot } = env.ctx;
  let bestEl: (HTMLElement & { __edBlockIdx?: number }) | null = null;
  let bestDist = Infinity;
  for (const ch of el.children as unknown as Iterable<
    HTMLElement & { __edBlockIdx?: number }
  >) {
    if (typeof ch.__edBlockIdx !== 'number') continue;
    const r = ch.getBoundingClientRect();
    if (!r.height && !r.width) continue;
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < bestDist) {
      bestDist = d;
      bestEl = ch;
      if (d === 0) break;
    }
  }
  const idx = bestEl?.__edBlockIdx;
  if (bestEl && typeof idx === 'number') {
    const lines = groupVisualLines(bestEl);
    if (lines.length) {
      const line = lines[nearestLineIndex(lines, y)];
      const maxBottom = lines.reduce(
        (m, l) => Math.max(m, l.bottom),
        -Infinity
      );
      if (x > line.left + 1 && x < line.right - 1) {
        const raw = probePointAtCoords(env, x, y, idx);
        if (raw?.path[0] === idx) return raw;
      }
      if (x >= line.right - 1) {
        if (line.cy >= maxBottom - 10) {
          const last = getBlockLastPoint(editor, idx, normViewRoot);
          if (last) return last;
        }
        const rt = probePointAtCoords(env, line.right - 1, line.cy, idx);
        if (rt?.path[0] === idx) return rt;
      }
      const linePt = probePointAtCoords(
        env,
        clampNum(x, line.left + 1, line.right - 1),
        line.cy,
        idx
      );
      if (linePt?.path[0] === idx) return linePt;
    }
  }
  return probePointAtCoords(env, x, y);
}

function measureTextOffsetOnLine(
  doc: Document,
  textNode: globalThis.Text,
  off: number,
  targetCy: number
) {
  const len = textNode.data.length;
  try {
    const r = doc.createRange();
    const box = (s: number, e: number) => {
      r.setStart(textNode, s);
      if (e === s) r.collapse(true);
      else r.setEnd(textNode, e);
      const c = r.getClientRects()[0] ?? r.getBoundingClientRect();
      return c && (c.height || c.width) ? c : null;
    };
    const cyOf = (rect: DOMRect) => rect.top + rect.height / 2;
    const c = box(off, off);
    if (c) {
      const cy = cyOf(c);
      if (Math.abs(cy - targetCy) <= 6) return { cy, left: c.left };
      const ch = off < len ? box(off, off + 1) : null;
      if (ch && Math.abs(cyOf(ch) - targetCy) <= 6) {
        return { cy: cyOf(ch), left: ch.left };
      }
      return { cy, left: c.left };
    }
    const ch =
      off < len ? box(off, off + 1) : len > 0 ? box(len - 1, len) : null;
    return ch ? { cy: cyOf(ch), left: off < len ? ch.left : ch.right } : null;
  } catch {
    return null;
  }
}

function probeInBlock(
  env: UnmountedBoundaryEnv,
  x: number,
  targetLine: { readonly cy: number },
  blockEl: HTMLElement,
  blockIdx: number
): Point | null {
  const direct = probePointAtCoords(env, x, targetLine.cy, blockIdx, false);
  if (direct?.path[0] === blockIdx) return direct;
  let bestDist = Infinity;
  let bestNode: globalThis.Text | null = null;
  let bestOffset = 0;

  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const tn = node as globalThis.Text;
      const len = tn.data.length;
      if (!len) return;
      let onLine = false;
      try {
        const r = env.doc.createRange();
        r.selectNodeContents(tn);
        for (const rect of r.getClientRects()) {
          if (
            (rect.height || rect.width) &&
            Math.abs(rect.top + rect.height / 2 - targetLine.cy) <= 6
          ) {
            onLine = true;
            break;
          }
        }
      } catch {
        return;
      }
      if (!onLine) return;
      let lo = 0;
      let hi = len;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const m = measureTextOffsetOnLine(env.doc, tn, mid, targetLine.cy);
        if (!m) break;
        if (m.cy < targetLine.cy - 6) lo = mid + 1;
        else if (m.cy > targetLine.cy + 6) hi = mid - 1;
        else {
          const dist = Math.abs(m.left - x);
          if (dist < bestDist) {
            bestDist = dist;
            bestNode = tn;
            bestOffset = mid;
          }
          if (m.left < x) lo = mid + 1;
          else hi = mid - 1;
        }
      }
      return;
    }
    if (node.nodeType === 1) {
      const nodeEl = node as HTMLElement;
      if (
        nodeEl.getAttribute('data-editor') === 'true' ||
        nodeEl.hasAttribute('data-foreign-surface')
      ) {
        return;
      }
      for (const ch of nodeEl.childNodes) walk(ch);
    }
  };
  walk(blockEl);
  if (!bestNode) return null;
  const pt = fromDOMPoint(
    env.ctx.el,
    env.getBlock,
    bestNode,
    bestOffset,
    blockIdx
  );
  return pt?.path[0] === blockIdx ? pt : null;
}

export function stepVertical(
  env: UnmountedBoundaryEnv,
  projection: UnmountedBoundaryProjection,
  curPt: Point,
  down: boolean,
  prefX: number | null
): { readonly point: Point; readonly x: number | null } | null {
  const { editor, handle, normViewRoot } = env.ctx;
  const total = blockCount(editor, normViewRoot);
  if (!total) return null;
  const curIdx = curPt.path[0] ?? 0;
  const curDom = projection.resolveMountedDOM(curPt);
  const curRect = curDom
    ? measureCaretRect(env.doc, curDom[0], curDom[1])
    : null;
  const caretX = prefX ?? curRect?.left ?? null;
  const curBlockEl = handle.getBlockElement(curIdx);
  if (curBlockEl && curRect && caretX !== null) {
    const lines = groupVisualLines(curBlockEl);
    if (lines.length > 1) {
      const nextLine =
        lines[
          nearestLineIndex(lines, curRect.top + curRect.height / 2) +
            (down ? 1 : -1)
        ];
      if (nextLine) {
        const same = probeInBlock(
          env,
          clampNum(caretX, nextLine.left + 1, nextLine.right - 1),
          nextLine,
          curBlockEl,
          curIdx
        );
        if (
          same?.path[0] === curIdx &&
          (down
            ? comparePoints(same, curPt) > 0
            : comparePoints(same, curPt) < 0)
        ) {
          return { point: same, x: caretX };
        }
      }
    }
  }
  const nextIdx = curIdx + (down ? 1 : -1);
  if (nextIdx < 0 || nextIdx >= total) {
    const pt = (down ? getRootLastPoint : getRootFirstPoint)(
      editor,
      normViewRoot
    );
    return pt ? { point: pt, x: caretX } : null;
  }
  if (!handle.getBlockElement(nextIdx)) env.revealBlock(nextIdx);
  const nextEl = handle.getBlockElement(nextIdx);
  if (nextEl && caretX !== null) {
    const lines = groupVisualLines(nextEl);
    const targetLine = down ? lines[0] : (lines.at(-1) ?? lines[0]);
    if (targetLine) {
      if (caretX >= targetLine.right - 1 && !down) {
        const last = getBlockLastPoint(editor, nextIdx, normViewRoot);
        if (last) return { point: last, x: caretX };
      }
      if (caretX <= targetLine.left + 1 && down) {
        const first = getBlockFirstPoint(editor, nextIdx, normViewRoot);
        if (first) return { point: first, x: caretX };
      }
      const hit = probeInBlock(
        env,
        clampNum(caretX, targetLine.left + 1, targetLine.right - 1),
        targetLine,
        nextEl,
        nextIdx
      );
      if (hit?.path[0] === nextIdx) return { point: hit, x: caretX };
    }
  }
  const fb = (down ? getBlockFirstPoint : getBlockLastPoint)(
    editor,
    nextIdx,
    normViewRoot
  );
  const leaf = fb ? nodeGet(editor, fb.path, normViewRoot) : null;
  const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
  return fb
    ? {
        point: { offset: clampNum(curPt.offset, 0, maxOff), path: fb.path },
        x: caretX,
      }
    : null;
}
