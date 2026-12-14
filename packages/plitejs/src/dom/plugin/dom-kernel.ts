import type {
  AnyEditor as EditorType,
  Descendant,
  NodeKey,
  Path,
  Point,
  Range,
  Selection,
} from '../../interfaces';
import { DEFAULT_CLIPBOARD_FORMAT_KEY } from '../../internal/clipboard-format-key';
import {
  type DomCapability,
  type EditorKernel,
  installKernelCapability,
  KERNEL_DYNAMIC_API,
  NEEDS_CORE_HYDRATION,
} from '../../kernel/editor-kernel';
import { clearMountedDOMSelection } from '../mount/mounted-selection-writes';
import {
  type DOMElement,
  type DOMNode,
  type DOMPoint,
  type DOMRange,
  getActiveElement,
  getDefaultView,
  getSelection,
  isDOMElement,
  isDOMNode,
  isDOMText,
} from '../utils/dom';
import {
  EDITOR_TO_DOM_EDITABLE,
  EDITOR_TO_DOM_ROOT,
  EDITOR_TO_DOM_SCROLL,
  EDITOR_TO_ELEMENT,
  EDITOR_TO_RUNTIME_ID_TO_ELEMENTS,
  EDITOR_TO_USER_MARKS,
  EDITOR_TO_USER_SELECTION,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
} from '../utils/weak-maps';
import { getDragAutoScrollTarget, getVisibleRect } from './dom-drag-scroll';
import type { DOMApi, DOMClipboardApi } from './dom-editor';

export type FullDOMDefinitionFactory = (options: {
  clipboardFormatKey?: string;
}) => unknown;

export type FullDOMKernelInstaller = (
  editor: EditorType,
  kernel: EditorKernel
) => void;

let fullDOMDefinitionFactory: FullDOMDefinitionFactory | null = null;
let fullDOMKernelInstaller: FullDOMKernelInstaller | null = null;

export const registerFullDOMDefinitionFactory = (
  factory: FullDOMDefinitionFactory
): void => {
  fullDOMDefinitionFactory = factory;
};

export const getFullDOMDefinitionFactory =
  (): FullDOMDefinitionFactory | null => fullDOMDefinitionFactory;

export const registerFullDOMKernelInstaller = (
  installer: FullDOMKernelInstaller
): void => {
  fullDOMKernelInstaller = installer;
};

const getFullDOMKernelInstaller = (): FullDOMKernelInstaller | null =>
  fullDOMKernelInstaller;

const clearUserSelectionRef = (editor: EditorType) => {
  EDITOR_TO_USER_SELECTION.get(editor)?.release();
  EDITOR_TO_USER_SELECTION.delete(editor);
};

const clearUserMarks = (editor: EditorType) => {
  EDITOR_TO_USER_MARKS.delete(editor);
};

const resolveEditable = (editor: EditorType): HTMLElement | null =>
  EDITOR_TO_DOM_EDITABLE.get(editor)?.get('main') ??
  EDITOR_TO_ELEMENT.get(editor) ??
  null;

const resolveWindowOf = (editor: EditorType): Window | null => {
  const cached = EDITOR_TO_WINDOW.get(editor);

  if (cached) return cached;
  const el = resolveEditable(editor);

  return el
    ? getDefaultView(el)
    : typeof window !== 'undefined'
      ? window
      : null;
};

const resolveDocOrShadowRoot = (
  editor: EditorType
): Document | ShadowRoot | null => {
  const el = resolveEditable(editor);

  if (el) {
    const root = el.getRootNode?.();

    if (root && (root.nodeType === 9 || root.nodeType === 11)) {
      return root as Document | ShadowRoot;
    }

    return el.ownerDocument ?? null;
  }

  return typeof document !== 'undefined' ? document : null;
};

const findNodeKeyFromDOM = (target: EventTarget | null): NodeKey | null => {
  if (!isDOMNode(target)) return null;
  let cur: DOMNode | null = target;

  while (cur) {
    if (isDOMElement(cur)) {
      const k = cur.getAttribute('data-editor-node-key');

      if (k) return k as NodeKey;
    }
    cur = cur.parentNode;
  }

  return null;
};

const findDOMElementForPath = (
  editor: EditorType,
  kernel: EditorKernel,
  path: Path
): HTMLElement | null => {
  const mounted = kernel.dom?.mountedView;

  if (mounted?.toDOMNode) {
    return mounted.toDOMNode(path);
  }
  const root = resolveEditable(editor);

  if (!root || !root.isConnected) return null;
  if (path.length === 0) return root;
  const key = editor.key(path);

  if (key) {
    const byMap = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(editor)?.get(key);

    if (byMap) {
      for (const el of byMap) {
        if (el.isConnected && root.contains(el)) return el;
      }
    }
    const byKey = root.querySelector(`[data-editor-node-key="${key}"]`);

    if (byKey) return byKey as HTMLElement;
  }
  if (path.length === 1) {
    return (root.children[path[0]] as HTMLElement | undefined) ?? null;
  }
  const blockEl = root.children[path[0]] as HTMLElement | undefined;

  if (!blockEl) return null;

  return (blockEl.children[path[1]] as HTMLElement | undefined) ?? blockEl;
};

const firstTextNodeIn = (el: DOMNode): Text | null => {
  if (isDOMText(el)) return el;
  const children = el.childNodes;

  for (const child of children) {
    const found = firstTextNodeIn(child);

    if (found) return found;
  }

  return null;
};

const createDelegatedDOMProxy = (
  editor: EditorType,
  kernel: EditorKernel,
  leanApi: Record<string, unknown>
): DOMApi & { clipboard: DOMClipboardApi } =>
  new Proxy(leanApi, {
    get(target, prop, receiver) {
      if (prop === KERNEL_DYNAMIC_API) return true;
      const full = kernel.dom?.fullDom as Record<string, unknown> | undefined;

      if (full && prop in full) {
        return full[prop as string];
      }
      if (prop === 'drag' && kernel.dom?.drag) {
        return kernel.dom.drag;
      }
      if (prop === 'clipboard' && kernel.dom?.clipboard) {
        return kernel.dom.clipboard;
      }
      if (
        (prop === 'resolveVisualPoint' ||
          prop === 'resolveRangeRect' ||
          prop === 'visibleRect' ||
          prop === 'paintedPoint' ||
          prop === 'paintedRange') &&
        kernel.dom?.geometry
      ) {
        const geom = kernel.dom.geometry as Record<string, unknown>;

        if (prop in geom) return geom[prop as string];
      }
      if (prop in target) {
        return Reflect.get(target, prop, receiver);
      }

      return undefined;
    },
    getOwnPropertyDescriptor(target, prop) {
      const full = kernel.dom?.fullDom as Record<string, unknown> | undefined;

      if (full && prop in full) {
        return {
          configurable: true,
          enumerable: true,
          value: full[prop as string],
          writable: false,
        };
      }
      if (prop === 'drag' && kernel.dom?.drag) {
        return {
          configurable: true,
          enumerable: true,
          value: kernel.dom.drag,
          writable: false,
        };
      }
      if (prop === 'clipboard' && kernel.dom?.clipboard) {
        return {
          configurable: true,
          enumerable: true,
          value: kernel.dom.clipboard,
          writable: false,
        };
      }
      if (prop in target) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
      }

      return undefined;
    },
    has(target, prop) {
      if (prop === KERNEL_DYNAMIC_API) return true;
      const full = kernel.dom?.fullDom as Record<string, unknown> | undefined;

      return (full !== undefined && prop in full) || prop in target;
    },
    ownKeys(target) {
      const full = kernel.dom?.fullDom as Record<string, unknown> | undefined;

      if (!full) return Reflect.ownKeys(target);
      const keys = new Set<string | symbol>(Reflect.ownKeys(target));

      for (const k of Reflect.ownKeys(full)) keys.add(k);

      return [...keys];
    },
  }) as unknown as DOMApi & { clipboard: DOMClipboardApi };

const computeLeanVisibleRect = (
  element: Element
): Readonly<{
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
}> | null => {
  if (
    !element.isConnected ||
    typeof element.getBoundingClientRect !== 'function'
  ) {
    return null;
  }
  const rect = element.getBoundingClientRect();
  const win = element.ownerDocument?.defaultView;
  const vw = win?.innerWidth ?? rect.right;
  const vh = win?.innerHeight ?? rect.bottom;
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(vw, rect.right);
  const bottom = Math.min(vh, rect.bottom);

  if (right <= left || bottom <= top) return null;

  return Object.freeze({
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
  });
};

export const installLeanDOMOnKernel = (
  editor: EditorType,
  kernel: EditorKernel,
  options: { clipboardFormatKey?: string }
): Readonly<{
  api: DOMApi & { clipboard: DOMClipboardApi };
  cleanup: () => void;
}> => {
  const formatKey = options.clipboardFormatKey ?? DEFAULT_CLIPBOARD_FORMAT_KEY;

  const ensureFullDOMIfAvailable = (): Record<string, unknown> | null => {
    if (kernel.dom?.fullDom) {
      return kernel.dom.fullDom as Record<string, unknown>;
    }
    if (kernel.dom?.mountedView) return null;
    const installer = getFullDOMKernelInstaller();

    if (!installer) return null;
    if (kernel.inTransaction) {
      throw NEEDS_CORE_HYDRATION;
    }
    installer(editor, kernel);

    return (kernel.dom?.fullDom as Record<string, unknown> | undefined) ?? null;
  };

  const leanClipboard = Object.freeze({
    cut: async () => {
      const full = ensureFullDOMIfAvailable();

      if (full?.clipboard) {
        return (full.clipboard as DOMClipboardApi).cut();
      }
      if (kernel.readOnly) return false;
      const sel = editor.read.selection.value();
      const text = editor.read.text.string(
        sel && 'anchor' in sel && 'focus' in sel ? sel : undefined
      );

      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          return false;
        }
      }
      if (kernel.readOnly) return false;
      editor.update((tx) => {
        tx.text.delete();
      });

      return true;
    },
    insertData: (data: DataTransfer, opts?: unknown) => {
      const full = ensureFullDOMIfAvailable();

      if (full?.clipboard) {
        return (
          full.clipboard as {
            insertData: (d: DataTransfer, o?: unknown) => unknown;
          }
        ).insertData(data, opts);
      }
      if (kernel.readOnly) return false;
      const plain = data.getData('text/plain');

      if (!plain) return false;
      editor.update.with({ tags: ['paste'] }).text.insert(plain);

      return true;
    },
    readSlice: (data: DataTransfer) => {
      const full = ensureFullDOMIfAvailable();

      if (full?.clipboard) {
        return (full.clipboard as DOMClipboardApi).readSlice(data);
      }

      return { kind: 'absent' as const };
    },
    writeRange: (data: DataTransfer, range: Range, opts?: unknown) => {
      const full = ensureFullDOMIfAvailable();

      if (full?.clipboard) {
        (
          full.clipboard as {
            writeRange: (d: DataTransfer, r: Range, o?: unknown) => void;
          }
        ).writeRange(data, range, opts);
      }
    },
    writeSelection: (data: DataTransfer, opts?: unknown) => {
      const full = ensureFullDOMIfAvailable();

      if (full?.clipboard) {
        (
          full.clipboard as {
            writeSelection: (d: DataTransfer, o?: unknown) => void;
          }
        ).writeSelection(data, opts);
      }
    },
    writeSlice: (data: DataTransfer, slice: unknown, opts?: unknown) => {
      const full = ensureFullDOMIfAvailable();

      if (full?.clipboard) {
        (
          full.clipboard as {
            writeSlice: (d: DataTransfer, s: unknown, o?: unknown) => void;
          }
        ).writeSlice(data, slice, opts);
      }
    },
  });

  const leanDrag = Object.freeze({
    autoScroll: (point: { x: number; y: number }) => {
      const rootElement = resolveEditable(editor);

      if (!rootElement) return 0;
      const target = getDragAutoScrollTarget({
        clientX: point.x,
        clientY: point.y,
        rootElement,
      });

      return target ? target.scroll() : 0;
    },
    indicate: () => {},
    resolveTarget: () => null,
    start: () => null,
  });

  const resolveDOMNodeFn = (
    nodeOrPathOrKey: Descendant | Path | NodeKey
  ): HTMLElement | null => {
    const mounted = kernel.dom?.mountedView;

    if (typeof nodeOrPathOrKey === 'string') {
      const p = editor.read((state) => state.nodes.path(nodeOrPathOrKey));

      if (!p) return null;

      return mounted?.toDOMNode
        ? mounted.toDOMNode(p)
        : findDOMElementForPath(editor, kernel, p);
    }
    if (mounted?.toDOMNode) {
      return mounted.toDOMNode(nodeOrPathOrKey);
    }
    const root = resolveEditable(editor);

    if (!root || !root.isConnected) return null;
    if (Array.isArray(nodeOrPathOrKey)) {
      return findDOMElementForPath(editor, kernel, nodeOrPathOrKey as Path);
    }
    const k = editor.key(nodeOrPathOrKey as Descendant);

    if (!k) return null;
    const p = editor.read((state) => state.nodes.path(k));

    return p ? findDOMElementForPath(editor, kernel, p) : null;
  };

  const resolveDOMPointFn = (point: Point): DOMPoint | null => {
    const mounted = kernel.dom?.mountedView;

    if (mounted?.toDOMPoint) {
      const res = mounted.toDOMPoint(point);

      return res ? [res[0], res[1]] : null;
    }
    const el = findDOMElementForPath(editor, kernel, point.path);

    if (!el) return null;
    const text = firstTextNodeIn(el);

    if (text) {
      return [text, Math.min(point.offset, text.data.length)];
    }

    return [el, 0];
  };

  const resolveDOMRangeFn = (range: Range): DOMRange | null => {
    const doc = resolveEditable(editor)?.ownerDocument;

    if (!doc) return null;
    const a = resolveDOMPointFn(range.anchor);
    const f = resolveDOMPointFn(range.focus);

    if (!a || !f) return null;
    const domRange = doc.createRange();

    domRange.setStart(a[0], a[1]);
    domRange.setEnd(f[0], f[1]);

    return domRange;
  };

  const resolveNodeFn = (target: EventTarget | null): Descendant | null => {
    const mounted = kernel.dom?.mountedView;

    if (mounted?.findNode) return mounted.findNode(target);
    if (isDOMElement(target)) {
      const direct = ELEMENT_TO_NODE.get(target as HTMLElement);

      if (direct && direct !== editor) return direct as Descendant;
    }
    const key = findNodeKeyFromDOM(target);

    if (!key) return null;
    const entry = editor.read((state) => state.nodes.get(key));

    return entry ? (entry[0] as Descendant) : null;
  };

  const resolvePointFn = (domPoint: DOMPoint): Point | null => {
    const mounted = kernel.dom?.mountedView;

    if (mounted?.toEditorPoint) {
      const res = mounted.toEditorPoint(domPoint[0], domPoint[1]);

      return res ? { offset: res.offset, path: [...res.path] } : null;
    }
    const key = findNodeKeyFromDOM(domPoint[0]);

    if (!key) return null;
    const p = editor.read((state) => state.nodes.path(key));

    return p ? { offset: domPoint[1], path: p } : null;
  };

  const resolveRangeFn = (
    domRange: DOMRange | globalThis.Selection | StaticRange
  ): Range | null => {
    if ('anchorNode' in domRange && 'focusNode' in domRange) {
      if (!domRange.anchorNode || !domRange.focusNode) return null;
      const anchor = resolvePointFn([
        domRange.anchorNode,
        domRange.anchorOffset,
      ]);
      const focus = resolvePointFn([domRange.focusNode, domRange.focusOffset]);

      return anchor && focus ? { anchor, focus } : null;
    }
    const anchor = resolvePointFn([
      domRange.startContainer,
      domRange.startOffset,
    ]);
    const focus = resolvePointFn([domRange.endContainer, domRange.endOffset]);

    return anchor && focus ? { anchor, focus } : null;
  };

  const leanApi: Record<string, unknown> = {
    blur: () => {
      const el = resolveEditable(editor);

      if (el && getActiveElement(el.ownerDocument) === el) {
        el.blur();
      }
    },
    clipboard: leanClipboard,
    deselect: () => {
      const full = ensureFullDOMIfAvailable();

      if (full && typeof full.deselect === 'function') {
        (full.deselect as () => void)();

        return;
      }
      const doc = resolveDocOrShadowRoot(editor);

      if (doc) clearMountedDOMSelection(doc);
      editor.update.selection.set(null);
    },
    drag: leanDrag,
    editable: () => resolveEditable(editor),
    findKey: (target: EventTarget | null) => {
      const mounted = kernel.dom?.mountedView;

      if (mounted?.findKey) return mounted.findKey(target);

      return findNodeKeyFromDOM(target);
    },
    findNode: resolveNodeFn,
    findPath: (target: EventTarget | null): Path | null => {
      const mounted = kernel.dom?.mountedView;

      if (mounted?.findPath) {
        const p = mounted.findPath(target);

        return p ? [...p] : null;
      }
      const key = findNodeKeyFromDOM(target);

      return key
        ? (editor.read((state) => state.nodes.path(key)) ?? null)
        : null;
    },
    focus: (opts?: { preventScroll?: boolean }) => {
      const mounted = kernel.dom?.mountedView;

      if (mounted?.focus) {
        mounted.focus(opts);

        return;
      }
      const full = ensureFullDOMIfAvailable();

      if (full && typeof full.focus === 'function') {
        (full.focus as (o?: { preventScroll?: boolean }) => void)(opts);

        return;
      }
      const el = resolveEditable(editor);

      el?.focus(opts);
    },
    hasDOMNode: (target: EventTarget | null) => {
      const el = resolveEditable(editor);

      return Boolean(el && isDOMNode(target) && el.contains(target));
    },
    hasEditableTarget: (target: EventTarget | null) => {
      const el = resolveEditable(editor);

      return Boolean(el && isDOMNode(target) && el.contains(target));
    },
    hasSelectableTarget: (target: EventTarget | null) => {
      const el = resolveEditable(editor);

      return Boolean(el && isDOMNode(target) && el.contains(target));
    },
    hasTarget: (target: EventTarget | null) => {
      const el = resolveEditable(editor);

      return Boolean(el && isDOMNode(target) && el.contains(target));
    },
    isComposing: () => kernel.composing,
    isFocused: () => {
      const el = resolveEditable(editor);

      if (!el) return false;
      const doc = el.ownerDocument;

      return (
        getActiveElement(doc) === el &&
        (typeof doc?.hasFocus !== 'function' || doc.hasFocus())
      );
    },
    isTargetInsideNonReadonlyVoid: () => false,
    isTargetInsideNonvoid: (target: EventTarget | null) => {
      const el = resolveEditable(editor);

      return Boolean(el && isDOMNode(target) && el.contains(target));
    },
    registerRevealHandler: () => () => {},
    resolveDOMNode: resolveDOMNodeFn,
    resolveDOMPoint: resolveDOMPointFn,
    resolveDOMRange: resolveDOMRangeFn,
    resolveDocumentOrShadowRoot: () => resolveDocOrShadowRoot(editor),
    resolveEventRange: () => null,
    resolveNode: resolveNodeFn,
    resolvePoint: resolvePointFn,
    resolveRange: resolveRangeFn,
    resolveRangeRect: (range: Range): DOMRect | null => {
      const domRange = resolveDOMRangeFn(range);

      return domRange?.getBoundingClientRect?.() ?? null;
    },
    resolveVisualPoint: () => null,
    resolveWindow: () => resolveWindowOf(editor),
    reveal: () => false,
    root: () => EDITOR_TO_DOM_ROOT.get(editor) ?? resolveEditable(editor),
    scroll: () => EDITOR_TO_DOM_SCROLL.get(editor) ?? null,
    scrollElement: () => EDITOR_TO_DOM_SCROLL.get(editor) ?? null,
    scrollIntoView: (target?: Path | Point | Range | DOMElement) => {
      if (isDOMElement(target)) {
        target.scrollIntoView({ block: 'nearest' });

        return () => {};
      }
      const p = Array.isArray(target)
        ? target
        : target && 'path' in target
          ? target.path
          : target && 'anchor' in target
            ? target.anchor.path
            : null;
      const el = p
        ? findDOMElementForPath(editor, kernel, p)
        : resolveEditable(editor);

      el?.scrollIntoView({ block: 'nearest' });

      return () => {};
    },
    textToCaret: (from: Point): string | null => {
      const rootEl = resolveEditable(editor);

      if (!rootEl) return null;
      const doc = resolveDocOrShadowRoot(editor);
      const sel = doc ? getSelection(doc) : null;

      if (!sel || !sel.focusNode || !rootEl.contains(sel.focusNode)) {
        return null;
      }
      const fromDom = resolveDOMPointFn(from);

      if (!fromDom) return null;
      const domRange = rootEl.ownerDocument.createRange();

      try {
        domRange.setStart(fromDom[0], fromDom[1]);
        domRange.setEnd(sel.focusNode, sel.focusOffset);

        return domRange.toString();
      } catch {
        return null;
      }
    },
    toDOMNode: resolveDOMNodeFn,
    toDOMPoint: resolveDOMPointFn,
    toDOMRange: resolveDOMRangeFn,
    toEditorPoint: resolvePointFn,
    toEditorRange: resolveRangeFn,
    toEditorSelection: (domSel?: globalThis.Selection | null): Selection => {
      const doc = resolveDocOrShadowRoot(editor);
      const sel = domSel ?? (doc ? getSelection(doc) : null);

      if (!sel || !sel.anchorNode || !sel.focusNode) return null;
      const anchor = resolvePointFn([sel.anchorNode, sel.anchorOffset]);
      const focus = resolvePointFn([sel.focusNode, sel.focusOffset]);

      return anchor && focus ? { anchor, focus, kind: 'text' } : null;
    },
    visibleRect: (element: Element) =>
      getVisibleRect(element) ?? computeLeanVisibleRect(element),
  };

  const domCap: DomCapability = {
    clipboardFormatKey: formatKey,
    enabled: true,
    onCommit: (ed, commit) => {
      const c = commit as {
        changed?: { hasAny?: (...k: string[]) => boolean };
        selectionChanged?: boolean;
      };

      if (EDITOR_TO_USER_MARKS.has(ed) && c.changed?.hasAny?.('marks')) {
        clearUserMarks(ed);
      }
      if (c.selectionChanged && EDITOR_TO_USER_SELECTION.has(ed)) {
        clearUserSelectionRef(ed);
      }
      if (domCap.onMountCommit) {
        domCap.onMountCommit(ed, commit);
      }
    },
  };

  const unsubCap = installKernelCapability(editor, 'dom', domCap);
  const apiProxy = createDelegatedDOMProxy(editor, kernel, leanApi);

  try {
    (editor.api as Record<string, unknown>).dom = apiProxy;
  } catch {
    // Core plugin publication owns `editor.api` via read-only descriptors.
  }

  return {
    api: apiProxy,
    cleanup: () => {
      unsubCap();
      clearUserMarks(editor);
      clearUserSelectionRef(editor);
      try {
        if ((editor.api as Record<string, unknown>).dom === apiProxy) {
          delete (editor.api as Record<string, unknown>).dom;
        }
      } catch {
        // Ignore read-only core api surface.
      }
    },
  };
};
