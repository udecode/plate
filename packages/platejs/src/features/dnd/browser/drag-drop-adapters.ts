import {
  childrenGet,
  type Descendant,
  DetailsPolicyPort,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  nodeGet,
  type NodeKey,
  nodeKey,
  nodesGet,
  nodesSet,
  type Path,
  pathEquals,
  pathStartsWith,
  type Selection,
} from '../../../core';
import { getRawSession } from '../../../core/commit-pipeline';
import type { ActiveDragSession } from './drag-session';
import { escapeAttrValue } from './drag-session-runtime';

export const FRAGMENT_MIME = 'application/x-editor-fragment';
export const ELEMENT_HOST_SELECTOR =
  '[data-editor-node="element"]:not([data-editor-inline])';
const BLOCK_HOST_SELECTOR = `${ELEMENT_HOST_SELECTOR}, [data-widget-key]`;
export const TABLE_OVERLAY_SELECTOR =
  '[data-table-overlay], [data-table-resize-handle], [data-table-column-handle], [data-table-row-handle-slot], [data-table-extend-bar]';
export const PORTAL_CHILD_SEL =
  ':scope > [data-widget-portal="true"] > :first-child';
export const BAND_PX = 8;
export const STRIP_PX = 24;
export const SIDE_CLEARANCE_PX = 20;
export const SHARED_EDGE_PX = 2;
export const REST_TO_OPEN_MS = 800;
export const PREVIEW_STYLE_PROPS =
  'color direction fontFamily fontSize fontStyle fontWeight letterSpacing lineHeight paddingBottom paddingLeft paddingRight paddingTop textAlign textTransform'.split(
    ' '
  ) as ReadonlyArray<keyof CSSStyleDeclaration>;

const words = (s: string) => new Set(s.split(' '));
const VOID_BLOCK_TYPES = words('hr image img');
export const TRANSIENT_PREVIEW_ATTRS = words(
  'data-actions-open data-gutter-active data-hover-grace data-hovered'
);
export const TABLE_ROW_TYPES = words('tableRow table_row tr');
export const TABLE_CELL_TYPES = words(
  'tableCell tableHeaderCell table_cell td th'
);
export const COLUMN_GROUP_TYPES = words('columnGroup column_group');
export const SUMMARY_TYPES = words('detailsSummary summary');
export const CONTAINER_BLOCK_TYPES = words(
  'blockquote callout column columnGroup column_group details table tableCell tableHeaderCell tableRow table_cell table_row td th tr'
);
const NUMBERED_LIST_TYPES = words(
  'numbered decimal decimal-leading-zero lower-alpha upper-alpha lower-roman upper-roman'
);

type DragListKind = 'bulleted' | 'numbered' | 'task';
export type Tx = Parameters<Parameters<Editor['tx']>[0]>[0];
export type Coords = {
  readonly clientX: number;
  readonly clientY: number;
  readonly target?: EventTarget | null;
};
export interface ResolvedNodeEntry {
  readonly key: NodeKey;
  readonly node: ElementNode;
  readonly path: Path;
}
export interface Candidate extends ResolvedNodeEntry {
  readonly host: HTMLElement | null;
}
export interface DropLevel {
  readonly host: HTMLElement;
  readonly node: ElementNode | null;
  readonly path: Path;
}
export interface BandHit {
  readonly candidate: Candidate;
  readonly distance: number;
  readonly edge: 'after' | 'before';
  readonly line: number;
  readonly width: number;
}

let dragListIdSeq = 0;

const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;
export const styleOf = (el: HTMLElement | null) =>
  el?.ownerDocument.defaultView?.getComputedStyle?.(el) ?? null;
export const isRtl = (host: HTMLElement) => styleOf(host)?.direction === 'rtl';
export const closestHost = (el: Element | null) =>
  el?.closest(BLOCK_HOST_SELECTOR) ?? null;
export const isSameDoc = (
  a: Editor,
  b: Editor,
  aRoot: string | undefined,
  bRoot: string | undefined
) => getRawSession(a) === getRawSession(b) && aRoot === bRoot;
export const inRect = (r: DOMRect, x: number, y: number) =>
  x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
export const isNodeObj = (v: unknown): v is Node =>
  Boolean(v && typeof v === 'object' && 'nodeType' in v);
export const isHardReject = (reason: unknown) =>
  reason === 'no-op' || reason === 'inside-source';
export const elAt = (
  editor: Editor,
  path: Path,
  root?: string
): ElementNode | null => {
  const n = nodeGet(editor, path, root);
  return n && isElementNode(n) ? n : null;
};
export const siblingsAt = (editor: Editor, parentPath: Path, root?: string) =>
  parentPath.length
    ? (elAt(editor, parentPath, root)?.children ?? [])
    : childrenGet(editor, root);
export const isSameOrInside = (
  path: Path,
  entries: readonly ResolvedNodeEntry[]
) =>
  entries.some((e) => pathEquals(path, e.path) || pathStartsWith(path, e.path));
export const blockNodeSel = (
  paths: readonly Path[],
  root?: string
): Selection => ({
  ...(paths[0] && { anchorPath: paths[0] }),
  ...(paths.at(-1) && { focusPath: paths.at(-1) }),
  kind: 'node',
  mode: 'block',
  paths,
  ...(root !== undefined && { root }),
});
export const keyOf = (el: Element) =>
  el.getAttribute('data-editor-node-key') ??
  el.getAttribute('data-node-key') ??
  el.getAttribute('data-widget-key');
export const cssPx = (val: string | undefined, scale: number) =>
  (Number.parseFloat(val ?? '') || 0) * scale;
export const consumeDrag = (ev: Event, stop?: 'immediate' | 'prop') => {
  // native-override: block drag runtime owns drag/drop behavior inside contenteditable
  ev.preventDefault();
  if (stop === 'immediate') ev.stopImmediatePropagation();
  else if (stop === 'prop') ev.stopPropagation();
};

export function getDragListKind(
  node: Descendant | undefined
): DragListKind | null {
  if (!node || !isElementNode(node)) return null;
  const raw = nonEmptyStr(node.listType) ?? nonEmptyStr(node.listStyleType);
  if (!raw) return null;
  if (raw === 'task' || raw === 'todo') return 'task';
  return NUMBERED_LIST_TYPES.has(raw) ? 'numbered' : 'bulleted';
}

export const getDragListDepth = (node: ElementNode) =>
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

export function rebaseCopiedListNodes(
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

export function syncDroppedListIds(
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

export const isVoidBlockNode = (editor: Editor, node: Descendant) =>
  isElementNode(node) &&
  !editor.state.schema.isInline(node.type) &&
  (editor.state.schema.isVoid(node.type) || VOID_BLOCK_TYPES.has(node.type));

export const isBlockElement = (
  editor: Editor,
  node: Descendant
): node is ElementNode =>
  isElementNode(node) && !editor.state.schema.isInline(node.type);

export const holdsBlockChildren = (editor: Editor, node: ElementNode) =>
  !isVoidBlockNode(editor, node) &&
  (node.children.some((c) => isBlockElement(editor, c)) ||
    (CONTAINER_BLOCK_TYPES.has(node.type) && !node.children.some(isTextNode)));

export const eventTargetElement = (
  target: EventTarget | null
): Element | null =>
  isNodeObj(target)
    ? target.nodeType === 1
      ? (target as Element)
      : target.parentElement
    : null;

export const containsColumnTypes = (node: Descendant): boolean =>
  isElementNode(node) &&
  (node.type === 'column' ||
    COLUMN_GROUP_TYPES.has(node.type) ||
    node.children.some(containsColumnTypes));

export function resolveColumnContext(
  editor: Editor,
  path: Path,
  root?: string
) {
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

export function resolveColumnGroupType(
  editor: Editor,
  root: string | undefined
): 'columnGroup' | 'column_group' | null {
  const { nodes } = editor.state.schema;
  const has = (k: string) => Boolean(nodes?.has(k) || hasPlugin(editor, k));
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

export function isClosedDetails(
  editor: Editor,
  node: ElementNode,
  key: NodeKey | null,
  host: HTMLElement | null
): boolean {
  if (node.type !== 'details') return false;
  const policy = editor.getPort(DetailsPolicyPort);
  if (key !== null && typeof policy?.isOpen === 'function') {
    return !policy.isOpen(editor, key);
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

export function openClosedDetails(
  editor: Editor,
  key: NodeKey,
  host: HTMLElement | null
): void {
  const policy = editor.getPort(DetailsPolicyPort) as
    | { readonly setOpen?: (key: NodeKey, open: boolean) => void }
    | undefined;
  if (typeof policy?.setOpen === 'function') {
    policy.setOpen(key, true);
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

export function encodeDragFragment(payload: unknown): string {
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

export function collectPlainText(nodes: readonly Descendant[]): string {
  const walk = (n: Descendant): string =>
    isTextNode(n) ? n.text : n.children.map(walk).join('');
  return nodes.map(walk).join('\n').replaceAll('\uFEFF', '');
}

export function cloneNodeClean(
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

export const isSessionSwapped = (session: ActiveDragSession) => {
  const cur = (
    session.sourceEditor as unknown as { readonly getSession?: () => object }
  ).getSession?.();
  return Boolean(cur && session.sourceSession !== cur);
};

export function findBlockPathByKey(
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

export function findNodeEntryByKey(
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

export function shiftPathAt(path: Path, ref: Path, delta: -1 | 1): Path {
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

export const shiftPaths = (
  paths: Path[] | undefined,
  ref: Path,
  delta: -1 | 1
) => {
  if (!paths) return;
  for (let i = 0; i < paths.length; i += 1) {
    paths[i] = shiftPathAt(paths[i], ref, delta);
  }
};

export const remapMovedPaths = (
  paths: Path[],
  from: Path,
  to: Path,
  start = 0
) => {
  for (let i = start; i < paths.length; i += 1) {
    paths[i] = shiftPathAt(shiftPathAt(paths[i], from, -1), to, 1);
  }
};

export function resolveEntriesByKeys(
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
