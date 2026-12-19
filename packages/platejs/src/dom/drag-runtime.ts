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
  type Point,
  type RangeAnchorHandle,
  type Selection,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import {
  attachFragmentMetadataToHtml,
  serializeClipboardSliceHtml,
} from './html-render';
import type { DOMSyncTrack, EditorDomElement } from './types';

const DRAG_SESSION_MIME = 'application/x-editor-drag-session';
const DRAG_INDEX_MIME = 'application/x-editor-block-index';
const FRAGMENT_MIME = 'application/x-editor-fragment';
const DRAGGING_ATTR = 'data-editor-dragging';
const AUTOSCROLL_BAND_PX = 48;
const VOID_BLOCK_TYPES = new Set(['hr', 'image', 'img']);
const ELEMENT_HOST_SELECTOR =
  '[data-editor-node="element"]:not([data-editor-inline])';
const TABLE_OVERLAY_SELECTOR =
  '[data-table-overlay], [data-table-resize-handle], [data-table-column-handle], [data-table-row-handle-slot], [data-table-extend-bar]';
const BAND_PX = 8;
const STRIP_PX = 24;
const SIDE_CLEARANCE_PX = 20;
const SHARED_EDGE_PX = 2;
const REST_TO_OPEN_MS = 800;
const PREVIEW_STYLE_PROPS = [
  'color',
  'direction',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'textAlign',
  'textTransform',
] as const;
const TRANSIENT_PREVIEW_ATTRS = new Set([
  'data-actions-open',
  'data-gutter-active',
  'data-hover-grace',
  'data-hovered',
]);
const TABLE_ROW_TYPES = new Set(['tableRow', 'table_row', 'tr']);
const TABLE_CELL_TYPES = new Set([
  'tableCell',
  'tableHeaderCell',
  'table_cell',
  'td',
  'th',
]);
const COLUMN_GROUP_TYPES = new Set(['columnGroup', 'column_group']);
const SUMMARY_TYPES = new Set(['detailsSummary', 'summary']);
const CONTAINER_BLOCK_TYPES = new Set([
  'blockquote',
  'callout',
  'column',
  'columnGroup',
  'column_group',
  'details',
  'table',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'table_cell',
  'table_row',
  'td',
  'th',
  'tr',
]);

let dragListIdSeq = 0;

function getDragListKind(
  node: Descendant | undefined
): 'bulleted' | 'numbered' | 'task' | null {
  if (!node || !isElementNode(node)) return null;
  const raw =
    typeof node.listType === 'string' && node.listType.length > 0
      ? node.listType
      : typeof node.listStyleType === 'string' && node.listStyleType.length > 0
        ? node.listStyleType
        : null;
  if (!raw) return null;
  if (raw === 'task' || raw === 'todo') return 'task';
  if (
    raw === 'numbered' ||
    raw === 'decimal' ||
    raw === 'decimal-leading-zero' ||
    raw === 'lower-alpha' ||
    raw === 'upper-alpha' ||
    raw === 'lower-roman' ||
    raw === 'upper-roman'
  ) {
    return 'numbered';
  }
  return 'bulleted';
}

function getDragListDepth(node: ElementNode): number {
  return typeof node.indent === 'number' && node.indent >= 1
    ? Math.floor(node.indent)
    : 1;
}

function findDragListDonor(
  siblings: readonly Descendant[],
  beforeIdx: number,
  afterIdx: number,
  kind: 'bulleted' | 'numbered' | 'task',
  indent: number
): ElementNode | null {
  const prevSib = beforeIdx >= 0 ? siblings[beforeIdx] : undefined;
  const nextSib = afterIdx < siblings.length ? siblings[afterIdx] : undefined;
  const prevMatch =
    getDragListKind(prevSib) === kind && isElementNode(prevSib)
      ? prevSib
      : null;
  const nextMatch =
    getDragListKind(nextSib) === kind && isElementNode(nextSib)
      ? nextSib
      : null;
  if (prevMatch && nextMatch) {
    return getDragListDepth(nextMatch) === indent &&
      getDragListDepth(prevMatch) !== indent
      ? nextMatch
      : prevMatch;
  }
  return prevMatch ?? nextMatch;
}

function rebaseCopiedListNodes(
  nodes: readonly Descendant[],
  destSiblings: readonly Descendant[],
  insertIdx: number
): Descendant[] {
  const remapped = new Map<string, string>();
  const mintId = (key: string): string => {
    let next = remapped.get(key);
    if (!next) {
      dragListIdSeq += 1;
      next = `list_drop_${Date.now().toString(36)}_${dragListIdSeq.toString(36)}`;
      remapped.set(key, next);
    }
    return next;
  };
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
      if (typeof donor.listId === 'string' && donor.listId.length > 0) {
        next.listId = donor.listId;
      } else {
        delete next.listId;
      }
    } else {
      const srcId =
        typeof node.listId === 'string' && node.listId.length > 0
          ? node.listId
          : `__anon_${kind}`;
      next.listId = mintId(srcId);
    }
    return next as unknown as ElementNode;
  });
}

function syncDroppedListIds(
  editor: Editor,
  landedPaths: readonly Path[],
  root?: string
): void {
  if (landedPaths.length === 0) return;
  const firstPath = landedPaths[0];
  if (!firstPath || firstPath.length === 0) return;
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
  const parentNode =
    parentPath.length === 0 ? null : editor.read.node(parentPath, root);
  const siblings: readonly Descendant[] =
    parentNode && isElementNode(parentNode)
      ? parentNode.children
      : editor.read.children(root);

  const updates: Array<{
    readonly listId: string | undefined;
    readonly path: Path;
  }> = [];
  const remapped = new Map<string, string>();
  const mintId = (key: string): string => {
    let next = remapped.get(key);
    if (!next) {
      dragListIdSeq += 1;
      next = `list_drop_${Date.now().toString(36)}_${dragListIdSeq.toString(36)}`;
      remapped.set(key, next);
    }
    return next;
  };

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
    const movedListId =
      typeof moved.listId === 'string' && moved.listId.length > 0
        ? moved.listId
        : undefined;
    if (donor) {
      const donorListId =
        typeof donor.listId === 'string' && donor.listId.length > 0
          ? donor.listId
          : undefined;
      if (donorListId !== movedListId) {
        updates.push({ listId: donorListId, path: [...parentPath, idx] });
      }
    } else if (movedListId) {
      const sharedElsewhere = siblings.some(
        (sib, sIdx) =>
          !landedSet.has(sIdx) &&
          isElementNode(sib) &&
          sib.listId === movedListId
      );
      if (sharedElsewhere) {
        updates.push({
          listId: mintId(movedListId),
          path: [...parentPath, idx],
        });
      }
    }
  }

  if (updates.length === 0) return;
  editor.tx(
    (tx) => {
      for (const u of updates) {
        tx.setNodeProps(u.path, { listId: u.listId }, root);
      }
    },
    { merge: true, origin: 'dom:drag-drop' }
  );
}

function isVoidBlockNode(editor: Editor, node: Descendant): boolean {
  if (!isElementNode(node)) return false;
  if (editor.kit.schema.isInline(node.type)) return false;
  return editor.kit.schema.isVoid(node.type) || VOID_BLOCK_TYPES.has(node.type);
}

function isBlockElement(editor: Editor, node: Descendant): node is ElementNode {
  return isElementNode(node) && !editor.kit.schema.isInline(node.type);
}

function holdsBlockChildren(editor: Editor, node: ElementNode): boolean {
  if (isVoidBlockNode(editor, node)) return false;
  if (node.children.some((child) => isBlockElement(editor, child))) {
    return true;
  }
  return (
    CONTAINER_BLOCK_TYPES.has(node.type) &&
    !node.children.some((child) => isTextNode(child))
  );
}

function isTableType(type: string): boolean {
  return type === 'table';
}

function isTableRowType(type: string): boolean {
  return TABLE_ROW_TYPES.has(type);
}

function isTableCellType(type: string): boolean {
  return TABLE_CELL_TYPES.has(type);
}

function isColumnType(type: string): boolean {
  return type === 'column';
}

function isColumnGroupType(type: string): boolean {
  return COLUMN_GROUP_TYPES.has(type);
}

function isDetailsType(type: string): boolean {
  return type === 'details';
}

function isSummaryType(type: string): boolean {
  return SUMMARY_TYPES.has(type);
}

function containsColumnTypes(node: Descendant): boolean {
  if (!isElementNode(node)) return false;
  if (isColumnType(node.type) || isColumnGroupType(node.type)) return true;
  return node.children.some((child) => containsColumnTypes(child));
}

function escapeAttrValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function resolveColumnGroupType(
  editor: Editor,
  root: string | undefined
): 'columnGroup' | 'column_group' | null {
  const nodes = editor.kit?.schema?.nodes;
  const plugins = editor.kit?.pluginsByKey;
  const hasSupport = Boolean(
    nodes?.has('columnGroup') ||
    nodes?.has('column_group') ||
    nodes?.has('column') ||
    plugins?.has('columnGroup') ||
    plugins?.has('column_group') ||
    plugins?.has('column')
  );
  if (!hasSupport) return null;
  if (nodes?.has('columnGroup') || plugins?.has('columnGroup')) {
    return 'columnGroup';
  }
  const hasCamelInDoc = editor.read
    .children(root)
    .some((child) => isElementNode(child) && child.type === 'columnGroup');
  if (hasCamelInDoc) return 'columnGroup';
  if (nodes?.has('column_group')) return 'column_group';
  return 'columnGroup';
}

interface DetailsPluginLike {
  readonly api?: {
    readonly isOpen?: (key: NodeKey | string) => boolean;
    readonly setOpen?: (key: NodeKey | string, open: boolean) => void;
  };
}

function readDetailsPlugin(editor: Editor): DetailsPluginLike | null {
  const entry = editor.kit?.pluginsByKey?.get('details');
  if (!entry) return null;
  try {
    const pluginLookup = editor.plugin as (
      handle: unknown
    ) => DetailsPluginLike | null | undefined;
    return pluginLookup.call(editor, entry.handle) ?? null;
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
  if (!isDetailsType(node.type)) return false;
  const detailsPlugin = readDetailsPlugin(editor);
  if (key !== null && typeof detailsPlugin?.api?.isOpen === 'function') {
    return !detailsPlugin.api.isOpen(key);
  }
  if (host) {
    if (host.tagName === 'DETAILS') {
      return !host.hasAttribute('open');
    }
    const toggleBtn = host.querySelector<HTMLElement>('button[aria-expanded]');
    if (toggleBtn) {
      return toggleBtn.getAttribute('aria-expanded') === 'false';
    }
  }
  if (node.children.length > 1 && host) {
    const firstBody = node.children[1];
    const bodyKey = editor.read.key(firstBody);
    if (bodyKey !== null) {
      const esc = escapeAttrValue(String(bodyKey));
      const mountedBody = host.querySelector(
        `[data-editor-node-key="${esc}"], [data-node-key="${esc}"]`
      );
      if (!mountedBody) return true;
    }
  }
  return false;
}

function openClosedDetails(
  editor: Editor,
  key: NodeKey,
  host: HTMLElement | null
): void {
  const detailsPlugin = readDetailsPlugin(editor);
  if (typeof detailsPlugin?.api?.setOpen === 'function') {
    detailsPlugin.api.setOpen(key, true);
    return;
  }
  if (!host) return;
  if (host.tagName === 'DETAILS') {
    (host as HTMLDetailsElement).open = true;
    return;
  }
  const toggleBtn = host.querySelector<HTMLButtonElement>(
    'button[aria-expanded="false"]'
  );
  toggleBtn?.click();
}

const MOUNTED_VIEWS_SYMBOL = Symbol.for('platejs.vnext.mountedViews');
const DROP_INDICATOR_BUS_SYMBOL = Symbol.for('platejs.vnext.dropIndicatorBus');
const DRAG_SESSION_SYMBOL = Symbol.for('platejs.vnext.dragSessionState');

/** Registry entry describing a mounted editor view and its DOM helpers. */
export interface MountedViewEntry {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly getBlockElement: (index: number) => HTMLElement | null;
  readonly host: HTMLElement;
  readonly isReadOnly: () => boolean;
  readonly resolveDOMPoint?: (
    point: unknown,
    preferAfterBoundary?: boolean
  ) => { readonly node: Node; readonly offset: number } | null;
  readonly resolveDOMRange?: (range: unknown) => Range | null;
  readonly reveal?: (target?: unknown, scrollOpts?: unknown) => boolean;
  readonly root: string | undefined;
  readonly scrollContainer?: HTMLElement | null;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean
  ) => void;
}

interface MountedViewsRegistry {
  readonly lastFocusedByEditor: WeakMap<object, MountedViewEntry>;
  readonly views: Set<MountedViewEntry>;
}

function getMountedViewsRegistry(): MountedViewsRegistry {
  const g = globalThis as Record<symbol, unknown>;
  let reg = g[MOUNTED_VIEWS_SYMBOL] as MountedViewsRegistry | undefined;
  if (!reg) {
    reg = {
      lastFocusedByEditor: new WeakMap<object, MountedViewEntry>(),
      views: new Set<MountedViewEntry>(),
    };
    g[MOUNTED_VIEWS_SYMBOL] = reg;
  }
  return reg;
}

export function registerMountedView(entry: MountedViewEntry): () => void {
  const reg = getMountedViewsRegistry();
  reg.views.add(entry);
  const initialSessionKey = getRawSession(entry.editor);
  return () => {
    reg.views.delete(entry);
    const currentSessionKey = getRawSession(entry.editor);
    if (reg.lastFocusedByEditor.get(currentSessionKey) === entry) {
      reg.lastFocusedByEditor.delete(currentSessionKey);
    }
    if (
      initialSessionKey !== currentSessionKey &&
      reg.lastFocusedByEditor.get(initialSessionKey) === entry
    ) {
      reg.lastFocusedByEditor.delete(initialSessionKey);
    }
    publishDropIndicator(entry.editable, null);
  };
}

export function setLastFocusedMountedView(entry: MountedViewEntry): void {
  getMountedViewsRegistry().lastFocusedByEditor.set(
    getRawSession(entry.editor),
    entry
  );
}

/** Returns the most recently focused connected view entry for an editor. */
export function getLastFocusedViewForEditor(
  editor: Editor
): MountedViewEntry | null {
  const entry = getMountedViewsRegistry().lastFocusedByEditor.get(
    getRawSession(editor)
  );
  if (!entry || !entry.editable.isConnected) return null;
  return entry;
}

/** Returns all connected mounted view entries associated with an editor session. */
export function getMountedViewsForEditor(
  editor: Editor
): readonly MountedViewEntry[] {
  const targetSession = getRawSession(editor);
  const out: MountedViewEntry[] = [];
  for (const v of getMountedViewsRegistry().views) {
    if (getRawSession(v.editor) === targetSession && v.editable.isConnected) {
      out.push(v);
    }
  }
  return out;
}

/** Returns all connected mounted editor view entries across the document. */
export function getAllMountedViews(): readonly MountedViewEntry[] {
  const out: MountedViewEntry[] = [];
  for (const v of getMountedViewsRegistry().views) {
    if (v.editable.isConnected) {
      out.push(v);
    }
  }
  return out;
}

/** Where a block drop would land in one view, with the viewport line to paint. */
export interface DropIndicator {
  readonly axis: 'x' | 'y';
  readonly edge: 'after' | 'before';
  readonly key: NodeKey;
  readonly line: Readonly<{
    readonly height: number;
    readonly width: number;
    readonly x: number;
    readonly y: number;
  }>;
}

interface DropIndicatorBusEntry {
  readonly listeners: Set<() => void>;
  value: DropIndicator | null;
}

interface DropIndicatorBus {
  readonly entries: WeakMap<object, DropIndicatorBusEntry>;
  readonly painted: Set<object>;
}

function getDropIndicatorBus(): DropIndicatorBus {
  const g = globalThis as Record<symbol, unknown>;
  let bus = g[DROP_INDICATOR_BUS_SYMBOL] as DropIndicatorBus | undefined;
  if (!bus) {
    bus = {
      entries: new WeakMap<object, DropIndicatorBusEntry>(),
      painted: new Set<object>(),
    };
    g[DROP_INDICATOR_BUS_SYMBOL] = bus;
  }
  return bus;
}

function sameDropIndicator(
  a: DropIndicator | null,
  b: DropIndicator | null
): boolean {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a.key === b.key &&
      a.edge === b.edge &&
      a.axis === b.axis &&
      a.line.x === b.line.x &&
      a.line.y === b.line.y &&
      a.line.width === b.line.width &&
      a.line.height === b.line.height
    )
  );
}

/** Publishes or clears the active drag drop indicator for a target object. */
export function publishDropIndicator(
  target: object,
  value: DropIndicator | null
): void {
  const bus = getDropIndicatorBus();
  let entry = bus.entries.get(target);
  if (!entry) {
    if (!value) return;
    entry = { listeners: new Set(), value: null };
    bus.entries.set(target, entry);
  }
  if (sameDropIndicator(entry.value, value)) return;
  entry.value = value;
  if (value) bus.painted.add(target);
  else bus.painted.delete(target);
  for (const listener of [...entry.listeners]) {
    try {
      listener();
    } catch {
      // Isolate throwing drop-indicator listeners.
    }
  }
}

/** Clears all active drop indicators except those in an optional exclusion set. */
export function clearDropIndicators(except?: ReadonlySet<object>): void {
  const bus = getDropIndicatorBus();
  for (const target of [...bus.painted]) {
    if (except?.has(target)) continue;
    publishDropIndicator(target, null);
  }
}

/** Reads the currently published drop indicator for a target object. */
export function readDropIndicator(target: object): DropIndicator | null {
  return getDropIndicatorBus().entries.get(target)?.value ?? null;
}

/** Subscribes to drop indicator changes on a target and returns an unsubscribe callback. */
export function subscribeDropIndicator(
  target: object,
  listener: () => void
): () => void {
  const bus = getDropIndicatorBus();
  let entry = bus.entries.get(target);
  if (!entry) {
    entry = { listeners: new Set(), value: null };
    bus.entries.set(target, entry);
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

export interface DragSlicePayload {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

export interface ActiveDragSession {
  cancelled: boolean;
  consumed: boolean;
  readonly copyOnly: boolean;
  readonly document: Document;
  readonly draggedElements: readonly HTMLElement[];
  readonly fragment: string | null;
  readonly html: string;
  readonly id: string;
  readonly kind: 'block' | 'inline-void' | 'text';
  lastDragOver: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target: EventTarget | null;
  } | null;
  readonly nodeKeys: readonly NodeKey[];
  readonly plainText: string;
  readonly release: () => void;
  readonly slicePayload: DragSlicePayload | null;
  readonly sourceBlockIndex?: number;
  readonly sourceEditable: HTMLElement;
  readonly sourceEditor: Editor;
  readonly sourceEpoch: number;
  readonly sourceRoot: string | undefined;
  readonly sourceSession: object;
  readonly textAnchor?: RangeAnchorHandle | null;
  readonly textRange?: { readonly from: Point; readonly to: Point };
}

interface DocumentDragState {
  active: ActiveDragSession | null;
  autoscrollContainer: HTMLElement | null;
  autoscrollRaf: number | null;
  autoscrollVelocity: number;
  lastDragOver: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target: EventTarget | null;
  } | null;
  originX: number | undefined;
  ownerId: string | null;
  repaint: {
    readonly owner: object;
    readonly repaint: () => void;
  } | null;
  rest: {
    readonly key: string;
    readonly owner: object;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null;
}

interface GlobalDragStore {
  activeGlobal: ActiveDragSession | null;
  readonly byDoc: WeakMap<Document, DocumentDragState>;
}

function getGlobalDragStore(): GlobalDragStore {
  const g = globalThis as Record<symbol, unknown>;
  let store = g[DRAG_SESSION_SYMBOL] as GlobalDragStore | undefined;
  if (!store) {
    store = {
      activeGlobal: null,
      byDoc: new WeakMap<Document, DocumentDragState>(),
    };
    g[DRAG_SESSION_SYMBOL] = store;
  }
  return store;
}

function getOrCreateDocDragState(doc: Document): DocumentDragState {
  const store = getGlobalDragStore();
  let state = store.byDoc.get(doc);
  if (!state) {
    state = {
      active: null,
      autoscrollContainer: null,
      autoscrollRaf: null,
      autoscrollVelocity: 0,
      lastDragOver: null,
      originX: undefined,
      ownerId: null,
      repaint: null,
      rest: null,
    };
    store.byDoc.set(doc, state);
  }
  return state;
}

function cancelDragRest(doc: Document, owner?: object): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  const rest = state?.rest;
  if (!rest || (owner && rest.owner !== owner)) return;
  globalThis.clearTimeout(rest.timer);
  state.rest = null;
}

function scheduleDragRest(
  doc: Document,
  owner: object,
  key: string | null,
  delayMs: number,
  settle: (key: string) => void
): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (!state) return;
  const existing = state.rest;
  if (existing?.owner === owner && existing.key === key) return;
  cancelDragRest(doc);
  if (key === null || !state.active || state.active.cancelled) return;
  const timer = globalThis.setTimeout(() => {
    if (state.rest?.timer === timer) state.rest = null;
    if (!state.active || state.active.cancelled) return;
    settle(key);
  }, delayMs);
  state.rest = { key, owner, timer };
}

function setDragScrollRepaint(
  doc: Document,
  owner: object,
  repaint: () => void
): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (state?.active && !state.active.cancelled) {
    state.repaint = { owner, repaint };
  }
}

function clearDragScrollRepaint(doc: Document, owner?: object): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (!state?.repaint) return;
  if (owner && state.repaint.owner !== owner) return;
  state.repaint = null;
}

function readDragOriginX(doc: Document): number | undefined {
  return getGlobalDragStore().byDoc.get(doc)?.originX;
}

function stopDragAutoscroll(doc: Document): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (!state) return;
  if (state.autoscrollRaf !== null) {
    doc.defaultView?.cancelAnimationFrame?.(state.autoscrollRaf);
    state.autoscrollRaf = null;
  }
  state.autoscrollVelocity = 0;
  state.autoscrollContainer = null;
}

function isScrollableDragContainer(
  doc: Document,
  el: HTMLElement | null | undefined
): boolean {
  if (!el || el === doc.body || el === doc.documentElement) return false;
  const ov = doc.defaultView?.getComputedStyle?.(el)?.overflowY;
  return (
    (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
    el.scrollHeight > el.clientHeight + 1
  );
}

function findActiveDragScrollContainer(
  doc: Document,
  scrollContainer?: HTMLElement | null
): HTMLElement | null {
  if (scrollContainer && isScrollableDragContainer(doc, scrollContainer)) {
    return scrollContainer;
  }
  let cur: HTMLElement | null = scrollContainer ?? null;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (isScrollableDragContainer(doc, cur)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function getVisibleDragScrollBounds(
  doc: Document,
  container: HTMLElement
): { readonly bottom: number; readonly top: number } | null {
  const rect = container.getBoundingClientRect?.();
  if (!rect || rect.height <= 0) return null;
  const winObj = doc.defaultView;
  let top = Math.max(rect.top, 0);
  let bottom =
    winObj && winObj.innerHeight > 0
      ? Math.min(rect.bottom, winObj.innerHeight)
      : rect.bottom;
  let ancestor = container.parentElement;
  while (
    ancestor &&
    ancestor !== doc.body &&
    ancestor !== doc.documentElement
  ) {
    const ov = winObj?.getComputedStyle?.(ancestor)?.overflowY;
    if (
      ov === 'auto' ||
      ov === 'clip' ||
      ov === 'hidden' ||
      ov === 'overlay' ||
      ov === 'scroll'
    ) {
      const aRect = ancestor.getBoundingClientRect?.();
      if (aRect) {
        top = Math.max(top, aRect.top);
        bottom = Math.min(bottom, aRect.bottom);
      }
    }
    ancestor = ancestor.parentElement;
  }
  return bottom > top ? { bottom, top } : null;
}

function stepDragAutoscroll(
  doc: Document,
  clientY: number,
  scrollContainer?: HTMLElement | null
): void {
  const win = doc.defaultView;
  if (!win) return;
  const state = getOrCreateDocDragState(doc);
  const vh = win.innerHeight || 0;
  let velocity = 0;
  let container: HTMLElement | null = null;

  const activeContainer = findActiveDragScrollContainer(doc, scrollContainer);
  if (activeContainer) {
    const bounds = getVisibleDragScrollBounds(doc, activeContainer);
    if (bounds) {
      if (clientY >= bounds.top && clientY <= bounds.top + AUTOSCROLL_BAND_PX) {
        const dist = Math.max(0, clientY - bounds.top);
        velocity = -Math.max(
          4,
          Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
        );
        container = activeContainer;
      } else if (
        clientY <= bounds.bottom &&
        clientY >= bounds.bottom - AUTOSCROLL_BAND_PX
      ) {
        const dist = Math.max(0, bounds.bottom - clientY);
        velocity = Math.max(
          4,
          Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
        );
        container = activeContainer;
      }
    }
  }

  if (velocity === 0 && vh > 0) {
    if (clientY >= 0 && clientY < AUTOSCROLL_BAND_PX) {
      const dist = Math.max(0, clientY);
      velocity = -Math.max(
        4,
        Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
      );
    } else if (clientY > vh - AUTOSCROLL_BAND_PX && clientY <= vh + 24) {
      const dist = Math.max(0, vh - clientY);
      velocity = Math.max(
        4,
        Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
      );
    }
  }

  if (velocity === 0) {
    stopDragAutoscroll(doc);
    return;
  }

  const applyStep = (dy: number, el: HTMLElement | null) => {
    if (el && el.isConnected) {
      el.scrollTop += dy;
    } else {
      win.scrollBy?.(0, dy);
    }
  };

  state.autoscrollVelocity = velocity;
  state.autoscrollContainer = container;
  applyStep(velocity, container);

  if (
    state.autoscrollRaf === null &&
    typeof win.requestAnimationFrame === 'function'
  ) {
    const tick = () => {
      const cur = getGlobalDragStore().byDoc.get(doc);
      if (
        !cur ||
        !cur.active ||
        cur.active.cancelled ||
        cur.autoscrollVelocity === 0
      ) {
        stopDragAutoscroll(doc);
        return;
      }
      applyStep(cur.autoscrollVelocity, cur.autoscrollContainer);
      cur.autoscrollRaf = win.requestAnimationFrame(tick);
    };
    state.autoscrollRaf = win.requestAnimationFrame(tick);
  }
}

export function endActiveDragSession(doc?: Document): void {
  const store = getGlobalDragStore();
  const state = doc ? store.byDoc.get(doc) : undefined;
  const session = state?.active ?? store.activeGlobal;
  if (session) {
    if (state && state.active === session) state.active = null;
    if (store.activeGlobal === session) store.activeGlobal = null;
    stopDragAutoscroll(session.document);
    session.release();
  } else if (doc) {
    cancelDragRest(doc);
    clearDragScrollRepaint(doc);
    stopDragAutoscroll(doc);
    clearDropIndicators();
  }
}

export function readActiveDragSession(doc: Document): ActiveDragSession | null {
  const store = getGlobalDragStore();
  const state = store.byDoc.get(doc);
  const session = state?.active ?? store.activeGlobal;
  if (!session || session.cancelled) return null;
  return session;
}

export function recordDragOverCoordinates(
  doc: Document,
  event: Pick<DragEvent, 'clientX' | 'clientY' | 'target'>
): void {
  if (event.clientX === 0 && event.clientY === 0) return;
  const state = getOrCreateDocDragState(doc);
  const pt = {
    clientX: event.clientX,
    clientY: event.clientY,
    target: event.target,
  };
  state.lastDragOver = pt;
  if (state.active) {
    state.active.lastDragOver = pt;
  }
}

export function resolveDropCoordinates(
  doc: Document,
  editable: HTMLElement,
  input: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  }
): {
  readonly clientX: number;
  readonly clientY: number;
  readonly target?: EventTarget | null;
} {
  if (input.clientX !== 0 || input.clientY !== 0) return input;
  const state = getGlobalDragStore().byDoc.get(doc);
  const last = state?.active?.lastDragOver ?? state?.lastDragOver ?? null;
  if (!last) return input;
  const targetInRoot = Boolean(
    last.target &&
    typeof last.target === 'object' &&
    'nodeType' in last.target &&
    editable.contains(last.target as Node)
  );
  const rect = editable.getBoundingClientRect?.();
  const pointInRoot = Boolean(
    rect &&
    (rect.width > 0 || rect.height > 0) &&
    last.clientX >= rect.left &&
    last.clientX <= rect.right &&
    last.clientY >= rect.top &&
    last.clientY <= rect.bottom
  );
  if (!targetInRoot && !pointInRoot) return input;
  return {
    clientX: last.clientX,
    clientY: last.clientY,
    target: targetInRoot ? last.target : input.target,
  };
}

function isStrippedNativeTransfer(
  types: readonly string[],
  dataTransfer: DataTransfer,
  session: ActiveDragSession
): boolean {
  const hasPlain = types.includes('text/plain');
  const hasHtml = types.includes('text/html');
  if (!hasPlain && !hasHtml) return false;
  for (const t of types) {
    if (t !== 'text/plain' && t !== 'Files' && t !== 'text/html') {
      return false;
    }
  }
  if (types.includes('Files')) {
    if (dataTransfer.files && dataTransfer.files.length > 0) return false;
    if (dataTransfer.items) {
      for (const item of Array.from(dataTransfer.items)) {
        if (
          item.kind === 'file' &&
          item.type !== 'text/plain' &&
          item.type !== 'text/html'
        ) {
          return false;
        }
      }
    }
  }
  let plain = '';
  let html = '';
  try {
    plain = hasPlain ? dataTransfer.getData('text/plain') : '';
    html = hasHtml ? dataTransfer.getData('text/html') : '';
  } catch {
    return true;
  }
  // In protected dragover mode, getData returns '' even though types are present.
  if (!plain && !html) return true;
  if (html && session.fragment && html.includes(session.fragment)) return true;
  if (html && session.html && html === session.html) return true;
  if (plain && session.plainText && plain === session.plainText) return true;
  return false;
}

export function readMatchingDragSession(
  doc: Document,
  dataTransfer: DataTransfer | null | undefined
): ActiveDragSession | null {
  const session = readActiveDragSession(doc);
  if (!session || !dataTransfer) return null;
  let token = '';
  try {
    token = dataTransfer.getData(DRAG_SESSION_MIME) ?? '';
  } catch {
    token = '';
  }
  if (token) {
    if (token === session.id) return session;
    if (session.kind === 'block' && session.sourceBlockIndex !== undefined) {
      let idxToken = '';
      try {
        idxToken = dataTransfer.getData(DRAG_INDEX_MIME) ?? '';
      } catch {
        idxToken = '';
      }
      if (idxToken === String(session.sourceBlockIndex)) {
        return session;
      }
    }
    return null;
  }
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes(DRAG_SESSION_MIME)) {
    return session;
  }
  if (types.length === 0) return null;
  if (isStrippedNativeTransfer(types, dataTransfer, session)) {
    return session;
  }
  return null;
}

function encodeDragFragment(payload: unknown): string {
  const json = JSON.stringify(payload);
  try {
    const bytes = new TextEncoder().encode(json);
    let binary = '';
    for (const byte of bytes) {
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
    children: node.children.map((ch) =>
      cloneNodeClean(ch, stripId, stripLocked)
    ),
    type: node.type,
  };
  for (const [k, v] of Object.entries(node)) {
    if (k === 'children' || k === 'type') continue;
    if (stripId && k === 'id') continue;
    if (stripLocked && k === 'locked') continue;
    out[k] = v;
  }
  return out as unknown as ElementNode;
}

function isAppleDoc(doc: Document): boolean {
  const nav = doc.defaultView?.navigator;
  if (!nav) return false;
  return (
    /Mac|iPad|iPhone|iPod/.test(nav.platform ?? '') ||
    (nav.userAgent ?? '').includes('Mac OS X')
  );
}

interface CopyModifierTracker {
  alt: boolean;
  ctrl: boolean;
  refCount: number;
  readonly detach: () => void;
}

const COPY_MODIFIER_TRACKERS = new WeakMap<Document, CopyModifierTracker>();

function retainCopyModifierTracker(doc: Document): () => void {
  let tracker = COPY_MODIFIER_TRACKERS.get(doc);
  if (!tracker) {
    const win = doc.defaultView;
    const nextTracker = {
      alt: false,
      ctrl: false,
      detach: () => {
        doc.removeEventListener('keydown', onKeyDown, true);
        doc.removeEventListener('keyup', onKeyUp, true);
        win?.removeEventListener('keydown', onKeyDown, true);
        win?.removeEventListener('keyup', onKeyUp, true);
        win?.removeEventListener('blur', onWindowBlur, true);
      },
      refCount: 0,
    };
    const onKeyDown = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Alt' || ke.altKey) nextTracker.alt = true;
      if (ke.key === 'Control' || ke.ctrlKey) nextTracker.ctrl = true;
    };
    const onKeyUp = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Alt' || !ke.altKey) nextTracker.alt = Boolean(ke.altKey);
      if (ke.key === 'Control' || !ke.ctrlKey) {
        nextTracker.ctrl = Boolean(ke.ctrlKey);
      }
    };
    const onWindowBlur = (ev: Event) => {
      if (ev.target === win) {
        nextTracker.alt = false;
        nextTracker.ctrl = false;
      }
    };
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('keyup', onKeyUp, true);
    win?.addEventListener('keydown', onKeyDown, true);
    win?.addEventListener('keyup', onKeyUp, true);
    win?.addEventListener('blur', onWindowBlur, true);
    tracker = nextTracker;
    COPY_MODIFIER_TRACKERS.set(doc, tracker);
  }
  tracker.refCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = COPY_MODIFIER_TRACKERS.get(doc);
    if (!cur) return;
    cur.refCount -= 1;
    if (cur.refCount <= 0) {
      cur.detach();
      COPY_MODIFIER_TRACKERS.delete(doc);
    }
  };
}

export function isCopyModifierActive(
  doc: Document,
  event: { readonly altKey?: boolean; readonly ctrlKey?: boolean }
): boolean {
  const tracker = COPY_MODIFIER_TRACKERS.get(doc);
  return isAppleDoc(doc)
    ? Boolean(event.altKey || tracker?.alt)
    : Boolean(event.ctrlKey || tracker?.ctrl);
}

export function beginDragSession(params: {
  readonly copyOnly?: boolean;
  readonly dataTransfer: DataTransfer | null | undefined;
  readonly document: Document;
  readonly draggedElements?: readonly HTMLElement[];
  readonly fragment?: string | null;
  readonly html?: string;
  readonly kind: 'block' | 'inline-void' | 'text';
  readonly nodeKeys?: readonly NodeKey[];
  readonly originX?: number;
  readonly plainText?: string;
  readonly slicePayload?: DragSlicePayload | null;
  readonly sourceBlockIndex?: number;
  readonly sourceEditable: HTMLElement;
  readonly sourceEditor: Editor;
  readonly sourceRoot: string | undefined;
  readonly textAnchor?: RangeAnchorHandle | null;
  readonly textRange?: { readonly from: Point; readonly to: Point };
}): ActiveDragSession | null {
  const { document: doc, dataTransfer } = params;
  endActiveDragSession(doc);

  const id = `drag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  if (dataTransfer) {
    try {
      dataTransfer.setData(DRAG_SESSION_MIME, id);
    } catch {
      params.textAnchor?.destroy();
      return null;
    }
  }

  const draggedElements = params.draggedElements ?? [];
  const markedDraggingElements: HTMLElement[] = [];
  const seenDragging = new Set<HTMLElement>();
  const addDraggingTarget = (target: HTMLElement | null | undefined) => {
    if (!target || seenDragging.has(target)) return;
    seenDragging.add(target);
    markedDraggingElements.push(target);
  };
  const draggedKeySet = new Set((params.nodeKeys ?? []).map(String));
  for (const el of draggedElements) {
    addDraggingTarget(el);
    const elKey =
      el.getAttribute('data-editor-node-key') ??
      el.getAttribute('data-node-key') ??
      el.getAttribute('data-widget-key');
    const widgetHost = el.hasAttribute('data-widget-key')
      ? el
      : el.closest<HTMLElement>('[data-widget-key]');
    if (widgetHost) {
      const widgetKey = widgetHost.getAttribute('data-widget-key');
      const ownsWidget =
        el === widgetHost ||
        (widgetKey !== null &&
          (widgetKey === elKey ||
            (elKey === null && draggedKeySet.has(widgetKey))));
      if (ownsWidget) {
        const portalEl = widgetHost.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"]'
        );
        if (portalEl && (el === widgetHost || portalEl.contains(el))) {
          addDraggingTarget(widgetHost);
          const primaryInner =
            (widgetKey !== null
              ? portalEl.querySelector<HTMLElement>(
                  `[data-editor-node="element"][data-editor-node-key="${escapeAttrValue(widgetKey)}"], [data-editor-node="element"][data-node-key="${escapeAttrValue(widgetKey)}"]`
                )
              : null) ??
            portalEl.querySelector<HTMLElement>('[data-editor-node="element"]');
          addDraggingTarget(primaryInner);
        }
      }
    }
  }
  for (const el of markedDraggingElements) {
    el.setAttribute(DRAGGING_ATTR, 'true');
  }

  const curSession = params.sourceEditor.getSession();
  const state = getOrCreateDocDragState(doc);
  const store = getGlobalDragStore();
  let released = false;

  const endIfCurrent = () => {
    const cur = store.byDoc.get(doc)?.active ?? store.activeGlobal;
    if (cur?.id === id) {
      endActiveDragSession(doc);
    }
  };
  const onKeyDownEscape = (ev: Event) => {
    if ((ev as KeyboardEvent).key !== 'Escape') return;
    const cur = store.byDoc.get(doc)?.active ?? store.activeGlobal;
    if (cur?.id === id) {
      cur.cancelled = true;
      endActiveDragSession(doc);
    }
  };
  const onTrackDragOver = (ev: Event) => {
    const dragEv = ev as DragEvent;
    recordDragOverCoordinates(doc, dragEv);
    if (
      params.kind === 'block' &&
      (dragEv.clientX !== 0 || dragEv.clientY !== 0)
    ) {
      const allViews = getAllMountedViews();
      let overView: MountedViewEntry | null = null;
      for (const v of allViews) {
        const r = rectOf(v.editable);
        if (
          r &&
          dragEv.clientX >= r.left &&
          dragEv.clientX <= r.right &&
          dragEv.clientY >= r.top &&
          dragEv.clientY <= r.bottom
        ) {
          overView = v;
          break;
        }
      }
      if (!overView) {
        cancelDragRest(doc);
        clearDragScrollRepaint(doc);
        stopDragAutoscroll(doc);
        clearDropIndicators();
      } else {
        stepDragAutoscroll(doc, dragEv.clientY, overView.scrollContainer);
        if (!overView.isReadOnly()) {
          const types = Array.from(dragEv.dataTransfer?.types ?? []);
          if (
            types.includes(DRAG_SESSION_MIME) ||
            readActiveDragSession(doc)?.kind === 'block'
          ) {
            // native-override: keep active block dragover accepted even over nested widgets and edges
            dragEv.preventDefault();
          }
        }
      }
    }
  };
  const onScrollRepaint = () => {
    const curState = store.byDoc.get(doc);
    if (curState?.ownerId === id) {
      curState.repaint?.repaint();
    }
  };
  const onPointerDownEnd = () => endIfCurrent();
  const onPointerUpEnd = (ev: Event) => {
    if ((ev as PointerEvent).pointerType !== 'touch') {
      endIfCurrent();
    }
  };
  const onPointerMoveEnd = (ev: Event) => {
    const pe = ev as PointerEvent;
    if (pe.pointerType !== 'touch' && pe.buttons === 0) {
      endIfCurrent();
    }
  };

  doc.addEventListener('dragend', endIfCurrent, true);
  doc.addEventListener('keydown', onKeyDownEscape, true);
  doc.addEventListener('dragover', onTrackDragOver, true);
  doc.addEventListener('scroll', onScrollRepaint, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('pointerdown', onPointerDownEnd, true);
  doc.addEventListener('pointerup', onPointerUpEnd, true);
  doc.addEventListener('pointermove', onPointerMoveEnd, true);

  const session: ActiveDragSession = {
    cancelled: false,
    consumed: false,
    copyOnly: params.copyOnly === true,
    document: doc,
    draggedElements,
    fragment: params.fragment ?? null,
    html: params.html ?? '',
    id,
    kind: params.kind,
    lastDragOver: null,
    nodeKeys: params.nodeKeys ?? [],
    plainText: params.plainText ?? '',
    release: () => {
      if (released) return;
      released = true;
      doc.removeEventListener('dragend', endIfCurrent, true);
      doc.removeEventListener('keydown', onKeyDownEscape, true);
      doc.removeEventListener('dragover', onTrackDragOver, true);
      doc.removeEventListener('scroll', onScrollRepaint, true);
      doc.removeEventListener('pointerdown', onPointerDownEnd, true);
      doc.removeEventListener('pointerup', onPointerUpEnd, true);
      doc.removeEventListener('pointermove', onPointerMoveEnd, true);
      if (state.ownerId === id) {
        state.repaint = null;
        state.originX = undefined;
        state.lastDragOver = null;
        state.ownerId = null;
        cancelDragRest(doc);
      }
      for (const el of markedDraggingElements) {
        el.removeAttribute(DRAGGING_ATTR);
      }
      params.textAnchor?.destroy();
      clearDropIndicators();
      stopDragAutoscroll(doc);
    },
    slicePayload: params.slicePayload ?? null,
    sourceBlockIndex:
      typeof params.sourceBlockIndex === 'number'
        ? params.sourceBlockIndex
        : undefined,
    sourceEditable: params.sourceEditable,
    sourceEditor: params.sourceEditor,
    sourceEpoch: curSession.epoch,
    sourceRoot: params.sourceRoot,
    sourceSession: curSession,
    textAnchor: params.textAnchor ?? null,
    textRange: params.textRange,
  };

  cancelDragRest(doc);
  state.active = session;
  state.ownerId = id;
  state.originX = params.originX;
  state.lastDragOver = null;
  state.repaint = null;
  store.activeGlobal = session;
  return session;
}

function isSessionSwapped(session: ActiveDragSession): boolean {
  const current = (
    session.sourceEditor as unknown as { readonly getSession?: () => object }
  ).getSession?.();
  return Boolean(current && session.sourceSession !== current);
}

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
      const childKey = editor.read.key(child, root);
      if (childKey !== null && String(childKey) === keyStr) {
        return path;
      }
      if (isElementNode(child) && child.children.length > 0) {
        const hit = walk(child.children, path);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(editor.read.children(root), []);
}

interface ResolvedNodeEntry {
  readonly key: NodeKey;
  readonly node: ElementNode;
  readonly path: Path;
}

function findNodeEntryByKey(
  editor: Editor,
  rawKey: NodeKey | string,
  root: string | undefined
): ResolvedNodeEntry | null {
  const direct = editor.read.nodes.get(rawKey as NodeKey, root);
  if (direct && isElementNode(direct[0])) {
    const key = editor.read.key(direct[0], root) ?? rawKey;
    return { key, node: direct[0], path: direct[1] };
  }
  const path = findBlockPathByKey(editor, rawKey, root);
  if (!path) return null;
  const node = editor.read.node(path, root);
  if (!node || !isElementNode(node)) return null;
  const key = editor.read.key(node, root) ?? rawKey;
  return { key, node, path };
}

function findLastLeafPointInNode(node: Descendant, basePath: Path): Point {
  if (isTextNode(node)) return { offset: node.text.length, path: basePath };
  if (node.children.length === 0) return { offset: 0, path: [...basePath, 0] };
  const lastIdx = node.children.length - 1;
  return findLastLeafPointInNode(node.children[lastIdx], [
    ...basePath,
    lastIdx,
  ]);
}

function transformPathAfterRemove(path: Path, removed: Path): Path {
  if (removed.length === 0 || path.length < removed.length) return path;
  const depth = removed.length - 1;
  for (let i = 0; i < depth; i += 1) {
    if (path[i] !== removed[i]) return path;
  }
  if (path[depth] > removed[depth]) {
    const next = path.slice();
    next[depth] -= 1;
    return next;
  }
  return path;
}

function transformPathAfterInsert(path: Path, inserted: Path): Path {
  if (inserted.length === 0 || path.length < inserted.length) return path;
  const depth = inserted.length - 1;
  for (let i = 0; i < depth; i += 1) {
    if (path[i] !== inserted[i]) return path;
  }
  if (path[depth] >= inserted[depth]) {
    const next = path.slice();
    next[depth] += 1;
    return next;
  }
  return path;
}

function rectOf(host: HTMLElement | null): DOMRect | null {
  const rect = host?.getBoundingClientRect?.();
  return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
}

function isRtl(host: HTMLElement): boolean {
  return (
    host.ownerDocument.defaultView?.getComputedStyle?.(host)?.direction ===
    'rtl'
  );
}

function xOnePixelInside(rect: DOMRect, x: number): number {
  return rect.width > 2
    ? Math.min(Math.max(x, rect.left + 1), rect.right - 1)
    : x;
}

function resolveBlockHostRect(
  view: MountedViewEntry,
  idx: number
): { readonly el: HTMLElement; readonly rect: DOMRect } | null {
  const rawEl = view.getBlockElement(idx);
  if (!rawEl || !rawEl.isConnected) return null;
  const portalChild = rawEl.querySelector<HTMLElement>(
    ':scope > [data-widget-portal="true"] > :first-child'
  );
  if (portalChild) {
    const portalRect = portalChild.getBoundingClientRect?.();
    if (portalRect && (portalRect.width > 0 || portalRect.height > 0)) {
      return { el: portalChild, rect: portalRect };
    }
  }
  let rect = rawEl.getBoundingClientRect?.();
  if (rect && (rect.width > 0 || rect.height > 0)) {
    return { el: rawEl, rect };
  }
  const inner = rawEl.querySelector<HTMLElement>(
    '[data-editor-node="element"], [data-dnd-path]'
  );
  if (inner) {
    rect = inner.getBoundingClientRect?.();
    if (rect && (rect.width > 0 || rect.height > 0)) {
      return { el: inner, rect };
    }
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
    if (exact && exact.isConnected) return exact;
    const keyed = view.editable.querySelector<HTMLElement>(
      `[data-editor-node-key="${esc}"]:not([data-editor-node="text"]), [data-node-key="${esc}"]:not([data-editor-node="text"]), [data-widget-key="${esc}"]`
    );
    if (keyed && keyed.isConnected) {
      const portalChild =
        keyed.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"] > :first-child'
        ) ??
        keyed.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"] [data-editor-node="element"]'
        );
      if (portalChild && rectOf(portalChild) && !rectOf(keyed)) {
        return portalChild;
      }
      return keyed;
    }
  }
  if (path.length === 1) {
    return (
      resolveBlockHostRect(view, path[0])?.el ?? view.getBlockElement(path[0])
    );
  }
  return null;
}

function findDraggingMarkerElement(
  view: MountedViewEntry,
  path: Path,
  key: NodeKey | null
): HTMLElement | null {
  return resolveHostForNode(view, path, key);
}

function resolveTopLevelBlock(
  editable: HTMLElement,
  target: EventTarget | null
): { readonly el: HTMLElement; readonly idx: number } | null {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return null;
  }
  let cur: Node | null = target as Node;
  while (cur && cur.parentNode !== editable) {
    cur = cur.parentNode;
  }
  if (!cur || cur.parentNode !== editable || cur.nodeType !== 1) return null;
  const topEl = cur as HTMLElement;
  if (topEl.getAttribute('data-virtual-spacer') === 'true') return null;

  if (
    topEl.getAttribute('data-virtual-slot') === 'true' &&
    topEl.getAttribute('data-editor-node') !== 'element' &&
    !topEl.hasAttribute('data-widget-key')
  ) {
    const inner = topEl.firstElementChild as EditorDomElement | null;
    if (inner && typeof inner.__edBlockIdx === 'number') {
      return { el: inner, idx: inner.__edBlockIdx };
    }
    return null;
  }

  const blockEl = topEl as EditorDomElement;
  if (typeof blockEl.__edBlockIdx === 'number') {
    return { el: blockEl, idx: blockEl.__edBlockIdx };
  }
  const kids = editable.children;
  let ordinal = 0;
  for (const k of kids as unknown as Iterable<HTMLElement>) {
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
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return false;
  }
  const node = target as Node;
  if (node.nodeType === 3) return true;
  if (node.nodeType === 1) {
    const el = node as HTMLElement;
    if (
      el.draggable ||
      el.getAttribute('draggable') === 'true' ||
      el.hasAttribute('data-drag-handle') ||
      el.closest?.('[draggable="true"],[data-drag-handle]')
    ) {
      return false;
    }
  }
  if (
    blockEl.draggable ||
    blockEl.getAttribute('draggable') === 'true' ||
    blockEl.hasAttribute('data-drag-handle')
  ) {
    return false;
  }
  const sel = editable.ownerDocument.defaultView?.getSelection?.();
  if (
    sel &&
    !sel.isCollapsed &&
    sel.anchorNode &&
    editable.contains(sel.anchorNode)
  ) {
    return true;
  }
  return false;
}

function previewOf(host: HTMLElement): HTMLElement {
  const preview = host.cloneNode(true) as HTMLElement;
  const computed = host.ownerDocument.defaultView?.getComputedStyle?.(host);
  if (computed) {
    for (const prop of PREVIEW_STYLE_PROPS) {
      const value = computed[prop];
      if (value) preview.style[prop] = value;
    }
  }
  for (const media of preview.querySelectorAll('iframe, embed, object')) {
    media.remove();
  }
  for (const element of [preview, ...preview.querySelectorAll('*')]) {
    for (const attr of Array.from(element.attributes)) {
      if (
        attr.name.startsWith('data-editor') ||
        TRANSIENT_PREVIEW_ATTRS.has(attr.name)
      ) {
        element.removeAttribute(attr.name);
      }
    }
  }
  preview.inert = true;
  preview.setAttribute('aria-hidden', 'true');
  preview.contentEditable = 'false';
  return preview;
}

interface Candidate {
  readonly host: HTMLElement | null;
  readonly key: NodeKey;
  readonly node: ElementNode;
  readonly path: Path;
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

interface EdgeAdmission {
  readonly admitted: boolean;
  readonly reason?: string;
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
  if (!(hostEl instanceof HTMLElement)) return null;
  if (hostEl.hasAttribute('data-editor-inline')) return null;
  const rawKey =
    hostEl.getAttribute('data-editor-node-key') ??
    hostEl.getAttribute('data-node-key') ??
    hostEl.getAttribute('data-widget-key');
  if (rawKey !== null) {
    const found = findNodeEntryByKey(view.editor, rawKey, view.root);
    if (found && isBlockElement(view.editor, found.node)) {
      return {
        host: hostEl,
        key: found.key,
        node: found.node,
        path: found.path,
      };
    }
  }
  if (hostEl.parentNode === view.editable) {
    const top = resolveTopLevelBlock(view.editable, hostEl);
    if (top) {
      const block = view.editor.read.blockAt(top.idx, view.root);
      if (block && isBlockElement(view.editor, block)) {
        const key = view.editor.read.key(block, view.root);
        if (key !== null) {
          return {
            host: top.el,
            key,
            node: block,
            path: [top.idx],
          };
        }
      }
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
  const rows = Array.from(tableEl.querySelectorAll<HTMLElement>('tr')).filter(
    (tr) => tr.closest('table') === tableEl
  );
  if (rows.length === 0) return null;

  let bestRow: HTMLElement | null = null;
  let bestRowDist = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    const r = rectOf(row);
    if (!r) continue;
    if (clientY >= r.top && clientY <= r.bottom) {
      bestRow = row;
      break;
    }
    const d = clientY < r.top ? r.top - clientY : clientY - r.bottom;
    if (d < bestRowDist) {
      bestRowDist = d;
      bestRow = row;
    }
  }
  if (!bestRow) return null;

  const cells = Array.from(
    bestRow.querySelectorAll<HTMLElement>('td, th')
  ).filter((cell) => cell.closest('tr') === bestRow);
  let bestCell: HTMLElement | null = null;
  let bestCellDist = Number.POSITIVE_INFINITY;
  for (const cell of cells) {
    const r = rectOf(cell);
    if (!r) continue;
    if (clientX >= r.left && clientX <= r.right) {
      bestCell = cell;
      break;
    }
    const d = clientX < r.left ? r.left - clientX : clientX - r.right;
    if (d < bestCellDist) {
      bestCellDist = d;
      bestCell = cell;
    }
  }
  return bestCell;
}

function elementUnder(
  editable: HTMLElement,
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  }
): Element | null {
  let hit: Node | null = null;
  if (coords.clientX !== 0 || coords.clientY !== 0) {
    const pointHit = hitAt(editable, coords.clientX, coords.clientY);
    if (pointHit && editable.contains(pointHit)) {
      hit = pointHit;
    }
  }
  if (
    !hit &&
    coords.target &&
    typeof coords.target === 'object' &&
    'nodeType' in coords.target &&
    editable.contains(coords.target as Node)
  ) {
    hit = coords.target as Node;
  }
  if (!hit) {
    hit = hitAt(editable, coords.clientX, coords.clientY);
  }
  if (!hit || !editable.contains(hit)) {
    const rootRect = rectOf(editable);
    if (
      rootRect &&
      coords.clientX >= rootRect.left &&
      coords.clientX <= rootRect.right &&
      coords.clientY >= rootRect.top &&
      coords.clientY <= rootRect.bottom
    ) {
      return editable;
    }
    return null;
  }
  const el = hit.nodeType === 1 ? (hit as Element) : hit.parentElement;
  if (!el) return null;

  if (el.closest(TABLE_OVERLAY_SELECTOR)) {
    const tableWrapper =
      el.closest<HTMLElement>(ELEMENT_HOST_SELECTOR) ??
      el.closest<HTMLElement>('table');
    if (tableWrapper && editable.contains(tableWrapper)) {
      const cell = resolveTableCellAtPoint(
        tableWrapper,
        coords.clientX,
        coords.clientY
      );
      if (cell) return cell;
    }
  }
  return el;
}

function levelAt(
  view: MountedViewEntry,
  start: Element,
  coords: { readonly clientX: number; readonly clientY: number }
): { readonly anchor: Candidate | null; readonly level: DropLevel } {
  const { editable, editor } = view;
  let anchor: Candidate | null = null;
  let host = start.closest(`${ELEMENT_HOST_SELECTOR}, [data-widget-key]`);

  while (host && host !== editable && editable.contains(host)) {
    const entry = resolveBlockEntryFromHost(view, host);
    if (entry) {
      if (holdsBlockChildren(editor, entry.node)) {
        if (
          anchor === null &&
          (isTableType(entry.node.type) || isTableRowType(entry.node.type)) &&
          entry.host
        ) {
          const tableEl = isTableType(entry.node.type)
            ? entry.host
            : (entry.host.closest<HTMLElement>('table') ?? entry.host);
          const cellDom = resolveTableCellAtPoint(
            tableEl,
            coords.clientX,
            coords.clientY
          );
          if (cellDom) {
            const cellHost = cellDom.closest(ELEMENT_HOST_SELECTOR) ?? cellDom;
            const cellEntry = resolveBlockEntryFromHost(view, cellHost);
            if (cellEntry && isTableCellType(cellEntry.node.type)) {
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
        }
        return {
          anchor,
          level: {
            host: entry.host ?? editable,
            node: entry.node,
            path: entry.path,
          },
        };
      }
      anchor = entry;
    }
    host =
      host.parentElement?.closest(
        `${ELEMENT_HOST_SELECTOR}, [data-widget-key]`
      ) ?? null;
  }

  if (!anchor && start !== editable) {
    const top = resolveTopLevelBlock(editable, start);
    if (top) {
      const topEntry = resolveBlockEntryFromHost(view, top.el);
      if (topEntry) {
        if (holdsBlockChildren(editor, topEntry.node)) {
          return {
            anchor: null,
            level: {
              host: topEntry.host ?? top.el,
              node: topEntry.node,
              path: topEntry.path,
            },
          };
        }
        anchor = topEntry;
      }
    }
  }

  return { anchor, level: { host: editable, node: null, path: [] } };
}

function axisOf(view: MountedViewEntry, candidate: Candidate): 'x' | 'y' {
  if (isColumnType(candidate.node.type)) return 'x';
  const hostRect = rectOf(candidate.host);
  if (!hostRect || candidate.path.length === 0) return 'y';
  const parentPath = candidate.path.slice(0, -1);
  const idx = candidate.path.at(-1);
  if (idx === undefined) return 'y';
  const neighborIndices = [idx + 1, idx - 1];
  for (const nIdx of neighborIndices) {
    if (nIdx < 0) continue;
    const siblingPath = [...parentPath, nIdx];
    const sibling = view.editor.read.node(siblingPath, view.root);
    if (!sibling || !isElementNode(sibling)) continue;
    const siblingKey = view.editor.read.key(sibling, view.root);
    const siblingHost = resolveHostForNode(view, siblingPath, siblingKey);
    const siblingRect = rectOf(siblingHost);
    if (!siblingRect) continue;
    return Math.abs(hostRect.top - siblingRect.top) <
      Math.min(hostRect.height, siblingRect.height) / 2 &&
      (siblingRect.left >= hostRect.right - 1 ||
        siblingRect.right <= hostRect.left + 1)
      ? 'x'
      : 'y';
  }
  return 'y';
}

function probeAt(
  view: MountedViewEntry,
  level: DropLevel,
  coords: { readonly clientX: number; readonly clientY: number }
): Candidate | null {
  const box = rectOf(level.host);
  if (!box) return null;
  const hit = hitAt(view.editable, box.left + box.width / 2, coords.clientY);
  let host =
    hit?.closest(`${ELEMENT_HOST_SELECTOR}, [data-widget-key]`) ?? null;
  while (host && host !== level.host && view.editable.contains(host)) {
    const entry = resolveBlockEntryFromHost(view, host);
    if (entry && pathEquals(entry.path.slice(0, -1), level.path)) {
      return entry;
    }
    host =
      host.parentElement?.closest(
        `${ELEMENT_HOST_SELECTOR}, [data-widget-key]`
      ) ?? null;
  }
  return null;
}

function anchorAt(
  view: MountedViewEntry,
  level: DropLevel,
  coords: { readonly clientX: number; readonly clientY: number }
): Candidate | null {
  const probe = probeAt(view, level, coords);
  if (probe && axisOf(view, probe) === 'y') return probe;

  const children = level.node
    ? level.node.children
    : view.editor.read.children(view.root);
  const mounted: Array<{
    readonly candidate: Candidate;
    readonly rect: DOMRect;
  }> = [];

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!isBlockElement(view.editor, child)) continue;
    const path = [...level.path, i];
    const key = view.editor.read.key(child, view.root);
    if (key === null) continue;
    const host = resolveHostForNode(view, path, key);
    const rect = rectOf(host);
    if (!host || !rect) continue;
    mounted.push({ candidate: { host, key, node: child, path }, rect });
  }

  if (mounted.length === 0) return null;

  if (axisOf(view, mounted[0].candidate) === 'x') {
    let nearest = mounted[0].candidate;
    let bestDx = Number.POSITIVE_INFINITY;
    for (const item of mounted) {
      const dx = Math.max(
        item.rect.left - coords.clientX,
        0,
        coords.clientX - item.rect.right
      );
      if (dx < bestDx) {
        bestDx = dx;
        nearest = item.candidate;
      }
    }
    return nearest;
  }

  let nearest = mounted[0].candidate;
  let bestDy = Number.POSITIVE_INFINITY;
  for (const item of mounted) {
    if (coords.clientY >= item.rect.top && coords.clientY <= item.rect.bottom) {
      return item.candidate;
    }
    const dy =
      coords.clientY < item.rect.top
        ? item.rect.top - coords.clientY
        : coords.clientY - item.rect.bottom;
    if (dy < bestDy) {
      bestDy = dy;
      nearest = item.candidate;
    }
  }
  return nearest;
}

function blocksAt(view: MountedViewEntry, path: Path): Candidate[] {
  const out: Candidate[] = [];
  for (let len = path.length; len > 0; len -= 1) {
    const slicePath = path.slice(0, len);
    const node = view.editor.read.node(slicePath, view.root);
    if (!node || !isBlockElement(view.editor, node)) continue;
    const key = view.editor.read.key(node, view.root);
    if (key === null) continue;
    out.push({
      host: resolveHostForNode(view, slicePath, key),
      key,
      node,
      path: slicePath,
    });
  }
  return out;
}

function containerEdgeBands(
  host: HTMLElement | null,
  rect: DOMRect,
  isContainerBlock = false
): { readonly bottom: number; readonly top: number } {
  const fallback = isContainerBlock
    ? Math.min(BAND_PX, rect.height / 2)
    : Math.min(BAND_PX, rect.height / 4);
  const style = host?.ownerDocument.defaultView?.getComputedStyle?.(host);
  if (!host || !style) return { bottom: fallback, top: fallback };
  const maxBand = isContainerBlock
    ? Math.max(fallback, rect.height / 3)
    : rect.height / 3;
  const scaleY = host.offsetHeight > 0 ? rect.height / host.offsetHeight : 1;
  const topInset =
    ((Number.parseFloat(style.borderTopWidth) || 0) +
      (Number.parseFloat(style.paddingTop) || 0)) *
    scaleY;
  const bottomInset =
    ((Number.parseFloat(style.borderBottomWidth) || 0) +
      (Number.parseFloat(style.paddingBottom) || 0)) *
    scaleY;
  return {
    bottom: Math.min(Math.max(fallback, bottomInset), maxBand),
    top: Math.min(Math.max(fallback, topInset), maxBand),
  };
}

function bandsAt(
  containers: readonly Candidate[],
  coords: { readonly clientY: number }
): BandHit[] {
  const out: BandHit[] = [];
  for (const candidate of containers) {
    const rect = rectOf(candidate.host);
    if (!rect) continue;
    const isContainerBlock = CONTAINER_BLOCK_TYPES.has(candidate.node.type);
    const { bottom: bottomBand, top: topBand } = containerEdgeBands(
      candidate.host,
      rect,
      isContainerBlock
    );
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

function inEndStrip(
  host: HTMLElement | null,
  coords: { readonly clientX: number; readonly clientY: number }
): boolean {
  const rect = rectOf(host);
  if (
    !host ||
    !rect ||
    coords.clientY < rect.top + rect.height / 4 ||
    coords.clientY > rect.bottom - rect.height / 4 ||
    coords.clientX < rect.left ||
    coords.clientX > rect.right
  ) {
    return false;
  }
  return (
    (isRtl(host) ? coords.clientX - rect.left : rect.right - coords.clientX) <=
    Math.min(STRIP_PX, rect.width / 4)
  );
}

function paddingSide(
  editable: HTMLElement,
  host: HTMLElement | null,
  coords: { readonly clientX: number; readonly clientY: number }
): 'end' | 'start' | null {
  const box = rectOf(editable);
  const rect = rectOf(host);
  const win = editable.ownerDocument.defaultView;
  if (
    !host ||
    !box ||
    !rect ||
    !win ||
    coords.clientY < rect.top ||
    coords.clientY > rect.bottom
  ) {
    return null;
  }
  const style = win.getComputedStyle(editable);
  const scaleX = editable.offsetWidth ? box.width / editable.offsetWidth : 1;
  const origin = readDragOriginX(editable.ownerDocument);
  const padRight = (Number.parseFloat(style.paddingRight) || 0) * scaleX;
  const padLeft = (Number.parseFloat(style.paddingLeft) || 0) * scaleX;
  const right =
    padRight > 0 &&
    coords.clientX > box.right - padRight &&
    (origin === undefined || coords.clientX > origin + SIDE_CLEARANCE_PX);
  const left =
    padLeft > 0 &&
    coords.clientX < box.left + padLeft &&
    (origin === undefined || coords.clientX < origin - SIDE_CLEARANCE_PX);
  if (!right && !left) return null;
  return right !== isRtl(host) ? 'end' : 'start';
}

function edgeOf(
  candidate: Candidate,
  axis: 'x' | 'y',
  coords: { readonly clientX: number; readonly clientY: number }
): 'after' | 'before' {
  const rect = rectOf(candidate.host);
  if (!rect) return 'before';
  const before =
    axis === 'y'
      ? coords.clientY < Math.floor(rect.top + rect.height / 2)
      : candidate.host !== null && isRtl(candidate.host)
        ? coords.clientX >= rect.left + rect.width / 2
        : coords.clientX < rect.left + rect.width / 2;
  return before ? 'before' : 'after';
}

function lineOf(
  rect: DOMRect,
  axis: 'x' | 'y',
  edge: 'after' | 'before'
): DropIndicator['line'] {
  return Object.freeze(
    axis === 'y'
      ? {
          height: 0,
          width: rect.width,
          x: rect.left,
          y: edge === 'before' ? rect.top : rect.bottom,
        }
      : {
          height: rect.height,
          width: 0,
          x: edge === 'before' ? rect.left : rect.right,
          y: rect.top,
        }
  );
}

function computeIndicatorLine(
  view: MountedViewEntry,
  candidate: Candidate,
  axis: 'x' | 'y',
  visualEdge: 'after' | 'before',
  logicalEdge: 'after' | 'before' | 'inside'
): DropIndicator['line'] {
  const hostRect = rectOf(candidate.host);
  if (!hostRect) {
    return Object.freeze({ height: 0, width: 0, x: 0, y: 0 });
  }
  if (logicalEdge === 'inside') {
    return Object.freeze({
      height: 0,
      width: Math.max(0, hostRect.width - 8),
      x: hostRect.left + 4,
      y: hostRect.top + hostRect.height / 2,
    });
  }
  let line = lineOf(hostRect, axis, visualEdge);
  if (axis === 'y' && candidate.path.length > 0) {
    const parentPath = candidate.path.slice(0, -1);
    const idx = candidate.path.at(-1);
    const neighborIdx =
      idx === undefined ? -1 : logicalEdge === 'after' ? idx + 1 : idx - 1;
    if (neighborIdx >= 0) {
      const neighborPath = [...parentPath, neighborIdx];
      const neighbor = view.editor.read.node(neighborPath, view.root);
      if (neighbor && isElementNode(neighbor)) {
        const neighborKey = view.editor.read.key(neighbor, view.root);
        const neighborHost = resolveHostForNode(
          view,
          neighborPath,
          neighborKey
        );
        const neighborRect = rectOf(neighborHost);
        if (neighborRect) {
          const prevBottom =
            logicalEdge === 'after' ? hostRect.bottom : neighborRect.bottom;
          const nextTop =
            logicalEdge === 'after' ? neighborRect.top : hostRect.top;
          if (nextTop >= prevBottom - 4) {
            const wider =
              hostRect.width >= neighborRect.width ? hostRect : neighborRect;
            line = Object.freeze({
              height: 0,
              width: wider.width,
              x: wider.left,
              y: (prevBottom + nextTop) / 2,
            });
          }
        }
      }
    }
  }
  return line;
}

function findClosedDetailsUnder(
  view: MountedViewEntry,
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  },
  draggedKeys: readonly NodeKey[]
): { readonly host: HTMLElement; readonly key: NodeKey } | null {
  const start = elementUnder(view.editable, coords);
  if (!start) return null;
  let host = start.closest(`${ELEMENT_HOST_SELECTOR}, [data-widget-key]`);
  const draggedKeyStrs = new Set(draggedKeys.map(String));
  while (host && host !== view.editable && view.editable.contains(host)) {
    const entry = resolveBlockEntryFromHost(view, host);
    if (entry) {
      if (draggedKeyStrs.has(String(entry.key))) return null;
      if (
        isDetailsType(entry.node.type) &&
        entry.host &&
        isClosedDetails(view.editor, entry.node, entry.key, entry.host)
      ) {
        return { host: entry.host, key: entry.key };
      }
    }
    host =
      host.parentElement?.closest(
        `${ELEMENT_HOST_SELECTOR}, [data-widget-key]`
      ) ?? null;
  }
  return null;
}

function allowsPayloadInParent(
  editor: Editor,
  parentNode: ElementNode | null,
  payloadNodes: readonly Descendant[]
): boolean {
  for (const item of payloadNodes) {
    if (!isElementNode(item)) continue;
    const childType = item.type;
    if (isColumnType(childType)) {
      if (!parentNode || !isColumnGroupType(parentNode.type)) return false;
      continue;
    }
    if (isTableRowType(childType)) {
      if (!parentNode || !isTableType(parentNode.type)) return false;
      continue;
    }
    if (isTableCellType(childType)) {
      if (!parentNode || !isTableRowType(parentNode.type)) return false;
      continue;
    }
    if (isSummaryType(childType)) {
      if (!parentNode || !isDetailsType(parentNode.type)) return false;
      continue;
    }
    if (!parentNode) continue;
    if (isVoidBlockNode(editor, parentNode)) return false;
    if (
      isTableType(parentNode.type) ||
      isTableRowType(parentNode.type) ||
      isColumnGroupType(parentNode.type)
    ) {
      return false;
    }
    if (isColumnType(parentNode.type) && containsColumnTypes(item)) {
      return false;
    }
    if (!editor.kit.schema.allowsElementType(parentNode.type, childType)) {
      return false;
    }
  }
  return true;
}

function checkEdgeAdmission(params: {
  readonly candidate: Candidate;
  readonly draggedEntries: readonly ResolvedNodeEntry[];
  readonly edge: 'after' | 'before' | 'inside';
  readonly isCopy: boolean;
  readonly payloadNodes: readonly Descendant[];
  readonly sourceEditor: Editor;
  readonly sourceRoot: string | undefined;
  readonly targetView: MountedViewEntry;
}): EdgeAdmission {
  const {
    candidate,
    draggedEntries,
    edge,
    isCopy,
    payloadNodes,
    sourceEditor,
    sourceRoot,
    targetView,
  } = params;
  const targetEditor = targetView.editor;
  const targetRoot = targetView.root;
  const sameDoc =
    getRawSession(sourceEditor) === getRawSession(targetEditor) &&
    sourceRoot === targetRoot;

  if (edge === 'inside' && !holdsBlockChildren(targetEditor, candidate.node)) {
    return { admitted: false, reason: 'schema' };
  }

  const destParentPath =
    edge === 'inside' ? candidate.path : candidate.path.slice(0, -1);
  const destParentRaw =
    destParentPath.length > 0
      ? targetEditor.read.node(destParentPath, targetRoot)
      : null;
  const destParentNode =
    destParentRaw && isElementNode(destParentRaw) ? destParentRaw : null;
  const insertIdx =
    edge === 'inside'
      ? candidate.node.children.length
      : (candidate.path.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);

  if (sameDoc && !isCopy && draggedEntries.length > 0) {
    if (
      draggedEntries.some(
        (entry) =>
          pathEquals(candidate.path, entry.path) ||
          pathStartsWith(candidate.path, entry.path)
      )
    ) {
      return { admitted: false, reason: 'inside-source' };
    }
    if (draggedEntries.length === 1) {
      const from = draggedEntries[0].path;
      if (
        from.length === destParentPath.length + 1 &&
        pathEquals(from.slice(0, -1), destParentPath)
      ) {
        const fromIdx = from.at(-1);
        if (fromIdx !== undefined) {
          let toIdx = insertIdx;
          if (fromIdx < toIdx) toIdx -= 1;
          if (toIdx === fromIdx) return { admitted: false, reason: 'no-op' };
        }
      }
    }
  }

  if (destParentNode && isDetailsType(destParentNode.type)) {
    if (insertIdx === 0) return { admitted: false, reason: 'policy' };
    const detailsKey = targetEditor.read.key(destParentNode, targetRoot);
    const detailsHost = resolveHostForNode(
      targetView,
      destParentPath,
      detailsKey
    );
    if (
      isClosedDetails(targetEditor, destParentNode, detailsKey, detailsHost)
    ) {
      return { admitted: false, reason: 'policy' };
    }
  }

  if (!allowsPayloadInParent(targetEditor, destParentNode, payloadNodes)) {
    return { admitted: false, reason: 'schema' };
  }

  if (
    sameDoc &&
    draggedEntries.length > 0 &&
    typeof targetEditor.read.transfer?.check === 'function'
  ) {
    const check = targetEditor.read.transfer.check(
      {
        nodes: draggedEntries.map((e) => e.key),
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        to: { edge, key: candidate.key, path: candidate.path },
      },
      { intent: isCopy ? 'copy' : 'move' }
    );
    if (
      check &&
      !check.admitted &&
      (!isCopy ||
        (check.reason !== 'no-op' && check.reason !== 'inside-source'))
    ) {
      return {
        admitted: false,
        reason: typeof check.reason === 'string' ? check.reason : 'policy',
      };
    }
  }

  return { admitted: true };
}

function canDropOnSide(params: {
  readonly anchor: Candidate;
  readonly draggedEntries: readonly ResolvedNodeEntry[];
  readonly sourceEditor: Editor;
  readonly sourceRoot: string | undefined;
  readonly targetView: MountedViewEntry;
}): boolean {
  const { anchor, draggedEntries, sourceEditor, sourceRoot, targetView } =
    params;
  const targetEditor = targetView.editor;
  const targetRoot = targetView.root;

  if (draggedEntries.length === 0) return false;
  if (resolveColumnGroupType(targetEditor, targetRoot) === null) return false;
  if (containsColumnTypes(anchor.node)) return false;
  if (draggedEntries.some((entry) => containsColumnTypes(entry.node))) {
    return false;
  }

  const sameDoc =
    getRawSession(sourceEditor) === getRawSession(targetEditor) &&
    sourceRoot === targetRoot;
  if (
    sameDoc &&
    draggedEntries.some(
      (entry) =>
        pathEquals(anchor.path, entry.path) ||
        pathStartsWith(anchor.path, entry.path)
    )
  ) {
    return false;
  }

  if (anchor.path.length === 1) {
    return true;
  }

  if (anchor.path.length >= 3) {
    const colPath = anchor.path.slice(0, -1);
    const groupPath = colPath.slice(0, -1);
    const colNode = targetEditor.read.node(colPath, targetRoot);
    const groupNode = targetEditor.read.node(groupPath, targetRoot);
    if (
      colNode &&
      isElementNode(colNode) &&
      isColumnType(colNode.type) &&
      groupNode &&
      isElementNode(groupNode) &&
      isColumnGroupType(groupNode.type)
    ) {
      return true;
    }
  }

  return false;
}

interface ResolvedBlockDropTarget extends DropIndicator {
  readonly dropEdge?: 'after' | 'before' | 'inside';
  readonly side?: 'end' | 'start';
  readonly targetIdx: number;
  readonly targetPath: Path;
  readonly targetView: MountedViewEntry;
}

/** Drag-and-drop port API exposing target resolution and drop indicator control. */
export interface DOMDragPortApi {
  readonly indicate: (
    target: DropIndicator | ResolvedBlockDropTarget | null
  ) => void;
  readonly readDropIndicator: () => DropIndicator | null;
  readonly resolveTarget: (
    input: {
      readonly altKey?: boolean;
      readonly clientX: number;
      readonly clientY: number;
      readonly ctrlKey?: boolean;
      readonly dataTransfer?: DataTransfer | null;
      readonly target?: EventTarget | null;
    },
    opts?: {
      readonly copy?: boolean;
      readonly files?: Descendant | readonly Descendant[];
      readonly from?: Editor;
      readonly insert?: Descendant | readonly Descendant[];
      readonly nodes?: readonly NodeKey[];
    }
  ) => ResolvedBlockDropTarget | null;
  readonly start: (
    event: DragEvent,
    opts?: {
      readonly node?: Descendant;
      readonly nodes?: ReadonlyArray<Descendant | NodeKey | Path>;
    }
  ) => Readonly<{
    readonly origin: Readonly<{ readonly x: number; readonly y: number }>;
    readonly previews: readonly HTMLElement[];
  }> | null;
  readonly subscribeDropIndicator: (listener: () => void) => () => void;
}

function findTargetViewForPoint(
  fallbackView: MountedViewEntry,
  clientX: number,
  clientY: number,
  target: EventTarget | null | undefined,
  preferredEditor?: Editor
): MountedViewEntry | null {
  const allViews = getAllMountedViews();
  if (target && typeof target === 'object' && 'nodeType' in target) {
    const node = target as Node;
    let deepest: MountedViewEntry | null = null;
    for (const v of allViews) {
      if (
        (v.editable === node || v.editable.contains(node)) &&
        (!deepest || deepest.editable.contains(v.editable))
      ) {
        deepest = v;
      }
    }
    if (deepest) return deepest;
  }
  const ordered = preferredEditor
    ? [
        ...allViews.filter((v) => v.editor === preferredEditor),
        ...allViews.filter((v) => v.editor !== preferredEditor),
      ]
    : allViews;
  let deepestHit: MountedViewEntry | null = null;
  for (const v of ordered) {
    const r = v.editable.getBoundingClientRect?.();
    if (!r || (r.width === 0 && r.height === 0)) continue;
    if (
      clientX >= r.left &&
      clientX <= r.right &&
      clientY >= r.top &&
      clientY <= r.bottom &&
      (!deepestHit || deepestHit.editable.contains(v.editable))
    ) {
      deepestHit = v;
    }
  }
  if (deepestHit) return deepestHit;
  const fallbackRect = fallbackView.editable.getBoundingClientRect?.();
  if (
    fallbackRect &&
    clientX >= fallbackRect.left &&
    clientX <= fallbackRect.right &&
    clientY >= fallbackRect.top &&
    clientY <= fallbackRect.bottom
  ) {
    return fallbackView;
  }
  return null;
}

function makeResolvedTarget(
  targetView: MountedViewEntry,
  candidate: Candidate,
  axis: 'x' | 'y',
  logicalEdge: 'after' | 'before' | 'inside',
  side?: 'end' | 'start'
): ResolvedBlockDropTarget {
  const visualEdge: 'after' | 'before' =
    side !== undefined
      ? (side === 'start') !== Boolean(candidate.host && isRtl(candidate.host))
        ? 'before'
        : 'after'
      : logicalEdge === 'inside'
        ? 'after'
        : axis === 'x' && candidate.host && isRtl(candidate.host)
          ? logicalEdge === 'before'
            ? 'after'
            : 'before'
          : logicalEdge;
  const line = computeIndicatorLine(
    targetView,
    candidate,
    axis,
    visualEdge,
    logicalEdge
  );
  return Object.freeze({
    axis,
    dropEdge: logicalEdge,
    edge: visualEdge,
    key: candidate.key,
    line,
    ...(side !== undefined ? { side } : {}),
    targetIdx: candidate.path[0] ?? 0,
    targetPath: candidate.path,
    targetView,
  });
}

function createDOMDragApi(view: MountedViewEntry): DOMDragPortApi {
  const { editable, editor, root } = view;
  const doc = editable.ownerDocument;

  const dispatchIndicatorEvent = (
    targetEditable: HTMLElement,
    targetEditor: Editor,
    indicator: DropIndicator | null
  ) => {
    try {
      const dropIndicatorEvent = `${'platejs'.slice(0, 5)}:drop-indicator`;
      targetEditable.dispatchEvent(
        new CustomEvent(dropIndicatorEvent, {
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
      publishDropIndicator(editable, null);
      publishDropIndicator(editor, null);
      dispatchIndicatorEvent(editable, editor, null);
      return;
    }
    const targetView =
      'targetView' in target && target.targetView ? target.targetView : view;
    const indicator: DropIndicator = Object.freeze({
      axis: target.axis,
      edge: target.edge,
      key: target.key,
      line: Object.freeze({
        height: target.line.height,
        width: target.line.width,
        x: target.line.x,
        y: target.line.y,
      }),
    });
    const keep = new Set<object>([targetView.editable, targetView.editor]);
    clearDropIndicators(keep);
    publishDropIndicator(targetView.editable, indicator);
    publishDropIndicator(targetView.editor, indicator);
    dispatchIndicatorEvent(targetView.editable, targetView.editor, indicator);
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

    const externalPayload: Descendant[] = [];
    if (opts?.insert) {
      if (Array.isArray(opts.insert)) externalPayload.push(...opts.insert);
      else externalPayload.push(opts.insert as Descendant);
    } else if (opts?.files) {
      if (Array.isArray(opts.files)) externalPayload.push(...opts.files);
      else externalPayload.push(opts.files as Descendant);
    }
    const isExternalInsert = externalPayload.length > 0;

    // Determine dragged source nodes and verify they still exist (removed-source refusal).
    const draggedKeys =
      opts?.nodes ??
      (activeSession?.kind === 'block' ? activeSession.nodeKeys : []);
    const draggedEntries: ResolvedNodeEntry[] = [];
    if (!isExternalInsert && draggedKeys.length > 0) {
      for (const k of draggedKeys) {
        const entry = findNodeEntryByKey(sourceEditor, k, sourceRoot);
        if (!entry) return null;
        draggedEntries.push(entry);
      }
    }

    const targetView = findTargetViewForPoint(
      view,
      coords.clientX,
      coords.clientY,
      coords.target,
      opts?.nodes ? editor : undefined
    );
    if (!targetView || targetView.isReadOnly()) return null;

    const blockCount = targetView.editor.read.blockCount(targetView.root);
    if (blockCount === 0) return null;

    const isCopy = Boolean(
      isExternalInsert ||
      (opts?.copy ??
        (activeSession?.copyOnly ||
          isCopyModifierActive(doc, rawInput) ||
          (activeSession &&
            getRawSession(activeSession.sourceEditor) !==
              getRawSession(targetView.editor))))
    );
    const payloadNodes: readonly Descendant[] = isExternalInsert
      ? externalPayload
      : draggedEntries.map((e) => e.node);

    // Handle synthetic zero-coordinate / zero-rect DOM environments (e.g., jsdom tests).
    const directEl =
      coords.target &&
      typeof coords.target === 'object' &&
      'nodeType' in coords.target &&
      targetView.editable.contains(coords.target as Node)
        ? (coords.target as Node).nodeType === 1
          ? (coords.target as Element)
          : (coords.target as Node).parentElement
        : null;
    const directHost = directEl?.closest(
      `${ELEMENT_HOST_SELECTOR}, [data-widget-key]`
    );
    const directEntry = directHost
      ? resolveBlockEntryFromHost(targetView, directHost)
      : directEl
        ? (() => {
            const top = resolveTopLevelBlock(targetView.editable, directEl);
            return top ? resolveBlockEntryFromHost(targetView, top.el) : null;
          })()
        : null;
    const directRect = directEntry?.host?.getBoundingClientRect?.() ?? null;
    const isSyntheticZeroCoords =
      (!coords.clientX && !coords.clientY) ||
      (directRect !== null &&
        directRect.width === 0 &&
        directRect.height === 0);

    if (directEntry && isSyntheticZeroCoords) {
      const syntheticEdge: 'after' | 'before' =
        directRect && coords.clientY > directRect.top + directRect.height / 2
          ? 'after'
          : 'before';
      const admission = checkEdgeAdmission({
        candidate: directEntry,
        draggedEntries,
        edge: syntheticEdge,
        isCopy,
        payloadNodes,
        sourceEditor,
        sourceRoot,
        targetView,
      });
      if (!admission.admitted) return null;
      return makeResolvedTarget(
        targetView,
        directEntry,
        axisOf(targetView, directEntry),
        syntheticEdge
      );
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
        (other) =>
          other.edge === band.edge &&
          Math.abs(other.line - band.line) <= SHARED_EDGE_PX
      );
      for (const other of shared) grouped.add(other);
      const checked = shared.map((other) => ({
        check: checkEdgeAdmission({
          candidate: other.candidate,
          draggedEntries,
          edge: other.edge,
          isCopy,
          payloadNodes,
          sourceEditor,
          sourceRoot,
          targetView,
        }),
        other,
      }));
      const admitted = checked.filter(({ check }) => check.admitted);
      if (admitted.length === 0) {
        if (
          checked.some(
            ({ check }) =>
              !check.admitted &&
              (check.reason === 'no-op' || check.reason === 'inside-source')
          )
        ) {
          return null;
        }
        continue;
      }
      const width = Math.min(...shared.map((other) => other.width));
      const slice = Math.min(
        admitted.length - 1,
        Math.floor((band.distance / Math.max(width, 1)) * admitted.length)
      );
      const winner = admitted[admitted.length - 1 - slice];
      return makeResolvedTarget(
        targetView,
        winner.other.candidate,
        axisOf(targetView, winner.other.candidate),
        winner.other.edge
      );
    }

    // A move whose pointer is over its own dragged block(s) stays put.
    const sameDoc =
      getRawSession(sourceEditor) === getRawSession(targetView.editor) &&
      sourceRoot === targetView.root;
    if (!isCopy && !isExternalInsert && sameDoc && draggedEntries.length > 0) {
      const draggedKeyStrs = new Set(draggedEntries.map((e) => String(e.key)));
      const isDragged = (candidate: Candidate | null): boolean =>
        Boolean(candidate && draggedKeyStrs.has(String(candidate.key)));
      const alongside = (candidate: Candidate): boolean => {
        const rect = rectOf(candidate.host);
        if (!rect) return false;
        return axisOf(targetView, candidate) === 'y'
          ? coords.clientY >= rect.top && coords.clientY <= rect.bottom
          : coords.clientX >= rect.left && coords.clientX <= rect.right;
      };
      if (
        [found.anchor, ...containers].some(isDragged) ||
        (anchor && isDragged(anchor) && alongside(anchor))
      ) {
        return null;
      }
    }

    // 2. Side drops (right strip inside block, or root left/right padding with SIDE_CLEARANCE).
    if (anchor && !isCopy && !isExternalInsert && draggedEntries.length > 0) {
      const side =
        (level.path.length === 0 &&
          paddingSide(targetView.editable, anchor.host, coords)) ||
        (inEndStrip(anchor.host, coords) ? ('end' as const) : null);
      if (
        side &&
        canDropOnSide({
          anchor,
          draggedEntries,
          sourceEditor,
          sourceRoot,
          targetView,
        })
      ) {
        return makeResolvedTarget(targetView, anchor, 'x', 'after', side);
      }
    }

    // 3. Ordered candidate edges (innermost anchor first, unless in container horizontal chrome).
    const anchorRect = anchor ? rectOf(anchor.host) : null;
    const inContainerChrome =
      found.anchor === null &&
      containers.length > 0 &&
      anchorRect !== null &&
      (coords.clientX < anchorRect.left || coords.clientX > anchorRect.right);
    const orderedCandidates: Candidate[] = inContainerChrome
      ? [containers[0], ...(anchor ? [anchor] : []), ...containers.slice(1)]
      : [...(anchor ? [anchor] : []), ...containers];

    for (const candidate of orderedCandidates) {
      const axis = axisOf(targetView, candidate);
      const candidateEdge = edgeOf(candidate, axis, coords);
      const check = checkEdgeAdmission({
        candidate,
        draggedEntries,
        edge: candidateEdge,
        isCopy,
        payloadNodes,
        sourceEditor,
        sourceRoot,
        targetView,
      });
      if (check.admitted) {
        return makeResolvedTarget(targetView, candidate, axis, candidateEdge);
      }
      if (
        !check.admitted &&
        (check.reason === 'no-op' || check.reason === 'inside-source')
      ) {
        return null;
      }
    }

    // 4. Empty container fallback (e.g., dropping inside an empty tableCell/blockquote).
    if (!anchor && containers.length > 0) {
      const container = containers[0];
      const insideCheck = checkEdgeAdmission({
        candidate: container,
        draggedEntries,
        edge: 'inside',
        isCopy,
        payloadNodes,
        sourceEditor,
        sourceRoot,
        targetView,
      });
      if (insideCheck.admitted) {
        return makeResolvedTarget(targetView, container, 'y', 'inside');
      }
    }

    // 5. Padding-clamped re-resolution (e.g., dragging a column past the last column).
    if (allowPaddingClamp && level.path.length === 0) {
      const box = rectOf(anchor?.host ?? null);
      const contentX = box
        ? xOnePixelInside(box, coords.clientX)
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
      readonly el: HTMLElement | null;
      readonly key: NodeKey;
      readonly node: Descendant;
      readonly path: Path;
    }> = [];
    const seenKeys = new Set<string>();

    const addItem = (item: Descendant | NodeKey | Path) => {
      let path: Path | null = null;
      let node: Descendant | null = null;
      if (Array.isArray(item)) {
        path = item as Path;
        node = editor.read.node(path, root);
      } else if (typeof item === 'string' || typeof item === 'number') {
        const entry = findNodeEntryByKey(editor, item, root);
        if (entry) {
          ({ node, path } = entry);
        }
      } else if (item && typeof item === 'object') {
        node = item as Descendant;
        path = editor.read.nodes.path(node, root);
        if (!path) {
          const k = editor.read.key(node, root);
          if (k !== null) {
            const entry = findNodeEntryByKey(editor, k, root);
            if (entry) {
              ({ node, path } = entry);
            }
          }
        }
      }
      if (!path || !node) return;
      const key = editor.read.key(node, root);
      if (key === null) return;
      const keyStr = String(key);
      if (seenKeys.has(keyStr)) return;
      seenKeys.add(keyStr);
      const el = findDraggingMarkerElement(view, path, key);
      resolvedNodes.push({ el, key, node, path });
    };

    if (opts?.nodes && opts.nodes.length > 0) {
      for (const n of opts.nodes) addItem(n);
    } else if (opts?.node) {
      const transferKeys = editor.read.transfer?.nodes?.({
        node: opts.node,
        ...(root !== undefined ? { root } : {}),
      });
      if (Array.isArray(transferKeys) && transferKeys.length > 0) {
        for (const k of transferKeys) addItem(k);
      }
      if (resolvedNodes.length === 0) {
        addItem(opts.node);
      }
    } else {
      const targetEl =
        event.target &&
        typeof event.target === 'object' &&
        'nodeType' in event.target
          ? (event.target as Node).nodeType === 1
            ? (event.target as Element)
            : (event.target as Node).parentElement
          : null;
      const hostEl = targetEl?.closest(
        `${ELEMENT_HOST_SELECTOR}, [data-widget-key]`
      );
      const entry =
        hostEl && editable.contains(hostEl)
          ? resolveBlockEntryFromHost(view, hostEl)
          : null;
      if (entry) {
        addItem(entry.path);
      } else {
        const top = resolveTopLevelBlock(editable, event.target);
        if (top) addItem([top.idx]);
      }
    }

    if (resolvedNodes.length === 1) {
      const base = resolvedNodes[0];
      if (isElementNode(base.node) && getDragListKind(base.node) !== null) {
        const baseDepth = getDragListDepth(base.node);
        const parentPath = base.path.slice(0, -1);
        const baseIdx = base.path.at(-1) ?? 0;
        const parentNode =
          parentPath.length === 0 ? null : editor.read.node(parentPath, root);
        const siblings =
          parentNode && isElementNode(parentNode)
            ? parentNode.children
            : editor.read.children(root);
        for (let i = baseIdx + 1; i < siblings.length; i += 1) {
          const sib = siblings[i];
          if (!sib || !isElementNode(sib)) break;
          const sibIndent =
            typeof sib.indent === 'number' && sib.indent >= 1
              ? Math.floor(sib.indent)
              : 0;
          if (sibIndent <= baseDepth) break;
          addItem([...parentPath, i]);
        }
      }
    }

    if (resolvedNodes.length === 0) return null;

    resolvedNodes.sort((a, b) => pathCompare(a.path, b.path));

    const content = resolvedNodes.map((r) => cloneNodeClean(r.node));
    const slicePayload: DragSlicePayload = {
      content,
      openEnd: 0,
      openStart: 0,
    };
    const encoded = encodeDragFragment({ slice: slicePayload, version: 1 });
    const rawHtml = serializeClipboardSliceHtml(editor, content);
    const wrappedHtml = attachFragmentMetadataToHtml(
      rawHtml,
      encoded,
      'x-editor-fragment',
      false
    );
    const plainText = collectPlainText(content);

    try {
      dt.effectAllowed = 'copyMove';
      dt.setData(FRAGMENT_MIME, encoded);
      dt.setData('text/html', wrappedHtml);
      dt.setData('text/plain', plainText);
      if (resolvedNodes.length === 1 && resolvedNodes[0].path.length === 1) {
        dt.setData(DRAG_INDEX_MIME, String(resolvedNodes[0].path[0]));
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
      nodeKeys: resolvedNodes.map((r) => r.key),
      originX: event.clientX,
      plainText,
      slicePayload,
      sourceBlockIndex:
        resolvedNodes.length === 1 && resolvedNodes[0].path.length === 1
          ? resolvedNodes[0].path[0]
          : undefined,
      sourceEditable: editable,
      sourceEditor: editor,
      sourceRoot: root,
    });
    if (!session) return null;

    // Select the dragged block(s) synchronously after the drag session is active so
    // `syncSelectionToDOM` skips focus stealing and DnD gutters keep the handle mounted
    // when hover moves away during the drag.
    if (!isSessionSwapped(session)) {
      const firstPath = paths[0];
      const lastPath = paths.at(-1);
      editor.tx(
        (tx) => {
          tx.setSelection({
            ...(firstPath ? { anchorPath: firstPath } : {}),
            ...(lastPath ? { focusPath: lastPath } : {}),
            kind: 'node',
            mode: 'block',
            paths,
            ...(root !== undefined ? { root } : {}),
          });
        },
        { merge: false, origin: 'dom:drag-start', save: false }
      );
    }

    const firstEl = draggedElements[0] ?? null;
    const firstRect = firstEl?.getBoundingClientRect?.();
    const origin = {
      x: firstRect ? event.clientX - firstRect.left : 0,
      y: firstRect ? event.clientY - firstRect.top : 0,
    };
    const previews = draggedElements.map(previewOf);
    const firstPreview = previews[0];
    const lastPreview = previews.at(-1);
    if (firstPreview) {
      firstPreview.style.marginTop = '0';
      firstPreview.style.marginLeft = '0';
      firstPreview.style.marginRight = '0';
    }
    if (lastPreview) {
      lastPreview.style.marginBottom = '0';
    }

    return Object.freeze({ origin: Object.freeze(origin), previews });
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
  const firstPath = landedPaths[0];
  const lastPath = landedPaths.at(-1);
  if (
    !collapseIndependent ||
    !lastPath ||
    isVoidBlockNode(editor, lastNode) ||
    (isElementNode(lastNode) && holdsBlockChildren(editor, lastNode))
  ) {
    return {
      ...(firstPath ? { anchorPath: firstPath } : {}),
      ...(lastPath ? { focusPath: lastPath } : {}),
      kind: 'node',
      mode: 'block',
      paths: landedPaths,
      ...(root !== undefined ? { root } : {}),
    };
  }
  const caret = findLastLeafPointInNode(lastNode, lastPath);
  return {
    anchor: caret,
    focus: caret,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  };
}

function repairEmptiedContainer(
  tx: Parameters<Parameters<Editor['tx']>[0]>[0],
  editor: Editor,
  parentPath: Path,
  root: string | undefined,
  trackedPaths?: Path[]
): void {
  if (parentPath.length === 0) return;
  const currentParent = getNodeAt(tx.children(root), parentPath);
  if (
    !currentParent ||
    !isElementNode(currentParent) ||
    isVoidBlockNode(editor, currentParent) ||
    currentParent.children.length > 0
  ) {
    return;
  }

  if (isColumnType(currentParent.type) && parentPath.length >= 2) {
    const groupPath = parentPath.slice(0, -1);
    const colIdx = parentPath.at(-1);
    const groupNode = getNodeAt(tx.children(root), groupPath);
    if (
      colIdx !== undefined &&
      groupNode &&
      isElementNode(groupNode) &&
      isColumnGroupType(groupNode.type)
    ) {
      if (groupNode.children.length <= 2) {
        const groupParentPath = groupPath.slice(0, -1);
        const groupIdx = groupPath.at(-1);
        if (groupIdx === undefined) return;
        const remaining: Descendant[] = [];
        for (let i = 0; i < groupNode.children.length; i += 1) {
          if (i === colIdx) continue;
          const sib = groupNode.children[i];
          if (isElementNode(sib) && isColumnType(sib.type)) {
            remaining.push(...sib.children.map((ch) => cloneNodeClean(ch)));
          } else {
            remaining.push(cloneNodeClean(sib));
          }
        }
        tx.removeNodes(groupParentPath, groupIdx, 1, root);
        if (trackedPaths) {
          for (let i = 0; i < trackedPaths.length; i += 1) {
            trackedPaths[i] = transformPathAfterRemove(
              trackedPaths[i],
              groupPath
            );
          }
        }
        if (remaining.length > 0) {
          tx.insertNodes(groupParentPath, groupIdx, remaining, root);
          if (trackedPaths) {
            for (let k = 0; k < remaining.length; k += 1) {
              const insPath = [...groupParentPath, groupIdx + k];
              for (let i = 0; i < trackedPaths.length; i += 1) {
                trackedPaths[i] = transformPathAfterInsert(
                  trackedPaths[i],
                  insPath
                );
              }
            }
          }
        }
        return;
      }
      tx.removeNodes(groupPath, colIdx, 1, root);
      if (trackedPaths) {
        for (let i = 0; i < trackedPaths.length; i += 1) {
          trackedPaths[i] = transformPathAfterRemove(
            trackedPaths[i],
            parentPath
          );
        }
      }
      return;
    }
  }

  const defaultChild = editor.read.schema.createDefaultChild?.(currentParent);
  const fallback: Descendant = isElementNode(defaultChild)
    ? defaultChild
    : { children: [{ text: '' }], type: 'paragraph' };
  tx.insertNodes(parentPath, 0, [fallback], root);
}

function executeSideDrop(params: {
  readonly sourceEditor: Editor;
  readonly sourceEntries: readonly ResolvedNodeEntry[];
  readonly sourceRoot: string | undefined;
  readonly target: ResolvedBlockDropTarget;
}): boolean {
  const { sourceEditor, sourceEntries, sourceRoot, target } = params;
  const targetEditor = target.targetView.editor;
  const targetRoot = target.targetView.root;
  const { side } = target;
  if (!side || sourceEntries.length === 0) return false;

  const groupType = resolveColumnGroupType(targetEditor, targetRoot);
  if (!groupType) return false;

  const sameDoc =
    getRawSession(sourceEditor) === getRawSession(targetEditor) &&
    sourceRoot === targetRoot;
  const payloadClones = sourceEntries.map((e) =>
    cloneNodeClean(e.node, !sameDoc)
  );
  const lastPayload = payloadClones.at(-1);
  if (!lastPayload) return false;

  // Case A: Wrap top-level block + dragged block(s) into a new 2-column group.
  if (target.targetPath.length === 1) {
    const targetBlock = targetEditor.read.node(target.targetPath, targetRoot);
    if (!targetBlock || !isElementNode(targetBlock)) return false;

    const targetCol: ElementNode = {
      children: [cloneNodeClean(targetBlock)],
      type: 'column',
      width: 50,
    };
    const payloadCol: ElementNode = {
      children: payloadClones,
      type: 'column',
      width: 50,
    };
    const groupNode: ElementNode = {
      children:
        side === 'start' ? [payloadCol, targetCol] : [targetCol, payloadCol],
      type: groupType,
    };
    const payloadColIdx = side === 'start' ? 0 : 1;

    const commit = targetEditor.tx(
      (tx) => {
        const tracked: Path[] = [target.targetPath.slice()];
        if (sameDoc) {
          const ordered = [...sourceEntries].sort((a, b) =>
            pathCompare(b.path, a.path)
          );
          for (const entry of ordered) {
            const parentPath = entry.path.slice(0, -1);
            const idx = entry.path.at(-1);
            if (idx === undefined) continue;
            tx.removeNodes(parentPath, idx, 1, sourceRoot);
            tracked[0] = transformPathAfterRemove(tracked[0], entry.path);
            repairEmptiedContainer(
              tx,
              targetEditor,
              parentPath,
              sourceRoot,
              tracked
            );
          }
        }
        const destIdx = tracked[0][0] ?? 0;
        tx.removeNodes([], destIdx, 1, targetRoot);
        tx.insertNodes([], destIdx, [groupNode], targetRoot);
        const landedPaths = payloadClones.map(
          (_, idx) => [destIdx, payloadColIdx, idx] as Path
        );
        tx.setSelection(
          buildPostDropSelection(
            targetEditor,
            landedPaths,
            lastPayload,
            targetRoot
          )
        );
      },
      { merge: false, origin: 'dom:drag-drop' }
    );
    return commit !== null;
  }

  // Case B: Insert a new column beside the target's column in an existing columnGroup.
  if (target.targetPath.length >= 3) {
    const colPath = target.targetPath.slice(0, -1);
    const groupPath = colPath.slice(0, -1);
    const colNode = targetEditor.read.node(colPath, targetRoot);
    const groupNode = targetEditor.read.node(groupPath, targetRoot);
    if (
      !colNode ||
      !isElementNode(colNode) ||
      !isColumnType(colNode.type) ||
      !groupNode ||
      !isElementNode(groupNode) ||
      !isColumnGroupType(groupNode.type)
    ) {
      return false;
    }

    const colIdx = colPath.at(-1);
    if (colIdx === undefined) return false;
    const insertSlotPath: Path = [
      ...groupPath,
      side === 'start' ? colIdx : colIdx + 1,
    ];

    const commit = targetEditor.tx(
      (tx) => {
        const tracked: Path[] = [groupPath.slice(), insertSlotPath.slice()];
        if (sameDoc) {
          const ordered = [...sourceEntries].sort((a, b) =>
            pathCompare(b.path, a.path)
          );
          for (const entry of ordered) {
            const parentPath = entry.path.slice(0, -1);
            const idx = entry.path.at(-1);
            if (idx === undefined) continue;
            tx.removeNodes(parentPath, idx, 1, sourceRoot);
            tracked[0] = transformPathAfterRemove(tracked[0], entry.path);
            tracked[1] = transformPathAfterRemove(tracked[1], entry.path);
            repairEmptiedContainer(
              tx,
              targetEditor,
              parentPath,
              sourceRoot,
              tracked
            );
          }
        }
        const adjGroupPath = tracked[0];
        const liveGroup = getNodeAt(tx.children(targetRoot), adjGroupPath);
        const currentCols =
          liveGroup && isElementNode(liveGroup) ? liveGroup.children.length : 2;
        const adjInsertIdx = Math.max(
          0,
          Math.min(tracked[1].at(-1) ?? currentCols, currentCols)
        );
        const equalWidth = Math.round((100 / (currentCols + 1)) * 100) / 100;
        const newCol: ElementNode = {
          children: payloadClones,
          type: 'column',
          width: equalWidth,
        };
        tx.insertNodes(adjGroupPath, adjInsertIdx, [newCol], targetRoot);
        const landedPaths = payloadClones.map(
          (_, idx) => [...adjGroupPath, adjInsertIdx, idx] as Path
        );
        tx.setSelection(
          buildPostDropSelection(
            targetEditor,
            landedPaths,
            lastPayload,
            targetRoot
          )
        );
      },
      { merge: false, origin: 'dom:drag-drop' }
    );
    return commit !== null;
  }

  return false;
}

export interface DragRuntimeHandle {
  readonly destroy: () => void;
  readonly dragApi: DOMDragPortApi;
  readonly handleDragStart: (event: DragEvent) => void;
  readonly resetDrag: () => void;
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

  const resetDrag = () => {
    cancelDragRest(doc, editable);
    clearDragScrollRepaint(doc, editable);
    endActiveDragSession(doc);
    dragApi.indicate(null);
    stopDragAutoscroll(doc);
  };

  const handleDragStart = (event: DragEvent) => {
    if (options.isReadOnly()) return;
    // Do not hijack a session already initiated by an explicit `drag.start(event, { node })` call.
    if (readActiveDragSession(doc)) return;
    const targetEl =
      event.target &&
      typeof event.target === 'object' &&
      'nodeType' in event.target
        ? (event.target as Node).nodeType === 1
          ? (event.target as Element)
          : (event.target as Node).parentElement
        : null;
    const inlineVoidHost = targetEl?.closest<HTMLElement>(
      '[data-editor-inline="true"][data-editor-void="true"]'
    );
    if (inlineVoidHost && editable.contains(inlineVoidHost)) return;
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
    if (!resolved) return;
    if (isNativeTextSelectionDrag(editable, event.target, resolved.el)) return;
    dragApi.start(event, { nodes: [[resolved.idx]] });
  };

  const onDragEnter = (event: DragEvent) => {
    if (options.isReadOnly()) return;
    const session = readMatchingDragSession(doc, event.dataTransfer);
    if (!session || session.kind !== 'block') return;
    if (isSessionSwapped(session)) {
      endActiveDragSession(doc);
      return;
    }
    const isCopy =
      session.copyOnly ||
      getRawSession(session.sourceEditor) !== getRawSession(editor) ||
      isCopyModifierActive(doc, event);
    // native-override: prevent browser default copy (+) flash before dragover resolves
    event.preventDefault();
    try {
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = isCopy ? 'copy' : 'move';
      }
    } catch {
      // Ignore environments disallowing dropEffect writes.
    }
  };

  const onDragOver = (event: DragEvent) => {
    if (options.isReadOnly()) return;
    const session = readMatchingDragSession(doc, event.dataTransfer);
    if (!session || session.kind !== 'block') return;
    if (isSessionSwapped(session)) {
      endActiveDragSession(doc);
      return;
    }
    if (event.clientX !== 0 || event.clientY !== 0) {
      const bounds = rectOf(editable);
      if (
        bounds &&
        (event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom)
      ) {
        cancelDragRest(doc, editable);
        clearDragScrollRepaint(doc, editable);
        stopDragAutoscroll(doc);
        dragApi.indicate(null);
        return;
      }
    }
    // native-override: allow block drop target inside contenteditable without browser text drag
    event.preventDefault();
    recordDragOverCoordinates(doc, event);
    stepDragAutoscroll(doc, event.clientY, options.scrollContainer);
    const isCopy =
      session.copyOnly ||
      getRawSession(session.sourceEditor) !== getRawSession(editor) ||
      isCopyModifierActive(doc, event);
    const target = dragApi.resolveTarget(event, {
      copy: isCopy,
      from: session.sourceEditor,
      nodes: session.nodeKeys,
    });
    const closedDetails = findClosedDetailsUnder(view, event, session.nodeKeys);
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
          doc.defaultView?.requestAnimationFrame?.(() => {
            curState.repaint?.repaint();
          });
        }
      }
    );
    const sessionId = session.id;
    const sourceEditorRef = session.sourceEditor;
    const nodeKeysRef = session.nodeKeys;
    const repaintCopy = isCopy;
    setDragScrollRepaint(doc, editable, () => {
      const cur = readActiveDragSession(doc);
      if (!cur || cur.id !== sessionId) return;
      const last = getGlobalDragStore().byDoc.get(doc)?.lastDragOver;
      if (!last) return;
      const bounds = rectOf(editable);
      if (
        !bounds ||
        last.clientX < bounds.left ||
        last.clientX > bounds.right ||
        last.clientY < bounds.top ||
        last.clientY > bounds.bottom
      ) {
        dragApi.indicate(null);
        return;
      }
      const repainted = dragApi.resolveTarget(
        { clientX: last.clientX, clientY: last.clientY },
        { copy: repaintCopy, from: sourceEditorRef, nodes: nodeKeysRef }
      );
      dragApi.indicate(repainted);
    });
    try {
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = target
          ? isCopy
            ? 'copy'
            : 'move'
          : 'none';
      }
    } catch {
      // Ignore environments disallowing dropEffect writes.
    }
    dragApi.indicate(target);
  };

  const onDragLeave = (event: DragEvent) => {
    const related = event.relatedTarget;
    if (related instanceof Node && editable.contains(related)) {
      return;
    }
    if (!related && (event.clientX !== 0 || event.clientY !== 0)) {
      const r = rectOf(editable);
      if (
        r &&
        event.clientX >= r.left &&
        event.clientX <= r.right &&
        event.clientY >= r.top &&
        event.clientY <= r.bottom
      ) {
        return;
      }
    }
    cancelDragRest(doc, editable);
    clearDragScrollRepaint(doc, editable);
    dragApi.indicate(null);
  };

  const onDrop = (event: DragEvent) => {
    const session = readMatchingDragSession(doc, event.dataTransfer);
    if (!session || session.kind !== 'block') {
      // Swallow cancelled/stale block-index drops so text drop never inserts the numeric index.
      let rawIdx = '';
      try {
        rawIdx = event.dataTransfer?.getData(DRAG_INDEX_MIME) ?? '';
      } catch {
        rawIdx = '';
      }
      if (rawIdx && /^\d+$/.test(rawIdx)) {
        // native-override: swallow cancelled or stale block-index drops so native drop never inserts raw index text
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (isSessionSwapped(session)) {
      endActiveDragSession(doc);
      // native-override: block drop already swapped via live reorder so native text drop must not duplicate content
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (options.isReadOnly()) {
      endActiveDragSession(doc);
      return;
    }
    if (session.consumed) {
      // native-override: prevent duplicate native drop handling after block drop session was already consumed
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // native-override: editor drag runtime owns structured block drop commit instead of native DOM insertion
    event.preventDefault();
    event.stopPropagation();

    const isCopy =
      session.copyOnly ||
      getRawSession(session.sourceEditor) !== getRawSession(editor) ||
      isCopyModifierActive(doc, event);
    const target = dragApi.resolveTarget(event, {
      copy: isCopy,
      from: session.sourceEditor,
      nodes: session.nodeKeys,
    });

    const { sourceEditor } = session;
    const { sourceRoot } = session;
    const rawEntries: ResolvedNodeEntry[] = [];
    for (const k of session.nodeKeys) {
      const entry = findNodeEntryByKey(sourceEditor, k, sourceRoot);
      if (!entry) {
        endActiveDragSession(doc);
        return;
      }
      rawEntries.push(entry);
    }

    rawEntries.sort((a, b) => pathCompare(a.path, b.path));
    const sourceEntries: ResolvedNodeEntry[] = [];
    for (const entry of rawEntries) {
      const prev = sourceEntries.at(-1);
      if (
        prev &&
        (pathEquals(entry.path, prev.path) ||
          pathIsAncestor(prev.path, entry.path))
      ) {
        continue;
      }
      sourceEntries.push(entry);
    }

    session.consumed = true;
    cancelDragRest(doc);
    endActiveDragSession(doc);
    if (!target || sourceEntries.length === 0) return;

    const targetRoot = target.targetView.root;
    const targetEditor = target.targetView.editor;
    const logicalEdge = target.dropEdge ?? target.edge;

    // 1. Side drop (column creation / horizontal placement).
    if (!isCopy && target.side) {
      const ok = executeSideDrop({
        sourceEditor,
        sourceEntries,
        sourceRoot,
        target,
      });
      if (ok) {
        target.targetView.editable.focus({ preventScroll: true });
        target.targetView.syncSelectionToDOM();
      }
      return;
    }

    const destParentPath =
      logicalEdge === 'inside'
        ? target.targetPath
        : target.targetPath.slice(0, -1);
    const destParentNode =
      destParentPath.length > 0
        ? targetEditor.read.node(destParentPath, targetRoot)
        : null;
    const destSiblingsCount =
      destParentPath.length === 0
        ? targetEditor.read.blockCount(targetRoot)
        : destParentNode && isElementNode(destParentNode)
          ? destParentNode.children.length
          : 0;
    const rawInsertIdx =
      logicalEdge === 'inside'
        ? destSiblingsCount
        : (target.targetPath.at(-1) ?? 0) + (logicalEdge === 'after' ? 1 : 0);

    // 2. Copy drop (modifier-copy including copying onto self, or cross-editor drag).
    if (isCopy) {
      const transferCopy = (
        targetEditor.api as unknown as {
          readonly transfer?: {
            readonly copy?: (input: unknown) => unknown;
          };
        }
      )?.transfer?.copy;
      if (typeof transferCopy === 'function') {
        const res = transferCopy({
          from: sourceEditor,
          nodes: sourceEntries.map((e) => e.key),
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          to: {
            edge: logicalEdge,
            key: target.key,
            path: target.targetPath,
          },
        });
        if (res && typeof res === 'object' && 'status' in res) {
          const { status } = res as { readonly status?: unknown };
          if (status === 'refused') return;
          if (status === 'copied' || status === 'moved') {
            target.targetView.editable.focus({ preventScroll: true });
            target.targetView.syncSelectionToDOM();
            return;
          }
        }
      }

      const insertIdx = Math.max(0, Math.min(rawInsertIdx, destSiblingsCount));
      const destSiblings: readonly Descendant[] =
        destParentNode && isElementNode(destParentNode)
          ? destParentNode.children
          : targetEditor.read.children(targetRoot);
      const clonedNodes = rebaseCopiedListNodes(
        sourceEntries.map((e) => cloneNodeClean(e.node, true, true)),
        destSiblings,
        insertIdx
      );
      targetEditor.tx(
        (tx) => {
          tx.insertNodes(destParentPath, insertIdx, clonedNodes, targetRoot);
          const landedPaths = clonedNodes.map(
            (_, idx) => [...destParentPath, insertIdx + idx] as Path
          );
          const lastNode = clonedNodes.at(-1);
          if (lastNode) {
            tx.setSelection(
              buildPostDropSelection(
                targetEditor,
                landedPaths,
                lastNode,
                targetRoot,
                getRawSession(sourceEditor) !== getRawSession(targetEditor)
              )
            );
          }
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      target.targetView.editable.focus({ preventScroll: true });
      target.targetView.syncSelectionToDOM();
      return;
    }

    // 3. Move drop (same-editor, same-root or cross-root).
    const sameSession =
      getRawSession(sourceEditor) === getRawSession(targetEditor);
    const sameDoc = sameSession && sourceRoot === targetRoot;
    const wouldAncestorShift =
      sameDoc &&
      sourceEntries.some(
        (entry) =>
          !pathEquals(
            transformPathAfterRemove(destParentPath, entry.path),
            destParentPath
          )
      );
    const leavesEmptyContainer =
      sameDoc &&
      sourceEntries.some((entry) => {
        if (entry.path.length <= 1) return false;
        const pPath = entry.path.slice(0, -1);
        const pNode = sourceEditor.read.node(pPath, sourceRoot);
        if (!pNode || !isElementNode(pNode)) return false;
        const removedFromSameParent = sourceEntries.filter(
          (other) =>
            other.path.length === entry.path.length &&
            pathEquals(other.path.slice(0, -1), pPath)
        ).length;
        return removedFromSameParent >= pNode.children.length;
      });

    const transferMove = (
      targetEditor.api as unknown as {
        readonly transfer?: {
          readonly move?: (input: unknown) => unknown;
        };
      }
    )?.transfer?.move;

    if (
      sameDoc &&
      !wouldAncestorShift &&
      !leavesEmptyContainer &&
      typeof transferMove === 'function'
    ) {
      const res = transferMove({
        from: sourceEditor,
        nodes: sourceEntries.map((e) => e.key),
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        to: {
          edge: logicalEdge,
          key: target.key,
          path: target.targetPath,
        },
      });
      if (res && typeof res === 'object' && 'status' in res) {
        const { status } = res as { readonly status?: unknown };
        if (status === 'refused') return;
        if (status === 'moved') {
          const landedPaths: Path[] = [];
          for (const entry of sourceEntries) {
            const nextPath = findBlockPathByKey(
              targetEditor,
              entry.key,
              targetRoot
            );
            if (nextPath) landedPaths.push(nextPath);
          }
          if (landedPaths.length > 0) {
            syncDroppedListIds(targetEditor, landedPaths, targetRoot);
            const lastPath = landedPaths.at(-1);
            const lastNode =
              (lastPath
                ? targetEditor.read.node(lastPath, targetRoot)
                : null) ?? sourceEntries.at(-1)?.node;
            if (lastNode) {
              targetEditor.tx(
                (tx) => {
                  tx.setSelection(
                    buildPostDropSelection(
                      targetEditor,
                      landedPaths,
                      lastNode,
                      targetRoot
                    )
                  );
                },
                { merge: false, origin: 'dom:drag-drop', save: false }
              );
            }
          }
          target.targetView.editable.focus({ preventScroll: true });
          target.targetView.syncSelectionToDOM();
          return;
        }
      }
    }

    // Fallback / cross-depth / empty-container-repair single-tx moveNode execution.
    if (sameSession) {
      const currentPaths: Path[] = sourceEntries.map((e) => e.path.slice());
      let nextDest: Path = [
        ...destParentPath,
        Math.max(0, Math.min(rawInsertIdx, destSiblingsCount)),
      ];
      const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
      for (let i = 0; i < currentPaths.length; i += 1) {
        const from = currentPaths[i];
        const to = sameDoc
          ? transformPathAfterRemove(nextDest, from)
          : nextDest.slice();
        if (!sameDoc || !pathEquals(from, to)) {
          moves.push({ from, to });
          if (sameDoc) {
            for (let j = i + 1; j < currentPaths.length; j += 1) {
              currentPaths[j] = transformPathAfterInsert(
                transformPathAfterRemove(currentPaths[j], from),
                to
              );
            }
          }
        }
        nextDest = [...to.slice(0, -1), (to.at(-1) ?? 0) + 1];
      }
      if (moves.length === 0) return;

      const sourceParentsToCheck = sameDoc
        ? sourceEntries
            .map((e) => e.path.slice(0, -1))
            .filter((p) => p.length > 0)
        : [];

      const finalLandedPaths: Path[] = [];
      targetEditor.tx(
        (tx) => {
          const landedPaths: Path[] = [];
          const trackedParents: Path[] = sourceParentsToCheck.map((p) =>
            p.slice()
          );
          for (const step of moves) {
            tx.moveNode(step.from, step.to, sourceRoot, targetRoot);
            if (sameDoc) {
              for (let i = 0; i < landedPaths.length; i += 1) {
                landedPaths[i] = transformPathAfterInsert(
                  transformPathAfterRemove(landedPaths[i], step.from),
                  step.to
                );
              }
              for (let i = 0; i < trackedParents.length; i += 1) {
                trackedParents[i] = transformPathAfterInsert(
                  transformPathAfterRemove(trackedParents[i], step.from),
                  step.to
                );
              }
            }
            landedPaths.push(step.to.slice());
          }
          for (const parentPath of trackedParents) {
            repairEmptiedContainer(
              tx,
              targetEditor,
              parentPath,
              sourceRoot,
              landedPaths
            );
          }
          finalLandedPaths.push(...landedPaths);
          const lastNode = sourceEntries.at(-1)?.node;
          if (lastNode) {
            tx.setSelection(
              buildPostDropSelection(
                targetEditor,
                landedPaths,
                lastNode,
                targetRoot
              )
            );
          }
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      syncDroppedListIds(targetEditor, finalLandedPaths, targetRoot);
      target.targetView.editable.focus({ preventScroll: true });
      target.targetView.syncSelectionToDOM();
    }
  };

  const onDragEnd = () => {
    cancelDragRest(doc, editable);
    clearDragScrollRepaint(doc, editable);
    endActiveDragSession(doc);
  };

  const releaseCopyModifierTracker = retainCopyModifierTracker(doc);

  editable.addEventListener('dragenter', onDragEnter);
  editable.addEventListener('dragover', onDragOver);
  editable.addEventListener('dragleave', onDragLeave);
  editable.addEventListener('drop', onDrop);
  editable.addEventListener('dragend', onDragEnd);

  return {
    destroy: () => {
      resetDrag();
      releaseCopyModifierTracker();
      editable.removeEventListener('dragenter', onDragEnter);
      editable.removeEventListener('dragover', onDragOver);
      editable.removeEventListener('dragleave', onDragLeave);
      editable.removeEventListener('drop', onDrop);
      editable.removeEventListener('dragend', onDragEnd);
    },
    dragApi,
    handleDragStart,
    resetDrag,
  };
}
