import {
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAt,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
  type Selection,
  blockCount,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesGet,
  nodesPath,
  transferCheck,
  transferCopy,
  transferMove,
  transferNodes,
  blockAt,
  nodesInsert,
  nodesMove,
  nodesSet,
  nodesReplaceChildren,
} from '../../../core';
import { getRawSession } from '../../../core/commit-pipeline';
import {
  clearDropIndicators,
  type DOMDragPortApi,
  DRAG_INDEX_MIME,
  type DragRuntimeHandle,
  type DropIndicator,
  getAllMountedViews,
  type MountedViewEntry,
  publishDropIndicator,
  readDropIndicator,
  type ResolvedBlockDropTarget,
  subscribeDropIndicator,
} from '../../../dom/drag-registry';
import {
  attachFragmentMetadataToHtml,
  serializeClipboardSliceHtml,
} from '../../../dom/html-clipboard';
import { findLastLeafPoint } from '../../../dom/input-helpers';
import type { DOMSyncTrack, EditorDomElement } from '../../../dom/types';
import {
  type ActiveDragSession,
  beginDragSession,
  type DragSlicePayload,
  endActiveDragSession,
  getGlobalDragStore,
  isCopyModifierActive,
  readActiveDragSession,
  readMatchingDragSession,
  recordDragOverCoordinates,
  resolveDropCoordinates,
  stopDragAutoscroll,
} from './drag-session';
import {
  cancelDragRest,
  clearDragScrollRepaint,
  escapeAttrValue,
  handleBlockDragOver,
  markDragging,
  readDragOriginX,
  rectOf,
  retainCopyModifierTracker,
  scheduleDragRest,
  setDragScrollRepaint,
  stepDragAutoscroll,
} from './drag-session-runtime';

export type { DragRuntimeHandle, MountedViewEntry };

const FRAGMENT_MIME = 'application/x-editor-fragment';
const ELEMENT_HOST_SELECTOR =
  '[data-editor-node="element"]:not([data-editor-inline])';
const BLOCK_HOST_SELECTOR = `${ELEMENT_HOST_SELECTOR}, [data-widget-key]`;
const TABLE_OVERLAY_SELECTOR =
  '[data-table-overlay], [data-table-resize-handle], [data-table-column-handle], [data-table-row-handle-slot], [data-table-extend-bar]';
const PORTAL_CHILD_SEL = ':scope > [data-widget-portal="true"] > :first-child';
const BAND_PX = 8;
const STRIP_PX = 24;
const SIDE_CLEARANCE_PX = 20;
const SHARED_EDGE_PX = 2;
const REST_TO_OPEN_MS = 800;
const PREVIEW_STYLE_PROPS =
  'color direction fontFamily fontSize fontStyle fontWeight letterSpacing lineHeight paddingBottom paddingLeft paddingRight paddingTop textAlign textTransform'.split(
    ' '
  ) as ReadonlyArray<keyof CSSStyleDeclaration>;
const words = (s: string) => new Set(s.split(' '));
const VOID_BLOCK_TYPES = words('hr image img');
const TRANSIENT_PREVIEW_ATTRS = words(
  'data-actions-open data-gutter-active data-hover-grace data-hovered'
);
const TABLE_ROW_TYPES = words('tableRow table_row tr');
const TABLE_CELL_TYPES = words('tableCell tableHeaderCell table_cell td th');
const COLUMN_GROUP_TYPES = words('columnGroup column_group');
const SUMMARY_TYPES = words('detailsSummary summary');
const CONTAINER_BLOCK_TYPES = words(
  'blockquote callout column columnGroup column_group details table tableCell tableHeaderCell tableRow table_cell table_row td th tr'
);
const NUMBERED_LIST_TYPES = words(
  'numbered decimal decimal-leading-zero lower-alpha upper-alpha lower-roman upper-roman'
);

type DragListKind = 'bulleted' | 'numbered' | 'task';
type Tx = Parameters<Parameters<Editor['tx']>[0]>[0];
type Coords = {
  readonly clientX: number;
  readonly clientY: number;
  readonly target?: EventTarget | null;
};
interface ResolvedNodeEntry {
  readonly key: NodeKey;
  readonly node: ElementNode;
  readonly path: Path;
}
interface Candidate extends ResolvedNodeEntry {
  readonly host: HTMLElement | null;
}
interface DropLevel {
  readonly host: HTMLElement;
  readonly node: ElementNode | null;
  readonly path: Path;
}
interface BandHit {
  readonly candidate: Candidate;
  readonly distance: number;
  readonly edge: 'after' | 'before';
  readonly line: number;
  readonly width: number;
}
interface DetailsPluginLike {
  readonly api?: {
    readonly isOpen?: (key: NodeKey | string) => boolean;
    readonly setOpen?: (key: NodeKey | string, open: boolean) => void;
  };
}

let dragListIdSeq = 0;

const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;
const styleOf = (el: HTMLElement | null) =>
  el?.ownerDocument.defaultView?.getComputedStyle?.(el) ?? null;
const isRtl = (host: HTMLElement) => styleOf(host)?.direction === 'rtl';
const closestHost = (el: Element | null) =>
  el?.closest(BLOCK_HOST_SELECTOR) ?? null;
const isSameDoc = (
  a: Editor,
  b: Editor,
  aRoot: string | undefined,
  bRoot: string | undefined
) => getRawSession(a) === getRawSession(b) && aRoot === bRoot;
const inRect = (r: DOMRect, x: number, y: number) =>
  x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
const isNodeObj = (v: unknown): v is Node =>
  Boolean(v && typeof v === 'object' && 'nodeType' in v);
const isHardReject = (reason: unknown) =>
  reason === 'no-op' || reason === 'inside-source';
const elAt = (
  editor: Editor,
  path: Path,
  root?: string
): ElementNode | null => {
  const n = nodeGet(editor, path, root);
  return n && isElementNode(n) ? n : null;
};
const siblingsAt = (editor: Editor, parentPath: Path, root?: string) =>
  parentPath.length
    ? (elAt(editor, parentPath, root)?.children ?? [])
    : childrenGet(editor, root);
const isSameOrInside = (path: Path, entries: readonly ResolvedNodeEntry[]) =>
  entries.some((e) => pathEquals(path, e.path) || pathStartsWith(path, e.path));
const blockNodeSel = (paths: readonly Path[], root?: string): Selection => ({
  ...(paths[0] && { anchorPath: paths[0] }),
  ...(paths.at(-1) && { focusPath: paths.at(-1) }),
  kind: 'node',
  mode: 'block',
  paths,
  ...(root !== undefined && { root }),
});
const keyOf = (el: Element) =>
  el.getAttribute('data-editor-node-key') ??
  el.getAttribute('data-node-key') ??
  el.getAttribute('data-widget-key');
const cssPx = (val: string | undefined, scale: number) =>
  (Number.parseFloat(val ?? '') || 0) * scale;
const consumeDrag = (ev: Event, stop?: 'immediate' | 'prop') => {
  // native-override: block drag runtime owns drag/drop behavior inside contenteditable
  ev.preventDefault();
  if (stop === 'immediate') ev.stopImmediatePropagation();
  else if (stop === 'prop') ev.stopPropagation();
};

function getDragListKind(node: Descendant | undefined): DragListKind | null {
  if (!node || !isElementNode(node)) return null;
  const raw = nonEmptyStr(node.listType) ?? nonEmptyStr(node.listStyleType);
  if (!raw) return null;
  if (raw === 'task' || raw === 'todo') return 'task';
  return NUMBERED_LIST_TYPES.has(raw) ? 'numbered' : 'bulleted';
}

const getDragListDepth = (node: ElementNode) =>
  typeof node.indent === 'number' && node.indent >= 1
    ? Math.floor(node.indent)
    : 1;

function findDragListDonor(
  siblings: readonly Descendant[],
  beforeIdx: number,
  afterIdx: number,
  kind: DragListKind,
  indent: number
): ElementNode | null {
  const match = (i: number) => {
    const s = siblings[i];
    return isElementNode(s) && getDragListKind(s) === kind ? s : null;
  };
  const prev = beforeIdx >= 0 ? match(beforeIdx) : null;
  const next = afterIdx < siblings.length ? match(afterIdx) : null;
  return prev && next
    ? getDragListDepth(next) === indent && getDragListDepth(prev) !== indent
      ? next
      : prev
    : (prev ?? next);
}

function createDragListIdMinter() {
  const remapped = new Map<string, string>();
  return (key: string) => {
    let next = remapped.get(key);
    if (!next) {
      dragListIdSeq += 1;
      next = `list_drop_${Date.now().toString(36)}_${dragListIdSeq.toString(36)}`;
      remapped.set(key, next);
    }
    return next;
  };
}

function rebaseCopiedListNodes(
  nodes: readonly Descendant[],
  destSiblings: readonly Descendant[],
  insertIdx: number
): Descendant[] {
  const mintId = createDragListIdMinter();
  return nodes.map((node) => {
    const kind = getDragListKind(node);
    if (!kind || !isElementNode(node)) return node;
    const donor = findDragListDonor(
      destSiblings,
      insertIdx - 1,
      insertIdx,
      kind,
      getDragListDepth(node)
    );
    const next: Record<string, unknown> = { ...node };
    if (donor) {
      const donorId = nonEmptyStr(donor.listId);
      if (donorId) next.listId = donorId;
      else delete next.listId;
    } else {
      next.listId = mintId(nonEmptyStr(node.listId) ?? `__anon_${kind}`);
    }
    return next as unknown as ElementNode;
  });
}

function syncDroppedListIds(
  editor: Editor,
  landedPaths: readonly Path[],
  root?: string
): void {
  const firstPath = landedPaths[0];
  if (!firstPath?.length) return;
  const parentPath = firstPath.slice(0, -1);
  if (
    landedPaths.some(
      (p) =>
        p.length !== firstPath.length || !pathEquals(p.slice(0, -1), parentPath)
    )
  ) {
    return;
  }
  const indices = landedPaths.map((p) => p.at(-1) ?? 0).sort((a, b) => a - b);
  const firstIdx = indices[0] ?? 0;
  const lastIdx = indices.at(-1) ?? firstIdx;
  const landedSet = new Set(indices);
  const siblings = siblingsAt(editor, parentPath, root);
  const updates: Array<{ listId: string | undefined; path: Path }> = [];
  const mintId = createDragListIdMinter();

  for (const idx of indices) {
    const moved = siblings[idx];
    const kind = getDragListKind(moved);
    if (!moved || !isElementNode(moved) || !kind) continue;
    const donor = findDragListDonor(
      siblings,
      firstIdx - 1,
      lastIdx + 1,
      kind,
      getDragListDepth(moved)
    );
    const movedId = nonEmptyStr(moved.listId);
    if (donor) {
      const donorId = nonEmptyStr(donor.listId);
      if (donorId !== movedId) {
        updates.push({ listId: donorId, path: [...parentPath, idx] });
      }
    } else if (
      movedId &&
      siblings.some(
        (s, i) => !landedSet.has(i) && isElementNode(s) && s.listId === movedId
      )
    ) {
      updates.push({ listId: mintId(movedId), path: [...parentPath, idx] });
    }
  }
  if (!updates.length) return;
  editor.tx(
    (tx) => {
      for (const u of updates) {
        nodesSet(tx, { listId: u.listId }, { at: u.path, root });
      }
    },
    { merge: true, origin: 'dom:drag-drop' }
  );
}

const isVoidBlockNode = (editor: Editor, node: Descendant) =>
  isElementNode(node) &&
  !editor.kit.schema.isInline(node.type) &&
  (editor.kit.schema.isVoid(node.type) || VOID_BLOCK_TYPES.has(node.type));

const isBlockElement = (
  editor: Editor,
  node: Descendant
): node is ElementNode =>
  isElementNode(node) && !editor.kit.schema.isInline(node.type);

const holdsBlockChildren = (editor: Editor, node: ElementNode) =>
  !isVoidBlockNode(editor, node) &&
  (node.children.some((c) => isBlockElement(editor, c)) ||
    (CONTAINER_BLOCK_TYPES.has(node.type) && !node.children.some(isTextNode)));

const eventTargetElement = (target: EventTarget | null): Element | null =>
  isNodeObj(target)
    ? target.nodeType === 1
      ? (target as Element)
      : target.parentElement
    : null;

const containsColumnTypes = (node: Descendant): boolean =>
  isElementNode(node) &&
  (node.type === 'column' ||
    COLUMN_GROUP_TYPES.has(node.type) ||
    node.children.some(containsColumnTypes));

function resolveColumnContext(editor: Editor, path: Path, root?: string) {
  if (path.length < 3) return null;
  const colPath = path.slice(0, -1);
  const groupPath = colPath.slice(0, -1);
  const colIdx = colPath.at(-1);
  const colNode = elAt(editor, colPath, root);
  const groupNode = elAt(editor, groupPath, root);
  return colIdx !== undefined &&
    colNode?.type === 'column' &&
    groupNode &&
    COLUMN_GROUP_TYPES.has(groupNode.type)
    ? { colIdx, colNode, colPath, groupNode, groupPath }
    : null;
}

function resolveColumnGroupType(
  editor: Editor,
  root: string | undefined
): 'columnGroup' | 'column_group' | null {
  const nodes = editor.kit?.schema?.nodes;
  const plugins = editor.kit?.pluginsByKey;
  const has = (k: string) => Boolean(nodes?.has(k) || plugins?.has(k));
  if (!has('columnGroup') && !has('column_group') && !has('column')) {
    return null;
  }
  if (
    has('columnGroup') ||
    childrenGet(editor, root).some(
      (c) => isElementNode(c) && c.type === 'columnGroup'
    )
  ) {
    return 'columnGroup';
  }
  return nodes?.has('column_group') ? 'column_group' : 'columnGroup';
}

function readDetailsApi(editor: Editor) {
  const entry = editor.kit?.pluginsByKey?.get('details');
  if (!entry) return null;
  try {
    return (
      (
        editor.plugin as (h: unknown) => DetailsPluginLike | null | undefined
      ).call(editor, entry.handle)?.api ?? null
    );
  } catch {
    return null;
  }
}

function isClosedDetails(
  editor: Editor,
  node: ElementNode,
  key: NodeKey | null,
  host: HTMLElement | null
): boolean {
  if (node.type !== 'details') return false;
  const api = readDetailsApi(editor);
  if (key !== null && typeof api?.isOpen === 'function') {
    return !api.isOpen(key);
  }
  if (!host) return false;
  if (host.tagName === 'DETAILS') return !host.hasAttribute('open');
  if (host.getAttribute('data-details-element') === 'true') {
    const open = host.getAttribute('data-open');
    if (open === 'false' || open === 'true') return open === 'false';
  }
  const btn = host.querySelector<HTMLElement>('button[aria-expanded]');
  if (btn) return btn.getAttribute('aria-expanded') === 'false';
  if (node.children.length > 1) {
    const bodyKey = nodeKey(editor, node.children[1]);
    if (bodyKey !== null) {
      const esc = escapeAttrValue(String(bodyKey));
      return !host.querySelector(
        `[data-editor-node-key="${esc}"], [data-node-key="${esc}"]`
      );
    }
  }
  return false;
}

function openClosedDetails(
  editor: Editor,
  key: NodeKey,
  host: HTMLElement | null
): void {
  const setOpen = readDetailsApi(editor)?.setOpen;
  if (typeof setOpen === 'function') {
    setOpen(key, true);
    return;
  }
  if (!host) return;
  if (host.tagName === 'DETAILS') (host as HTMLDetailsElement).open = true;
  else {
    host
      .querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
      ?.click();
  }
}

function encodeDragFragment(payload: unknown): string {
  const json = JSON.stringify(payload);
  try {
    let binary = '';
    for (const byte of new TextEncoder().encode(json)) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  } catch {
    return encodeURIComponent(json);
  }
}

function collectPlainText(nodes: readonly Descendant[]): string {
  const walk = (n: Descendant): string =>
    isTextNode(n) ? n.text : n.children.map(walk).join('');
  return nodes.map(walk).join('\n').replaceAll('\uFEFF', '');
}

function cloneNodeClean(
  node: Descendant,
  stripId = false,
  stripLocked = false
): Descendant {
  if (isTextNode(node)) return { ...node };
  const out: Record<string, unknown> = {
    children: node.children.map((c) => cloneNodeClean(c, stripId, stripLocked)),
    type: node.type,
  };
  for (const [k, v] of Object.entries(node)) {
    if (
      k !== 'children' &&
      k !== 'type' &&
      !(stripId && k === 'id') &&
      !(stripLocked && k === 'locked')
    ) {
      out[k] = v;
    }
  }
  return out as unknown as ElementNode;
}

const isSessionSwapped = (session: ActiveDragSession) => {
  const cur = (
    session.sourceEditor as unknown as { readonly getSession?: () => object }
  ).getSession?.();
  return Boolean(cur && session.sourceSession !== cur);
};

function findBlockPathByKey(
  editor: Editor,
  key: NodeKey,
  root: string | undefined
): Path | null {
  const keyStr = String(key);
  const walk = (
    nodes: readonly Descendant[],
    prefix: number[]
  ): Path | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      const path = [...prefix, i];
      const childKey = nodeKey(editor, child, root);
      if (childKey !== null && String(childKey) === keyStr) return path;
      if (isElementNode(child) && child.children.length) {
        const hit = walk(child.children, path);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(childrenGet(editor, root), []);
}

function findNodeEntryByKey(
  editor: Editor,
  rawKey: NodeKey | string,
  root: string | undefined
): ResolvedNodeEntry | null {
  const direct = nodesGet(editor, rawKey as NodeKey, root);
  if (direct && isElementNode(direct[0])) {
    return {
      key: nodeKey(editor, direct[0], root) ?? rawKey,
      node: direct[0],
      path: direct[1],
    };
  }
  const path = findBlockPathByKey(editor, rawKey, root);
  const node = path ? elAt(editor, path, root) : null;
  return path && node
    ? { key: nodeKey(editor, node, root) ?? rawKey, node, path }
    : null;
}

function shiftPathAt(path: Path, ref: Path, delta: -1 | 1): Path {
  if (!ref.length || path.length < ref.length) return path;
  const d = ref.length - 1;
  for (let i = 0; i < d; i += 1) if (path[i] !== ref[i]) return path;
  if (delta < 0 ? path[d] > ref[d] : path[d] >= ref[d]) {
    const next = path.slice();
    next[d] += delta;
    return next;
  }
  return path;
}

const shiftPaths = (paths: Path[] | undefined, ref: Path, delta: -1 | 1) => {
  if (!paths) return;
  for (let i = 0; i < paths.length; i += 1) {
    paths[i] = shiftPathAt(paths[i], ref, delta);
  }
};

const remapMovedPaths = (paths: Path[], from: Path, to: Path, start = 0) => {
  for (let i = start; i < paths.length; i += 1) {
    paths[i] = shiftPathAt(shiftPathAt(paths[i], from, -1), to, 1);
  }
};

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

function resolveHostForNode(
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

function resolveTopLevelBlock(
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

function isNativeTextSelectionDrag(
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

function previewOf(host: HTMLElement): HTMLElement {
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

function resolveBlockEntryFromHost(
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

function elementUnder(editable: HTMLElement, coords: Coords): Element | null {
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

function levelAt(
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

function axisOf(view: MountedViewEntry, candidate: Candidate): 'x' | 'y' {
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

function anchorAt(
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

function blocksAt(view: MountedViewEntry, path: Path): Candidate[] {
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

function bandsAt(containers: readonly Candidate[], coords: Coords): BandHit[] {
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

function inEndStrip(host: HTMLElement | null, coords: Coords): boolean {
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

function paddingSide(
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

function edgeOf(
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

function findClosedDetailsUnder(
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

function allowsPayloadInParent(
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
        !editor.kit.schema.allowsElementType(parentNode.type, t))
    ) {
      return false;
    }
  }
  return true;
}

function canDropOnSide(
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

function findTargetViewForPoint(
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

function makeResolvedTarget(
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

function resolveEntriesByKeys(
  editor: Editor,
  keys: readonly NodeKey[],
  root: string | undefined
): ResolvedNodeEntry[] | null {
  const out: ResolvedNodeEntry[] = [];
  for (const k of keys) {
    const entry = findNodeEntryByKey(editor, k, root);
    if (!entry) return null;
    out.push(entry);
  }
  return out;
}

function createDOMDragApi(view: MountedViewEntry): DOMDragPortApi {
  const { editable, editor, root } = view;
  const doc = editable.ownerDocument;

  const publishIndicator = (
    targetEditable: HTMLElement,
    targetEditor: Editor,
    indicator: DropIndicator | null
  ) => {
    publishDropIndicator(targetEditable, indicator);
    publishDropIndicator(targetEditor, indicator);
    try {
      targetEditable.dispatchEvent(
        // oxlint-disable-next-line plate/no-branded-value -- legacy drop-indicator event name compatibility; expires 2027-03-15; approved zbeyens
        new CustomEvent('plate:drop-indicator', {
          bubbles: false,
          detail: { editable: targetEditable, editor: targetEditor, indicator },
        })
      );
    } catch {
      // Ignore synthetic event errors in restricted DOM environments.
    }
  };

  const indicate: DOMDragPortApi['indicate'] = (target) => {
    if (!target) {
      publishIndicator(editable, editor, null);
      return;
    }
    const targetView =
      'targetView' in target && target.targetView ? target.targetView : view;
    const indicator: DropIndicator = Object.freeze({
      axis: target.axis,
      edge: target.edge,
      key: target.key,
      line: Object.freeze({ ...target.line }),
    });
    clearDropIndicators(
      new Set<object>([targetView.editable, targetView.editor])
    );
    publishIndicator(targetView.editable, targetView.editor, indicator);
  };

  const resolveTargetInternal = (
    rawInput: Parameters<DOMDragPortApi['resolveTarget']>[0],
    opts: Parameters<DOMDragPortApi['resolveTarget']>[1],
    allowPaddingClamp: boolean
  ): ResolvedBlockDropTarget | null => {
    const coords = resolveDropCoordinates(doc, editable, rawInput);
    const activeSession = readActiveDragSession(doc);
    const sourceEditor = opts?.from ?? activeSession?.sourceEditor ?? editor;
    const sourceRoot =
      activeSession &&
      getRawSession(activeSession.sourceEditor) === getRawSession(sourceEditor)
        ? activeSession.sourceRoot
        : root;

    const rawExternal = opts?.insert ?? opts?.files;
    const externalPayload: Descendant[] = rawExternal
      ? Array.isArray(rawExternal)
        ? rawExternal
        : [rawExternal as Descendant]
      : [];
    const isExternalInsert = externalPayload.length > 0;
    const draggedKeys =
      opts?.nodes ??
      (activeSession?.kind === 'block' ? activeSession.nodeKeys : []);
    const draggedEntries = isExternalInsert
      ? []
      : resolveEntriesByKeys(sourceEditor, draggedKeys, sourceRoot);
    if (!draggedEntries) return null;

    const targetView = findTargetViewForPoint(
      view,
      coords.clientX,
      coords.clientY,
      coords.target,
      opts?.nodes ? editor : undefined
    );
    if (
      !targetView ||
      targetView.isReadOnly() ||
      blockCount(targetView.editor, targetView.root) === 0
    ) {
      return null;
    }

    const { editor: targetEditor, root: targetRoot } = targetView;
    const sameDoc = isSameDoc(
      sourceEditor,
      targetEditor,
      sourceRoot,
      targetRoot
    );
    const isCopy = Boolean(
      isExternalInsert ||
      (opts?.copy ??
        (activeSession?.copyOnly ||
          isCopyModifierActive(doc, rawInput) ||
          (activeSession &&
            getRawSession(activeSession.sourceEditor) !==
              getRawSession(targetEditor))))
    );
    const payloadNodes: readonly Descendant[] = isExternalInsert
      ? externalPayload
      : draggedEntries.map((e) => e.node);

    const admit = (
      candidate: Candidate,
      edge: 'after' | 'before' | 'inside'
    ): { readonly admitted: boolean; readonly reason?: string } => {
      if (
        edge === 'inside' &&
        !holdsBlockChildren(targetEditor, candidate.node)
      ) {
        return { admitted: false, reason: 'schema' };
      }
      const destParentPath =
        edge === 'inside' ? candidate.path : candidate.path.slice(0, -1);
      const destParentNode = destParentPath.length
        ? elAt(targetEditor, destParentPath, targetRoot)
        : null;
      const insertIdx =
        edge === 'inside'
          ? candidate.node.children.length
          : (candidate.path.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);

      if (sameDoc && !isCopy && draggedEntries.length) {
        if (isSameOrInside(candidate.path, draggedEntries)) {
          return { admitted: false, reason: 'inside-source' };
        }
        if (draggedEntries.length === 1) {
          const from = draggedEntries[0].path;
          const fromIdx = from.at(-1);
          if (
            fromIdx !== undefined &&
            from.length === destParentPath.length + 1 &&
            pathEquals(from.slice(0, -1), destParentPath) &&
            insertIdx - Number(fromIdx < insertIdx) === fromIdx
          ) {
            return { admitted: false, reason: 'no-op' };
          }
        }
      }
      if (destParentNode?.type === 'details') {
        const dk = nodeKey(targetEditor, destParentNode, targetRoot);
        if (
          insertIdx === 0 ||
          isClosedDetails(
            targetEditor,
            destParentNode,
            dk,
            resolveHostForNode(targetView, destParentPath, dk)
          )
        ) {
          return { admitted: false, reason: 'policy' };
        }
      }
      if (!allowsPayloadInParent(targetEditor, destParentNode, payloadNodes)) {
        return { admitted: false, reason: 'schema' };
      }
      if (sameDoc && draggedEntries.length) {
        const check = transferCheck(
          targetEditor,
          {
            nodes: draggedEntries.map((e) => e.key),
            ...(targetRoot !== undefined && { root: targetRoot }),
            to: { edge, key: candidate.key, path: candidate.path },
          },
          { intent: isCopy ? 'copy' : 'move' }
        );
        if (
          check &&
          !check.admitted &&
          (!isCopy || !isHardReject(check.reason))
        ) {
          return {
            admitted: false,
            reason: typeof check.reason === 'string' ? check.reason : 'policy',
          };
        }
      }
      return { admitted: true };
    };

    // Synthetic zero-coordinate / zero-rect DOM environments (e.g., jsdom tests).
    const directEl =
      isNodeObj(coords.target) && targetView.editable.contains(coords.target)
        ? eventTargetElement(coords.target)
        : null;
    const directHost =
      closestHost(directEl) ??
      (directEl
        ? resolveTopLevelBlock(targetView.editable, directEl)?.el
        : null);
    const directEntry = directHost
      ? resolveBlockEntryFromHost(targetView, directHost)
      : null;
    const directRect = directEntry?.host?.getBoundingClientRect?.() ?? null;
    if (
      directEntry &&
      ((!coords.clientX && !coords.clientY) ||
        (directRect !== null && !directRect.width && !directRect.height))
    ) {
      const edge: 'after' | 'before' =
        directRect && coords.clientY > directRect.top + directRect.height / 2
          ? 'after'
          : 'before';
      return admit(directEntry, edge).admitted
        ? makeResolvedTarget(
            targetView,
            directEntry,
            axisOf(targetView, directEntry),
            edge
          )
        : null;
    }

    const start = elementUnder(targetView.editable, coords);
    if (!start) return null;
    const found = levelAt(targetView, start, coords);
    const { level } = found;
    const anchor = found.anchor ?? anchorAt(targetView, level, coords);
    const containers = blocksAt(targetView, level.path);

    // 1. Container edge bands (with shared-edge splitting for nested containers).
    const bands = bandsAt(containers, coords);
    const grouped = new Set<BandHit>();
    for (const band of bands) {
      if (grouped.has(band)) continue;
      const shared = bands.filter(
        (o) =>
          o.edge === band.edge && Math.abs(o.line - band.line) <= SHARED_EDGE_PX
      );
      for (const o of shared) grouped.add(o);
      const checked = shared.map((o) => ({
        check: admit(o.candidate, o.edge),
        o,
      }));
      const admitted = checked.filter(({ check }) => check.admitted);
      if (!admitted.length) {
        if (checked.some(({ check }) => isHardReject(check.reason))) {
          return null;
        }
        continue;
      }
      const width = Math.min(...shared.map((o) => o.width));
      const slice = Math.min(
        admitted.length - 1,
        Math.floor((band.distance / Math.max(width, 1)) * admitted.length)
      );
      const { o } = admitted[admitted.length - 1 - slice];
      return makeResolvedTarget(
        targetView,
        o.candidate,
        axisOf(targetView, o.candidate),
        o.edge
      );
    }

    // A move whose pointer is over its own dragged block(s) stays put.
    if (!isCopy && !isExternalInsert && draggedEntries.length && sameDoc) {
      const draggedSet = new Set(draggedEntries.map((e) => String(e.key)));
      const isDragged = (c: Candidate | null) =>
        Boolean(c && draggedSet.has(String(c.key)));
      const ar = anchor ? rectOf(anchor.host) : null;
      const alongside = Boolean(
        anchor &&
        ar &&
        (axisOf(targetView, anchor) === 'y'
          ? coords.clientY >= ar.top && coords.clientY <= ar.bottom
          : coords.clientX >= ar.left && coords.clientX <= ar.right)
      );
      if (
        [found.anchor, ...containers].some(isDragged) ||
        (anchor && isDragged(anchor) && alongside)
      ) {
        return null;
      }
    }

    // 2. Side drops (right strip inside block, or root padding with SIDE_CLEARANCE).
    if (anchor && !isCopy && !isExternalInsert && draggedEntries.length) {
      const side =
        (!level.path.length &&
          paddingSide(targetView.editable, anchor.host, coords)) ||
        (inEndStrip(anchor.host, coords) ? ('end' as const) : null);
      if (
        side &&
        canDropOnSide(
          anchor,
          draggedEntries,
          sourceEditor,
          sourceRoot,
          targetView
        )
      ) {
        return makeResolvedTarget(targetView, anchor, 'x', 'after', side);
      }
    }

    // 3. Ordered candidate edges (innermost anchor first, unless in container chrome).
    const anchorRect = anchor ? rectOf(anchor.host) : null;
    const inChrome =
      !found.anchor &&
      containers.length > 0 &&
      anchorRect !== null &&
      (coords.clientX < anchorRect.left || coords.clientX > anchorRect.right);
    const ordered = inChrome
      ? [containers[0], ...(anchor ? [anchor] : []), ...containers.slice(1)]
      : [...(anchor ? [anchor] : []), ...containers];

    for (const candidate of ordered) {
      const axis = axisOf(targetView, candidate);
      const edge = edgeOf(candidate, axis, coords);
      const check = admit(candidate, edge);
      if (check.admitted) {
        return makeResolvedTarget(targetView, candidate, axis, edge);
      }
      if (isHardReject(check.reason)) return null;
    }

    // 4. Empty container fallback (e.g., dropping inside an empty tableCell/blockquote).
    if (
      !anchor &&
      containers.length &&
      admit(containers[0], 'inside').admitted
    ) {
      return makeResolvedTarget(targetView, containers[0], 'y', 'inside');
    }

    // 5. Padding-clamped re-resolution (e.g., dragging a column past the last column).
    if (allowPaddingClamp && !level.path.length) {
      const box = rectOf(anchor?.host ?? null);
      const contentX =
        box && box.width > 2
          ? Math.min(Math.max(coords.clientX, box.left + 1), box.right - 1)
          : coords.clientX;
      if (contentX !== coords.clientX) {
        return resolveTargetInternal(
          {
            altKey: rawInput.altKey,
            clientX: contentX,
            clientY: coords.clientY,
            ctrlKey: rawInput.ctrlKey,
            dataTransfer: rawInput.dataTransfer,
          },
          { ...opts, copy: isCopy },
          false
        );
      }
    }
    return null;
  };

  const resolveTarget: DOMDragPortApi['resolveTarget'] = (rawInput, opts) =>
    resolveTargetInternal(rawInput, opts, true);

  const start: DOMDragPortApi['start'] = (event, opts) => {
    const dt = event.dataTransfer;
    if (!dt) return null;
    const resolvedNodes: Array<{
      el: HTMLElement | null;
      key: NodeKey;
      node: Descendant;
      path: Path;
    }> = [];
    const seenKeys = new Set<string>();

    const addItem = (item: Descendant | NodeKey | Path) => {
      let path: Path | null = null;
      let node: Descendant | null = null;
      if (Array.isArray(item)) {
        path = item as Path;
        node = nodeGet(editor, path, root);
      } else if (typeof item === 'string' || typeof item === 'number') {
        const entry = findNodeEntryByKey(editor, item, root);
        if (entry) ({ node, path } = entry);
      } else if (item && typeof item === 'object') {
        node = item as Descendant;
        path = nodesPath(editor, node, root);
        if (!path) {
          const k = nodeKey(editor, node, root);
          const entry = k !== null ? findNodeEntryByKey(editor, k, root) : null;
          if (entry) ({ node, path } = entry);
        }
      }
      const key = path && node ? nodeKey(editor, node, root) : null;
      if (!path || !node || key === null || seenKeys.has(String(key))) return;
      seenKeys.add(String(key));
      resolvedNodes.push({
        el: resolveHostForNode(view, path, key),
        key,
        node,
        path,
      });
    };

    if (opts?.nodes?.length) {
      for (const n of opts.nodes) addItem(n);
    } else if (opts?.node) {
      const transferKeys = transferNodes(editor, {
        node: opts.node,
        ...(root !== undefined && { root }),
      });
      if (Array.isArray(transferKeys) && transferKeys.length) {
        for (const k of transferKeys) addItem(k);
      }
      if (!resolvedNodes.length) addItem(opts.node);
    } else {
      const hostEl = closestHost(eventTargetElement(event.target));
      const entry =
        hostEl && editable.contains(hostEl)
          ? resolveBlockEntryFromHost(view, hostEl)
          : null;
      if (entry) addItem(entry.path);
      else {
        const top = resolveTopLevelBlock(editable, event.target);
        if (top) addItem([top.idx]);
      }
    }

    if (resolvedNodes.length === 1) {
      const base = resolvedNodes[0];
      if (isElementNode(base.node) && getDragListKind(base.node) !== null) {
        const baseDepth = getDragListDepth(base.node);
        const parentPath = base.path.slice(0, -1);
        const siblings = siblingsAt(editor, parentPath, root);
        for (let i = (base.path.at(-1) ?? 0) + 1; i < siblings.length; i += 1) {
          const sib = siblings[i];
          if (
            !sib ||
            !isElementNode(sib) ||
            (typeof sib.indent === 'number' && sib.indent >= 1
              ? Math.floor(sib.indent)
              : 0) <= baseDepth
          ) {
            break;
          }
          addItem([...parentPath, i]);
        }
      }
    }
    if (!resolvedNodes.length) return null;

    resolvedNodes.sort((a, b) => pathCompare(a.path, b.path));
    const content = resolvedNodes.map((r) => cloneNodeClean(r.node));
    const slicePayload: DragSlicePayload = {
      content,
      openEnd: 0,
      openStart: 0,
    };
    const encoded = encodeDragFragment({ slice: slicePayload, version: 1 });
    const wrappedHtml = attachFragmentMetadataToHtml(
      serializeClipboardSliceHtml(editor, content),
      encoded,
      'x-editor-fragment',
      false
    );
    const plainText = collectPlainText(content);
    const singleTopIdx =
      resolvedNodes.length === 1 && resolvedNodes[0].path.length === 1
        ? resolvedNodes[0].path[0]
        : undefined;

    try {
      dt.effectAllowed = 'copyMove';
      dt.setData(FRAGMENT_MIME, encoded);
      dt.setData('text/html', wrappedHtml);
      dt.setData('text/plain', plainText);
      if (singleTopIdx !== undefined) {
        dt.setData(DRAG_INDEX_MIME, String(singleTopIdx));
      }
    } catch {
      // Ignore environments restricting DataTransfer writes.
    }

    const draggedElements = resolvedNodes
      .map((r) => r.el)
      .filter((el): el is HTMLElement => el !== null);
    const paths = resolvedNodes.map((r) => r.path);
    const session = beginDragSession({
      dataTransfer: dt,
      document: doc,
      draggedElements,
      fragment: encoded,
      html: wrappedHtml,
      kind: 'block',
      markDragging,
      nodeKeys: resolvedNodes.map((r) => r.key),
      onBlockDragOver: handleBlockDragOver,
      originX: event.clientX,
      plainText,
      slicePayload,
      sourceBlockIndex: singleTopIdx,
      sourceEditable: editable,
      sourceEditor: editor,
      sourceRoot: root,
    });
    if (!session) return null;

    if (!isSessionSwapped(session)) {
      editor.tx((tx) => tx.setSelection(blockNodeSel(paths, root)), {
        merge: false,
        origin: 'dom:drag-start',
        save: false,
      });
    }

    const firstRect = draggedElements[0]?.getBoundingClientRect?.();
    const origin = Object.freeze({
      x: firstRect ? event.clientX - firstRect.left : 0,
      y: firstRect ? event.clientY - firstRect.top : 0,
    });
    const previews = draggedElements.map(previewOf);
    if (previews[0]) {
      Object.assign(previews[0].style, {
        marginLeft: '0',
        marginRight: '0',
        marginTop: '0',
      });
    }
    const lastPreview = previews.at(-1);
    if (lastPreview) lastPreview.style.marginBottom = '0';

    return Object.freeze({ origin, previews });
  };

  return {
    indicate,
    readDropIndicator: () =>
      readDropIndicator(editable) ?? readDropIndicator(editor),
    resolveTarget,
    start,
    subscribeDropIndicator: (listener) => {
      const u1 = subscribeDropIndicator(editable, listener);
      const u2 = subscribeDropIndicator(editor, listener);
      return () => {
        u1();
        u2();
      };
    },
  };
}

function buildPostDropSelection(
  editor: Editor,
  landedPaths: readonly Path[],
  lastNode: Descendant,
  root: string | undefined,
  collapseIndependent = false
): Selection {
  const lastPath = landedPaths.at(-1);
  if (
    !collapseIndependent ||
    !lastPath ||
    isVoidBlockNode(editor, lastNode) ||
    (isElementNode(lastNode) && holdsBlockChildren(editor, lastNode))
  ) {
    return blockNodeSel(landedPaths, root);
  }
  const caret = findLastLeafPoint(lastNode, lastPath);
  return {
    anchor: caret,
    focus: caret,
    kind: 'text',
    ...(root !== undefined && { root }),
  };
}

function repairEmptiedContainer(
  tx: Tx,
  editor: Editor,
  parentPath: Path,
  root: string | undefined,
  trackedPaths?: Path[]
): void {
  if (!parentPath.length) return;
  const currentParent = getNodeAt(tx.children(root), parentPath);
  if (
    !currentParent ||
    !isElementNode(currentParent) ||
    isVoidBlockNode(editor, currentParent) ||
    currentParent.children.length > 0
  ) {
    return;
  }

  if (currentParent.type === 'column' && parentPath.length >= 2) {
    const groupPath = parentPath.slice(0, -1);
    const colIdx = parentPath.at(-1);
    const groupNode = getNodeAt(tx.children(root), groupPath);
    if (
      colIdx !== undefined &&
      groupNode &&
      isElementNode(groupNode) &&
      COLUMN_GROUP_TYPES.has(groupNode.type)
    ) {
      if (groupNode.children.length <= 2) {
        const groupParentPath = groupPath.slice(0, -1);
        const groupIdx = groupPath.at(-1);
        if (groupIdx === undefined) return;
        const remaining = groupNode.children.flatMap((sib, i) =>
          i === colIdx
            ? []
            : isElementNode(sib) && sib.type === 'column'
              ? sib.children.map((ch) => cloneNodeClean(ch))
              : [cloneNodeClean(sib)]
        );
        nodesReplaceChildren(tx, [], {
          at: groupParentPath,
          count: 1,
          index: groupIdx,
          root,
        });
        shiftPaths(trackedPaths, groupPath, -1);
        if (remaining.length) {
          nodesInsert(tx, remaining, {
            at: [...groupParentPath, groupIdx],
            root,
          });
          for (let k = 0; k < remaining.length; k += 1) {
            shiftPaths(trackedPaths, [...groupParentPath, groupIdx + k], 1);
          }
        }
        return;
      }
      nodesReplaceChildren(tx, [], {
        at: groupPath,
        count: 1,
        index: colIdx,
        root,
      });
      shiftPaths(trackedPaths, parentPath, -1);
      return;
    }
  }

  const defaultChild = editor.state.schema.createDefaultChild?.(currentParent);
  nodesInsert(
    tx,
    [
      isElementNode(defaultChild)
        ? defaultChild
        : { children: [{ text: '' }], type: 'paragraph' },
    ],
    { at: [...parentPath, 0], root }
  );
}

function executeSideDrop(
  sourceEditor: Editor,
  sourceEntries: readonly ResolvedNodeEntry[],
  sourceRoot: string | undefined,
  target: ResolvedBlockDropTarget
): boolean {
  const { editor: targetEditor, root: targetRoot } = target.targetView;
  const { side } = target;
  if (!side || !sourceEntries.length) return false;
  const groupType = resolveColumnGroupType(targetEditor, targetRoot);
  if (!groupType) return false;

  const sameDoc = isSameDoc(sourceEditor, targetEditor, sourceRoot, targetRoot);
  const removeSources = (tx: Tx, tracked: Path[]) => {
    if (!sameDoc) return;
    for (const entry of [...sourceEntries].sort((a, b) =>
      pathCompare(b.path, a.path)
    )) {
      const parentPath = entry.path.slice(0, -1);
      const idx = entry.path.at(-1);
      if (idx === undefined) continue;
      nodesReplaceChildren(tx, [], {
        at: parentPath,
        count: 1,
        index: idx,
        root: sourceRoot,
      });
      shiftPaths(tracked, entry.path, -1);
      repairEmptiedContainer(tx, targetEditor, parentPath, sourceRoot, tracked);
    }
  };
  const payloadClones = sourceEntries.map((e) =>
    cloneNodeClean(e.node, !sameDoc)
  );
  const lastPayload = payloadClones.at(-1);
  if (!lastPayload) return false;

  const runSideTx = (fn: (tx: Tx) => Path[]) =>
    targetEditor.tx(
      (tx) =>
        tx.setSelection(
          buildPostDropSelection(targetEditor, fn(tx), lastPayload, targetRoot)
        ),
      { merge: false, origin: 'dom:drag-drop' }
    ) !== null;

  if (target.targetPath.length === 1) {
    const targetBlock = elAt(targetEditor, target.targetPath, targetRoot);
    if (!targetBlock) return false;
    const cols: ElementNode[] = [
      { children: [cloneNodeClean(targetBlock)], type: 'column', width: 50 },
      { children: payloadClones, type: 'column', width: 50 },
    ];
    if (side === 'start') cols.reverse();
    const payloadColIdx = side === 'start' ? 0 : 1;
    return runSideTx((tx) => {
      const tracked = [target.targetPath.slice()];
      removeSources(tx, tracked);
      const destIdx = tracked[0][0] ?? 0;
      nodesReplaceChildren(tx, [], {
        at: [],
        count: 1,
        index: destIdx,
        root: targetRoot,
      });
      nodesInsert(tx, [{ children: cols, type: groupType }], {
        at: [destIdx],
        root: targetRoot,
      });
      return payloadClones.map((_, i) => [destIdx, payloadColIdx, i]);
    });
  }

  const colCtx = resolveColumnContext(
    targetEditor,
    target.targetPath,
    targetRoot
  );
  if (!colCtx) return false;
  const { colIdx, groupPath } = colCtx;
  return runSideTx((tx) => {
    const tracked: Path[] = [
      groupPath.slice(),
      [...groupPath, side === 'start' ? colIdx : colIdx + 1],
    ];
    removeSources(tx, tracked);
    const adjGroupPath = tracked[0];
    const liveGroup = getNodeAt(tx.children(targetRoot), adjGroupPath);
    const currentCols =
      liveGroup && isElementNode(liveGroup) ? liveGroup.children.length : 2;
    const adjIdx = Math.max(
      0,
      Math.min(tracked[1].at(-1) ?? currentCols, currentCols)
    );
    nodesInsert(
      tx,
      [
        {
          children: payloadClones,
          type: 'column',
          width: Math.round((100 / (currentCols + 1)) * 100) / 100,
        },
      ],
      { at: [...adjGroupPath, adjIdx], root: targetRoot }
    );
    return payloadClones.map((_, i) => [...adjGroupPath, adjIdx, i]);
  });
}

/** Block drag-and-drop runtime supporting same-editor, multi-view, and cross-editor drags. */
export function attachDragRuntime(
  editable: HTMLElement,
  editor: Editor,
  options: {
    readonly getBlockElement?: (index: number) => HTMLElement | null;
    readonly isReadOnly: () => boolean;
    readonly root?: string;
    readonly scrollContainer?: HTMLElement | null;
    readonly syncSelectionToDOM: (
      track?: DOMSyncTrack,
      forceResetRanges?: boolean
    ) => void;
    readonly view?: MountedViewEntry;
  }
): DragRuntimeHandle {
  const doc = editable.ownerDocument;
  const view: MountedViewEntry = options.view ?? {
    editable,
    editor,
    getBlockElement:
      options.getBlockElement ??
      ((idx) => (editable.children[idx] as HTMLElement | undefined) ?? null),
    host: editable.parentElement ?? editable,
    isReadOnly: options.isReadOnly,
    root: options.root,
    scrollContainer: options.scrollContainer,
    syncSelectionToDOM: options.syncSelectionToDOM,
  };
  const dragApi = createDOMDragApi(view);

  const clearRestAndRepaint = () => {
    cancelDragRest(doc, editable);
    clearDragScrollRepaint(doc, editable);
  };
  const resetDrag = () => {
    clearRestAndRepaint();
    endActiveDragSession(doc);
    dragApi.indicate(null);
    stopDragAutoscroll(doc);
  };
  const setDropEffect = (
    dt: DataTransfer | null,
    effect: DataTransfer['dropEffect']
  ) => {
    try {
      if (dt) dt.dropEffect = effect;
    } catch {
      // Ignore environments disallowing dropEffect writes.
    }
  };
  const readActiveBlockSession = (event: DragEvent) => {
    const session = readMatchingDragSession(doc, event.dataTransfer);
    if (!session || session.kind !== 'block') return null;
    if (isSessionSwapped(session)) {
      endActiveDragSession(doc);
      return null;
    }
    return session;
  };
  const isCopyDrag = (session: ActiveDragSession, event: DragEvent) =>
    session.copyOnly ||
    getRawSession(session.sourceEditor) !== getRawSession(editor) ||
    isCopyModifierActive(doc, event);

  const handleDragStart = (event: DragEvent) => {
    if (options.isReadOnly() || readActiveDragSession(doc)) return;
    const targetEl = eventTargetElement(event.target);
    const inlineVoid = targetEl?.closest<HTMLElement>(
      '[data-editor-inline="true"][data-editor-void="true"]'
    );
    if (inlineVoid && editable.contains(inlineVoid)) return;
    const nestedHost = targetEl?.closest<HTMLElement>(
      `${ELEMENT_HOST_SELECTOR}[draggable="true"], ${ELEMENT_HOST_SELECTOR}[data-editor-void="true"]`
    );
    if (nestedHost && editable.contains(nestedHost)) {
      const nestedEntry = resolveBlockEntryFromHost(view, nestedHost);
      if (nestedEntry) {
        dragApi.start(event, { nodes: [nestedEntry.path] });
        return;
      }
    }
    const resolved = resolveTopLevelBlock(editable, event.target);
    if (
      !resolved ||
      isNativeTextSelectionDrag(editable, event.target, resolved.el)
    ) {
      return;
    }
    dragApi.start(event, { nodes: [[resolved.idx]] });
  };

  const onDragEnter = (raw: Event) => {
    const event = raw as DragEvent;
    const session = options.isReadOnly() ? null : readActiveBlockSession(event);
    if (!session) return;
    consumeDrag(event);
    setDropEffect(
      event.dataTransfer,
      isCopyDrag(session, event) ? 'copy' : 'move'
    );
  };

  const onDragOver = (raw: Event) => {
    const event = raw as DragEvent;
    const session = options.isReadOnly() ? null : readActiveBlockSession(event);
    if (!session) return;
    const bounds = rectOf(editable);
    if (
      (event.clientX || event.clientY) &&
      bounds &&
      !inRect(bounds, event.clientX, event.clientY)
    ) {
      clearRestAndRepaint();
      stopDragAutoscroll(doc);
      dragApi.indicate(null);
      return;
    }
    consumeDrag(event);
    recordDragOverCoordinates(doc, event);
    stepDragAutoscroll(doc, event.clientY, options.scrollContainer);
    const isCopy = isCopyDrag(session, event);
    const { id: sessionId, nodeKeys, sourceEditor } = session;
    const targetOpts = { copy: isCopy, from: sourceEditor, nodes: nodeKeys };
    const target = dragApi.resolveTarget(event, targetOpts);
    const closedDetails = findClosedDetailsUnder(view, event, nodeKeys);
    scheduleDragRest(
      doc,
      editable,
      closedDetails ? String(closedDetails.key) : null,
      REST_TO_OPEN_MS,
      () => {
        if (!closedDetails) return;
        openClosedDetails(editor, closedDetails.key, closedDetails.host);
        const curState = getGlobalDragStore().byDoc.get(doc);
        if (curState?.repaint) {
          doc.defaultView?.requestAnimationFrame?.(() =>
            curState.repaint?.repaint()
          );
        }
      }
    );
    setDragScrollRepaint(doc, editable, () => {
      const cur = readActiveDragSession(doc);
      const last = getGlobalDragStore().byDoc.get(doc)?.lastDragOver;
      if (!cur || cur.id !== sessionId || !last) return;
      const b = rectOf(editable);
      dragApi.indicate(
        !b || !inRect(b, last.clientX, last.clientY)
          ? null
          : dragApi.resolveTarget(
              { clientX: last.clientX, clientY: last.clientY },
              targetOpts
            )
      );
    });
    setDropEffect(
      event.dataTransfer,
      target ? (isCopy ? 'copy' : 'move') : 'none'
    );
    dragApi.indicate(target);
  };

  const onDragLeave = (raw: Event) => {
    const event = raw as DragEvent;
    const related = event.relatedTarget;
    if (related instanceof Node && editable.contains(related)) return;
    if (!related && (event.clientX || event.clientY)) {
      const r = rectOf(editable);
      if (r && inRect(r, event.clientX, event.clientY)) return;
    }
    clearRestAndRepaint();
    dragApi.indicate(null);
  };

  const onDrop = (raw: Event) => {
    const event = raw as DragEvent;
    const session = readMatchingDragSession(doc, event.dataTransfer);
    if (!session || session.kind !== 'block') {
      let rawIdx = '';
      try {
        rawIdx = event.dataTransfer?.getData(DRAG_INDEX_MIME) ?? '';
      } catch {
        // ignore restricted DataTransfer
      }
      if (/^\d+$/.test(rawIdx)) consumeDrag(event, 'immediate');
      return;
    }
    if (isSessionSwapped(session)) {
      endActiveDragSession(doc);
      consumeDrag(event, 'immediate');
      return;
    }
    if (options.isReadOnly()) {
      endActiveDragSession(doc);
      return;
    }
    if (session.consumed) {
      consumeDrag(event, 'prop');
      return;
    }
    consumeDrag(event, 'prop');

    const isCopy = isCopyDrag(session, event);
    const { sourceEditor, sourceRoot } = session;
    const target = dragApi.resolveTarget(event, {
      copy: isCopy,
      from: sourceEditor,
      nodes: session.nodeKeys,
    });
    const rawEntries = resolveEntriesByKeys(
      sourceEditor,
      session.nodeKeys,
      sourceRoot
    );
    if (!rawEntries) {
      endActiveDragSession(doc);
      return;
    }
    rawEntries.sort((a, b) => pathCompare(a.path, b.path));
    const topSources: ResolvedNodeEntry[] = [];
    for (const entry of rawEntries) {
      const prev = topSources.at(-1);
      if (
        !prev ||
        (!pathEquals(entry.path, prev.path) &&
          !pathIsAncestor(prev.path, entry.path))
      ) {
        topSources.push(entry);
      }
    }
    session.consumed = true;
    cancelDragRest(doc);
    endActiveDragSession(doc);
    if (!target || !topSources.length) return;

    const { editor: targetEditor, root: targetRoot } = target.targetView;
    const logicalEdge = target.dropEdge ?? target.edge;
    const sameSession =
      getRawSession(sourceEditor) === getRawSession(targetEditor);
    const sameDoc = sameSession && sourceRoot === targetRoot;
    const focusDropTarget = () => {
      target.targetView.editable.focus({ preventScroll: true });
      target.targetView.syncSelectionToDOM();
    };
    const invokeTransfer = (op: 'copy' | 'move'): string | null => {
      const payload = {
        from: sourceEditor,
        nodes: topSources.map((e) => e.key),
        ...(targetRoot !== undefined && { root: targetRoot }),
        to: { edge: logicalEdge, key: target.key, path: target.targetPath },
      };
      const res = (
        op === 'copy'
          ? transferCopy(targetEditor, payload)
          : transferMove(targetEditor, payload)
      ) as { readonly status?: unknown } | null | undefined;
      return res && typeof res === 'object' && 'status' in res
        ? typeof res.status === 'string'
          ? res.status
          : ''
        : null;
    };

    if (!isCopy && target.side) {
      if (executeSideDrop(sourceEditor, topSources, sourceRoot, target)) {
        focusDropTarget();
      }
      return;
    }

    const destParentPath =
      logicalEdge === 'inside'
        ? target.targetPath
        : target.targetPath.slice(0, -1);
    const destSiblings = siblingsAt(targetEditor, destParentPath, targetRoot);
    const destSiblingsCount = destParentPath.length
      ? destSiblings.length
      : blockCount(targetEditor, targetRoot);
    const rawInsertIdx =
      logicalEdge === 'inside'
        ? destSiblingsCount
        : (target.targetPath.at(-1) ?? 0) + (logicalEdge === 'after' ? 1 : 0);
    const insertIdx = Math.max(0, Math.min(rawInsertIdx, destSiblingsCount));

    if (isCopy) {
      const status = sameDoc ? invokeTransfer('copy') : null;
      if (status === 'refused') return;
      if (status === 'copied' || status === 'moved') {
        focusDropTarget();
        return;
      }
      const clonedNodes = rebaseCopiedListNodes(
        topSources.map((e) => cloneNodeClean(e.node, true, true)),
        destSiblings,
        insertIdx
      );
      targetEditor.tx(
        (tx) => {
          nodesInsert(tx, clonedNodes, {
            at: [...destParentPath, insertIdx],
            root: targetRoot,
          });
          const lastNode = clonedNodes.at(-1);
          if (lastNode) {
            tx.setSelection(
              buildPostDropSelection(
                targetEditor,
                clonedNodes.map((_, i) => [...destParentPath, insertIdx + i]),
                lastNode,
                targetRoot,
                !sameSession
              )
            );
          }
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      focusDropTarget();
      return;
    }

    const wouldAncestorShift =
      sameDoc &&
      topSources.some(
        (e) =>
          !pathEquals(shiftPathAt(destParentPath, e.path, -1), destParentPath)
      );
    const leavesEmptyContainer =
      sameDoc &&
      topSources.some((entry) => {
        if (entry.path.length <= 1) return false;
        const pPath = entry.path.slice(0, -1);
        const pNode = elAt(sourceEditor, pPath, sourceRoot);
        return Boolean(
          pNode &&
          topSources.filter(
            (o) =>
              o.path.length === entry.path.length &&
              pathEquals(o.path.slice(0, -1), pPath)
          ).length >= pNode.children.length
        );
      });

    if (sameDoc && !wouldAncestorShift && !leavesEmptyContainer) {
      const status = invokeTransfer('move');
      if (status === 'refused') return;
      if (status === 'moved') {
        const landedPaths = topSources
          .map((e) => findBlockPathByKey(targetEditor, e.key, targetRoot))
          .filter((p): p is Path => p !== null);
        if (landedPaths.length) {
          syncDroppedListIds(targetEditor, landedPaths, targetRoot);
          const lastPath = landedPaths.at(-1);
          const lastNode =
            (lastPath ? nodeGet(targetEditor, lastPath, targetRoot) : null) ??
            topSources.at(-1)?.node;
          if (lastNode) {
            targetEditor.tx(
              (tx) =>
                tx.setSelection(
                  buildPostDropSelection(
                    targetEditor,
                    landedPaths,
                    lastNode,
                    targetRoot
                  )
                ),
              { merge: false, origin: 'dom:drag-drop', save: false }
            );
          }
        }
        focusDropTarget();
        return;
      }
    }

    if (!sameSession) return;
    const currentPaths = topSources.map((e) => e.path.slice());
    let nextDest: Path = [...destParentPath, insertIdx];
    const moves: Array<{ from: Path; to: Path }> = [];
    for (let i = 0; i < currentPaths.length; i += 1) {
      const from = currentPaths[i];
      const to = sameDoc ? shiftPathAt(nextDest, from, -1) : nextDest.slice();
      if (!sameDoc || !pathEquals(from, to)) {
        moves.push({ from, to });
        if (sameDoc) remapMovedPaths(currentPaths, from, to, i + 1);
      }
      nextDest = [...to.slice(0, -1), (to.at(-1) ?? 0) + 1];
    }
    if (!moves.length) return;
    const sourceParents = sameDoc
      ? topSources.map((e) => e.path.slice(0, -1)).filter((p) => p.length)
      : [];
    const finalLanded: Path[] = [];
    targetEditor.tx(
      (tx) => {
        const landed: Path[] = [];
        const trackedParents = sourceParents.map((p) => p.slice());
        for (const step of moves) {
          nodesMove(tx, {
            adjusted: true,
            at: step.from,
            fromRoot: sourceRoot,
            to: step.to,
            toRoot: targetRoot,
          });
          if (sameDoc) {
            remapMovedPaths(landed, step.from, step.to);
            remapMovedPaths(trackedParents, step.from, step.to);
          }
          landed.push(step.to.slice());
        }
        for (const parentPath of trackedParents) {
          repairEmptiedContainer(
            tx,
            targetEditor,
            parentPath,
            sourceRoot,
            landed
          );
        }
        finalLanded.push(...landed);
        const lastNode = topSources.at(-1)?.node;
        if (lastNode) {
          tx.setSelection(
            buildPostDropSelection(targetEditor, landed, lastNode, targetRoot)
          );
        }
      },
      { merge: false, origin: 'dom:drag-drop' }
    );
    syncDroppedListIds(targetEditor, finalLanded, targetRoot);
    focusDropTarget();
  };

  const onDragEnd = () => {
    clearRestAndRepaint();
    endActiveDragSession(doc);
  };

  const ac = new AbortController();
  const sig = { signal: ac.signal };
  const releaseCopyModifierTracker = retainCopyModifierTracker(doc);
  for (const [type, fn] of [
    ['dragenter', onDragEnter],
    ['dragover', onDragOver],
    ['dragleave', onDragLeave],
    ['drop', onDrop],
    ['dragend', onDragEnd],
  ] as const) {
    editable.addEventListener(type, fn, sig);
  }

  return {
    destroy: () => {
      resetDrag();
      releaseCopyModifierTracker();
      ac.abort();
    },
    dragApi,
    handleDragStart,
    resetDrag,
  };
}
