import type React from 'react';
import { createContext } from 'react';

import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
} from '../core';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import {
  elementReferencesChildRoot,
  findFirstLeafPath,
  findLastLeafPoint,
  getEditorScopedRoot,
  getMountedRootEditable,
  readEditableOwnerIdentity,
  resolveEditorForRoot,
} from './plate-view-root-helpers';
import {
  type CompiledBlockFold,
  type FocusedContentRootCopyRecord,
  getDocumentSelection,
  getViewSelectionBus,
  type HiddenBoundaryEntry,
  type HiddenBoundaryRegistry,
  type InactiveSelectionCoordinator,
  LAST_FOCUSED_EDITABLE_BY_ROOT,
  MOUNTED_ROOT_VIEWS,
  type ProjectedViewSelection,
  type ProjectedViewSelectionOwner,
  unwrapModelEditorForRootFocus,
} from './plate-view-shared';

export * from './plate-view-root-helpers';
export * from './plate-view-shared';

export const RESTORED_HISTORY_VIEW_SEL_VERSION = new WeakMap<Editor, number>();
export const EXPLICIT_CONTENT_BOUNDARY_DOMS = new WeakSet<HTMLElement>();
export const HIDDEN_BOUNDARY_RESTORE_INFO = new WeakMap<
  HTMLElement,
  {
    readonly nextSibling: ChildNode | null;
    readonly parent: ParentNode;
    readonly target?: HTMLElement;
  }
>();

export interface ContentBoundaryOwnerContextValue {
  readonly childCount: number;
  readonly contentDOM: HTMLElement | null;
  readonly ownerPath: Path;
  readonly renderChildrenRange: (range?: {
    readonly from?: number;
    readonly to?: number;
  }) => React.ReactNode;
  readonly wrappedContentSlot: React.ReactElement | null;
}

export const ContentBoundaryOwnerContext =
  createContext<ContentBoundaryOwnerContextValue | null>(null);

export const NESTED_ROOT_VIEWS_CACHE = new WeakMap<
  Editor,
  Map<string, Editor>
>();
export const NESTED_ROOT_VIEW_REFS = new WeakMap<Editor, Map<string, number>>();

export interface PendingFocusRestoreRequest {
  readonly ownerPath?: readonly number[];
  readonly ownerRoot?: string;
  readonly rootKey: string;
  readonly slot?: string;
  readonly targetEl: HTMLElement | null;
}
export const PENDING_HISTORY_FOCUS_RESTORE = new WeakMap<
  Editor,
  PendingFocusRestoreRequest
>();

export const DOCUMENT_TO_INACTIVE_SEL_COORDINATOR = new WeakMap<
  Document,
  InactiveSelectionCoordinator
>();

export const RESOLVE_EVENT_RANGE_BY_EDITABLE = new WeakMap<
  HTMLElement,
  (event: unknown) => unknown
>();

export function hasUnknownPreservePolicy(editor: Editor): boolean {
  const schemaRec = editor.kit.schema as Record<string, unknown> | undefined;
  if (schemaRec?.unknown === 'preserve') return true;
  const kitRec = editor.kit as unknown as Record<string, unknown>;
  const schemaConfig = kitRec.schemaConfig as
    | Record<string, unknown>
    | undefined;
  if (schemaConfig?.unknown === 'preserve') return true;
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | Record<string, unknown>
      | undefined;
    if (
      rawSchema &&
      typeof rawSchema === 'object' &&
      rawSchema.unknown === 'preserve'
    ) {
      return true;
    }
  }
  return false;
}

export function isDeclaredSchemaElement(editor: Editor, type: string): boolean {
  if (editor.kit.schema.element(type)) return true;
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | Record<string, unknown>
      | undefined;
    if (
      rawSchema &&
      typeof rawSchema === 'object' &&
      rawSchema.elements &&
      typeof rawSchema.elements === 'object' &&
      Object.hasOwn(rawSchema.elements, type)
    ) {
      return true;
    }
  }
  return false;
}

export function isUnknownPreservedElement(
  editor: Editor,
  el: ElementNode
): boolean {
  return (
    hasUnknownPreservePolicy(editor) &&
    !isDeclaredSchemaElement(editor, el.type)
  );
}

export const VOID_HISTORY_TEXT_INPUT_TYPES =
  /*#__PURE__*/
  new Set(['email', 'number', 'password', 'search', 'tel', 'text', 'url']);

export function isNativeTextControlElement(el: HTMLElement): boolean {
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const rawType = (el as HTMLInputElement).type;
    const type =
      typeof rawType === 'string' && rawType.length > 0
        ? rawType.toLowerCase()
        : 'text';
    return VOID_HISTORY_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

export function isContentDOMMounted(contentDOM: HTMLElement): boolean {
  if (EXPLICIT_CONTENT_BOUNDARY_DOMS.has(contentDOM)) return true;
  const parent = contentDOM.parentElement;
  if (
    parent &&
    parent.isConnected &&
    parent.getAttribute('data-editor-content-host') === 'true'
  ) {
    return true;
  }
  const sliceState = (
    contentDOM as {
      readonly __edSliceState?: { readonly slices: ReadonlySet<unknown> };
    }
  ).__edSliceState;
  return Boolean(sliceState && sliceState.slices.size > 0);
}

export function isSetContentRootSlot(
  editor: Editor,
  ownerType: string,
  slotName: string
): boolean {
  const isSlotSet = (cr: unknown): boolean => {
    if (!cr || typeof cr !== 'object' || Array.isArray(cr)) return false;
    const slotSpec = (cr as Record<string, unknown>)[slotName];
    if (!slotSpec || typeof slotSpec !== 'object') return false;
    const { structure } = slotSpec as { readonly structure?: unknown };
    return Boolean(
      structure &&
      typeof structure === 'object' &&
      (structure as { readonly kind?: unknown }).kind === 'set'
    );
  };
  const elDef = editor.kit.schema.element(ownerType);
  if (isSlotSet(elDef?.contentRoots)) return true;
  if (isSlotSet(editor.kit.schema.getElementContentRoots?.(ownerType))) {
    return true;
  }
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | {
          readonly elements?: Record<
            string,
            { readonly contentRoots?: unknown }
          >;
        }
      | undefined;
    if (
      rawSchema?.elements &&
      Object.hasOwn(rawSchema.elements, ownerType) &&
      isSlotSet(rawSchema.elements[ownerType]?.contentRoots)
    ) {
      return true;
    }
  }
  return false;
}

export function resolveMultiRootEditor(editor: Editor): Editor {
  return getEditorScopedRoot(editor) !== undefined
    ? unwrapModelEditorForRootFocus(editor)
    : editor;
}

export function getModelOwnedSelectAllRoot(editor: Editor): string | null {
  const model = unwrapModelEditorForRootFocus(editor);
  return (
    (
      model as unknown as {
        readonly __modelOwnedSelectAllRoot?: string | null;
      }
    ).__modelOwnedSelectAllRoot ?? null
  );
}

export function setModelOwnedSelectAllRoot(
  editor: Editor,
  next: string | null
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  (
    model as unknown as {
      __modelOwnedSelectAllRoot?: string | null;
    }
  ).__modelOwnedSelectAllRoot = next;
}

export function setProjectedViewSelectionMarker(
  editor: Editor,
  next: unknown
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  (
    model as unknown as {
      __projectedViewSelection?: unknown;
    }
  ).__projectedViewSelection = next;
  if (editor !== model) {
    (
      editor as unknown as {
        __projectedViewSelection?: unknown;
      }
    ).__projectedViewSelection = next;
  }
  const mountedViews = MOUNTED_ROOT_VIEWS.get(model);
  if (mountedViews) {
    for (const view of mountedViews.values()) {
      if (view !== model) {
        (
          view as unknown as {
            __projectedViewSelection?: unknown;
          }
        ).__projectedViewSelection = next;
      }
    }
  }
}

export function writeProjectedViewSelection(
  editor: Editor,
  next: ProjectedViewSelection | null
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  const bus = getViewSelectionBus();
  let entry = bus.get(model);
  if (!entry) {
    entry = { listeners: new Set(), value: null };
    bus.set(model, entry);
  }
  entry.value = next;
  setProjectedViewSelectionMarker(editor, next);
  for (const listener of entry.listeners) {
    try {
      listener();
    } catch {
      // isolate view selection listener errors
    }
  }
}

export function getFocusedContentRootCopy(
  editor: Editor
): FocusedContentRootCopyRecord | null | undefined {
  const model = unwrapModelEditorForRootFocus(editor);
  const fromModel = (
    model as unknown as {
      readonly __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
    }
  ).__focusedContentRootCopy;
  if (fromModel !== undefined) return fromModel;
  return (
    editor as unknown as {
      readonly __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
    }
  ).__focusedContentRootCopy;
}

export function recordFocusedContentRootCopy(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  let byRoot = LAST_FOCUSED_EDITABLE_BY_ROOT.get(model);
  if (!byRoot) {
    byRoot = new Map();
    LAST_FOCUSED_EDITABLE_BY_ROOT.set(model, byRoot);
  }
  byRoot.set(rootKey, editable);
  const holder = editor as unknown as {
    __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
  };
  const modelHolder = model as unknown as {
    __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
  };
  if (rootKey === 'main') {
    holder.__focusedContentRootCopy = null;
    modelHolder.__focusedContentRootCopy = null;
    return;
  }
  const identity = findChildRootOwnerInEditor(model, rootKey, editable);
  const record = identity
    ? {
        childRoot: identity.childRoot,
        ownerPath: identity.ownerPath,
        ownerRoot: identity.ownerRoot,
        ...(identity.slot ? { slot: identity.slot } : {}),
      }
    : null;
  holder.__focusedContentRootCopy = record;
  modelHolder.__focusedContentRootCopy = record;
}

export function getPreferredMountedRootEditable(
  editor: Editor,
  rootKey: string,
  owner?: {
    readonly ownerPath?: readonly number[];
    readonly ownerRoot?: string;
    readonly slot?: string;
  } | null
): HTMLElement | null {
  const model = unwrapModelEditorForRootFocus(editor);
  const byRoot = LAST_FOCUSED_EDITABLE_BY_ROOT.get(model)?.get(rootKey);
  if (
    byRoot &&
    byRoot.isConnected &&
    (byRoot.getAttribute('data-editor-root') ?? 'main') === rootKey
  ) {
    if (!owner?.ownerPath || owner.ownerPath.length === 0) {
      return byRoot;
    }
    const ident = readEditableOwnerIdentity(editor, byRoot, rootKey);
    if (
      ident &&
      ident.ownerRoot === (owner.ownerRoot ?? 'main') &&
      pathEquals(ident.ownerPath, owner.ownerPath)
    ) {
      return byRoot;
    }
  }
  return getMountedRootEditable(
    editor,
    rootKey,
    owner
      ? {
          ownerPath: owner.ownerPath ? [...owner.ownerPath] : undefined,
          ownerRoot: owner.ownerRoot,
          slot: owner.slot,
        }
      : null
  );
}

export function commitTouchesRoot(
  commit: Commit,
  targetRootKey: string
): boolean {
  for (const step of commit.steps) {
    if (step.kind === 'setSelection' || step.kind === 'setMeta') {
      continue;
    }
    const stepRec = step as unknown as {
      readonly name?: string;
      readonly root?: string;
    };
    const rawRoot = stepRec.root ?? stepRec.name;
    const stepRoot =
      typeof rawRoot === 'string' && rawRoot.length > 0 ? rawRoot : 'main';
    if (stepRoot === targetRootKey) return true;
  }
  return false;
}

export function getFirstChildRootOfElement(node: Descendant): string | null {
  if (!isElementNode(node)) return null;
  const rec = node as Record<string, unknown>;
  for (const field of ['childRoots', 'contentRoots'] as const) {
    const map = rec[field];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const val of Object.values(map as Record<string, unknown>)) {
        if (typeof val === 'string' && val.length > 0) return val;
      }
    }
  }
  return typeof rec.childRoot === 'string' && rec.childRoot.length > 0
    ? rec.childRoot
    : null;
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

export function extractModelPlainTextForRange(
  children: readonly Descendant[],
  from: Point,
  to: Point,
  foldByBlockIndex: ReadonlyMap<number, CompiledBlockFold>
): string {
  const startBlock = Math.max(0, from.path[0] ?? 0);
  const endBlock = Math.min(
    children.length - 1,
    to.path[0] ?? children.length - 1
  );
  const blockTexts: string[] = [];
  for (let b = startBlock; b <= endBlock; b += 1) {
    if (foldByBlockIndex.get(b)?.copyPolicy === 'exclude') continue;
    const block = children[b];
    if (!block) continue;
    let buf = '';
    const walk = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        if (
          pathCompare(path, from.path) < 0 ||
          pathCompare(path, to.path) > 0
        ) {
          return;
        }
        const s = pathEquals(path, from.path) ? from.offset : 0;
        const e = pathEquals(path, to.path) ? to.offset : node.text.length;
        buf += node.text.slice(s, e);
      } else if (isElementNode(node)) {
        for (let i = 0; i < node.children.length; i += 1) {
          walk(node.children[i], [...path, i]);
        }
      }
    };
    walk(block, [b]);
    blockTexts.push(buf);
  }
  return blockTexts.join('\n');
}

export function isPathInHiddenBoundary(
  path: Path,
  entry: HiddenBoundaryEntry
): boolean {
  if (path.length < entry.fromPath.length) return false;
  const prefix = path.slice(0, entry.fromPath.length);
  return (
    pathCompare(prefix, entry.fromPath) >= 0 &&
    pathCompare(prefix, entry.toPath) <= 0
  );
}

export function findHiddenBoundaryInRegistry(
  registry: HiddenBoundaryRegistry,
  path: Path
): HiddenBoundaryEntry | null {
  if (registry.entries.size === 0) return null;
  for (const entry of registry.entries.values()) {
    if (isPathInHiddenBoundary(path, entry)) return entry;
  }
  return null;
}

export function getRootFirstPoint(
  editor: Editor,
  r: string | undefined
): Point | null {
  const ch = resolveEditorForRoot(editor, r).read.children(r);
  const firstPath = findFirstLeafPath(ch, []);
  return firstPath ? { offset: 0, path: firstPath } : null;
}

export function getRootLastPoint(
  editor: Editor,
  r: string | undefined
): Point | null {
  return findLastLeafPoint(
    resolveEditorForRoot(editor, r).read.children(r),
    []
  );
}

export function getBlockFirstPoint(
  editor: Editor,
  blockIdx: number,
  r: string | undefined
): Point | null {
  const blk = resolveEditorForRoot(editor, r).read.blockAt(blockIdx, r);
  if (!blk) return null;
  const p = isElementNode(blk)
    ? findFirstLeafPath(blk.children, [blockIdx])
    : [blockIdx];
  return p ? { offset: 0, path: p } : null;
}

export function collectBlockTextClientRects(blockEl: HTMLElement): DOMRect[] {
  const doc = blockEl.ownerDocument;
  const rects: DOMRect[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const textNode = node as globalThis.Text;
      if (textNode.data.length === 0) return;
      const range = doc.createRange();
      range.selectNodeContents(textNode);
      for (const r of Array.from(range.getClientRects())) {
        if (r.height > 0 || r.width > 0) rects.push(r);
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      if (
        el.getAttribute('data-editor') === 'true' ||
        el.hasAttribute('data-foreign-surface')
      ) {
        return;
      }
      for (let c = el.firstChild; c; c = c.nextSibling) {
        walk(c);
      }
    }
  };
  walk(blockEl);
  return rects;
}

export function getBlockLastPoint(
  editor: Editor,
  blockIdx: number,
  r: string | undefined
): Point | null {
  const blk = resolveEditorForRoot(editor, r).read.blockAt(blockIdx, r);
  if (!blk) return null;
  return isElementNode(blk)
    ? findLastLeafPoint(blk.children, [blockIdx])
    : { offset: blk.text.length, path: [blockIdx] };
}

export function matchesInjectTargetPlugin(
  targetPlugins: readonly unknown[] | undefined,
  nodeType: string
): boolean {
  if (!Array.isArray(targetPlugins) || targetPlugins.length === 0) return true;
  return targetPlugins.some((target) => {
    if (typeof target === 'string') return target === nodeType;
    if (target && typeof target === 'object') {
      const rec = target as {
        readonly key?: unknown;
        readonly node?: { readonly type?: unknown };
      };
      return rec.node?.type === nodeType || rec.key === nodeType;
    }
    return false;
  });
}

export function setElementDisplay(el: HTMLElement, value: string): void {
  el.style.display = value;
}

export function linkWidgetContentDOM(
  contentDOM: HTMLElement,
  restoreParent: HTMLElement
): void {
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    restoreParent;
  (
    restoreParent as { __edWidgetContent?: HTMLElement | null }
  ).__edWidgetContent = contentDOM;
}

export function clearWidgetContentDOMLogicalParent(
  contentDOM: HTMLElement,
  restoreParent: HTMLElement | ParentNode
): void {
  if (
    (contentDOM as { __edLogicalParent?: HTMLElement | null })
      .__edLogicalParent === restoreParent
  ) {
    (
      contentDOM as { __edLogicalParent?: HTMLElement | null }
    ).__edLogicalParent = null;
  }
}

export interface SavedDOMSelection {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

export function snapshotDOMSelectionInSubtree(
  rootEl: HTMLElement
): SavedDOMSelection | null {
  const domSel = getDocumentSelection(rootEl.ownerDocument);
  if (
    !domSel ||
    domSel.rangeCount === 0 ||
    !domSel.anchorNode ||
    !domSel.focusNode
  ) {
    return null;
  }
  if (
    !rootEl.contains(domSel.anchorNode) &&
    !rootEl.contains(domSel.focusNode)
  ) {
    return null;
  }
  return {
    anchorNode: domSel.anchorNode,
    anchorOffset: domSel.anchorOffset,
    focusNode: domSel.focusNode,
    focusOffset: domSel.focusOffset,
  };
}

export function restoreDOMSelectionIfDisturbed(
  doc: Document,
  saved: SavedDOMSelection | null
): boolean {
  if (!saved || !saved.anchorNode.isConnected || !saved.focusNode.isConnected) {
    return false;
  }
  const domSel = getDocumentSelection(doc);
  if (!domSel) return false;
  if (
    domSel.rangeCount === 1 &&
    domSel.anchorNode === saved.anchorNode &&
    domSel.anchorOffset === saved.anchorOffset &&
    domSel.focusNode === saved.focusNode &&
    domSel.focusOffset === saved.focusOffset
  ) {
    return false;
  }
  const activeEl = doc.activeElement;
  const anchorEl =
    saved.anchorNode.nodeType === 1
      ? (saved.anchorNode as HTMLElement)
      : saved.anchorNode.parentElement;
  const editableHost = anchorEl?.closest?.('[data-editor="true"]') ?? null;
  if (
    activeEl &&
    activeEl !== doc.body &&
    activeEl !== doc.documentElement &&
    editableHost &&
    !editableHost.contains(activeEl)
  ) {
    return false;
  }
  try {
    writeDOMSelectionPoints(
      domSel,
      saved.anchorNode,
      saved.anchorOffset,
      saved.focusNode,
      saved.focusOffset,
      { collapseWhenEqual: true, doc }
    );
    return true;
  } catch {
    return false;
  }
}
