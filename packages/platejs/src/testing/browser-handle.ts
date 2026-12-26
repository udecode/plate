import {
  type Commit,
  type CompiledSchema,
  decorationFacet,
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  type Point,
  type Range,
  type RangeAnchorHandle,
  type Selection,
  type Step,
  blockAt,
  blockCount,
  childrenGet,
  chunksGet,
  Delete,
  historySnapshot,
  InsertBreak,
  insertClipboardData,
  InsertText,
  nodeGet,
  nodeKey as plateNodeKey,
  nodesInsert,
  nodesRemove,
  nodesReplaceChildren,
  redo,
  rootsReplace,
  selectionGet,
  textDelete,
  textInsertAt,
  undo,
  valueGet,
  valueReplace,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { resolveSelectionRoot } from '../core/selection-root';
import { fromDOMPoint } from '../dom/input/controller';
import {
  collectDirectChildElements,
  getContentContainer,
  toDOMPoint,
} from '../dom/reconciler';
import {
  clearDOMSelection,
  getSelectionForEditable,
  writeEditableDOMSelection,
} from '../dom/selection-writes';
import type {
  EditorDomElement,
  MountedBlockSlotView,
  MountInspection,
} from '../dom/types';
import {
  clonePointSafe,
  cloneRangeSafe,
  type CrashCapsuleModifier,
  type CrashCapsuleOptions,
  type CrashCapsuleV1,
  createCrashCapsuleRecorder,
} from './crash-capsule';
import {
  collectSchemaNodeText,
  createPhysicsMonitor,
  type PhysicsCheckOptions,
  type PhysicsCheckReport,
  type PhysicsViolation,
} from './physics';

/** Property key for the handle on an inspected editable element. */
export const BROWSER_HANDLE_KEY = '__EDITOR_BROWSER_HANDLE__';

/** Typed handle attached to an inspected editable element under `BROWSER_HANDLE_KEY`. */
export interface BrowserHandle {
  readonly applyChange: (
    change: unknown,
    policy?: {
      readonly skipSelectionSync?: boolean;
      readonly tags?: string | readonly string[];
    }
  ) => void;
  readonly applyValueChange: (
    value: {
      readonly children?: readonly Descendant[];
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    },
    policy?: { readonly tags?: string | readonly string[] }
  ) => void;
  readonly checkPhysics: (options?: PhysicsCheckOptions) => PhysicsCheckReport;
  readonly clearCrashCapsule: () => void;
  readonly clearPhysicsViolations: () => void;
  readonly deleteBackward: () => void;
  readonly deleteForward: () => void;
  readonly deleteSlice: () => void;
  readonly exportCrashCapsule: (
    options?: CrashCapsuleOptions
  ) => CrashCapsuleV1;
  readonly flush: () => void;
  readonly getBlockTexts: () => string[];
  readonly getDOMSelection: () => Range | null;
  readonly getElementByPath: (path: Path) => HTMLElement | null;
  readonly getModelSelection: () => Selection | null;
  readonly getNodeKey: (path: Path) => NodeKey | null;
  readonly getPhysicsViolations: () => PhysicsViolation[];
  readonly getSelection: () =>
    | (Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    | null;
  readonly getText: () => string;
  readonly getValue: () => {
    readonly children: readonly any[];
    readonly roots?: Readonly<Record<string, readonly any[]>>;
    readonly [key: string]: unknown;
  };
  readonly importDOMSelection: () => unknown;
  readonly insertBreak: () => void;
  readonly insertData: (payload: {
    readonly fragment?: string | null;
    readonly html?: string | null;
    readonly text?: string | null;
  }) => void;
  readonly insertText: (text: string) => void;
  readonly redo: () => void;
  readonly selectAll: () => void;
  readonly selectRange: (selection: Range) => void;
  /** Updates model selection without focusing the editable element. */
  readonly setModelSelection: (
    selection: Selection | null,
    policy?: {
      readonly skipSelectionSync?: boolean;
      readonly tags?: string | readonly string[];
    }
  ) => void;
  readonly setNativeDOMSelection: (selection: Range) => boolean;
  readonly undo: () => void;
  readonly waitForIdle: () => Promise<void>;
  readonly [key: string]: unknown;
}

/** HTML element augmented with an optional attached Plate browser handle. */
export type PliteBrowserHandleElement = HTMLElement & {
  readonly [BROWSER_HANDLE_KEY]?: BrowserHandle;
};

interface ViewSelectionBusEntry {
  readonly listeners: Set<() => void>;
  value: unknown;
}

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

function readSharedViewSelection(editor: Editor): unknown {
  const model = unwrapModelEditorForViewSelection(editor);
  return getViewSelectionBus().get(model)?.value ?? null;
}

let cachedProjectedNativeAffordanceMatrix: Readonly<
  Record<string, { readonly proof: string; readonly status: string }>
> | null = null;

function getProjectedNativeAffordanceMatrix() {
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

function getViewSelectionOwnerKey(
  owner: RawViewSelectionOwner | undefined
): string {
  if (!owner) return '';
  return `${owner.ownerRoot}:${owner.ownerPath.join(',')}:${owner.childRoot}:${owner.slot ?? ''}`;
}

function normalizeViewSelectionInput(next: unknown): unknown {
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

function writeSharedViewSelection(editor: Editor, next: unknown): void {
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

function clonePoint(point: Point): Point {
  return {
    offset: point.offset,
    path: [...point.path],
    ...(point.root !== undefined ? { root: point.root } : {}),
  };
}

function cloneRange(
  range: { readonly anchor: Point; readonly focus: Point } | null | undefined
): Range | null {
  return cloneRangeSafe(range);
}

function isRangeSelection(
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

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

function collectNodeText(node: Descendant, schema?: CompiledSchema): string {
  return collectSchemaNodeText(node, schema);
}

function findFirstLeafPoint(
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

function findLastLeafPoint(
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

function findPathByNodeKey(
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

function createFakeDataTransfer(payload: {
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

function resolveElementByPath(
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

function summarizeCommit(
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

const INLINE_DECO_SELECTOR =
  '[data-editor-leaf-slice="true"], [data-editor-decoration-replace="true"], [data-editor-decoration-widget="true"]';

/** Attaches browser selection, focus, and coordinate handle hooks to an editable element. */
export function browserHandle(options: MountInspection): () => void {
  const {
    domSpec,
    editable,
    editor,
    flush,
    foreignSurfaces,
    registerTextHostRepair,
    root,
    slotView,
    syncSelectionToDOM,
  } = options;

  let destroyed = false;
  const scheduleMicrotask = (fn: () => void) => {
    queueMicrotask(() => {
      if (destroyed) return;
      fn();
    });
  };
  let nextAnchorId = 1;
  let lastPasteVersion: number | null = null;
  const rangeAnchors = new Map<string, RangeAnchorHandle>();
  const KERNEL_TRACE_CAP = 200;
  const kernelTrace: Array<Record<string, unknown>> = [];
  let nextFrameId = 0;
  let nextEditEpochId = 0;
  let activeDeleteEpochId: number | null = null;
  let recordedRepairSelChangeEpoch: number | null = null;
  let pendingBeforeInputEntry: Record<string, unknown> | null = null;
  let pendingBeforeInputTextInsert = false;
  let pendingDeferredTextInsertRepair: {
    readonly selBefore: Selection | null;
  } | null = null;
  let pendingCutEntry: Record<string, unknown> | null = null;
  let pendingCutSelBefore: Selection | null = null;
  let pendingBeforeInputClipboardKind: 'delete-slice' | 'insert-data' | null =
    null;
  let sawBeforeInputInsertData = false;
  let repairing = false;
  let repairScheduled = false;
  let skipSelectionSync = false;
  let nativeInputActive = false;
  const readCurrentModelRange = (): Range | null => {
    const sel = selectionGet(editor);
    if (!sel || sel.kind !== 'text') return null;
    const rawSelRoot = resolveSelectionRoot(sel);
    const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
    const viewRoot = root === 'main' ? undefined : root;
    if (selRoot !== viewRoot) return null;
    return {
      anchor: clonePointSafe(sel.anchor),
      focus: clonePointSafe(sel.focus),
    };
  };
  const crashCapsule = createCrashCapsuleRecorder({
    getViewport: () => ({
      height: editable.ownerDocument.defaultView?.innerHeight ?? 0,
      width: editable.ownerDocument.defaultView?.innerWidth ?? 0,
    }),
    initialDoc: valueGet(editor),
    isVirtualized: slotView.isVirtualized,
    root: root ?? 'main',
  });
  let physicsMonitor: ReturnType<typeof createPhysicsMonitor> | null = null;

  const doc = editable.ownerDocument;
  if (!editable.hasAttribute('data-editor-node')) {
    editable.setAttribute('data-editor-node', 'value');
  }
  const getBlock = (idx: number) => blockAt(editor, idx, root);
  const INTERNAL_CONTROL_TAGS = new Set([
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
  ]);
  const isInternalControlTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node) || !editable.contains(target)) return false;
    let cur: HTMLElement | null =
      target instanceof HTMLElement ? target : target.parentElement;
    while (cur && cur !== editable) {
      if (cur.getAttribute('data-editor') === 'true') return false;
      if (INTERNAL_CONTROL_TAGS.has(cur.tagName)) return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const STANDARD_MARK_TAGS = new Set([
    'BR',
    'CODE',
    'EM',
    'MARK',
    'S',
    'STRONG',
    'SUB',
    'SUP',
    'U',
  ]);

  const cloneSelectionForTrace = (sel: Selection | null): Selection | null => {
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
  };

  const classifyBeforeInput = (
    event: InputEvent
  ): {
    readonly command: Record<string, unknown> | null;
    readonly commandDefinition: Record<string, unknown> | null;
    readonly intent: string | null;
  } => {
    const { inputType } = event;
    const textData =
      typeof event.data === 'string'
        ? event.data
        : (event.dataTransfer?.getData('text/plain') ?? '');
    if (inputType === 'insertText' || inputType === 'insertReplacementText') {
      return {
        command: { inputType, kind: 'insert-text', text: textData },
        commandDefinition: {
          inputFamilies: ['beforeinput'],
          kind: 'insert-text',
          modelOwned: false,
        },
        intent: 'text-insert',
      };
    }
    if (inputType === 'insertParagraph') {
      return {
        command: { kind: 'insert-break', variant: 'paragraph' },
        commandDefinition: {
          inputFamilies: ['beforeinput'],
          kind: 'insert-break',
          modelOwned: true,
        },
        intent: 'insert-break',
      };
    }
    if (inputType === 'insertLineBreak') {
      return {
        command: { kind: 'insert-break', variant: 'soft' },
        commandDefinition: {
          inputFamilies: ['beforeinput'],
          kind: 'insert-break',
          modelOwned: true,
        },
        intent: 'insert-break',
      };
    }
    if (
      inputType === 'deleteContentBackward' ||
      inputType === 'deleteContentForward' ||
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteHardLineBackward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward'
    ) {
      const direction = inputType.endsWith('Forward') ? 'forward' : 'backward';
      const unit = inputType.includes('Word')
        ? 'word'
        : inputType.includes('Line')
          ? 'line'
          : undefined;
      return {
        command: {
          direction,
          kind: 'delete',
          ...(unit ? { unit } : {}),
        },
        commandDefinition: {
          inputFamilies: ['beforeinput'],
          kind: 'delete',
          modelOwned: true,
        },
        intent: 'delete',
      };
    }
    if (inputType === 'deleteByCut') {
      return {
        command: { kind: 'delete-slice' },
        commandDefinition: {
          inputFamilies: ['beforeinput', 'cut'],
          kind: 'delete-slice',
          modelOwned: true,
        },
        intent: 'clipboard',
      };
    }
    if (inputType === 'insertFromPaste') {
      return {
        command: { kind: 'insert-data' },
        commandDefinition: {
          inputFamilies: ['beforeinput', 'paste'],
          kind: 'insert-data',
          modelOwned: true,
        },
        intent: 'clipboard',
      };
    }
    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      return {
        command: {
          direction: inputType === 'historyRedo' ? 'redo' : 'undo',
          kind: 'history',
        },
        commandDefinition: {
          inputFamilies: ['beforeinput'],
          kind: 'history',
          modelOwned: true,
        },
        intent: 'history',
      };
    }
    return {
      command: null,
      commandDefinition: null,
      intent: inputType.includes('Composition') ? 'composition' : null,
    };
  };

  const pushKernelTrace = (
    eventFamily: string,
    opts: {
      readonly command?: Record<string, unknown> | null;
      readonly commandDefinition?: Record<string, unknown> | null;
      readonly epochId?: number;
      readonly intent?: string | null;
      readonly lifecyclePhase?:
        | 'commit'
        | 'event'
        | 'external'
        | 'layout-effect';
      readonly movement?: Record<string, unknown> | null;
      readonly nativeAllowed?: boolean;
      readonly ownership?: string;
      readonly repairPolicy?: {
        readonly kind: string;
        readonly reason: string;
      };
      readonly selectionAfter?: Selection | null;
      readonly selectionBefore?: Selection | null;
      readonly selectionChangeOrigin?: string;
      readonly selectionPolicy?: {
        readonly kind: string;
        readonly reason: string;
      };
      readonly selectionSource?: string;
      readonly stateAfter?: string;
      readonly stateBefore?: string;
      readonly targetOwner?: string;
    } = {}
  ): Record<string, unknown> => {
    nextFrameId += 1;
    const frameId = nextFrameId;
    const curSel = cloneSelectionForTrace(selectionGet(editor));
    const selBefore =
      opts.selectionBefore !== undefined ? opts.selectionBefore : curSel;
    const selAfter =
      opts.selectionAfter !== undefined ? opts.selectionAfter : curSel;
    const epochId = opts.epochId ?? editor.getSession().epoch;
    const stateBefore =
      opts.stateBefore ?? (isComposing ? 'composition' : 'idle');
    const stateAfter =
      opts.stateAfter ?? (isComposing ? 'composition' : 'idle');
    const targetOwner = opts.targetOwner ?? 'editor';
    const entry: Record<string, unknown> = {
      command: opts.command ?? null,
      commandDefinition: opts.commandDefinition ?? null,
      epochId,
      eventFamily,
      frame: {
        active: false,
        commitEpoch: epochId,
        eventFamily,
        focusOwner: targetOwner,
        id: frameId,
        inputIntent: opts.intent ?? null,
        lifecyclePhase: opts.lifecyclePhase ?? 'event',
        modelSelectionBefore: selBefore,
        root: root ?? 'main',
        selectionSource: opts.selectionSource ?? 'dom-current',
        startedAt: Date.now(),
        targetOwner,
        viewEpoch: epochId,
      },
      frameId,
      intent: opts.intent ?? null,
      movement: opts.movement ?? null,
      nativeAllowed: opts.nativeAllowed ?? false,
      ownership: opts.ownership ?? 'model-owned',
      repair: null,
      repairPolicy: opts.repairPolicy ?? {
        kind: 'none',
        reason: 'not-requested',
      },
      selectionAfter: selAfter,
      selectionBefore: selBefore,
      selectionChangeOrigin: opts.selectionChangeOrigin ?? 'native-user',
      selectionPolicy: opts.selectionPolicy ?? {
        kind: 'none',
        reason: 'not-requested',
      },
      selectionSource: opts.selectionSource ?? 'dom-current',
      stateAfter,
      stateBefore,
      targetOwner,
      transition: { allowed: true, reason: null },
    };
    if (kernelTrace.length >= KERNEL_TRACE_CAP) {
      kernelTrace.shift();
    }
    kernelTrace.push(entry);
    return entry;
  };

  const ensureInnerStringSpan = (
    textHost: HTMLElement,
    isEmpty = false,
    zwMode: 'n' | 'z' = 'n'
  ): boolean => {
    let changed = false;
    const hostLength = textHost.getAttribute('data-editor-length');
    if (textHost.hasAttribute('data-editor-string')) {
      textHost.removeAttribute('data-editor-string');
      changed = true;
    }
    if (hostLength !== null) {
      textHost.removeAttribute('data-editor-length');
      changed = true;
    }
    if (isEmpty) {
      for (const strEl of Array.from(
        textHost.querySelectorAll<HTMLElement>('[data-editor-string="true"]')
      )) {
        if ((strEl.textContent ?? '').replaceAll('\uFEFF', '').length === 0) {
          strEl.removeAttribute('data-editor-string');
          strEl.setAttribute('data-editor-zero-width', zwMode);
          strEl.setAttribute('data-editor-length', '0');
          changed = true;
        }
      }
      if (
        textHost.querySelector(
          '[data-editor-zero-width], [data-live-markdown], [data-slot-token]'
        )
      ) {
        return changed;
      }
    } else {
      for (const zwEl of Array.from(
        textHost.querySelectorAll<HTMLElement>('[data-editor-zero-width]')
      )) {
        if ((zwEl.textContent ?? '').replaceAll('\uFEFF', '').length > 0) {
          zwEl.removeAttribute('data-editor-zero-width');
          zwEl.removeAttribute('data-editor-length');
          zwEl.setAttribute('data-editor-string', 'true');
          changed = true;
        }
      }
      const existing = textHost.querySelector<HTMLElement>(
        '[data-editor-string="true"], [data-editor-zero-width], [data-live-markdown], [data-slot-token]'
      );
      if (existing) {
        if (
          hostLength !== null &&
          existing.getAttribute('data-editor-string') === 'true' &&
          !existing.hasAttribute('data-editor-length')
        ) {
          existing.setAttribute('data-editor-length', hostLength);
          changed = true;
        }
        return changed;
      }
      const stampTextBearingSpans = (rootEl: HTMLElement): boolean => {
        let stamped = false;
        for (const child of Array.from(rootEl.children)) {
          const childEl = child as HTMLElement;
          if (
            childEl.tagName === 'BR' ||
            childEl.hasAttribute('data-editor-zero-width') ||
            childEl.hasAttribute('data-editor-node')
          ) {
            continue;
          }
          if (stampTextBearingSpans(childEl)) {
            stamped = true;
            continue;
          }
          const hasDirectText = Array.from(childEl.childNodes).some(
            (n) => n.nodeType === 3 && (n as globalThis.Text).data.length > 0
          );
          if (
            hasDirectText &&
            childEl.tagName === 'SPAN' &&
            childEl.getAttribute('data-editor-string') !== 'true'
          ) {
            childEl.setAttribute('data-editor-string', 'true');
            stamped = true;
          }
        }
        return stamped;
      };
      if (stampTextBearingSpans(textHost)) {
        if (hostLength !== null) {
          const stamped = textHost.querySelector<HTMLElement>(
            '[data-editor-string="true"]'
          );
          if (stamped && !stamped.hasAttribute('data-editor-length')) {
            stamped.setAttribute('data-editor-length', hostLength);
          }
        }
        return true;
      }
    }
    let target: HTMLElement = textHost;
    while (
      target.childNodes.length === 1 &&
      target.firstChild?.nodeType === 1
    ) {
      const childEl = target.firstChild as HTMLElement;
      if (
        childEl.tagName === 'BR' ||
        childEl.hasAttribute('data-editor-string') ||
        childEl.hasAttribute('data-editor-zero-width')
      ) {
        break;
      }
      if (
        STANDARD_MARK_TAGS.has(childEl.tagName) ||
        childEl.hasAttribute('data-editor-leaf') ||
        childEl.hasAttribute('data-editor-authored-kind') ||
        childEl.hasAttribute('data-comment') ||
        childEl.hasAttribute('data-suggestion') ||
        (childEl.tagName === 'SPAN' &&
          !childEl.hasAttribute('data-editor-node') &&
          !childEl.hasAttribute('data-widget-key') &&
          !childEl.hasAttribute('data-live-markdown') &&
          !childEl.hasAttribute('data-slot-token'))
      ) {
        target = childEl;
        continue;
      }
      break;
    }
    const inner = doc.createElement('span');
    if (isEmpty) {
      inner.setAttribute('data-editor-zero-width', zwMode);
      inner.setAttribute('data-editor-length', '0');
    } else {
      inner.setAttribute('data-editor-string', 'true');
      if (hostLength !== null) {
        inner.setAttribute('data-editor-length', hostLength);
      }
    }
    while (target.firstChild) {
      inner.appendChild(target.firstChild);
    }
    target.appendChild(inner);
    return true;
  };

  const ensureTextHostForBlock = (
    container: HTMLElement,
    modelNode: Descendant
  ): boolean => {
    if (!isElementNode(modelNode)) return false;
    if (container.hasAttribute('data-foreign-surface')) {
      return false;
    }
    const isVoidBlockNode =
      container.hasAttribute('data-editor-void') ||
      editor.state.schema.isVoid(modelNode.type);
    const contentRoot = getContentContainer(container);
    if (isVoidBlockNode) {
      const isInlineVoidNode = editor.state.schema.isInline(modelNode.type);
      let voidMutated = false;
      if (!isInlineVoidNode) {
        const blockKey = plateNodeKey(editor, modelNode, root);
        const blockKeyStr = blockKey !== null ? String(blockKey) : '';
        if (container.getAttribute('data-editor-node') !== 'element') {
          container.setAttribute('data-editor-node', 'element');
          voidMutated = true;
        }
        if (
          blockKeyStr &&
          container.getAttribute('data-editor-node-key') !== blockKeyStr
        ) {
          container.setAttribute('data-editor-node-key', blockKeyStr);
          voidMutated = true;
        }
      }
      if (
        contentRoot !== container &&
        modelNode.children.length === 1 &&
        isTextNode(modelNode.children[0])
      ) {
        const ro = !editable.isContentEditable;
        const portalEl = container.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"]'
        );
        if (portalEl) {
          if (portalEl.getAttribute('contenteditable') !== 'false') {
            portalEl.setAttribute('contenteditable', 'false');
            voidMutated = true;
          }
          if (!isInlineVoidNode && portalEl.style.display === 'contents') {
            portalEl.style.display = '';
            voidMutated = true;
          }
          if (isInlineVoidNode) {
            if (container.getAttribute('contenteditable') !== 'false') {
              container.setAttribute('contenteditable', 'false');
              voidMutated = true;
            }
          } else if (
            !ro &&
            container.getAttribute('contenteditable') === 'false'
          ) {
            container.removeAttribute('contenteditable');
            voidMutated = true;
          }
        }
        if (isInlineVoidNode) {
          if (contentRoot.style.display !== 'inline') {
            contentRoot.style.display = 'inline';
            voidMutated = true;
          }
          if (contentRoot.style.width) {
            contentRoot.style.width = '';
            voidMutated = true;
          }
          if (contentRoot.style.height) {
            contentRoot.style.height = '';
            voidMutated = true;
          }
          if (contentRoot.style.overflow) {
            contentRoot.style.overflow = '';
            voidMutated = true;
          }
          if (contentRoot.style.lineHeight) {
            contentRoot.style.lineHeight = '';
            voidMutated = true;
          }
          if (contentRoot.style.fontSize) {
            contentRoot.style.fontSize = '';
            voidMutated = true;
          }
          if (contentRoot.style.verticalAlign) {
            contentRoot.style.verticalAlign = '';
            voidMutated = true;
          }
          if (contentRoot.style.color !== 'transparent') {
            contentRoot.style.color = 'transparent';
            voidMutated = true;
          }
          if (contentRoot.style.outline !== 'none') {
            contentRoot.style.outline = 'none';
            voidMutated = true;
          }
          if (contentRoot.style.pointerEvents !== 'none') {
            contentRoot.style.pointerEvents = 'none';
            voidMutated = true;
          }
          if (contentRoot.getAttribute('contenteditable') !== 'false') {
            contentRoot.setAttribute('contenteditable', 'false');
            voidMutated = true;
          }
          if (contentRoot.hasAttribute('data-editor-spacer')) {
            contentRoot.removeAttribute('data-editor-spacer');
            voidMutated = true;
          }
        } else {
          if (contentRoot.style.display !== 'block') {
            contentRoot.style.display = 'block';
            voidMutated = true;
          }
          if (contentRoot.style.height !== '0px') {
            contentRoot.style.height = '0px';
            contentRoot.style.overflow = 'hidden';
            contentRoot.style.lineHeight = '0';
            contentRoot.style.fontSize = '0';
            contentRoot.style.color = 'transparent';
            contentRoot.style.outline = 'none';
            contentRoot.style.pointerEvents = 'none';
            voidMutated = true;
          }
          if (ro) {
            if (contentRoot.getAttribute('contenteditable') !== 'false') {
              contentRoot.setAttribute('contenteditable', 'false');
              voidMutated = true;
            }
          } else if (contentRoot.hasAttribute('contenteditable')) {
            contentRoot.removeAttribute('contenteditable');
            voidMutated = true;
          }
        }
        if (contentRoot.hasAttribute('aria-hidden')) {
          contentRoot.removeAttribute('aria-hidden');
          voidMutated = true;
        }
        const key = plateNodeKey(editor, modelNode.children[0], root);
        const keyStr = key !== null ? String(key) : '';
        let voidTextHost = contentRoot.querySelector<HTMLElement>(
          ':scope > [data-editor-node="text"]'
        );
        if (!voidTextHost) {
          voidTextHost = doc.createElement('span');
          voidTextHost.setAttribute('data-editor-node', 'text');
          if (keyStr) voidTextHost.setAttribute('data-editor-node-key', keyStr);
          const zw = doc.createElement('span');
          zw.setAttribute('data-editor-zero-width', 'z');
          zw.setAttribute('data-editor-length', '0');
          zw.style.caretColor = 'transparent';
          zw.style.userSelect = 'text';
          zw.style.setProperty('-webkit-user-select', 'text');
          zw.textContent = '\uFEFF';
          voidTextHost.appendChild(zw);
          contentRoot.appendChild(voidTextHost);
          voidMutated = true;
        } else {
          if (
            keyStr &&
            voidTextHost.getAttribute('data-editor-node-key') !== keyStr
          ) {
            voidTextHost.setAttribute('data-editor-node-key', keyStr);
            voidMutated = true;
          }
          const existingZw = voidTextHost.querySelector<HTMLElement>(
            '[data-editor-zero-width]'
          );
          if (existingZw && existingZw.style.userSelect !== 'text') {
            existingZw.style.caretColor = 'transparent';
            existingZw.style.userSelect = 'text';
            existingZw.style.setProperty('-webkit-user-select', 'text');
            voidMutated = true;
          } else if (!existingZw) {
            const zw = doc.createElement('span');
            zw.setAttribute('data-editor-zero-width', 'z');
            zw.setAttribute('data-editor-length', '0');
            zw.style.caretColor = 'transparent';
            zw.style.userSelect = 'text';
            zw.style.setProperty('-webkit-user-select', 'text');
            zw.textContent = '\uFEFF';
            const leafHost =
              voidTextHost.querySelector<HTMLElement>(
                '[data-editor-leaf="true"]'
              ) ?? voidTextHost;
            leafHost.textContent = '';
            leafHost.appendChild(zw);
            voidMutated = true;
          }
        }
        return voidMutated;
      }
      return voidMutated;
    }
    let mutated = false;
    if (
      container.hasAttribute('data-widget-key') &&
      contentRoot === container
    ) {
      return false;
    }
    // Tag or repair single-leaf plain text blocks in-place while preserving non-owned attrs.
    if (modelNode.children.length === 1 && isTextNode(modelNode.children[0])) {
      const leaf = modelNode.children[0];
      const key = plateNodeKey(editor, leaf, root);
      const keyStr = key !== null ? String(key) : '';
      let textHost = contentRoot.querySelector<HTMLElement>(
        ':scope > [data-editor-node="text"]'
      );
      if (!textHost) {
        textHost = doc.createElement('span');
        textHost.setAttribute('data-editor-node', 'text');
        textHost.setAttribute('data-editor-text-flow', 'true');
        textHost.setAttribute('data-editor-text-flow-host', 'true');
        if (keyStr) textHost.setAttribute('data-editor-node-key', keyStr);
        while (contentRoot.firstChild) {
          textHost.appendChild(contentRoot.firstChild);
        }
        contentRoot.appendChild(textHost);
        mutated = true;
      } else {
        if (
          keyStr &&
          textHost.getAttribute('data-editor-node-key') !== keyStr
        ) {
          textHost.setAttribute('data-editor-node-key', keyStr);
          mutated = true;
        }
        if (textHost.getAttribute('data-editor-text-flow') !== 'true') {
          textHost.setAttribute('data-editor-text-flow', 'true');
          mutated = true;
        }
        if (textHost.getAttribute('data-editor-text-flow-host') !== 'true') {
          textHost.setAttribute('data-editor-text-flow-host', 'true');
          mutated = true;
        }
      }
      if (textHost.hasAttribute('data-editor-void')) {
        textHost.removeAttribute('data-editor-void');
        mutated = true;
      }
      if (textHost.querySelector(INLINE_DECO_SELECTOR)) {
        (container as EditorDomElement).__edTextNode = undefined;
        return mutated;
      }
      const hasMarks = Object.keys(leaf).some(
        (k) => k !== 'text' && leaf[k] !== undefined && leaf[k] !== false
      );
      // Unwrap any rogue external wrapper spans inside plain-text textHost
      const hasRuntimeDecorators =
        facet(editor, decorationFacet).length > 0 ||
        Boolean(domSpec?.decorateTextLeaf);
      const hasNonTextChildren =
        !hasMarks &&
        Array.from(textHost.childNodes).some((n) => {
          if (n.nodeType !== 1) return false;
          const h = n as HTMLElement;
          if (
            hasRuntimeDecorators &&
            h.tagName === 'SPAN' &&
            Array.from(h.attributes).some((attr) =>
              attr.name.startsWith('data-')
            )
          ) {
            return false;
          }
          return (
            !STANDARD_MARK_TAGS.has(h.tagName) &&
            !h.hasAttribute('data-editor-leaf') &&
            !h.hasAttribute('data-editor-string') &&
            !h.hasAttribute('data-editor-zero-width') &&
            !h.hasAttribute('data-editor-decoration') &&
            !h.hasAttribute('data-editor-authored-kind') &&
            !h.hasAttribute('data-comment') &&
            !h.hasAttribute('data-suggestion') &&
            !h.hasAttribute('data-editor-node') &&
            !h.hasAttribute('data-slot-token')
          );
        });
      const expectedText = leaf.text;
      const expectedDomText = expectedText.endsWith('\n')
        ? `${expectedText}\n`
        : expectedText;
      const curText = (textHost.textContent ?? '').replaceAll('\uFEFF', '');
      const matchesExpectedText = curText === expectedDomText;
      const isInlineNode = editor.state.schema.isInline(modelNode.type);
      const hasInlineEmptyBr =
        isInlineNode &&
        expectedText.length === 0 &&
        Boolean(textHost.querySelector('br'));
      if (
        hasNonTextChildren ||
        hasInlineEmptyBr ||
        (!hasMarks && !matchesExpectedText)
      ) {
        textHost.textContent = '';
        const inner = doc.createElement('span');
        if (expectedText.length > 0) {
          inner.setAttribute('data-editor-string', 'true');
          inner.textContent = expectedDomText;
          if (expectedText.endsWith('\n')) {
            inner.setAttribute(
              'data-editor-length',
              String(expectedText.length)
            );
          }
        } else if (isInlineNode) {
          inner.setAttribute('data-editor-zero-width', 'z');
          inner.setAttribute('data-editor-length', '0');
          inner.textContent = '\uFEFF';
        } else {
          inner.setAttribute('data-editor-zero-width', 'n');
          inner.setAttribute('data-editor-length', '0');
          inner.appendChild(doc.createElement('br'));
        }
        textHost.appendChild(inner);
        mutated = true;
      } else if (
        ensureInnerStringSpan(
          textHost,
          expectedText.length === 0,
          isInlineNode ? 'z' : 'n'
        )
      ) {
        mutated = true;
      }
      if (
        !hasMarks &&
        expectedText.endsWith('\n') &&
        !textHost.querySelector('[data-editor-decoration="true"]')
      ) {
        const strSpans = textHost.querySelectorAll<HTMLElement>(
          '[data-editor-string="true"]'
        );
        const strSpan = strSpans.length === 1 ? strSpans[0] : null;
        const lenStr = String(expectedText.length);
        if (strSpan && strSpan.getAttribute('data-editor-length') !== lenStr) {
          strSpan.setAttribute('data-editor-length', lenStr);
          mutated = true;
        }
      }
      const edContainer = container as EditorDomElement;
      const stringSpan = textHost.querySelector<HTMLElement>(
        '[data-editor-string="true"]'
      );
      const candidateText =
        stringSpan?.firstChild && stringSpan.firstChild.nodeType === 3
          ? (stringSpan.firstChild as globalThis.Text)
          : textHost.firstChild && textHost.firstChild.nodeType === 3
            ? (textHost.firstChild as globalThis.Text)
            : undefined;
      edContainer.__edTextNode =
        candidateText && candidateText.data === expectedDomText
          ? candidateText
          : undefined;
      return mutated;
    }

    // Multi-child blocks: ensure child text hosts / element nodes carry keys & data-editor-string
    const directElements = collectDirectChildElements(contentRoot, container);
    let elOrdinal = 0;
    for (const child of modelNode.children) {
      if (isElementNode(child)) {
        const el = directElements[elOrdinal];
        elOrdinal += 1;
        if (el && ensureTextHostForBlock(el, child)) {
          mutated = true;
        }
      }
    }
    if (modelNode.children.some(isTextNode)) {
      const isSkipChromeElement = (h: HTMLElement): boolean =>
        h.getAttribute('data-editor-node') === 'element' ||
        h.hasAttribute('data-widget-key') ||
        h.hasAttribute('data-widget-portal') ||
        h.hasAttribute('data-editor-decoration-widget') ||
        h.hasAttribute('data-editor-decoration-replace') ||
        h.hasAttribute('data-foreign-surface') ||
        h.hasAttribute('data-editor-placeholder');

      // Ensure empty text leaves adjacent to inline elements have DOM spacers before key stamping.
      const modelHasElems = modelNode.children.some(isElementNode);
      if (modelHasElems && directElements.length > 0) {
        const modelSegs: Array<Array<import('../core').TextNode>> = [[]];
        for (const ch of modelNode.children) {
          if (isElementNode(ch)) modelSegs.push([]);
          else modelSegs.at(-1)?.push(ch);
        }
        if (modelSegs.length === directElements.length + 1) {
          for (let segIdx = 0; segIdx < modelSegs.length; segIdx += 1) {
            const segLeaves = modelSegs[segIdx];
            if (!segLeaves.some((l) => l.text.length === 0)) continue;
            const prevEl = segIdx > 0 ? directElements[segIdx - 1] : null;
            const nextEl =
              segIdx < directElements.length ? directElements[segIdx] : null;
            const segDomNodes: Node[] = [];
            for (
              let cur: Node | null = prevEl
                ? prevEl.nextSibling
                : contentRoot.firstChild;
              cur && cur !== nextEl;
              cur = cur.nextSibling
            ) {
              if (cur.nodeType === 3) segDomNodes.push(cur);
              else if (
                cur.nodeType === 1 &&
                !isSkipChromeElement(cur as HTMLElement)
              ) {
                segDomNodes.push(cur);
              }
            }
            if (segDomNodes.length < segLeaves.length) {
              let domCursor = 0;
              for (const leaf of segLeaves) {
                if (leaf.text.length === 0) {
                  const curDom = segDomNodes[domCursor] ?? null;
                  const isExistingZw =
                    curDom?.nodeType === 1 &&
                    Boolean(
                      (curDom as HTMLElement).querySelector(
                        '[data-editor-zero-width]'
                      )
                    );
                  if (isExistingZw) {
                    domCursor += 1;
                  } else {
                    const wrap = doc.createElement('span');
                    wrap.setAttribute('data-editor-node', 'text');
                    const key = plateNodeKey(editor, leaf, root);
                    if (key !== null) {
                      wrap.setAttribute('data-editor-node-key', String(key));
                    }
                    const zw = doc.createElement('span');
                    zw.setAttribute('data-editor-zero-width', 'z');
                    zw.setAttribute('data-editor-length', '0');
                    zw.textContent = '\uFEFF';
                    wrap.appendChild(zw);
                    const ref = curDom ?? nextEl;
                    if (ref && ref.parentNode) {
                      ref.parentNode.insertBefore(wrap, ref);
                    } else contentRoot.appendChild(wrap);
                    mutated = true;
                  }
                } else {
                  domCursor += 1;
                }
              }
            }
          }
        }
      }

      let textLeafIdx = 0;
      const textLeaves = modelNode.children.filter(isTextNode);
      for (const domChild of Array.from(contentRoot.childNodes)) {
        if (domChild.nodeType === 3) {
          const leaf = textLeaves[textLeafIdx];
          if (
            (domChild as globalThis.Text).data.length === 0 &&
            leaf &&
            leaf.text.length > 0
          ) {
            continue;
          }
          textLeafIdx += 1;
          const wrap = doc.createElement('span');
          wrap.setAttribute('data-editor-node', 'text');
          if (leaf) {
            const key = plateNodeKey(editor, leaf, root);
            if (key !== null) {
              wrap.setAttribute('data-editor-node-key', String(key));
            }
          }
          const inner = doc.createElement('span');
          const rawData = (domChild as globalThis.Text).data;
          const isEmptyText = rawData.length === 0 || leaf?.text.length === 0;
          if (isEmptyText) {
            inner.setAttribute('data-editor-zero-width', 'z');
            inner.setAttribute('data-editor-length', '0');
            domChild.before(wrap);
            if (!rawData.includes('\uFEFF')) {
              (domChild as globalThis.Text).data = '\uFEFF';
            }
          } else {
            inner.setAttribute('data-editor-string', 'true');
            domChild.before(wrap);
          }
          inner.appendChild(domChild);
          wrap.appendChild(inner);
          mutated = true;
        } else if (domChild.nodeType === 1) {
          const h = domChild as HTMLElement;
          if (isSkipChromeElement(h)) {
            continue;
          }
          const leaf = textLeaves[textLeafIdx];
          textLeafIdx += 1;
          if (h.getAttribute('data-editor-node') !== 'text') {
            h.setAttribute('data-editor-node', 'text');
            mutated = true;
          }
          const leafIsEmpty = leaf
            ? leaf.text.length === 0
            : (h.textContent ?? '').replaceAll('\uFEFF', '').length === 0;
          if (
            !h.querySelector(INLINE_DECO_SELECTOR) &&
            ensureInnerStringSpan(h, leafIsEmpty, 'z')
          ) {
            mutated = true;
          }
          if (leaf) {
            const key = plateNodeKey(editor, leaf, root);
            if (
              key !== null &&
              h.getAttribute('data-editor-node-key') !== String(key)
            ) {
              h.setAttribute('data-editor-node-key', String(key));
              mutated = true;
            }
          }
        }
      }
    }
    return mutated;
  };

  let isComposing = false;
  const syncTextHostsAndRepair = (restoreSelection: boolean): void => {
    if (destroyed || repairing || isComposing || !editable.isConnected) return;
    repairing = true;
    try {
      let repaired = false;
      const children = childrenGet(editor, root);
      if (
        !slotView.isVirtualized &&
        editable.children.length < children.length
      ) {
        const chunks = chunksGet(editor, root);
        slotView.mountAll(
          children,
          (node) =>
            plateNodeKey(editor, node, root) ?? (0 as unknown as NodeKey),
          chunks
        );
        repaired = true;
      }
      const validBlocks = new Set<HTMLElement>();
      for (let i = 0; i < children.length; i += 1) {
        const blockEl = slotView.getBlockElement(i);
        if (blockEl) validBlocks.add(blockEl);
      }
      for (const child of Array.from(editable.children)) {
        const htmlChild = child as HTMLElement;
        if (
          !validBlocks.has(htmlChild) &&
          !htmlChild.hasAttribute('data-editor-node') &&
          !htmlChild.hasAttribute('data-widget-key') &&
          !htmlChild.hasAttribute('data-editor-spacer') &&
          !htmlChild.hasAttribute('data-virtual-spacer') &&
          !htmlChild.hasAttribute('data-editor-view-selection') &&
          !htmlChild.hasAttribute('data-editor-drop-cursor') &&
          !htmlChild.hasAttribute('data-editor-root-chrome-ignore')
        ) {
          htmlChild.remove();
          repaired = true;
        }
      }
      for (let i = 0; i < children.length; i += 1) {
        const blockEl = slotView.getBlockElement(i);
        if (blockEl && ensureTextHostForBlock(blockEl, children[i])) {
          repaired = true;
        }
      }
      if (restoreSelection) {
        if (repaired) {
          syncSelectionToDOM();
        } else if (!editable.isContentEditable) {
          const domSel = getSelectionForEditable(editable);
          if (
            domSel?.anchorNode?.isConnected &&
            editable.contains(domSel.anchorNode) &&
            !isInternalControlTarget(domSel.anchorNode)
          ) {
            syncSelectionToDOM();
          }
        }
      }
    } finally {
      repairing = false;
    }
  };

  syncTextHostsAndRepair(false);
  registerTextHostRepair(() => syncTextHostsAndRepair(false));

  const isEventOwnedByThisEditable = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node)) return true;
    const el = target instanceof HTMLElement ? target : target.parentElement;
    const nearest = el?.closest?.('[data-editor="true"]');
    return !nearest || nearest === editable;
  };
  const onCompositionStart = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    isComposing = true;
    nativeInputActive = true;
    crashCapsule.push({
      kind: 'compositionstart',
      selectionBefore: readCurrentModelRange(),
    });
    pushKernelTrace('compositionstart', {
      intent: 'composition',
      nativeAllowed: true,
      ownership: 'native-allowed',
      stateAfter: 'composition',
      stateBefore: 'idle',
    });
  };
  const onCompositionEnd = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    isComposing = false;
    nativeInputActive = false;
    const compData =
      typeof (rawEvent as CompositionEvent).data === 'string'
        ? (rawEvent as CompositionEvent).data
        : undefined;
    crashCapsule.push({
      kind: 'compositionend',
      selectionAfter: readCurrentModelRange(),
      ...(compData !== undefined ? { text: compData } : {}),
    });
    pushKernelTrace('compositionend', {
      intent: 'composition',
      nativeAllowed: true,
      ownership: 'native-allowed',
      stateAfter: 'idle',
      stateBefore: 'composition',
    });
  };
  const onFocusTrace = () => {
    physicsMonitor?.noteFocus();
    crashCapsule.push({
      kind: 'focus',
      selectionAfter: readCurrentModelRange(),
    });
  };
  const onBlurTrace = () => {
    const prevState = isComposing ? 'composition' : 'idle';
    isComposing = false;
    nativeInputActive = false;
    physicsMonitor?.noteBlur();
    crashCapsule.push({
      kind: 'blur',
      selectionBefore: readCurrentModelRange(),
    });
    pushKernelTrace('blur', {
      nativeAllowed: true,
      ownership: 'native-allowed',
      stateAfter: 'idle',
      stateBefore: prevState,
    });
  };
  const onUserScrollIntent = () => {
    physicsMonitor?.noteExplicitScroll();
  };
  const onDocPointerDown = (rawEvent: Event) => {
    const { target } = rawEvent;
    if (target instanceof Node && !editable.contains(target)) {
      physicsMonitor?.noteOutsidePointerDown();
    }
  };
  const isApplePlatform = (): boolean => {
    const nav = doc.defaultView?.navigator;
    if (!nav) return false;
    return (
      /Mac|iPad|iPhone|iPod/.test(nav.platform ?? '') ||
      (nav.userAgent ?? '').includes('Mac OS X')
    );
  };
  const onKeyDownTrace = (rawEvent: Event) => {
    if (!isEventOwnedByThisEditable(rawEvent.target)) return;
    if (isInternalControlTarget(rawEvent.target)) {
      pushKernelTrace('keydown', {
        command: null,
        intent: 'internal-control',
        nativeAllowed: true,
        ownership: 'native-allowed',
        selectionPolicy: { kind: 'none', reason: 'internal-control' },
        targetOwner: 'internal-control',
      });
      return;
    }
    const event = rawEvent as KeyboardEvent;
    const sel = selectionGet(editor);
    const selBefore = cloneSelectionForTrace(sel);
    const { key } = event;
    const isApple = isApplePlatform();
    const modifiers: CrashCapsuleModifier[] = [];
    if (event.altKey) modifiers.push('alt');
    if (event.ctrlKey) modifiers.push('ctrl');
    if (event.metaKey) modifiers.push('meta');
    if (event.shiftKey) modifiers.push('shift');
    crashCapsule.push({
      ...(event.code ? { code: event.code } : {}),
      ...(key ? { key } : {}),
      kind: 'keydown',
      ...(modifiers.length > 0 ? { modifiers } : {}),
      selectionBefore: readCurrentModelRange(),
    });

    if (key === 'Backspace' || key === 'Delete') {
      const isExpanded =
        isRangeSelection(sel) && comparePoints(sel.anchor, sel.focus) !== 0;
      const direction = key === 'Delete' ? 'forward' : 'backward';
      const unit =
        event.altKey || event.ctrlKey
          ? 'word'
          : event.metaKey
            ? 'line'
            : undefined;
      const command = isExpanded
        ? { kind: 'delete-slice' }
        : { direction, kind: 'delete', ...(unit ? { unit } : {}) };
      nextEditEpochId += 1;
      const deleteEpochId = nextEditEpochId;
      activeDeleteEpochId = deleteEpochId;
      recordedRepairSelChangeEpoch = null;
      const entry = pushKernelTrace('keydown', {
        command,
        epochId: deleteEpochId,
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionBefore: selBefore,
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
      });
      scheduleMicrotask(() => {
        const afterSel = cloneSelectionForTrace(selectionGet(editor));
        entry.selectionAfter = afterSel;
        pushKernelTrace('repair', {
          command: null,
          epochId: deleteEpochId,
          intent: null,
          nativeAllowed: false,
          ownership: 'model-owned',
          repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
          selectionAfter: afterSel,
          selectionBefore: selBefore,
          selectionChangeOrigin: 'repair-induced',
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
          selectionSource: 'model-owned',
        });
        scheduleMicrotask(() => {
          if (activeDeleteEpochId === deleteEpochId) {
            activeDeleteEpochId = null;
          }
        });
      });
      return;
    }

    if (
      (key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) ||
      (isApple &&
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        key?.toLowerCase() === 'o')
    ) {
      const isOpenLine = key !== 'Enter';
      const entry = pushKernelTrace('keydown', {
        command: {
          kind: 'insert-break',
          variant: isOpenLine
            ? 'open-line'
            : event.shiftKey
              ? 'soft'
              : 'paragraph',
        },
        intent: 'insert-break',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionBefore: selBefore,
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
      });
      scheduleMicrotask(() => {
        entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
      });
      return;
    }

    if (
      key === 'ArrowLeft' ||
      key === 'ArrowRight' ||
      key === 'ArrowUp' ||
      key === 'ArrowDown'
    ) {
      const isHorizontal = key === 'ArrowLeft' || key === 'ArrowRight';
      const reverse = key === 'ArrowLeft' || key === 'ArrowUp';
      const extend = event.shiftKey;
      const isWordMod =
        isHorizontal &&
        !event.metaKey &&
        ((isApple && event.altKey && !event.ctrlKey) ||
          (event.ctrlKey && !event.altKey));
      const isLineBoundaryMod =
        isHorizontal && event.metaKey && !event.ctrlKey && !event.altKey;
      const isAltVerticalLine =
        !isHorizontal && event.altKey && !event.metaKey && !event.ctrlKey;

      let isVerticalBoundaryLine = false;
      if (
        !isHorizontal &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        isRangeSelection(sel) &&
        comparePoints(sel.anchor, sel.focus) === 0
      ) {
        const children = childrenGet(editor, root);
        if (key === 'ArrowUp') {
          const firstPt = findFirstLeafPoint(children);
          if (firstPt && comparePoints(sel.anchor, firstPt) === 0) {
            isVerticalBoundaryLine = true;
          }
        } else if (key === 'ArrowDown') {
          const lastPt = findLastLeafPoint(children);
          if (lastPt && comparePoints(sel.anchor, lastPt) === 0) {
            isVerticalBoundaryLine = true;
          }
        }
      }

      if (isWordMod) {
        const command: Record<string, unknown> = {
          axis: 'word',
          ...(extend ? { extend: true } : {}),
          kind: 'move-selection',
          ...(reverse ? { reverse: true } : {}),
        };
        const entry = pushKernelTrace('keydown', {
          command,
          intent: 'move-selection',
          movement: {
            axis: 'word',
            extend,
            key,
            ownership: 'model-owned',
            reason: 'model-word-boundary',
            reverse,
          },
          nativeAllowed: false,
          ownership: 'model-owned',
          selectionBefore: selBefore,
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        });
        scheduleMicrotask(() => {
          entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
        });
        return;
      }

      if (isLineBoundaryMod) {
        const command: Record<string, unknown> = {
          axis: 'line-boundary',
          ...(extend ? { extend: true } : {}),
          kind: 'move-selection',
          ...(reverse ? { reverse: true } : {}),
        };
        const entry = pushKernelTrace('keydown', {
          command,
          intent: 'move-selection',
          movement: {
            axis: 'line-boundary',
            extend,
            key,
            ownership: 'model-owned',
            reason: 'model-line-boundary',
            reverse,
          },
          nativeAllowed: false,
          ownership: 'model-owned',
          selectionBefore: selBefore,
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        });
        scheduleMicrotask(() => {
          entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
        });
        return;
      }

      if (isAltVerticalLine || isVerticalBoundaryLine) {
        const command: Record<string, unknown> = {
          axis: 'line',
          ...(extend ? { extend: true } : {}),
          kind: 'move-selection',
          ...(reverse ? { reverse: true } : {}),
        };
        const entry = pushKernelTrace('keydown', {
          command,
          intent: 'move-selection',
          movement: {
            axis: 'line',
            extend,
            key,
            ownership: 'model-owned',
            reason: 'model-line-browser',
            reverse,
          },
          nativeAllowed: false,
          ownership: 'model-owned',
          selectionBefore: selBefore,
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        });
        scheduleMicrotask(() => {
          entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
        });
        return;
      }

      if (isHorizontal && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const command: Record<string, unknown> = {
          axis: 'horizontal',
          ...(extend ? { extend: true } : {}),
          kind: 'move-selection',
          ...(reverse ? { reverse: true } : {}),
        };
        const entry = pushKernelTrace('keydown', {
          command,
          intent: 'move-selection',
          movement: {
            axis: 'horizontal',
            extend,
            key,
            ownership: 'model-owned',
            reason: 'model-horizontal-inline-void',
            reverse,
          },
          nativeAllowed: false,
          ownership: 'model-owned',
          selectionBefore: selBefore,
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        });
        scheduleMicrotask(() => {
          entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
        });
        return;
      }

      if (!isHorizontal && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const entry = pushKernelTrace('keydown', {
          command: null,
          intent: 'native-selection-move',
          movement: {
            axis: 'vertical',
            extend,
            key,
            ownership: 'native-allowed',
            reason: 'native-vertical-layout',
            reverse,
          },
          nativeAllowed: true,
          ownership: 'native-allowed',
          selectionBefore: selBefore,
          selectionPolicy: { kind: 'none', reason: 'not-requested' },
        });
        scheduleMicrotask(() => {
          entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
        });
        return;
      }
    }

    if (
      (key === 'Home' ||
        key === 'End' ||
        (isApple &&
          event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          (key?.toLowerCase() === 'a' || key?.toLowerCase() === 'e'))) &&
      !event.altKey
    ) {
      const reverse = key === 'Home' || key?.toLowerCase() === 'a';
      const extend = event.shiftKey;
      const command: Record<string, unknown> = {
        axis: 'line-boundary',
        ...(extend ? { extend: true } : {}),
        kind: 'move-selection',
        ...(reverse ? { reverse: true } : {}),
      };
      const entry = pushKernelTrace('keydown', {
        command,
        intent: 'move-selection',
        movement: {
          axis: 'line-boundary',
          extend,
          key,
          ownership: 'model-owned',
          reason: 'model-line-boundary',
          reverse,
        },
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionBefore: selBefore,
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
      });
      scheduleMicrotask(() => {
        entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
      });
    }
  };
  const onBeforeInputFlag = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    nativeInputActive = true;
    const event = rawEvent as InputEvent;
    const classified = classifyBeforeInput(event);
    const inputText =
      typeof event.data === 'string'
        ? event.data
        : (event.dataTransfer?.getData('text/plain') ?? undefined);
    crashCapsule.push({
      ...(event.inputType ? { inputType: event.inputType } : {}),
      kind: 'beforeinput',
      selectionBefore: readCurrentModelRange(),
      ...(inputText !== undefined ? { text: inputText } : {}),
    });
    pendingBeforeInputTextInsert = classified.intent === 'text-insert';
    const cmdKind =
      classified.command && typeof classified.command.kind === 'string'
        ? classified.command.kind
        : null;
    if (cmdKind === 'insert-data') {
      sawBeforeInputInsertData = true;
      pendingBeforeInputClipboardKind = 'insert-data';
    } else if (cmdKind === 'delete-slice') {
      pendingBeforeInputClipboardKind = 'delete-slice';
    } else {
      pendingBeforeInputClipboardKind = null;
    }
    pendingBeforeInputEntry = pushKernelTrace('beforeinput', {
      command: classified.command,
      commandDefinition: classified.commandDefinition,
      ...(classified.intent === 'delete' && activeDeleteEpochId !== null
        ? { epochId: activeDeleteEpochId }
        : {}),
      intent: classified.intent,
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: cloneSelectionForTrace(selectionGet(editor)),
    });
  };
  const onBeforeInputBubble = (event: Event) => {
    if (
      !isEventOwnedByThisEditable(event.target) ||
      isInternalControlTarget(event.target)
    ) {
      return;
    }
    const allowed = !event.defaultPrevented;
    const wasTextInsert = pendingBeforeInputTextInsert;
    const clipboardKind = pendingBeforeInputClipboardKind;
    pendingBeforeInputTextInsert = false;
    pendingBeforeInputClipboardKind = null;
    if (pendingBeforeInputEntry) {
      pendingBeforeInputEntry.nativeAllowed = allowed;
      pendingBeforeInputEntry.ownership = allowed
        ? 'native-allowed'
        : 'model-owned';
      pendingBeforeInputEntry.selectionAfter = cloneSelectionForTrace(
        selectionGet(editor)
      );
      pendingBeforeInputEntry = null;
    }
    if (wasTextInsert && !isComposing) {
      const selBeforeRepair = cloneSelectionForTrace(selectionGet(editor));
      if (allowed) {
        pendingDeferredTextInsertRepair = { selBefore: selBeforeRepair };
      } else {
        pendingDeferredTextInsertRepair = null;
        scheduleMicrotask(() => {
          pushKernelTrace('repair', {
            command: null,
            intent: null,
            nativeAllowed: false,
            ownership: 'model-owned',
            repairPolicy: {
              kind: 'repair-caret',
              reason: 'repair-caret-after-text-insert',
            },
            selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
            selectionBefore: selBeforeRepair,
            selectionChangeOrigin: 'repair-induced',
            selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
            selectionSource: 'model-owned',
          });
        });
      }
    } else if (clipboardKind !== null && !isComposing) {
      const selBeforeRepair = cloneSelectionForTrace(selectionGet(editor));
      scheduleMicrotask(() => {
        pushKernelTrace('repair', {
          command: null,
          intent: null,
          nativeAllowed: false,
          ownership: 'model-owned',
          repairPolicy: {
            kind: 'repair-caret',
            reason: 'repair-caret',
          },
          selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
          selectionBefore: selBeforeRepair,
          selectionChangeOrigin: 'repair-induced',
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
          selectionSource: 'model-owned',
        });
      });
    }
    if (!isComposing && event.defaultPrevented) {
      nativeInputActive = false;
    }
  };
  const onCutTrace = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    const selBefore = cloneSelectionForTrace(selectionGet(editor));
    pendingCutSelBefore = selBefore;
    crashCapsule.push({
      kind: 'cut',
      selectionBefore: readCurrentModelRange(),
    });
    pendingCutEntry = pushKernelTrace('cut', {
      command: { kind: 'delete-slice' },
      commandDefinition: {
        inputFamilies: ['beforeinput', 'cut'],
        kind: 'delete-slice',
        modelOwned: true,
      },
      intent: 'clipboard',
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: selBefore,
    });
  };
  const onCutTraceBubble = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    const entry = pendingCutEntry;
    const selBefore = pendingCutSelBefore;
    pendingCutEntry = null;
    pendingCutSelBefore = null;
    const afterSel = cloneSelectionForTrace(selectionGet(editor));
    if (entry) {
      entry.nativeAllowed = !rawEvent.defaultPrevented;
      entry.ownership = rawEvent.defaultPrevented
        ? 'model-owned'
        : 'native-allowed';
      entry.selectionAfter = afterSel;
    }
    scheduleMicrotask(() => {
      pushKernelTrace('repair', {
        command: null,
        intent: null,
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'repair-induced',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
    });
  };
  const onInputFlag = () => {
    if (!isComposing) nativeInputActive = false;
  };
  const onInputBubble = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    pushKernelTrace('input', {
      nativeAllowed: true,
      ownership: 'native-allowed',
      selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
    });
    if (pendingDeferredTextInsertRepair && !isComposing) {
      const deferred = pendingDeferredTextInsertRepair;
      pendingDeferredTextInsertRepair = null;
      scheduleMicrotask(() => {
        pushKernelTrace('repair', {
          command: null,
          intent: null,
          nativeAllowed: false,
          ownership: 'model-owned',
          repairPolicy: {
            kind: 'repair-caret',
            reason: 'repair-caret-after-text-insert',
          },
          selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
          selectionBefore: deferred.selBefore,
          selectionChangeOrigin: 'repair-induced',
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
          selectionSource: 'model-owned',
        });
      });
    }
  };
  const onPasteTrace = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    sawBeforeInputInsertData = false;
    const selBefore = cloneSelectionForTrace(selectionGet(editor));
    const pasteText =
      (rawEvent as ClipboardEvent).clipboardData?.getData('text/plain') ||
      undefined;
    crashCapsule.push({
      kind: 'paste',
      selectionBefore: readCurrentModelRange(),
      ...(pasteText !== undefined ? { text: pasteText } : {}),
    });
    const entry = pushKernelTrace('paste', {
      command: { kind: 'insert-data' },
      commandDefinition: {
        inputFamilies: ['beforeinput', 'paste'],
        kind: 'insert-data',
        modelOwned: true,
      },
      intent: 'insert-data',
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: selBefore,
    });
    scheduleMicrotask(() => {
      const afterSel = cloneSelectionForTrace(selectionGet(editor));
      entry.nativeAllowed = !rawEvent.defaultPrevented;
      entry.ownership = rawEvent.defaultPrevented
        ? 'model-owned'
        : 'native-allowed';
      entry.selectionAfter = afterSel;
      if (!sawBeforeInputInsertData) {
        pushKernelTrace('beforeinput', {
          command: { kind: 'insert-data' },
          commandDefinition: {
            inputFamilies: ['beforeinput', 'paste'],
            kind: 'insert-data',
            modelOwned: true,
          },
          intent: 'clipboard',
          nativeAllowed: false,
          ownership: 'model-owned',
          selectionAfter: afterSel,
          selectionBefore: selBefore,
        });
      }
      pushKernelTrace('repair', {
        command: null,
        intent: null,
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
        selectionAfter: afterSel,
        selectionBefore: selBefore,
        selectionChangeOrigin: 'repair-induced',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
    });
  };
  const onDropTrace = (rawEvent: Event) => {
    if (
      !isEventOwnedByThisEditable(rawEvent.target) ||
      isInternalControlTarget(rawEvent.target)
    ) {
      return;
    }
    const dropText =
      (rawEvent as DragEvent).dataTransfer?.getData('text/plain') || undefined;
    crashCapsule.push({
      kind: 'drop',
      selectionBefore: readCurrentModelRange(),
      ...(dropText !== undefined ? { text: dropText } : {}),
    });
    const entry = pushKernelTrace('drop', {
      command: { kind: 'insert-data' },
      commandDefinition: {
        inputFamilies: ['drop'],
        kind: 'insert-data',
        modelOwned: true,
      },
      intent: 'insert-data',
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: cloneSelectionForTrace(selectionGet(editor)),
    });
    scheduleMicrotask(() => {
      entry.nativeAllowed = !rawEvent.defaultPrevented;
      entry.ownership = rawEvent.defaultPrevented
        ? 'model-owned'
        : 'native-allowed';
      entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
    });
  };
  const onSelectionChangeTrace = () => {
    const domSel = getSelectionForEditable(editable);
    if (!domSel?.anchorNode || !editable.contains(domSel.anchorNode)) return;
    if (
      !isEventOwnedByThisEditable(domSel.anchorNode) ||
      isInternalControlTarget(domSel.anchorNode)
    ) {
      return;
    }
    if (
      activeDeleteEpochId !== null &&
      recordedRepairSelChangeEpoch !== activeDeleteEpochId
    ) {
      recordedRepairSelChangeEpoch = activeDeleteEpochId;
      pushKernelTrace('selectionchange', {
        epochId: activeDeleteEpochId,
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionChangeOrigin: 'repair-induced',
        selectionSource: 'model-owned',
      });
      return;
    }
    pushKernelTrace('selectionchange', {
      nativeAllowed: true,
      ownership: 'native-allowed',
      selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
    });
  };
  editable.addEventListener('compositionstart', onCompositionStart, true);
  editable.addEventListener('compositionend', onCompositionEnd, true);
  editable.addEventListener('focus', onFocusTrace);
  editable.addEventListener('blur', onBlurTrace);
  editable.addEventListener('keydown', onKeyDownTrace, true);
  editable.addEventListener('beforeinput', onBeforeInputFlag, true);
  editable.addEventListener('beforeinput', onBeforeInputBubble, false);
  editable.addEventListener('input', onInputFlag, true);
  editable.addEventListener('input', onInputBubble, false);
  editable.addEventListener('cut', onCutTrace, true);
  editable.addEventListener('cut', onCutTraceBubble, false);
  editable.addEventListener('paste', onPasteTrace, true);
  editable.addEventListener('drop', onDropTrace, true);
  doc.addEventListener('selectionchange', onSelectionChangeTrace);
  doc.addEventListener('wheel', onUserScrollIntent, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('touchmove', onUserScrollIntent, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('pointerdown', onDocPointerDown, true);

  const MutationObserverCtor = (
    globalThis as { MutationObserver?: typeof MutationObserver }
  ).MutationObserver;
  const mutationObserver =
    typeof MutationObserverCtor === 'function'
      ? new MutationObserverCtor(() => {
          if (
            destroyed ||
            repairing ||
            isComposing ||
            nativeInputActive ||
            repairScheduled ||
            skipSelectionSync
          ) {
            return;
          }
          repairScheduled = true;
          scheduleMicrotask(() => {
            repairScheduled = false;
            if (
              !destroyed &&
              !isComposing &&
              !nativeInputActive &&
              !skipSelectionSync
            ) {
              syncTextHostsAndRepair(true);
            }
          });
        })
      : null;
  mutationObserver?.observe(editable, {
    attributeFilter: ['data-editor-void'],
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });

  const resolveDOMSelectionRange = (): Range | null => {
    const domSel = getSelectionForEditable(editable);
    if (!domSel || domSel.rangeCount === 0) return null;
    const anchor = fromDOMPoint(
      editable,
      getBlock,
      domSel.anchorNode,
      domSel.anchorOffset
    );
    const focus = fromDOMPoint(
      editable,
      getBlock,
      domSel.focusNode,
      domSel.focusOffset
    );
    if (!anchor || !focus) return null;
    return { anchor, focus };
  };

  physicsMonitor = createPhysicsMonitor(
    {
      editable,
      editor,
      getDOMSelection: resolveDOMSelectionRange,
      getInputState: () => handle.getInputState(),
      getModelRange: () => handle.getSelection(),
      isComposing: () => isComposing,
      isVirtualized: slotView.isVirtualized,
      root,
    },
    (violation) => {
      crashCapsule.push({
        kind: 'physics-violation',
        selectionAfter: readCurrentModelRange(),
        violation,
      });
    }
  );

  const unsub = editor.subscribe((commit) => {
    if (destroyed) return;
    const tags = commit.meta?.tags;
    const isPaste =
      commit.meta?.origin === 'paste' ||
      commit.meta?.origin === 'clipboard:paste' ||
      (Array.isArray(tags) &&
        (tags.includes('paste') || tags.includes('clipboard:paste')));
    if (isPaste && commit.docChanged) {
      lastPasteVersion = Math.max(lastPasteVersion ?? 0, commit.version);
    }
    if (pendingBeforeInputEntry) {
      pendingBeforeInputEntry.selectionAfter = cloneSelectionForTrace(
        commit.selectionAfter ?? selectionGet(editor)
      );
    }
    if (commit.docChanged || commit.selectionChanged) {
      pushKernelTrace('commit', {
        lifecyclePhase: 'commit',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(
          commit.selectionAfter ?? selectionGet(editor)
        ),
        selectionBefore: cloneSelectionForTrace(commit.selectionBefore ?? null),
        selectionChangeOrigin:
          commit.meta?.origin === 'dom:selection'
            ? 'native-user'
            : 'programmatic-export',
        selectionSource:
          commit.meta?.origin === 'dom:selection'
            ? 'dom-current'
            : 'model-owned',
      });
      const stepKinds = commit.steps
        .map((s) => s.kind)
        .filter((k): k is NonNullable<typeof k> => typeof k === 'string');
      crashCapsule.push(
        {
          kind: 'commit',
          selectionAfter: readCurrentModelRange(),
          ...(stepKinds.length > 0 ? { stepKinds } : {}),
        },
        commit.after
      );
    }
    if (!skipSelectionSync && (commit.docChanged || commit.sessionSwapped)) {
      syncTextHostsAndRepair(commit.selectionChanged || commit.docChanged);
    }
    physicsMonitor?.onCommit(commit);
  });

  const findExternalTextSurface = (pt: Point): HTMLElement | null => {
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
  };

  const focusExternalTextSurface = (targetExt: HTMLElement): void => {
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
  };

  const handle = {
    applyChange: (
      change: unknown,
      policy?: {
        readonly skipSelectionSync?: boolean;
        readonly tags?: string | readonly string[];
      }
    ) => {
      skipSelectionSync = policy?.skipSelectionSync === true;
      if (skipSelectionSync) mutationObserver?.takeRecords();
      const tags =
        policy?.tags === undefined
          ? undefined
          : Array.isArray(policy.tags)
            ? [...policy.tags]
            : [policy.tags];
      try {
        const rawSteps =
          change &&
          typeof change === 'object' &&
          Array.isArray((change as { readonly steps?: unknown }).steps)
            ? (change as { readonly steps: readonly Step[] }).steps
            : Array.isArray(change)
              ? (change as readonly Step[])
              : null;
        if (rawSteps && rawSteps.length > 0) {
          const origin = tags?.includes('remote') ? 'remote' : 'applyChange';
          editor.applySteps(rawSteps, {
            origin,
            ...(tags ? { tags } : {}),
          });
          if (!isComposing && !skipSelectionSync) syncSelectionToDOM();
          return;
        }
        editor.tx(
          (tx) => {
            const changesApi = (
              tx as unknown as {
                readonly changes?: {
                  readonly apply?: (c: unknown) => void;
                };
              }
            ).changes;
            if (changesApi?.apply) {
              changesApi.apply(change);
            }
          },
          tags ? { tags } : undefined
        );
        if (!isComposing && !skipSelectionSync) syncSelectionToDOM();
      } finally {
        skipSelectionSync = false;
      }
    },
    applyValueChange: (
      value: {
        readonly children?: readonly Descendant[];
        readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
      },
      policy?: { readonly tags?: string | readonly string[] }
    ) => {
      const tags =
        policy?.tags === undefined
          ? undefined
          : Array.isArray(policy.tags)
            ? [...policy.tags]
            : [policy.tags];
      editor.tx(
        (tx) => {
          if (Array.isArray(value.children)) {
            if (root) {
              rootsReplace(tx, root, value.children as readonly ElementNode[]);
            } else {
              valueReplace(tx, value.children as readonly ElementNode[]);
            }
          }
          if (value.roots) {
            for (const [rootName, nodes] of Object.entries(value.roots)) {
              rootsReplace(tx, rootName, nodes);
            }
          }
        },
        { origin: 'value:replace', ...(tags ? { tags } : {}) }
      );
      syncSelectionToDOM();
    },
    checkPhysics: (checkOptions?: PhysicsCheckOptions): PhysicsCheckReport => {
      if (!physicsMonitor) {
        throw new Error('Physics monitor is not attached.');
      }
      return physicsMonitor.check(checkOptions);
    },
    clearCrashCapsule: () => {
      crashCapsule.clear(valueGet(editor));
    },
    clearKernelTrace: () => {
      kernelTrace.length = 0;
    },
    clearPhysicsViolations: () => {
      physicsMonitor?.clearViolations();
    },
    clearSettledPendingNativeTextInputRepair: () => true,
    createRangeAnchor: (selection: Range) => {
      const id = String(nextAnchorId);
      nextAnchorId += 1;
      const anchorHandle = editor.createRangeAnchor(
        selection.anchor,
        selection.focus,
        root
      );
      rangeAnchors.set(id, anchorHandle);
      return id;
    },
    deleteBackward: () => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(Delete, {
          ...(root !== undefined ? { root } : {}),
          direction: 'backward',
        });
      });
      pushKernelTrace('repair', {
        command: { direction: 'backward', kind: 'delete' },
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    deleteForward: () => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(Delete, {
          ...(root !== undefined ? { root } : {}),
          direction: 'forward',
        });
      });
      pushKernelTrace('repair', {
        command: { direction: 'forward', kind: 'delete' },
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    deleteSlice: () => {
      const sel = selectionGet(editor);
      if (!sel) return;
      const selBefore = cloneSelectionForTrace(sel);
      if (sel.kind === 'node' && sel.paths.length > 0) {
        const sortedPaths = [...sel.paths].sort((a, b) => pathCompare(b, a));
        editor.tx((tx) => {
          for (const p of sortedPaths) {
            if (p.length === 0) continue;
            nodesRemove(tx, { at: p, ...(root !== undefined ? { root } : {}) });
          }
          const curVal = tx.getValue();
          const rootChildren = root
            ? curVal.roots && Object.hasOwn(curVal.roots, root)
              ? curVal.roots[root]
              : []
            : curVal.children;
          if (rootChildren.length === 0) {
            nodesInsert(tx, [{ children: [{ text: '' }], type: 'paragraph' }], {
              at: [0],
              ...(root !== undefined ? { root } : {}),
            });
          }
          const updatedVal = tx.getValue();
          const nextChildren = root
            ? updatedVal.roots && Object.hasOwn(updatedVal.roots, root)
              ? updatedVal.roots[root]
              : []
            : updatedVal.children;
          const firstPt = findFirstLeafPoint(nextChildren);
          if (firstPt) {
            tx.setSelection({
              anchor: firstPt,
              focus: firstPt,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            });
          }
        });
      } else if (isRangeSelection(sel)) {
        const children = childrenGet(editor, root);
        const docStart = findFirstLeafPoint(children);
        const docEnd = findLastLeafPoint(children);
        const [selStart, selEnd] =
          comparePoints(sel.anchor, sel.focus) <= 0
            ? [sel.anchor, sel.focus]
            : [sel.focus, sel.anchor];
        const spansWholeDoc = Boolean(
          docStart &&
          docEnd &&
          comparePoints(selStart, docStart) === 0 &&
          comparePoints(selEnd, docEnd) === 0
        );
        const hasTableOrContainer = children.some(
          (child) =>
            isElementNode(child) &&
            (child.type === 'table' ||
              child.children.some((grand) => isElementNode(grand)))
        );
        if (spansWholeDoc && hasTableOrContainer) {
          editor.tx((tx) => {
            nodesReplaceChildren(
              tx,
              [{ children: [{ text: '' }], type: 'paragraph' }],
              {
                at: [],
                count: children.length,
                index: 0,
                ...(root !== undefined ? { root } : {}),
              }
            );
            const pt: Point = {
              offset: 0,
              path: [0, 0],
              ...(root !== undefined ? { root } : {}),
            };
            tx.setSelection({
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            });
          });
        } else {
          editor.update((tx) => {
            tx.run(Delete, root !== undefined ? { root } : undefined);
          });
        }
      } else {
        return;
      }
      pushKernelTrace('repair', {
        command: { kind: 'delete-slice' },
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    deleteTextAt: (
      range: Range,
      policy?: { readonly tags?: string | readonly string[] }
    ) => {
      const tags =
        policy?.tags === undefined
          ? undefined
          : Array.isArray(policy.tags)
            ? [...policy.tags]
            : [policy.tags];
      editor.tx(
        (tx) => {
          textDelete(tx, {
            at: { anchor: range.anchor, focus: range.focus },
            root,
          });
        },
        tags ? { tags } : undefined
      );
      syncSelectionToDOM();
    },
    focus: () => {
      if (!selectionGet(editor)) {
        const first = findFirstLeafPoint(childrenGet(editor, root));
        if (first) {
          editor.tx((tx) => {
            tx.setSelection({
              anchor: first,
              focus: first,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          });
        }
      }
      const curSel = selectionGet(editor);
      if (isRangeSelection(curSel)) {
        const anchorExt = findExternalTextSurface(curSel.anchor);
        const focusExt = findExternalTextSurface(curSel.focus);
        if (anchorExt && focusExt && anchorExt === focusExt) {
          focusExternalTextSurface(anchorExt);
          return;
        }
      }
      editable.focus({ preventScroll: true });
      if (
        selectionGet(editor) === null &&
        childrenGet(editor, root).length === 0
      ) {
        const domSel = getSelectionForEditable(editable);
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          (!domSel.anchorNode || editable.contains(domSel.anchorNode))
        ) {
          clearDOMSelection(domSel);
        }
      }
      syncSelectionToDOM();
    },
    getBlockText: (index: number): string | null => {
      const children = childrenGet(editor, root);
      if (index < 0 || index >= children.length) return null;
      return collectNodeText(children[index], editor.state.schema);
    },
    getBlockTexts: (): string[] =>
      childrenGet(editor, root).map((child) =>
        collectNodeText(child, editor.state.schema)
      ),
    getDOMPhaseSchedulerDiagnostics: () => null,
    getDOMSelection: (): Range | null => resolveDOMSelectionRange(),
    getElementByPath: (path: Path): HTMLElement | null =>
      resolveElementByPath(editable, editor, slotView, path, root),
    getExternalTextMetrics: () => {
      const fn = (
        editable as unknown as Record<symbol, (() => unknown) | undefined>
      )[Symbol.for('platejs.vnext.getExternalTextMetrics')];
      return typeof fn === 'function' ? fn() : null;
    },
    getHistory: () => {
      const snap = historySnapshot(editor);
      return {
        redos: snap?.redos ? [...snap.redos] : [],
        undos: snap?.undos ? [...snap.undos] : [],
      };
    },
    getInputState: () => {
      const sel = selectionGet(editor);
      let modelOwnedDOMCoverageSelection = false;
      if (isRangeSelection(sel)) {
        const isPointInCoverage = (pt: Point): boolean => {
          if (pt.path.length === 0) return false;
          const blockIdx = pt.path[0];
          const blockEl = slotView.getBlockElement(blockIdx);
          if (!blockEl) return slotView.isVirtualized;
          if (
            blockEl.getAttribute('data-foreign-surface') === 'external-text' ||
            blockEl.querySelector('[data-foreign-surface="external-text"]') !==
              null ||
            blockEl.hasAttribute('data-editor-dom-coverage-boundary') ||
            blockEl.querySelector('[data-editor-dom-coverage-boundary]') !==
              null
          ) {
            return true;
          }
          return false;
        };
        if (isPointInCoverage(sel.anchor) || isPointInCoverage(sel.focus)) {
          modelOwnedDOMCoverageSelection = true;
        } else if (sel.anchor.path[0] !== sel.focus.path[0]) {
          const minBlock = Math.min(
            sel.anchor.path[0] ?? 0,
            sel.focus.path[0] ?? 0
          );
          const maxBlock = Math.max(
            sel.anchor.path[0] ?? 0,
            sel.focus.path[0] ?? 0
          );
          for (const entry of foreignSurfaces.entries()) {
            if (entry.kind !== 'external-text') continue;
            const blockHost = entry.element.closest<EditorDomElement>(
              ':scope [data-editor-node="element"]'
            );
            const idx =
              typeof blockHost?.__edBlockIdx === 'number'
                ? blockHost.__edBlockIdx
                : entry.path?.[0];
            if (idx !== undefined && idx >= minBlock && idx <= maxBlock) {
              modelOwnedDOMCoverageSelection = true;
              break;
            }
          }
          if (!modelOwnedDOMCoverageSelection && slotView.isVirtualized) {
            for (let i = minBlock; i <= maxBlock; i += 1) {
              if (!slotView.getBlockElement(i)) {
                modelOwnedDOMCoverageSelection = true;
                break;
              }
            }
          }
        }
      }
      return {
        activeIntent: isComposing ? 'composition' : null,
        isProjectingSelection: false,
        modelOwnedDOMCoverageSelection,
        modelOwnedTextInputGuard: 0,
        modelSelectionPreference: 'model-owned',
        pendingDOMSelectionImport: options.hasPendingDOMSelectionImport(),
        pendingNativeTextInputRepairOffset: null,
        pendingNativeTextInputRepairPathKey: null,
        preferModelSelection: false,
        recentTextInputRepairEcho: false,
        selectionChangeOrigin: null,
        selectionSource: 'dom-current',
      };
    },
    exportCrashCapsule: (
      capsuleOptions?: CrashCapsuleOptions
    ): CrashCapsuleV1 =>
      crashCapsule.exportCapsule(
        valueGet(editor),
        handle.getSelection(),
        capsuleOptions
      ),
    getKernelTrace: () => [...kernelTrace],
    getLastCommit: () => summarizeCommit(editor.lastCommit()),
    getLastPasteVersion: () => lastPasteVersion,
    getPhysicsViolations: (): PhysicsViolation[] =>
      physicsMonitor?.getViolations() ?? [],
    getModelSelection: (): Selection | null => {
      const sel = selectionGet(editor);
      if (!sel) return null;
      const readPointRoot = (point?: {
        readonly root?: string;
      }): string | undefined => point?.root;
      const rawSelRoot =
        'root' in sel && typeof sel.root === 'string'
          ? sel.root
          : isRangeSelection(sel)
            ? (readPointRoot(sel.anchor) ?? readPointRoot(sel.focus))
            : undefined;
      const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      const viewRoot = root === 'main' ? undefined : root;
      if (selRoot !== viewRoot) return null;
      return sel;
    },
    getNodeKey: (path: Path): string | null => {
      const key = plateNodeKey(editor, path, root);
      return key === null ? null : String(key);
    },
    getPathByNodeKey: (nodeKey: NodeKey): Path | null =>
      findPathByNodeKey(editor, nodeKey, childrenGet(editor, root), root),
    getProjectedNativeAffordanceMatrix: () =>
      getProjectedNativeAffordanceMatrix(),
    getSelectionRoot: (): string | undefined => {
      const sel = selectionGet(editor);
      if (!sel) return undefined;
      const rawSelRoot =
        sel.kind === 'multi-range'
          ? resolveSelectionRoot(sel.ranges[0])
          : resolveSelectionRoot(sel);
      const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      const viewRoot = root === 'main' ? undefined : root;
      return selRoot === viewRoot ? selRoot : undefined;
    },
    getSelection: (): Range | null => {
      const sel = selectionGet(editor);
      if (!sel) return null;
      const readPointRoot = (point?: {
        readonly root?: string;
      }): string | undefined => point?.root;
      const rawSelRoot =
        'root' in sel && typeof sel.root === 'string'
          ? sel.root
          : isRangeSelection(sel)
            ? (readPointRoot(sel.anchor) ?? readPointRoot(sel.focus))
            : sel.kind === 'multi-range'
              ? (readPointRoot(sel.ranges[0]?.anchor) ??
                readPointRoot(sel.ranges[0]?.focus))
              : undefined;
      const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      const viewRoot = root === 'main' ? undefined : root;
      if (selRoot !== viewRoot) return null;

      const attachRoot = (range: Range | null): Range | null => {
        if (!range) return null;
        if (viewRoot !== undefined) {
          return {
            anchor: { ...range.anchor, root: viewRoot },
            focus: { ...range.focus, root: viewRoot },
          };
        }
        return range;
      };

      if (isRangeSelection(sel)) {
        return attachRoot(cloneRange(sel));
      }

      if (sel.kind === 'multi-range') {
        const primaryIndex =
          'primaryIndex' in sel && typeof sel.primaryIndex === 'number'
            ? sel.primaryIndex
            : 0;
        const primary = sel.ranges[primaryIndex] ?? sel.ranges[0];
        return attachRoot(cloneRange(primary));
      }

      const resolvePathEndpoints = (
        path: Path
      ): { readonly end: Point; readonly start: Point } | null => {
        const node = nodeGet(editor, path, selRoot);
        if (!node) return null;
        if (isTextNode(node)) {
          return {
            end: { offset: node.text.length, path: [...path] },
            start: { offset: 0, path: [...path] },
          };
        }
        if (isElementNode(node)) {
          const prefix = [...path];
          const start = findFirstLeafPoint(node.children, prefix);
          const end = findLastLeafPoint(node.children, prefix);
          if (start && end) return { end, start };
        }
        return null;
      };

      const projectSpanningRange = (
        anchorPath: Path,
        focusPath: Path
      ): Range | null => {
        const anchorPts = resolvePathEndpoints(anchorPath);
        const focusPts = resolvePathEndpoints(focusPath);
        if (!anchorPts || !focusPts) return null;
        const backward = pathCompare(anchorPath, focusPath) > 0;
        return attachRoot({
          anchor: backward ? anchorPts.end : anchorPts.start,
          focus: backward ? focusPts.start : focusPts.end,
        });
      };

      if (sel.kind === 'node' && sel.paths.length > 0) {
        const anchorPath = sel.anchorPath ?? sel.paths[0];
        const focusPath = sel.focusPath ?? sel.paths.at(-1);
        if (!anchorPath || !focusPath) return null;
        return projectSpanningRange(anchorPath, focusPath);
      }

      if (sel.kind === 'grid') {
        const anchorPath: Path = [
          ...sel.tablePath,
          sel.anchorCell[0],
          sel.anchorCell[1],
        ];
        const focusPath: Path = [
          ...sel.tablePath,
          sel.focusCell[0],
          sel.focusCell[1],
        ];
        return projectSpanningRange(anchorPath, focusPath);
      }

      return null;
    },
    getText: (path?: Path): string => {
      if (path && path.length > 0) {
        const node = nodeGet(editor, path, root);
        return node ? collectNodeText(node, editor.state.schema) : '';
      }
      return childrenGet(editor, root)
        .map((child) => collectNodeText(child, editor.state.schema))
        .join('');
    },
    getValue: () => {
      const rawSession = EDITOR_INTERNALS.get(editor)?.getRawSession();
      if (rawSession && !rawSession.destroyed) {
        return rawSession.value();
      }
      return valueGet(editor);
    },
    getViewSelection: () => readSharedViewSelection(editor),
    importDOMSelection: (): Range | null => {
      const selBefore = cloneSelectionForTrace(selectionGet(editor));
      const resolved = resolveDOMSelectionRange();
      if (resolved) {
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: resolved.anchor,
              focus: resolved.focus,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          },
          { origin: 'dom:selection' }
        );
      }
      pushKernelTrace('selectionchange', {
        command: null,
        intent: null,
        nativeAllowed: true,
        ownership: 'native-allowed',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'import-dom', reason: 'unknown-selection' },
        selectionSource: 'dom-current',
        stateAfter: 'dom-selection',
        stateBefore: 'idle',
      });
      return resolved;
    },
    insertBreak: () => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(InsertBreak, root !== undefined ? { root } : undefined);
      });
      pushKernelTrace('repair', {
        command: { kind: 'insert-break', variant: 'paragraph' },
        intent: 'insert-break',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    insertData: (payload: {
      readonly fragment?: string | null;
      readonly html?: string | null;
      readonly text?: string | null;
    }) => {
      const dt = createFakeDataTransfer(payload);
      if (!insertClipboardData(editor, dt) && payload.text) {
        const sel = selectionGet(editor);
        if (isRangeSelection(sel)) {
          editor.tx(
            (tx) => {
              if (comparePoints(sel.anchor, sel.focus) !== 0) {
                textDelete(tx, {
                  at: { anchor: sel.anchor, focus: sel.focus },
                  root,
                });
              }
              const cur = selectionGet(editor);
              const pt = isRangeSelection(cur) ? cur.anchor : sel.anchor;
              textInsertAt(
                tx,
                { offset: pt.offset, path: pt.path },
                payload.text ?? '',
                root
              );
            },
            { origin: 'paste', tags: ['paste'] }
          );
        }
      }
      syncSelectionToDOM();
    },
    insertText: (text: string) => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(InsertText, {
          ...(root !== undefined ? { root } : {}),
          text,
        });
      });
      pushKernelTrace('repair', {
        command: { kind: 'insert-text', text },
        intent: 'text-insert',
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: {
          kind: 'repair-caret',
          reason: 'repair-caret-after-text-insert',
        },
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    insertTextAt: (
      text: string,
      at: Point,
      policy?: { readonly tags?: string | readonly string[] }
    ) => {
      const tags =
        policy?.tags === undefined
          ? undefined
          : Array.isArray(policy.tags)
            ? [...policy.tags]
            : [policy.tags];
      editor.tx(
        (tx) => {
          textInsertAt(tx, { offset: at.offset, path: at.path }, text, root);
        },
        tags ? { tags } : undefined
      );
      syncSelectionToDOM();
    },
    redo: () => {
      redo(editor);
      syncSelectionToDOM();
    },
    releaseRangeAnchor: (id: string): Range | null => {
      const anchorHandle = rangeAnchors.get(id);
      if (!anchorHandle) return null;
      rangeAnchors.delete(id);
      const resolved = cloneRange(anchorHandle.read());
      anchorHandle.destroy();
      return resolved;
    },
    resolveDOMPoint: (point: Point): readonly [Node, number] | null =>
      toDOMPoint(slotView, point, null, getBlock),
    resolveRangeAnchor: (id: string): Range | null => {
      const anchorHandle = rangeAnchors.get(id);
      return anchorHandle ? cloneRange(anchorHandle.read()) : null;
    },
    scrollPathIntoView: (
      path: Path,
      align: 'center' | 'end' | 'nearest' | 'start' = 'center'
    ): boolean => {
      physicsMonitor?.noteExplicitScroll();
      const el = resolveElementByPath(editable, editor, slotView, path, root);
      if (el) {
        el.scrollIntoView?.({ block: align });
        return true;
      }
      if (slotView.isVirtualized && path.length > 0 && slotView.scrollTo) {
        const blockIndex = path[0];
        if (blockIndex < 0 || blockIndex >= blockCount(editor, root)) {
          return false;
        }
        const vSlot = slotView as MountedBlockSlotView & {
          readonly getBlockOffset?: (index: number) => {
            readonly height: number;
            readonly offset: number;
          };
          readonly getViewportMetrics?: () => {
            readonly scrollTop: number;
            readonly viewportHeight: number;
          };
        };
        const metrics = vSlot.getBlockOffset?.(blockIndex);
        if (!metrics) return false;
        const vp = vSlot.getViewportMetrics?.() ?? {
          scrollTop: editable.scrollTop,
          viewportHeight:
            editable.clientHeight > 0
              ? editable.clientHeight
              : (doc.defaultView?.innerHeight ?? 600),
        };
        let targetTop: number;
        if (align === 'start') {
          targetTop = metrics.offset;
        } else if (align === 'end') {
          targetTop = metrics.offset + metrics.height - vp.viewportHeight;
        } else if (align === 'nearest') {
          if (metrics.offset < vp.scrollTop) {
            targetTop = metrics.offset;
          } else if (
            metrics.offset + metrics.height >
            vp.scrollTop + vp.viewportHeight
          ) {
            targetTop = metrics.offset + metrics.height - vp.viewportHeight;
          } else {
            targetTop = vp.scrollTop;
          }
        } else {
          targetTop =
            metrics.offset -
            Math.max(0, (vp.viewportHeight - metrics.height) / 2);
        }
        slotView.scrollTo(Math.max(0, Math.round(targetTop)));
        syncTextHostsAndRepair(false);
        const mountedEl = resolveElementByPath(
          editable,
          editor,
          slotView,
          path,
          root
        );
        if (mountedEl) {
          mountedEl.scrollIntoView?.({ block: align });
          return true;
        }
        return Boolean(slotView.getBlockElement(blockIndex));
      }
      return false;
    },
    selectAll: () => {
      const children = childrenGet(editor, root);
      const start = findFirstLeafPoint(children);
      const end = findLastLeafPoint(children);
      if (!start || !end) return;
      editable.focus({ preventScroll: true });
      editor.tx((tx) => {
        tx.setSelection({
          anchor: start,
          focus: end,
          kind: 'text',
          ...(root ? { root } : {}),
        });
      });
      syncSelectionToDOM();
    },
    selectRange: (selection: Range) => {
      const anchorExt = findExternalTextSurface(selection.anchor);
      const focusExt = findExternalTextSurface(selection.focus);
      if (!anchorExt && !focusExt) {
        editable.focus({ preventScroll: true });
      }
      editor.tx((tx) => {
        tx.setSelection({
          anchor: clonePoint(selection.anchor),
          focus: clonePoint(selection.focus),
          kind: 'text',
          ...(root ? { root } : {}),
        });
      });
      if (anchorExt || focusExt) {
        const targetExt =
          anchorExt && focusExt && anchorExt === focusExt ? anchorExt : null;
        if (targetExt) {
          focusExternalTextSurface(targetExt);
        }
        return;
      }
      syncSelectionToDOM();
    },
    setModelSelection: (
      selection: Selection | null,
      policy?: {
        readonly skipSelectionSync?: boolean;
        readonly tags?: string | readonly string[];
      }
    ) => {
      skipSelectionSync = policy?.skipSelectionSync === true;
      if (skipSelectionSync) mutationObserver?.takeRecords();
      const tags =
        policy?.tags === undefined
          ? undefined
          : Array.isArray(policy.tags)
            ? [...policy.tags]
            : [policy.tags];
      try {
        editor.tx(
          (tx) => {
            tx.setSelection(
              selection === null
                ? null
                : selection.kind === 'text'
                  ? {
                      anchor: clonePoint(selection.anchor),
                      focus: clonePoint(selection.focus),
                      kind: 'text',
                      ...(selection.root
                        ? { root: selection.root }
                        : root
                          ? { root }
                          : {}),
                    }
                  : selection
            );
          },
          tags ? { tags } : undefined
        );
        if (!isComposing && !skipSelectionSync) syncSelectionToDOM();
      } finally {
        skipSelectionSync = false;
      }
    },
    setNativeDOMSelection: (selection: Range): boolean => {
      if (
        findExternalTextSurface(selection.anchor) ||
        findExternalTextSurface(selection.focus)
      ) {
        return false;
      }
      let start = toDOMPoint(slotView, selection.anchor, null, getBlock);
      let end = toDOMPoint(slotView, selection.focus, null, getBlock);
      if (!start || !end) return false;
      if (
        foreignSurfaces.contains(start[0])?.kind === 'external-text' ||
        foreignSurfaces.contains(end[0])?.kind === 'external-text'
      ) {
        return false;
      }
      editable.focus({ preventScroll: true });
      options.clearNonTextFocusGuard();
      const cmp = comparePoints(selection.anchor, selection.focus);
      const backward = cmp > 0;
      if (cmp !== 0) {
        const rangeStart = backward ? end : start;
        if (
          rangeStart[0].nodeType === 3 &&
          rangeStart[1] > 0 &&
          rangeStart[0].parentElement?.hasAttribute('data-editor-zero-width')
        ) {
          const adjusted: readonly [Node, number] = [rangeStart[0], 0];
          if (backward) end = adjusted;
          else start = adjusted;
        }
      }
      const written = writeEditableDOMSelection(
        editable,
        start[0],
        start[1],
        end[0],
        end[1],
        { backward, foreignSurfaces }
      );
      if (written) {
        editable.ownerDocument.dispatchEvent(
          new Event('selectionchange', { bubbles: true })
        );
        return true;
      }
      const domSel = getSelectionForEditable(editable);
      return Boolean(
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode === start[0] &&
        domSel.anchorOffset === start[1] &&
        domSel.focusNode === end[0] &&
        domSel.focusOffset === end[1]
      );
    },
    setViewSelection: (next: unknown) => {
      const normalized = normalizeViewSelectionInput(next);
      writeSharedViewSelection(editor, normalized);
      if (normalized !== null) {
        const domSel = getSelectionForEditable(editable);
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          ((domSel.anchorNode && editable.contains(domSel.anchorNode)) ||
            (domSel.focusNode && editable.contains(domSel.focusNode)))
        ) {
          clearDOMSelection(domSel);
        }
      }
    },
    undo: () => {
      undo(editor);
      syncSelectionToDOM();
    },
    waitForIdle: (): Promise<void> => {
      if (destroyed) return Promise.resolve();
      const win = doc.defaultView;
      if (win && typeof win.requestAnimationFrame === 'function') {
        return new Promise<void>((resolveWaiter) => {
          win.requestAnimationFrame(() => resolveWaiter());
        });
      }
      return Promise.resolve();
    },
    flush,
  };

  (editable as unknown as Record<string, unknown>)[BROWSER_HANDLE_KEY] = handle;

  return () => {
    destroyed = true;
    registerTextHostRepair(null);
    mutationObserver?.disconnect();
    editable.removeEventListener('compositionstart', onCompositionStart, true);
    editable.removeEventListener('compositionend', onCompositionEnd, true);
    editable.removeEventListener('focus', onFocusTrace);
    editable.removeEventListener('blur', onBlurTrace);
    editable.removeEventListener('keydown', onKeyDownTrace, true);
    editable.removeEventListener('beforeinput', onBeforeInputFlag, true);
    editable.removeEventListener('beforeinput', onBeforeInputBubble, false);
    editable.removeEventListener('input', onInputFlag, true);
    editable.removeEventListener('input', onInputBubble, false);
    editable.removeEventListener('cut', onCutTrace, true);
    editable.removeEventListener('cut', onCutTraceBubble, false);
    editable.removeEventListener('paste', onPasteTrace, true);
    editable.removeEventListener('drop', onDropTrace, true);
    doc.removeEventListener('selectionchange', onSelectionChangeTrace);
    doc.removeEventListener('wheel', onUserScrollIntent, true);
    doc.removeEventListener('touchmove', onUserScrollIntent, true);
    doc.removeEventListener('pointerdown', onDocPointerDown, true);
    unsub();
    for (const anchorHandle of rangeAnchors.values()) {
      anchorHandle.destroy();
    }
    rangeAnchors.clear();
    const record = editable as unknown as Record<string, unknown>;
    if (record[BROWSER_HANDLE_KEY] === handle) {
      record[BROWSER_HANDLE_KEY] = undefined;
    }
  };
}
