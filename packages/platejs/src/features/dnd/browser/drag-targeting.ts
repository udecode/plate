import {
  blockAt,
  childrenGet,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  nodeGet,
  type NodeKey,
  nodeKey,
  type Path,
  pathEquals,
} from '../../../core';
import {
  type DropIndicator,
  getAllMountedViews,
  type MountedViewEntry,
  type ResolvedBlockDropTarget,
} from '../../../dom/drag-registry';
import type { EditorDomElement } from '../../../dom/types';
import {
  BAND_PX,
  type BandHit,
  type Candidate,
  closestHost,
  COLUMN_GROUP_TYPES,
  CONTAINER_BLOCK_TYPES,
  containsColumnTypes,
  type Coords,
  cssPx,
  type DropLevel,
  elAt,
  ELEMENT_HOST_SELECTOR,
  findNodeEntryByKey,
  holdsBlockChildren,
  inRect,
  isBlockElement,
  isClosedDetails,
  isNodeObj,
  isRtl,
  isSameDoc,
  isSameOrInside,
  isVoidBlockNode,
  keyOf,
  PORTAL_CHILD_SEL,
  PREVIEW_STYLE_PROPS,
  resolveColumnContext,
  resolveColumnGroupType,
  type ResolvedNodeEntry,
  SIDE_CLEARANCE_PX,
  STRIP_PX,
  styleOf,
  SUMMARY_TYPES,
  TABLE_CELL_TYPES,
  TABLE_OVERLAY_SELECTOR,
  TABLE_ROW_TYPES,
  TRANSIENT_PREVIEW_ATTRS,
} from './drag-drop-adapters';
import {
  escapeAttrValue,
  readDragOriginX,
  rectOf,
} from './drag-session-runtime';

function nearestByAxis<T>(
  items: readonly T[],
  getRect: (item: T) => DOMRect | null,
  coord: number,
  axis: 'x' | 'y'
): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (const item of items) {
    const r = getRect(item);
    if (!r) continue;
    const lo = axis === 'x' ? r.left : r.top;
    const hi = axis === 'x' ? r.right : r.bottom;
    if (coord >= lo && coord <= hi) return item;
    const d = coord < lo ? lo - coord : coord - hi;
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best;
}

function resolveBlockHostRect(view: MountedViewEntry, idx: number) {
  const rawEl = view.getBlockElement(idx);
  if (!rawEl?.isConnected) return null;
  for (const el of [
    rawEl.querySelector<HTMLElement>(PORTAL_CHILD_SEL),
    rawEl,
    rawEl.querySelector<HTMLElement>(
      '[data-editor-node="element"], [data-dnd-path]'
    ),
  ]) {
    const rect = el ? rectOf(el) : null;
    if (el && rect) return { el, rect };
  }
  return null;
}

export function resolveHostForNode(
  view: MountedViewEntry,
  path: Path,
  key: NodeKey | null
): HTMLElement | null {
  if (key !== null) {
    const esc = escapeAttrValue(String(key));
    const exact = view.editable.querySelector<HTMLElement>(
      `[data-editor-node="element"][data-editor-node-key="${esc}"], [data-editor-node="element"][data-node-key="${esc}"]`
    );
    if (exact?.isConnected) return exact;
    const keyed = view.editable.querySelector<HTMLElement>(
      `[data-editor-node-key="${esc}"]:not([data-editor-node="text"]), [data-node-key="${esc}"]:not([data-editor-node="text"]), [data-widget-key="${esc}"]`
    );
    if (keyed?.isConnected) {
      const portalChild =
        keyed.querySelector<HTMLElement>(PORTAL_CHILD_SEL) ??
        keyed.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"] [data-editor-node="element"]'
        );
      return portalChild && rectOf(portalChild) && !rectOf(keyed)
        ? portalChild
        : keyed;
    }
  }
  return path.length === 1
    ? (resolveBlockHostRect(view, path[0])?.el ?? view.getBlockElement(path[0]))
    : null;
}

export function resolveTopLevelBlock(
  editable: HTMLElement,
  target: EventTarget | null
): { readonly el: HTMLElement; readonly idx: number } | null {
  if (!isNodeObj(target)) return null;
  let cur: Node | null = target;
  while (cur && cur.parentNode !== editable) cur = cur.parentNode;
  if (!cur || cur.parentNode !== editable || cur.nodeType !== 1) return null;
  const topEl = cur as HTMLElement;
  if (topEl.getAttribute('data-virtual-spacer') === 'true') return null;
  if (
    topEl.getAttribute('data-virtual-slot') === 'true' &&
    topEl.getAttribute('data-editor-node') !== 'element' &&
    !topEl.hasAttribute('data-widget-key')
  ) {
    const inner = topEl.firstElementChild as EditorDomElement | null;
    return inner && typeof inner.__edBlockIdx === 'number'
      ? { el: inner, idx: inner.__edBlockIdx }
      : null;
  }
  const blockEl = topEl as EditorDomElement;
  if (typeof blockEl.__edBlockIdx === 'number') {
    return { el: blockEl, idx: blockEl.__edBlockIdx };
  }
  let ordinal = 0;
  for (const k of editable.children as unknown as Iterable<HTMLElement>) {
    if (k.getAttribute('data-virtual-spacer') === 'true') continue;
    if (k === topEl) return { el: topEl, idx: ordinal };
    ordinal += 1;
  }
  return null;
}

export function isNativeTextSelectionDrag(
  editable: HTMLElement,
  target: EventTarget | null,
  blockEl: HTMLElement
): boolean {
  if (!isNodeObj(target)) return false;
  if (target.nodeType === 3) return true;
  const isDragEl = (el: HTMLElement) =>
    el.draggable ||
    el.getAttribute('draggable') === 'true' ||
    el.hasAttribute('data-drag-handle');
  if (
    (target.nodeType === 1 &&
      (isDragEl(target as HTMLElement) ||
        Boolean(
          (target as HTMLElement).closest?.(
            '[draggable="true"],[data-drag-handle]'
          )
        ))) ||
    isDragEl(blockEl)
  ) {
    return false;
  }
  const sel = editable.ownerDocument.defaultView?.getSelection?.();
  return Boolean(
    sel &&
    !sel.isCollapsed &&
    sel.anchorNode &&
    editable.contains(sel.anchorNode)
  );
}

export function previewOf(host: HTMLElement): HTMLElement {
  const preview = host.cloneNode(true) as HTMLElement;
  const computed = styleOf(host);
  if (computed) {
    for (const prop of PREVIEW_STYLE_PROPS) {
      if (computed[prop]) {
        (preview.style as unknown as Record<string, unknown>)[prop as string] =
          computed[prop];
      }
    }
  }
  for (const media of preview.querySelectorAll('iframe, embed, object')) {
    media.remove();
  }
  for (const el of [preview, ...preview.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      if (
        attr.name.startsWith('data-editor') ||
        TRANSIENT_PREVIEW_ATTRS.has(attr.name)
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
  preview.inert = true;
  preview.setAttribute('aria-hidden', 'true');
  preview.contentEditable = 'false';
  return preview;
}

function hitAt(root: HTMLElement, x: number, y: number): Element | null {
  const tree = root.getRootNode();
  return 'elementFromPoint' in tree
    ? ((tree as Document | ShadowRoot).elementFromPoint?.(x, y) ?? null)
    : null;
}

export function resolveBlockEntryFromHost(
  view: MountedViewEntry,
  hostEl: Element
): Candidate | null {
  if (
    !(hostEl instanceof HTMLElement) ||
    hostEl.hasAttribute('data-editor-inline')
  ) {
    return null;
  }
  const rawKey = keyOf(hostEl);
  if (rawKey !== null) {
    const found = findNodeEntryByKey(view.editor, rawKey, view.root);
    if (found && isBlockElement(view.editor, found.node)) {
      return { ...found, host: hostEl };
    }
  }
  if (hostEl.parentNode === view.editable) {
    const top = resolveTopLevelBlock(view.editable, hostEl);
    const block = top ? blockAt(view.editor, top.idx, view.root) : null;
    const key =
      block && isBlockElement(view.editor, block)
        ? nodeKey(view.editor, block, view.root)
        : null;
    if (top && block && isBlockElement(view.editor, block) && key !== null) {
      return { host: top.el, key, node: block, path: [top.idx] };
    }
  }
  return null;
}

function resolveTableCellAtPoint(
  tableHost: HTMLElement,
  clientX: number,
  clientY: number
): HTMLElement | null {
  const tableEl =
    tableHost.tagName === 'TABLE'
      ? tableHost
      : (tableHost.querySelector('table') ?? tableHost);
  const bestRow = nearestByAxis(
    [...tableEl.querySelectorAll<HTMLElement>('tr')].filter(
      (tr) => tr.closest('table') === tableEl
    ),
    rectOf,
    clientY,
    'y'
  );
  if (!bestRow) return null;
  return nearestByAxis(
    [...bestRow.querySelectorAll<HTMLElement>('td, th')].filter(
      (cell) => cell.closest('tr') === bestRow
    ),
    rectOf,
    clientX,
    'x'
  );
}

export function elementUnder(
  editable: HTMLElement,
  coords: Coords
): Element | null {
  let hit: Node | null = null;
  if (coords.clientX || coords.clientY) {
    const pt = hitAt(editable, coords.clientX, coords.clientY);
    if (pt && editable.contains(pt)) hit = pt;
  }
  if (!hit) {
    const t = coords.target;
    hit =
      isNodeObj(t) && editable.contains(t)
        ? t
        : hitAt(editable, coords.clientX, coords.clientY);
  }
  if (!hit || !editable.contains(hit)) {
    const r = rectOf(editable);
    return r && inRect(r, coords.clientX, coords.clientY) ? editable : null;
  }
  const el = hit.nodeType === 1 ? (hit as Element) : hit.parentElement;
  if (!el) return null;
  if (el.closest(TABLE_OVERLAY_SELECTOR)) {
    const tw =
      el.closest<HTMLElement>(ELEMENT_HOST_SELECTOR) ??
      el.closest<HTMLElement>('table');
    const cell =
      tw && editable.contains(tw)
        ? resolveTableCellAtPoint(tw, coords.clientX, coords.clientY)
        : null;
    if (cell) return cell;
  }
  return el;
}

export function levelAt(
  view: MountedViewEntry,
  start: Element,
  coords: Coords
): { readonly anchor: Candidate | null; readonly level: DropLevel } {
  const { editable, editor } = view;
  const makeLevel = (entry: Candidate, anchor: Candidate | null) => ({
    anchor,
    level: { host: entry.host ?? editable, node: entry.node, path: entry.path },
  });
  let anchor: Candidate | null = null;
  for (
    let host = closestHost(start);
    host && host !== editable && editable.contains(host);
    host = closestHost(host.parentElement)
  ) {
    const entry = resolveBlockEntryFromHost(view, host);
    if (!entry) continue;
    if (holdsBlockChildren(editor, entry.node)) {
      if (
        !anchor &&
        entry.host &&
        (entry.node.type === 'table' || TABLE_ROW_TYPES.has(entry.node.type))
      ) {
        const tableEl =
          entry.node.type === 'table'
            ? entry.host
            : (entry.host.closest<HTMLElement>('table') ?? entry.host);
        const cellDom = resolveTableCellAtPoint(
          tableEl,
          coords.clientX,
          coords.clientY
        );
        const cellEntry = cellDom
          ? resolveBlockEntryFromHost(
              view,
              cellDom.closest(ELEMENT_HOST_SELECTOR) ?? cellDom
            )
          : null;
        if (cellDom && cellEntry && TABLE_CELL_TYPES.has(cellEntry.node.type)) {
          return {
            anchor: null,
            level: {
              host: cellEntry.host ?? cellDom,
              node: cellEntry.node,
              path: cellEntry.path,
            },
          };
        }
      }
      return makeLevel(entry, anchor);
    }
    anchor = entry;
  }

  if (!anchor && start !== editable) {
    const top = resolveTopLevelBlock(editable, start);
    const topEntry = top ? resolveBlockEntryFromHost(view, top.el) : null;
    if (top && topEntry) {
      if (holdsBlockChildren(editor, topEntry.node)) {
        return makeLevel({ ...topEntry, host: topEntry.host ?? top.el }, null);
      }
      anchor = topEntry;
    }
  }
  return { anchor, level: { host: editable, node: null, path: [] } };
}

export function axisOf(
  view: MountedViewEntry,
  candidate: Candidate
): 'x' | 'y' {
  if (candidate.node.type === 'column') return 'x';
  const hostRect = rectOf(candidate.host);
  const idx = candidate.path.at(-1);
  if (!hostRect || idx === undefined) return 'y';
  const parentPath = candidate.path.slice(0, -1);
  for (const nIdx of [idx + 1, idx - 1]) {
    if (nIdx < 0) continue;
    const siblingPath = [...parentPath, nIdx];
    const sibling = elAt(view.editor, siblingPath, view.root);
    if (!sibling) continue;
    const sr = rectOf(
      resolveHostForNode(
        view,
        siblingPath,
        nodeKey(view.editor, sibling, view.root)
      )
    );
    if (!sr) continue;
    return Math.abs(hostRect.top - sr.top) <
      Math.min(hostRect.height, sr.height) / 2 &&
      (sr.left >= hostRect.right - 1 || sr.right <= hostRect.left + 1)
      ? 'x'
      : 'y';
  }
  return 'y';
}

export function anchorAt(
  view: MountedViewEntry,
  level: DropLevel,
  coords: Coords
): Candidate | null {
  const box = rectOf(level.host);
  if (box) {
    for (
      let host = closestHost(
        hitAt(view.editable, box.left + box.width / 2, coords.clientY)
      );
      host && host !== level.host && view.editable.contains(host);
      host = closestHost(host.parentElement)
    ) {
      const entry = resolveBlockEntryFromHost(view, host);
      if (entry && pathEquals(entry.path.slice(0, -1), level.path)) {
        if (axisOf(view, entry) === 'y') return entry;
        break;
      }
    }
  }
  const children = level.node
    ? level.node.children
    : childrenGet(view.editor, view.root);
  const mounted: Array<{ candidate: Candidate; rect: DOMRect }> = [];
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!isBlockElement(view.editor, child)) continue;
    const path = [...level.path, i];
    const key = nodeKey(view.editor, child, view.root);
    const host = key !== null ? resolveHostForNode(view, path, key) : null;
    const rect = rectOf(host);
    if (key !== null && host && rect) {
      mounted.push({ candidate: { host, key, node: child, path }, rect });
    }
  }
  if (!mounted.length) return null;
  const axis = axisOf(view, mounted[0].candidate);
  return (
    nearestByAxis(
      mounted,
      (m) => m.rect,
      axis === 'x' ? coords.clientX : coords.clientY,
      axis
    )?.candidate ?? mounted[0].candidate
  );
}

export function blocksAt(view: MountedViewEntry, path: Path): Candidate[] {
  const out: Candidate[] = [];
  for (let len = path.length; len > 0; len -= 1) {
    const p = path.slice(0, len);
    const node = nodeGet(view.editor, p, view.root);
    const key =
      node && isBlockElement(view.editor, node)
        ? nodeKey(view.editor, node, view.root)
        : null;
    if (node && isBlockElement(view.editor, node) && key !== null) {
      out.push({ host: resolveHostForNode(view, p, key), key, node, path: p });
    }
  }
  return out;
}

export function bandsAt(
  containers: readonly Candidate[],
  coords: Coords
): BandHit[] {
  const out: BandHit[] = [];
  for (const candidate of containers) {
    const rect = rectOf(candidate.host);
    if (!rect) continue;
    const isContainer = CONTAINER_BLOCK_TYPES.has(candidate.node.type);
    const fallback = Math.min(BAND_PX, rect.height / (isContainer ? 2 : 4));
    const style = styleOf(candidate.host);
    const maxBand = isContainer
      ? Math.max(fallback, rect.height / 3)
      : rect.height / 3;
    const scaleY = candidate.host?.offsetHeight
      ? rect.height / candidate.host.offsetHeight
      : 1;
    const band = (bw: string | undefined, pw: string | undefined) =>
      style
        ? Math.min(
            Math.max(fallback, cssPx(bw, scaleY) + cssPx(pw, scaleY)),
            maxBand
          )
        : fallback;
    const topBand = band(style?.borderTopWidth, style?.paddingTop);
    const bottomBand = band(style?.borderBottomWidth, style?.paddingBottom);
    const top = coords.clientY - rect.top;
    const bottom = rect.bottom - coords.clientY;
    const inTop = top >= -BAND_PX && top <= topBand;
    const inBottom = bottom >= -BAND_PX && bottom <= bottomBand;
    if (inTop && (!inBottom || top <= bottom)) {
      out.push({
        candidate,
        distance: Math.max(0, top),
        edge: 'before',
        line: rect.top,
        width: topBand,
      });
    } else if (inBottom) {
      out.push({
        candidate,
        distance: Math.max(0, bottom),
        edge: 'after',
        line: rect.bottom,
        width: bottomBand,
      });
    }
  }
  return out;
}

export function inEndStrip(host: HTMLElement | null, coords: Coords): boolean {
  const r = rectOf(host);
  return Boolean(
    host &&
    r &&
    coords.clientY >= r.top + r.height / 4 &&
    coords.clientY <= r.bottom - r.height / 4 &&
    coords.clientX >= r.left &&
    coords.clientX <= r.right &&
    (isRtl(host) ? coords.clientX - r.left : r.right - coords.clientX) <=
      Math.min(STRIP_PX, r.width / 4)
  );
}

export function paddingSide(
  editable: HTMLElement,
  host: HTMLElement | null,
  coords: Coords
): 'end' | 'start' | null {
  const box = rectOf(editable);
  const rect = rectOf(host);
  const style = styleOf(editable);
  if (
    !host ||
    !box ||
    !rect ||
    !style ||
    coords.clientY < rect.top ||
    coords.clientY > rect.bottom
  ) {
    return null;
  }
  const scaleX = editable.offsetWidth ? box.width / editable.offsetWidth : 1;
  const origin = readDragOriginX(editable.ownerDocument);
  const padR = cssPx(style.paddingRight, scaleX);
  const padL = cssPx(style.paddingLeft, scaleX);
  const right =
    padR > 0 &&
    coords.clientX > box.right - padR &&
    (origin === undefined || coords.clientX > origin + SIDE_CLEARANCE_PX);
  const left =
    padL > 0 &&
    coords.clientX < box.left + padL &&
    (origin === undefined || coords.clientX < origin - SIDE_CLEARANCE_PX);
  return right || left ? (right !== isRtl(host) ? 'end' : 'start') : null;
}

export function edgeOf(
  candidate: Candidate,
  axis: 'x' | 'y',
  coords: Coords
): 'after' | 'before' {
  const r = rectOf(candidate.host);
  if (!r) return 'before';
  const before =
    axis === 'y'
      ? coords.clientY < Math.floor(r.top + r.height / 2)
      : candidate.host && isRtl(candidate.host)
        ? coords.clientX >= r.left + r.width / 2
        : coords.clientX < r.left + r.width / 2;
  return before ? 'before' : 'after';
}

function computeIndicatorLine(
  view: MountedViewEntry,
  candidate: Candidate,
  axis: 'x' | 'y',
  visualEdge: 'after' | 'before',
  logicalEdge: 'after' | 'before' | 'inside'
): DropIndicator['line'] {
  const r = rectOf(candidate.host);
  if (!r) return Object.freeze({ height: 0, width: 0, x: 0, y: 0 });
  if (logicalEdge === 'inside') {
    return Object.freeze({
      height: 0,
      width: Math.max(0, r.width - 8),
      x: r.left + 4,
      y: r.top + r.height / 2,
    });
  }
  let line: DropIndicator['line'] = Object.freeze(
    axis === 'y'
      ? {
          height: 0,
          width: r.width,
          x: r.left,
          y: visualEdge === 'before' ? r.top : r.bottom,
        }
      : {
          height: r.height,
          width: 0,
          x: visualEdge === 'before' ? r.left : r.right,
          y: r.top,
        }
  );
  const idx = axis === 'y' ? candidate.path.at(-1) : undefined;
  const nIdx =
    idx === undefined ? -1 : logicalEdge === 'after' ? idx + 1 : idx - 1;
  if (nIdx >= 0) {
    const nPath = [...candidate.path.slice(0, -1), nIdx];
    const neighbor = elAt(view.editor, nPath, view.root);
    const nr = neighbor
      ? rectOf(
          resolveHostForNode(
            view,
            nPath,
            nodeKey(view.editor, neighbor, view.root)
          )
        )
      : null;
    if (nr) {
      const prevBottom = logicalEdge === 'after' ? r.bottom : nr.bottom;
      const nextTop = logicalEdge === 'after' ? nr.top : r.top;
      if (nextTop >= prevBottom - 4) {
        const wider = r.width >= nr.width ? r : nr;
        line = Object.freeze({
          height: 0,
          width: wider.width,
          x: wider.left,
          y: (prevBottom + nextTop) / 2,
        });
      }
    }
  }
  return line;
}

export function findClosedDetailsUnder(
  view: MountedViewEntry,
  coords: Coords,
  draggedKeys: readonly NodeKey[]
): { readonly host: HTMLElement; readonly key: NodeKey } | null {
  const start = elementUnder(view.editable, coords);
  if (!start) return null;
  const draggedSet = new Set(draggedKeys.map(String));
  for (
    let host = closestHost(start);
    host && host !== view.editable && view.editable.contains(host);
    host = closestHost(host.parentElement)
  ) {
    const entry = resolveBlockEntryFromHost(view, host);
    if (!entry) continue;
    if (draggedSet.has(String(entry.key))) return null;
    if (
      entry.node.type === 'details' &&
      entry.host &&
      isClosedDetails(view.editor, entry.node, entry.key, entry.host)
    ) {
      return { host: entry.host, key: entry.key };
    }
  }
  return null;
}

export function allowsPayloadInParent(
  editor: Editor,
  parentNode: ElementNode | null,
  payloadNodes: readonly Descendant[]
): boolean {
  const pt = parentNode?.type;
  for (const item of payloadNodes) {
    if (!isElementNode(item)) continue;
    const t = item.type;
    if (t === 'column') {
      if (!pt || !COLUMN_GROUP_TYPES.has(pt)) return false;
    } else if (TABLE_ROW_TYPES.has(t)) {
      if (pt !== 'table') return false;
    } else if (TABLE_CELL_TYPES.has(t)) {
      if (!pt || !TABLE_ROW_TYPES.has(pt)) return false;
    } else if (SUMMARY_TYPES.has(t)) {
      if (pt !== 'details') return false;
    } else if (
      parentNode &&
      (isVoidBlockNode(editor, parentNode) ||
        parentNode.type === 'table' ||
        TABLE_ROW_TYPES.has(parentNode.type) ||
        COLUMN_GROUP_TYPES.has(parentNode.type) ||
        (parentNode.type === 'column' && containsColumnTypes(item)) ||
        !editor.state.schema.allowsElementType(parentNode.type, t))
    ) {
      return false;
    }
  }
  return true;
}

export function canDropOnSide(
  anchor: Candidate,
  draggedEntries: readonly ResolvedNodeEntry[],
  sourceEditor: Editor,
  sourceRoot: string | undefined,
  targetView: MountedViewEntry
): boolean {
  const { editor: targetEditor, root: targetRoot } = targetView;
  if (
    !draggedEntries.length ||
    !resolveColumnGroupType(targetEditor, targetRoot) ||
    containsColumnTypes(anchor.node) ||
    draggedEntries.some((e) => containsColumnTypes(e.node)) ||
    (isSameDoc(sourceEditor, targetEditor, sourceRoot, targetRoot) &&
      isSameOrInside(anchor.path, draggedEntries))
  ) {
    return false;
  }
  return (
    anchor.path.length === 1 ||
    resolveColumnContext(targetEditor, anchor.path, targetRoot) !== null
  );
}

export function findTargetViewForPoint(
  fallbackView: MountedViewEntry,
  clientX: number,
  clientY: number,
  target: EventTarget | null | undefined,
  preferredEditor?: Editor
): MountedViewEntry | null {
  const allViews = getAllMountedViews();
  const pickDeepest = (
    views: readonly MountedViewEntry[],
    match: (v: MountedViewEntry) => boolean
  ) => {
    let deepest: MountedViewEntry | null = null;
    for (const v of views) {
      if (match(v) && (!deepest || deepest.editable.contains(v.editable))) {
        deepest = v;
      }
    }
    return deepest;
  };
  if (isNodeObj(target)) {
    const hit = pickDeepest(
      allViews,
      (v) => v.editable === target || v.editable.contains(target)
    );
    if (hit) return hit;
  }
  const ordered = preferredEditor
    ? [
        ...allViews.filter((v) => v.editor === preferredEditor),
        ...allViews.filter((v) => v.editor !== preferredEditor),
      ]
    : allViews;
  const deepestHit = pickDeepest(ordered, (v) => {
    const r = rectOf(v.editable);
    return Boolean(r && inRect(r, clientX, clientY));
  });
  if (deepestHit) return deepestHit;
  const fbRect = rectOf(fallbackView.editable);
  return fbRect && inRect(fbRect, clientX, clientY) ? fallbackView : null;
}

export function makeResolvedTarget(
  targetView: MountedViewEntry,
  candidate: Candidate,
  axis: 'x' | 'y',
  logicalEdge: 'after' | 'before' | 'inside',
  side?: 'end' | 'start'
): ResolvedBlockDropTarget {
  const rtl = Boolean(candidate.host && isRtl(candidate.host));
  const visualEdge: 'after' | 'before' =
    side !== undefined
      ? (side === 'start') !== rtl
        ? 'before'
        : 'after'
      : logicalEdge === 'inside'
        ? 'after'
        : axis === 'x' && rtl
          ? logicalEdge === 'before'
            ? 'after'
            : 'before'
          : logicalEdge;
  return Object.freeze({
    axis,
    dropEdge: logicalEdge,
    edge: visualEdge,
    key: candidate.key,
    line: computeIndicatorLine(
      targetView,
      candidate,
      axis,
      visualEdge,
      logicalEdge
    ),
    ...(side !== undefined && { side }),
    targetIdx: candidate.path[0] ?? 0,
    targetPath: candidate.path,
    targetView,
  });
}
