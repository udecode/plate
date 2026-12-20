import {
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import type { MountedBlockSlotView } from '../dom';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import { fromDOMPoint } from '../dom/input';
import { toDOMPoint } from '../dom/reconciler';
import {
  writeDOMSelectionPoints,
  writeEditableDOMSelection,
} from '../dom/selection-writes';
import {
  comparePoints,
  getDocumentSelection,
  getOrInitWeak,
  LAST_FOCUSED_EDITABLE_BY_ROOT,
  LAST_FOCUSED_ROOT_EDITABLE,
  MOUNTED_HANDLE_BY_EDITABLE,
  MOUNTED_ROOT_EDITABLES,
  type ProjectedViewSelectionEndpoint,
  type ProjectedViewSelectionOwner,
  readProjectedViewSelection,
  SAVED_ROOT_SELECTIONS,
  setLastFocusedModelEditor,
  unwrapModelEditorForRootFocus,
} from './plate-view-shared';

export function readLegacyCaretRangeFromPoint(
  doc: Document
): ((x: number, y: number) => globalThis.Range | null) | null {
  const fn: unknown = Reflect.get(doc, 'caretRangeFromPoint');
  return typeof fn === 'function'
    ? (fn as (x: number, y: number) => globalThis.Range | null)
    : null;
}

export function compareProjectedEndpoints(
  a: ProjectedViewSelectionEndpoint,
  b: ProjectedViewSelectionEndpoint
): number {
  const aOuterIdx = a.owner
    ? (a.owner.ownerPath[0] ?? 0)
    : (a.point.path[0] ?? 0);
  const bOuterIdx = b.owner
    ? (b.owner.ownerPath[0] ?? 0)
    : (b.point.path[0] ?? 0);
  if (aOuterIdx !== bOuterIdx) return aOuterIdx < bOuterIdx ? -1 : 1;
  if (Boolean(a.owner) !== Boolean(b.owner)) {
    return a.owner ? 1 : -1;
  }
  if (a.owner && b.owner) {
    const ownerPathCmp = pathCompare(a.owner.ownerPath, b.owner.ownerPath);
    if (ownerPathCmp !== 0) return ownerPathCmp;
  }
  return comparePoints(a.point, b.point);
}

function getEditorScopedRoot(editor: Editor): string | undefined {
  const root = EDITOR_INTERNALS.get(editor)?.getViewFlags().root;
  return root && root !== 'main' ? root : undefined;
}

export function resolveEditorForRoot(
  editor: Editor,
  targetRoot: string | undefined
): Editor {
  const normTarget = targetRoot === 'main' ? undefined : targetRoot;
  const scopedRoot = getEditorScopedRoot(editor);
  if (scopedRoot !== undefined && scopedRoot !== normTarget) {
    return unwrapModelEditorForRootFocus(editor);
  }
  return editor;
}

function elementReferencesChildRoot(
  node: Descendant | null | undefined,
  targetChildRoot: string
): string | null {
  if (!node || !isElementNode(node)) return null;
  const rec = node as Record<string, unknown>;
  for (const field of ['childRoots', 'contentRoots'] as const) {
    const map = rec[field];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const [slot, val] of Object.entries(
        map as Record<string, unknown>
      )) {
        if (val === targetChildRoot) return slot;
      }
    }
  }
  if (rec.childRoot === targetChildRoot) return 'default';
  return null;
}

export function readEditableOwnerIdentity(
  editor: Editor,
  el: HTMLElement | null | undefined,
  childRoot: string
): ProjectedViewSelectionOwner | null {
  if (!el) return null;
  const wrapper = el.closest('[data-editor-content-root-owner-root]');
  const ownerRoot =
    el.getAttribute('data-editor-owner-root') ??
    wrapper?.getAttribute('data-editor-content-root-owner-root') ??
    'main';
  const slot =
    el.getAttribute('data-editor-owner-slot') ??
    wrapper?.getAttribute('data-editor-content-root-slot') ??
    undefined;
  const ownerRootNorm = ownerRoot === 'main' ? undefined : ownerRoot;

  const ownerNodeEl = el.parentElement?.closest(
    '[data-editor-node-key], [data-widget-key]'
  );
  const ownerNodeKey =
    ownerNodeEl?.getAttribute('data-editor-node-key') ??
    ownerNodeEl?.getAttribute('data-widget-key');
  const rawPath =
    el.getAttribute('data-editor-owner-path') ??
    el
      .closest('[data-editor-content-root-owner-path]')
      ?.getAttribute('data-editor-content-root-owner-path');
  const ownerPath = (rawPath ?? '')
    .split(',')
    .map((part) => Number.parseInt(part, 10))
    .filter((n) => Number.isInteger(n));
  if (ownerNodeKey) {
    const ownerEditor = resolveEditorForRoot(editor, ownerRootNorm);
    const livePath =
      ownerPath.length &&
      String(ownerEditor.read.key(ownerPath, ownerRootNorm)) === ownerNodeKey
        ? ownerPath
        : ownerEditor.read.nodes.path(ownerNodeKey, ownerRootNorm);
    if (livePath) {
      const liveNode = ownerEditor.read.node(livePath, ownerRootNorm);
      const matchedSlot = elementReferencesChildRoot(liveNode, childRoot);
      if (matchedSlot !== null) {
        return {
          childRoot,
          ownerPath: livePath,
          ownerRoot,
          ...((slot ?? matchedSlot) ? { slot: slot ?? matchedSlot } : {}),
        };
      }
    }
  }

  if (ownerPath.length === 0) return null;
  return {
    childRoot,
    ownerPath,
    ownerRoot,
    ...(slot ? { slot } : {}),
  };
}

export function resolveMultiRootEditor(editor: Editor): Editor {
  return getEditorScopedRoot(editor) !== undefined
    ? unwrapModelEditorForRootFocus(editor)
    : editor;
}

export function findChildRootOwnerInEditor(
  editor: Editor,
  targetChildRoot: string,
  editableEl?: HTMLElement | null
): ProjectedViewSelectionOwner | null {
  if (editableEl) {
    const fromDom = readEditableOwnerIdentity(
      editor,
      editableEl,
      targetChildRoot
    );
    if (fromDom) return fromDom;
  }
  const docVal = resolveMultiRootEditor(editor).read.value();
  const scan = (
    nodes: readonly Descendant[],
    ownerRoot: string,
    prefix: Path = []
  ): ProjectedViewSelectionOwner | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (!isElementNode(n)) continue;
      const p = [...prefix, i];
      const matchedSlot = elementReferencesChildRoot(n, targetChildRoot);
      if (matchedSlot !== null) {
        return {
          childRoot: targetChildRoot,
          ownerPath: p,
          ownerRoot,
          slot: matchedSlot,
        };
      }
      if (n.children.length > 0) {
        const hit = scan(n.children, ownerRoot, p);
        if (hit) return hit;
      }
    }
    return null;
  };
  const inMain = scan(docVal.children, 'main');
  if (inMain) return inMain;
  if (docVal.roots) {
    for (const [rKey, rNodes] of Object.entries(docVal.roots)) {
      if (!Array.isArray(rNodes)) continue;
      const hit = scan(rNodes, rKey);
      if (hit) return hit;
    }
  }
  return null;
}

export function recordFocusedRootEditable(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  const rec = { editable, rootKey };
  LAST_FOCUSED_ROOT_EDITABLE.set(model, rec);
  if (model !== editor) LAST_FOCUSED_ROOT_EDITABLE.set(editor, rec);
  getOrInitWeak(LAST_FOCUSED_EDITABLE_BY_ROOT, model, () => new Map()).set(
    rootKey,
    editable
  );
  const copy =
    rootKey === 'main'
      ? null
      : findChildRootOwnerInEditor(model, rootKey, editable);
  Object.assign(model, { __focusedContentRootCopy: copy });
  if (model !== editor) {
    Object.assign(editor, { __focusedContentRootCopy: copy });
  }
  setLastFocusedModelEditor(model, editable.ownerDocument);
}

export function findFirstLeafPath(
  nodes: readonly Descendant[],
  prefix: Path = []
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const ch = nodes[i];
    const p = [...prefix, i];
    if (isTextNode(ch)) return p;
    if (isElementNode(ch)) {
      const nested = findFirstLeafPath(ch.children, p);
      if (nested) return nested;
    }
  }
  return null;
}

export function findLastLeafPoint(
  nodes: readonly Descendant[],
  prefix: Path = []
): Point | null {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const ch = nodes[i];
    const p = [...prefix, i];
    if (isTextNode(ch)) return { offset: ch.text.length, path: p };
    if (isElementNode(ch)) {
      const nested = findLastLeafPoint(ch.children, p);
      if (nested) return nested;
    }
  }
  return null;
}

export function getMountedRootEditable(
  editor: Editor,
  rootKey: string,
  owner?: {
    readonly ownerPath?: Path;
    readonly ownerRoot?: string;
    readonly slot?: string;
  } | null
): HTMLElement | null {
  const model = unwrapModelEditorForRootFocus(editor);
  const set =
    MOUNTED_ROOT_EDITABLES.get(model)?.get(rootKey) ??
    MOUNTED_ROOT_EDITABLES.get(editor)?.get(rootKey);
  if (!set || set.size === 0) return null;
  const targetOwnerRoot = owner?.ownerRoot ?? 'main';
  if (owner?.ownerPath && owner.ownerPath.length > 0) {
    for (const el of set) {
      if (!el.isConnected) continue;
      const ident = readEditableOwnerIdentity(editor, el, rootKey);
      if (
        ident &&
        ident.ownerRoot === targetOwnerRoot &&
        pathEquals(ident.ownerPath, owner.ownerPath) &&
        (!owner.slot || !ident.slot || ident.slot === owner.slot)
      ) {
        return el;
      }
    }
  }
  let firstConnected: HTMLElement | null = null;
  let last: HTMLElement | null = null;
  for (const el of set) {
    last = el;
    if (!el.isConnected) continue;
    const active = el.ownerDocument?.activeElement;
    if (active && (active === el || el.contains(active))) {
      return el;
    }
    if (!firstConnected) firstConnected = el;
  }
  return firstConnected ?? last;
}

export function getLastFocusedRootEditable(
  editor: Editor
): { readonly editable: HTMLElement; readonly rootKey: string } | null {
  const model = unwrapModelEditorForRootFocus(editor);
  const rec =
    LAST_FOCUSED_ROOT_EDITABLE.get(model) ??
    LAST_FOCUSED_ROOT_EDITABLE.get(editor);
  if (rec && rec.editable.isConnected) return rec;
  const map =
    MOUNTED_ROOT_EDITABLES.get(model) ?? MOUNTED_ROOT_EDITABLES.get(editor);
  if (!map) return null;
  for (const [rootKey, set] of map) {
    for (const el of set) {
      if (!el.isConnected) continue;
      const active = el.ownerDocument?.activeElement;
      if (active && (active === el || el.contains(active))) {
        return { editable: el, rootKey };
      }
    }
  }
  return null;
}

export function getSavedRootSelection(
  editor: Editor,
  rootKey: string
): Selection | null {
  const model = unwrapModelEditorForRootFocus(editor);
  return SAVED_ROOT_SELECTIONS.get(model)?.get(rootKey) ?? null;
}

export function getRootBoundaryPoint(
  editor: Editor,
  rootKey: string,
  edge: 'end' | 'start'
): Point | null {
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const children = targetEditor.read.children(normRoot);
  if (children.length === 0) return null;
  if (edge === 'start') {
    const firstPath = findFirstLeafPath(children, []);
    return firstPath ? { offset: 0, path: firstPath } : null;
  }
  return findLastLeafPoint(children, []);
}

function clampPointToRoot(
  editor: Editor,
  normRoot: string | undefined,
  pt: Point
): Point | null {
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const node = targetEditor.read.node(pt.path, normRoot);
  if (!node || !isTextNode(node)) return null;
  const offset = Math.max(0, Math.min(pt.offset, node.text.length));
  return { offset, path: pt.path };
}

export function clampSelectionToRoot(
  editor: Editor,
  rootKey: string,
  sel: Selection | null
): Selection | null {
  if (!sel || sel.kind !== 'text') return null;
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const anchor = clampPointToRoot(editor, normRoot, sel.anchor);
  const focus = clampPointToRoot(editor, normRoot, sel.focus);
  if (!anchor || !focus) return null;
  return {
    anchor,
    focus,
    kind: 'text',
    ...(normRoot !== undefined ? { root: normRoot } : {}),
  };
}

export function resolveLineEdgePointInEditable(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement,
  clientX: number,
  clientY: number
): Point | null {
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const doc = editable.ownerDocument;
  type TextLineEntry = {
    readonly firstRect: DOMRect;
    readonly lastRect: DOMRect;
    readonly rect: DOMRect;
    readonly textNode: globalThis.Text;
  };
  const entries: TextLineEntry[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const textNode = node as globalThis.Text;
      if (textNode.data.length === 0) return;
      const range = doc.createRange();
      range.selectNodeContents(textNode);
      const rects = Array.from(range.getClientRects()).filter(
        (r) => r.height > 0 || r.width > 0
      );
      if (rects.length === 0) return;
      const firstRect = rects[0];
      const lastRect = rects.at(-1) ?? firstRect;
      for (const rect of rects) {
        entries.push({ firstRect, lastRect, rect, textNode });
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      if (
        el !== editable &&
        (el.getAttribute('data-editor') === 'true' ||
          el.hasAttribute('data-foreign-surface') ||
          el.hasAttribute('data-editor-view-selection'))
      ) {
        return;
      }
      for (const ch of Array.from(el.childNodes)) walk(ch);
    }
  };
  walk(editable);

  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const getBlock = (idx: number) => targetEditor.read.blockAt(idx, normRoot);

  if (entries.length === 0) {
    const rect = editable.getBoundingClientRect();
    return getRootBoundaryPoint(
      editor,
      rootKey,
      clientX <= rect.left + rect.width / 2 ? 'start' : 'end'
    );
  }

  let bestDist = Infinity;
  let bestMidY = 0;
  for (const e of entries) {
    const dist =
      clientY < e.rect.top
        ? e.rect.top - clientY
        : clientY > e.rect.bottom
          ? clientY - e.rect.bottom
          : 0;
    if (dist < bestDist) {
      bestDist = dist;
      bestMidY = (e.rect.top + e.rect.bottom) / 2;
    }
  }

  const lineEntries = entries.filter(
    (e) => bestMidY >= e.rect.top - 4 && bestMidY <= e.rect.bottom + 4
  );
  const candidates = lineEntries.length > 0 ? lineEntries : [entries[0]];
  let leftmost = candidates[0];
  let rightmost = candidates[0];
  for (const e of candidates) {
    if (e.rect.left < leftmost.rect.left) leftmost = e;
    if (e.rect.right > rightmost.rect.right) rightmost = e;
  }

  let domNode: Node | null = null;
  let domOffset = 0;

  if (clientX <= leftmost.rect.left) {
    domNode = leftmost.textNode;
    if (leftmost.rect === leftmost.firstRect) {
      domOffset = 0;
    } else {
      domOffset = 0;
      const len = leftmost.textNode.data.length;
      const range = doc.createRange();
      for (let i = 0; i < len; i += 1) {
        range.setStart(leftmost.textNode, i);
        range.setEnd(leftmost.textNode, i + 1);
        const r = range.getBoundingClientRect();
        const mid = (r.top + r.bottom) / 2;
        if (mid >= leftmost.rect.top - 2 && mid <= leftmost.rect.bottom + 2) {
          domOffset = i;
          break;
        }
      }
    }
  } else if (clientX >= rightmost.rect.right) {
    domNode = rightmost.textNode;
    if (rightmost.rect === rightmost.lastRect) {
      domOffset = rightmost.textNode.data.length;
    } else {
      domOffset = rightmost.textNode.data.length;
      const len = rightmost.textNode.data.length;
      const range = doc.createRange();
      for (let i = len - 1; i >= 0; i -= 1) {
        range.setStart(rightmost.textNode, i);
        range.setEnd(rightmost.textNode, i + 1);
        const r = range.getBoundingClientRect();
        const mid = (r.top + r.bottom) / 2;
        if (mid >= rightmost.rect.top - 2 && mid <= rightmost.rect.bottom + 2) {
          domOffset = i + 1;
          break;
        }
      }
    }
  } else {
    const extDoc = doc as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number
      ) => { offset: number; offsetNode: Node } | null;
    };
    const pos = extDoc.caretPositionFromPoint?.(clientX, bestMidY) ?? null;
    if (pos?.offsetNode && editable.contains(pos.offsetNode)) {
      domNode = pos.offsetNode;
      domOffset = pos.offset;
    } else {
      const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
      const r = caretRangeFromPointFn?.call(doc, clientX, bestMidY) ?? null;
      if (r?.startContainer && editable.contains(r.startContainer)) {
        domNode = r.startContainer;
        domOffset = r.startOffset;
      }
    }
  }

  if (domNode && editable.contains(domNode)) {
    const pt = fromDOMPoint(editable, getBlock, domNode, domOffset);
    if (pt) return pt;
  }
  return getRootBoundaryPoint(
    editor,
    rootKey,
    clientX <= leftmost.rect.left ? 'start' : 'end'
  );
}

export function writeSelectionToMountedEditable(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement,
  sel: Selection | null
): boolean {
  if (!sel || sel.kind !== 'text' || !editable.isConnected) return false;
  const selRoot = sel.root ?? 'main';
  if (selRoot !== rootKey) return false;
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const domSel = getDocumentSelection(editable.ownerDocument);
  if (!domSel) return false;
  const handle = MOUNTED_HANDLE_BY_EDITABLE.get(editable);
  const modelSel = targetEditor.read.selection();
  const matchesModel = Boolean(
    modelSel &&
    modelSel.kind === 'text' &&
    (modelSel.root ?? 'main') === selRoot &&
    pathEquals(modelSel.anchor.path, sel.anchor.path) &&
    modelSel.anchor.offset === sel.anchor.offset &&
    pathEquals(modelSel.focus.path, sel.focus.path) &&
    modelSel.focus.offset === sel.focus.offset
  );
  const handleSync = handle?.syncSelectionToDOM;
  const activeProjectedVs = readProjectedViewSelection(targetEditor);
  const bypassSyncForCollapsedProjected = Boolean(
    activeProjectedVs &&
    compareProjectedEndpoints(
      activeProjectedVs.anchor,
      activeProjectedVs.focus
    ) === 0
  );
  if (
    typeof handleSync === 'function' &&
    !bypassSyncForCollapsedProjected &&
    !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
      .__edVirtualHideSuppress
  ) {
    handleSync(undefined, true, matchesModel ? undefined : sel);
    return true;
  }
  if (
    matchesModel &&
    !bypassSyncForCollapsedProjected &&
    !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
      .__edVirtualHideSuppress
  ) {
    const mountedView = getMountedViewsForEditor(targetEditor).find(
      (entry) => entry.editable === editable
    );
    if (mountedView && typeof mountedView.syncSelectionToDOM === 'function') {
      (
        mountedView.syncSelectionToDOM as (
          track?: undefined,
          forceResetRanges?: boolean
        ) => void
      )(undefined, true);
      return true;
    }
  }
  const slotView = {
    getBlockElement: (idx: number) =>
      handle
        ? handle.getBlockElement(idx)
        : ((editable.children[idx] as HTMLElement | undefined) ?? null),
  } as unknown as MountedBlockSlotView;
  const getBlock = (idx: number) => targetEditor.read.blockAt(idx, normRoot);
  const aDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
  const fDom = toDOMPoint(slotView, sel.focus, null, getBlock);
  if (
    !aDom ||
    !fDom ||
    !aDom[0].isConnected ||
    !fDom[0].isConnected ||
    !editable.contains(aDom[0]) ||
    !editable.contains(fDom[0])
  ) {
    return false;
  }
  try {
    const wrote = writeEditableDOMSelection(
      editable,
      aDom[0],
      aDom[1],
      fDom[0],
      fDom[1],
      {
        backward: comparePoints(sel.anchor, sel.focus) > 0,
        foreignSurfaces: handle?.foreignSurfaces,
        resetRanges: true,
      }
    );
    if (wrote) return true;
    writeDOMSelectionPoints(domSel, aDom[0], aDom[1], fDom[0], fDom[1], {
      backward: comparePoints(sel.anchor, sel.focus) > 0,
      doc: editable.ownerDocument,
    });
    return true;
  } catch {
    return false;
  }
}

interface VirtualHideSuppressState {
  activeDepth: number;
  clearEarly: (() => void) | null;
  prev: boolean | undefined;
  timer: ReturnType<typeof globalThis.setTimeout> | null;
  token: number;
}

const VIRTUAL_HIDE_SUPPRESS_STATES =
  /*#__PURE__*/
  new WeakMap<HTMLElement, VirtualHideSuppressState>();

const cancelPendingVirtualHideClear = (
  state: VirtualHideSuppressState
): void => {
  if (state.timer !== null) {
    globalThis.clearTimeout(state.timer);
    state.timer = null;
  }
  if (state.clearEarly) {
    state.clearEarly();
    state.clearEarly = null;
  }
};

export function acquireVirtualHideSuppress(
  elements: readonly HTMLElement[],
  deferMs = 80
): () => void {
  const entries: Array<{
    el: HTMLElement & { __edVirtualHideSuppress?: boolean };
    state: VirtualHideSuppressState;
  }> = [];
  for (const rawEl of elements) {
    const el = rawEl as HTMLElement & { __edVirtualHideSuppress?: boolean };
    let state = VIRTUAL_HIDE_SUPPRESS_STATES.get(el);
    if (!state) {
      state = {
        activeDepth: 0,
        clearEarly: null,
        prev: el.__edVirtualHideSuppress,
        timer: null,
        token: 0,
      };
      VIRTUAL_HIDE_SUPPRESS_STATES.set(el, state);
    } else {
      cancelPendingVirtualHideClear(state);
    }
    state.activeDepth += 1;
    state.token += 1;
    el.__edVirtualHideSuppress = true;
    entries.push({ el, state });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const { el, state } of entries) {
      state.activeDepth -= 1;
      if (state.activeDepth > 0) continue;
      state.token += 1;
      const myToken = state.token;
      const finish = () => {
        if (state.token !== myToken) return;
        cancelPendingVirtualHideClear(state);
        el.__edVirtualHideSuppress = state.prev;
        VIRTUAL_HIDE_SUPPRESS_STATES.delete(el);
      };
      const onEarlyInteract = () => finish();
      el.addEventListener('keydown', onEarlyInteract, {
        capture: true,
        once: true,
      });
      el.addEventListener('pointerdown', onEarlyInteract, {
        capture: true,
        once: true,
      });
      state.clearEarly = () => {
        el.removeEventListener('keydown', onEarlyInteract, true);
        el.removeEventListener('pointerdown', onEarlyInteract, true);
      };
      state.timer = globalThis.setTimeout(finish, deferMs);
    }
  };
}
