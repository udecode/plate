import {
  type Commit,
  type CompiledSchema,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  type Point,
  type Range,
  type Selection,
  nodeGet,
  nodeKey as plateNodeKey,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import type { MountedBlockSlotView } from '../../dom/types';
import { cloneRangeSafe } from '../crash-capsule';
import { collectSchemaNodeText } from '../physics';

interface ViewSelectionBusEntry {
  readonly listeners: Set<() => void>;
  value: unknown;
}

interface RawViewSelectionOwner {
  readonly childRoot: string;
  readonly ownerPath: Path;
  readonly ownerRoot: string;
  readonly slot?: string;
}

interface RawViewSelectionEndpoint {
  readonly owner?: RawViewSelectionOwner;
  readonly point: Point;
}

interface RawViewSelectionGraphEntry {
  readonly owner?: RawViewSelectionOwner;
  readonly path: Path;
  readonly root?: string;
}

const INTERNAL_CONTROL_TAGS = new Set([
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
]);

let cachedProjectedNativeAffordanceMatrix: Readonly<
  Record<string, { readonly proof: string; readonly status: string }>
> | null = null;

function getViewSelectionBus(): WeakMap<Editor, ViewSelectionBusEntry> {
  const sym = Symbol.for('platejs.vnext.viewSelectionBus');
  const g = globalThis as Record<symbol, unknown>;
  let map = g[sym] as WeakMap<Editor, ViewSelectionBusEntry> | undefined;
  if (!map) {
    map = new WeakMap<Editor, ViewSelectionBusEntry>();
    g[sym] = map;
  }
  return map;
}

function unwrapModelEditorForViewSelection(editor: Editor): Editor {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

export function readSharedViewSelection(editor: Editor): unknown {
  const model = unwrapModelEditorForViewSelection(editor);
  return getViewSelectionBus().get(model)?.value ?? null;
}

export function getProjectedNativeAffordanceMatrix() {
  if (!cachedProjectedNativeAffordanceMatrix) {
    cachedProjectedNativeAffordanceMatrix = Object.freeze({
      clipboard: {
        proof:
          'Model-owned projected selection writes text/plain, text/html, and editor fragment payloads.',
        status: 'supported',
      },
      find: {
        proof:
          'Browser find indexes mounted DOM text, not private projected ViewSelection spans.',
        status: 'degraded',
      },
      ime: {
        proof:
          'Collapsed root-local IME remains native; expanded projected composition has no native-span proof.',
        status: 'degraded',
      },
      mobileSelection: {
        proof:
          'No raw-device mobile handle proof exists for expanded projected selection.',
        status: 'unsupported',
      },
      screenReader: {
        proof:
          'Private projected selection is model-owned and has no cross-root announcement proof.',
        status: 'degraded',
      },
      spellcheck: {
        proof:
          'Browser spellcheck remains root-local to mounted editable DOM, not projected spans.',
        status: 'degraded',
      },
    } as const);
  }
  return cachedProjectedNativeAffordanceMatrix;
}

function getViewSelectionOwnerKey(
  owner: RawViewSelectionOwner | undefined
): string {
  if (!owner) return '';
  return `${owner.ownerRoot}:${owner.ownerPath.join(',')}:${owner.childRoot}:${owner.slot ?? ''}`;
}

export function normalizeViewSelectionInput(next: unknown): unknown {
  if (next === null || next === undefined || typeof next !== 'object') {
    return next ?? null;
  }
  const raw = next as Record<string, unknown>;
  if (!('anchor' in raw) || !('focus' in raw)) return next;
  if ('segments' in raw && raw.segments != null) return next;

  const anchor = raw.anchor as RawViewSelectionEndpoint;
  const focus = raw.focus as RawViewSelectionEndpoint;
  let backward = false;
  const graph = Array.isArray(raw.graph)
    ? (raw.graph as readonly RawViewSelectionGraphEntry[])
    : null;
  if (graph && graph.length > 0 && anchor?.point && focus?.point) {
    const findGraphIndex = (ep: RawViewSelectionEndpoint): number => {
      const epRoot = ep.point.root ?? ep.owner?.childRoot ?? 'main';
      const epOwnerKey = getViewSelectionOwnerKey(ep.owner);
      const epBlockIdx = ep.point.path[0];
      return graph.findIndex((entry) => {
        const entryRoot = entry.root ?? entry.owner?.childRoot ?? 'main';
        if (entryRoot !== epRoot) return false;
        if (getViewSelectionOwnerKey(entry.owner) !== epOwnerKey) return false;
        return entry.path[0] === epBlockIdx;
      });
    };
    const anchorIdx = findGraphIndex(anchor);
    const focusIdx = findGraphIndex(focus);
    if (anchorIdx >= 0 && focusIdx >= 0 && anchorIdx !== focusIdx) {
      backward = anchorIdx > focusIdx;
    } else {
      const cmpPath = pathCompare(anchor.point.path, focus.point.path);
      backward =
        cmpPath !== 0 ? cmpPath > 0 : anchor.point.offset > focus.point.offset;
    }
  } else if (anchor?.point && focus?.point) {
    const anchorPos = anchor.owner ? anchor.owner.ownerPath : anchor.point.path;
    const focusPos = focus.owner ? focus.owner.ownerPath : focus.point.path;
    const posCmp = pathCompare(anchorPos, focusPos);
    if (posCmp !== 0) {
      backward = posCmp > 0;
    } else {
      const ptCmp = pathCompare(anchor.point.path, focus.point.path);
      backward =
        ptCmp !== 0 ? ptCmp > 0 : anchor.point.offset > focus.point.offset;
    }
  }

  return {
    ...raw,
    anchor,
    focus,
    segments: { backward },
  };
}

export function writeSharedViewSelection(editor: Editor, next: unknown): void {
  const model = unwrapModelEditorForViewSelection(editor);
  const bus = getViewSelectionBus();
  let entry = bus.get(model);
  if (!entry) {
    entry = { listeners: new Set(), value: null };
    bus.set(model, entry);
  }
  entry.value = next;
  for (const listener of entry.listeners) {
    try {
      listener();
    } catch {
      // isolate view selection listener errors
    }
  }
}

export function clonePoint(point: Point): Point {
  return {
    offset: point.offset,
    path: [...point.path],
    ...(point.root !== undefined ? { root: point.root } : {}),
  };
}

export function cloneRange(
  range: { readonly anchor: Point; readonly focus: Point } | null | undefined
): Range | null {
  return cloneRangeSafe(range);
}

export function isRangeSelection(
  selection: Selection | null | undefined
): selection is Extract<
  Selection,
  { readonly anchor: Point; readonly focus: Point }
> {
  return (
    Boolean(selection) &&
    typeof selection === 'object' &&
    'anchor' in (selection as object) &&
    'focus' in (selection as object)
  );
}

export function collectNodeText(
  node: Descendant,
  schema?: CompiledSchema
): string {
  return collectSchemaNodeText(node, schema);
}

export function findFirstLeafPoint(
  nodes: readonly Descendant[],
  prefix: number[] = []
): Point | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    const path = [...prefix, i];
    if (isTextNode(child)) return { offset: 0, path };
    if (isElementNode(child)) {
      const found = findFirstLeafPoint(child.children, path);
      if (found) return found;
    }
  }
  return null;
}

export function findLastLeafPoint(
  nodes: readonly Descendant[],
  prefix: number[] = []
): Point | null {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const child = nodes[i];
    const path = [...prefix, i];
    if (isTextNode(child)) return { offset: child.text.length, path };
    if (isElementNode(child)) {
      const found = findLastLeafPoint(child.children, path);
      if (found) return found;
    }
  }
  return null;
}

export function findPathByNodeKey(
  editor: Editor,
  nodeKey: NodeKey | string,
  nodes: readonly Descendant[],
  root?: string,
  prefix: number[] = []
): Path | null {
  const targetStr = String(nodeKey);
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    const path = [...prefix, i];
    const childKey = plateNodeKey(editor, child, root);
    if (childKey !== null && String(childKey) === targetStr) {
      return path;
    }
    if (isElementNode(child)) {
      const nested = findPathByNodeKey(
        editor,
        nodeKey,
        child.children,
        root,
        path
      );
      if (nested) return nested;
    }
  }
  return null;
}

export function createFakeDataTransfer(payload: {
  readonly fragment?: string | null;
  readonly html?: string | null;
  readonly text?: string | null;
}): DataTransfer {
  const records = new Map<string, string>();
  if (payload.html) records.set('text/html', payload.html);
  if (payload.text) records.set('text/plain', payload.text);
  if (payload.fragment) {
    records.set('application/x-editor-fragment', payload.fragment);
  }
  return {
    clearData: (format?: string) => {
      if (format) records.delete(format);
      else records.clear();
    },
    dropEffect: 'none',
    effectAllowed: 'all',
    files: [] as unknown as FileList,
    getData: (format: string) => records.get(format) ?? '',
    items: [] as unknown as DataTransferItemList,
    setData: (format: string, value: string) => {
      records.set(format, value);
    },
    setDragImage: () => {},
    get types() {
      return [...records.keys()];
    },
  } as unknown as DataTransfer;
}

function unwrapWidgetHostElement(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  if (
    el.hasAttribute('data-widget-key') ||
    el.getAttribute('data-editor-widget') === 'element'
  ) {
    const inner = el.querySelector<HTMLElement>(
      ':scope > [data-widget-portal="true"] > [data-node-key], :scope > [data-widget-portal="true"] > [data-editor-node="element"]'
    );
    if (
      inner &&
      (el.getAttribute('data-editor-void') !== 'true' ||
        inner.getAttribute('data-editor-void') === 'true') &&
      (el.getAttribute('draggable') !== 'true' ||
        inner.getAttribute('draggable') === 'true')
    ) {
      return inner;
    }
  }
  return el;
}

export function resolveElementByPath(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  path: Path,
  root?: string
): HTMLElement | null {
  if (path.length === 0) return null;
  if (path.length === 1) {
    const topBlock = slotView.getBlockElement(path[0]);
    if (topBlock) return unwrapWidgetHostElement(topBlock);
  }
  const targetNode = nodeGet(editor, path, root);
  if (targetNode) {
    const key = plateNodeKey(editor, targetNode, root);
    if (key !== null) {
      const byKey = editable.querySelector<HTMLElement>(
        `[data-editor-node-key="${String(key)}"], [data-widget-key="${String(key)}"]`
      );
      if (byKey) return unwrapWidgetHostElement(byKey);
    }
  }
  let current: HTMLElement | null = slotView.getBlockElement(path[0]);
  if (!current) return null;
  for (let depth = 1; depth < path.length; depth += 1) {
    const idx = path[depth];
    const searchRoot =
      current.querySelector<HTMLElement>('[data-widget-content="true"]') ??
      current;
    const kids: NodeListOf<HTMLElement> =
      searchRoot.querySelectorAll<HTMLElement>(
        ':scope > [data-editor-node="element"], :scope > [data-widget-key], :scope > [data-editor-node="text"]'
      );
    current = kids[idx] ?? null;
    if (!current) return null;
  }
  return unwrapWidgetHostElement(current);
}

export function summarizeCommit(
  commit: Commit | null
): Record<string, unknown> | null {
  if (!commit) return null;
  const changedRoots: Array<string | null> = [];
  if (commit.docChanged) {
    const seen = new Set<string | null>();
    const addRoot = (raw?: string | null) => {
      const normalized =
        raw === undefined || raw === null || raw === 'main' ? null : raw;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        changedRoots.push(normalized);
      }
    };
    for (const step of commit.steps) {
      if (step.kind === 'setSelection') continue;
      if (step.kind === 'moveNode') {
        addRoot(step.fromRoot);
        addRoot(step.toRoot);
      } else if ('root' in step) {
        addRoot((step as { readonly root?: string }).root);
      } else {
        addRoot(null);
      }
    }
    if (changedRoots.length === 0) {
      changedRoots.push(null);
    }
  }
  const tags = Array.isArray(commit.meta?.tags)
    ? [...commit.meta.tags]
    : commit.meta?.origin
      ? [commit.meta.origin]
      : [];
  return {
    change: { version: 4 },
    changedRoots,
    classifications: changedRoots.map((r) => ({
      document: commit.docChanged,
      properties: commit.docChanged,
      root: r,
      structure: commit.docChanged,
      text: commit.docChanged,
    })),
    effectCount: 0,
    selectionAfter: commit.selectionAfter ?? null,
    selectionBefore: commit.selectionBefore ?? null,
    selectionChanged: commit.selectionChanged,
    tags,
    version: commit.version,
  };
}

export function cloneSelectionForTrace(
  sel: Selection | null
): Selection | null {
  if (!sel) return null;
  if (sel.kind === 'text') {
    const selRoot =
      sel.root !== undefined && sel.root !== 'main' ? sel.root : undefined;
    const anchor = clonePoint(sel.anchor);
    const focus = clonePoint(sel.focus);
    return {
      anchor:
        selRoot !== undefined && anchor.root === undefined
          ? { ...anchor, root: selRoot }
          : anchor,
      focus:
        selRoot !== undefined && focus.root === undefined
          ? { ...focus, root: selRoot }
          : focus,
      kind: 'text',
      ...(sel.root !== undefined ? { root: sel.root } : {}),
    };
  }
  if (sel.kind === 'node') {
    const selRec = sel as {
      readonly anchorPath?: Path;
      readonly focusPath?: Path;
      readonly mode?: string;
    };
    const firstPath = sel.paths[0];
    const lastPath = sel.paths.at(-1);
    const anchorPath = selRec.anchorPath ?? firstPath;
    const focusPath = selRec.focusPath ?? lastPath;
    return {
      ...(anchorPath ? { anchorPath: [...anchorPath] } : {}),
      ...(focusPath ? { focusPath: [...focusPath] } : {}),
      kind: 'node',
      ...(selRec.mode !== undefined ? { mode: selRec.mode } : {}),
      paths: sel.paths.map((p) => [...p]),
      ...(sel.root !== undefined ? { root: sel.root } : {}),
    };
  }
  return sel;
}

export function isInternalControlTarget(
  editable: HTMLElement,
  target: EventTarget | null
): boolean {
  if (!(target instanceof Node) || !editable.contains(target)) return false;
  let cur: HTMLElement | null =
    target instanceof HTMLElement ? target : target.parentElement;
  while (cur && cur !== editable) {
    if (cur.getAttribute('data-editor') === 'true') return false;
    if (INTERNAL_CONTROL_TAGS.has(cur.tagName)) return true;
    cur = cur.parentElement;
  }
  return false;
}

export function isEventOwnedByThisEditable(
  editable: HTMLElement,
  target: EventTarget | null
): boolean {
  if (!(target instanceof Node)) return true;
  const el = target instanceof HTMLElement ? target : target.parentElement;
  const nearest = el?.closest?.('[data-editor="true"]');
  return !nearest || nearest === editable;
}

export function isApplePlatform(doc: Document): boolean {
  const nav = doc.defaultView?.navigator;
  if (!nav) return false;
  return (
    /Mac|iPad|iPhone|iPod/.test(nav.platform ?? '') ||
    (nav.userAgent ?? '').includes('Mac OS X')
  );
}

export function findExternalTextSurface(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  pt: Point,
  root?: string
): HTMLElement | null {
  if (pt.path.length === 0) return null;
  const parentPath = pt.path.length > 1 ? pt.path.slice(0, -1) : pt.path;
  const targetEl =
    resolveElementByPath(editable, editor, slotView, parentPath, root) ??
    slotView.getBlockElement(pt.path[0]);
  if (!targetEl) return null;
  if (targetEl.getAttribute('data-foreign-surface') === 'external-text') {
    return targetEl;
  }
  const closest = targetEl.closest<HTMLElement>(
    '[data-foreign-surface="external-text"]'
  );
  if (closest && editable.contains(closest)) return closest;
  return targetEl.querySelector<HTMLElement>(
    '[data-foreign-surface="external-text"]'
  );
}

export function focusExternalTextSurface(
  editable: HTMLElement,
  foreignSurfaces: {
    readonly contains: (
      node: Node | null
    ) => { readonly onFocusRequest?: () => void } | null;
  },
  targetExt: HTMLElement
): void {
  const entry = foreignSurfaces.contains(targetExt);
  if (entry?.onFocusRequest) {
    entry.onFocusRequest();
  } else {
    const focusTarget =
      targetExt.querySelector<HTMLElement>(
        '[contenteditable="true"], textarea, input'
      ) ?? targetExt;
    const active = editable.ownerDocument.activeElement;
    if (active !== focusTarget && !targetExt.contains(active)) {
      focusTarget.focus({ preventScroll: true });
    }
  }
}
