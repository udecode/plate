import { isTextNode, type Point } from '../../../core';
import { fromDOMPoint } from '../../../dom';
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
    const rects = collectBlockTextClientRects(bestEl);
    if (rects.length) {
      let nearest = rects[0];
      let maxBottom = -Infinity;
      for (const r of rects) {
        if (r.bottom > maxBottom) maxBottom = r.bottom;
        if (
          Math.abs(r.top + r.height / 2 - y) <
          Math.abs(nearest.top + nearest.height / 2 - y)
        ) {
          nearest = r;
        }
      }
      const cy = nearest.top + nearest.height / 2;
      let left = Infinity;
      let right = -Infinity;
      for (const r of rects) {
        if (Math.abs(r.top + r.height / 2 - cy) <= 6) {
          left = Math.min(left, r.left);
          right = Math.max(right, r.right);
        }
      }
      if (Number.isFinite(left) && Number.isFinite(right)) {
        if (x > left + 1 && x < right - 1) {
          const raw = probePointAtCoords(env, x, y, idx);
          if (raw?.path[0] === idx) return raw;
        }
        if (x >= right - 1) {
          if (cy >= maxBottom - 10) {
            const last = getBlockLastPoint(editor, idx, normViewRoot);
            if (last) return last;
          }
          const rt = probePointAtCoords(env, right - 1, cy, idx);
          if (rt?.path[0] === idx) return rt;
        }
        const linePt = probePointAtCoords(
          env,
          Math.max(left + 1, Math.min(x, right - 1)),
          cy,
          idx
        );
        if (linePt?.path[0] === idx) return linePt;
      }
    }
  }
  return probePointAtCoords(env, x, y);
}

function groupVisualLines(blockEl: HTMLElement) {
  const lines: Array<{
    bottom: number;
    cy: number;
    left: number;
    right: number;
    top: number;
  }> = [];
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

function measureTextOffsetOnLine(
  doc: Document,
  textNode: globalThis.Text,
  off: number,
  targetCy: number
) {
  const len = textNode.data.length;
  try {
    const r = doc.createRange();
    r.setStart(textNode, off);
    r.collapse(true);
    const c = r.getClientRects()[0] ?? r.getBoundingClientRect();
    if (c && (c.height || c.width)) {
      const cy = c.top + c.height / 2;
      if (Math.abs(cy - targetCy) <= 6) return { cy, left: c.left };
      if (off < len) {
        r.setStart(textNode, off);
        r.setEnd(textNode, off + 1);
        const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
        if (
          ch &&
          (ch.height || ch.width) &&
          Math.abs(ch.top + ch.height / 2 - targetCy) <= 6
        ) {
          return { cy: ch.top + ch.height / 2, left: ch.left };
        }
      }
      return { cy, left: c.left };
    }
    if (off < len) {
      r.setStart(textNode, off);
      r.setEnd(textNode, off + 1);
      const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
      if (ch && (ch.height || ch.width)) {
        return { cy: ch.top + ch.height / 2, left: ch.left };
      }
    } else if (len > 0) {
      r.setStart(textNode, len - 1);
      r.setEnd(textNode, len);
      const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
      if (ch && (ch.height || ch.width)) {
        return { cy: ch.top + ch.height / 2, left: ch.right };
      }
    }
  } catch {
    // Ignore range measurement failures.
  }
  return null;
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
  const total = editor.read.blockCount(normViewRoot);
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
      const curY = curRect.top + curRect.height / 2;
      let curLineIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < lines.length; i += 1) {
        const d = Math.abs(lines[i].cy - curY);
        if (d < bestD) {
          bestD = d;
          curLineIdx = i;
        }
      }
      const nextLine = lines[curLineIdx + (down ? 1 : -1)];
      if (nextLine) {
        const same = probeInBlock(
          env,
          Math.max(nextLine.left + 1, Math.min(caretX, nextLine.right - 1)),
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
        Math.max(targetLine.left + 1, Math.min(caretX, targetLine.right - 1)),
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
  const leaf = fb ? editor.read.node(fb.path, normViewRoot) : null;
  const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
  return fb
    ? {
        point: {
          offset: Math.max(0, Math.min(curPt.offset, maxOff)),
          path: fb.path,
        },
        x: caretX,
      }
    : null;
}
