import {
  useContext,
  useRef,
  useState,
  useCallback,
  useEffect,
  useMemo,
} from 'react';

import {
  canRedo,
  canUndo,
  childrenGet,
  type Descendant,
  type Editor as CoreEditor,
  focusEditor,
  getEditableElement,
  getNodeAtDoc,
  hasHistory,
  isElementNode,
  isTextNode,
  nodeKey,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  redo,
  type Selection,
  undo,
  valueGet,
} from '../../../core';
import { isComposingKeyEvent } from '../../../dom';
import { getMountedViewsForEditor } from '../../../dom/drag-registry';
import { historyKey } from '../../../dom/input/android';
import {
  registerClosedShadowRoot,
  usesAppleDOMHotkeys,
} from '../../../dom/platform';
import {
  initW,
  LAST_BY_ROOT,
  LAST_FOCUS,
  MOUNTED_HANDLE_BY_EDITABLE,
  saveRootSelection,
  setLastFocusedModelEditor,
  unwrapParentEditor,
} from '../../../dom/roots/state';
import { clearDOMSelection } from '../../../dom/selection-writes';
import {
  setLastFocusedEditor,
  useLatestRef,
  EDITOR_DOM_RUNTIME,
} from '../../../react/dom-state';
import {
  type ElementContextValue,
  useOptionalEditor as useCoreOptionalEditor,
  ElementContext,
} from '../../../react/primitives';
import { isNativeTextControlTarget } from '../../../react/shortcuts';
import { nsContainsShadowAware } from './contains';

/** Options integrating a non-Plate interactive surface with editor focus and history. */
export interface UseForeignSurfaceOptions {
  readonly at?: unknown;
  readonly exitOnEscape?: string | false;
  readonly history?:
    | boolean
    | {
        readonly focusPolicy?: string;
        readonly matchTopEntry?: (entry: any) => boolean;
        readonly mode?: string;
        readonly onBlocked?: (direction: any, reason?: any) => any;
        readonly [key: string]: unknown;
      };
  readonly matchTopEntry?: (entry: any) => boolean;
  readonly onBlocked?: (direction: any, reason?: any) => any;
  readonly onExit?: (direction: string) => any;
  readonly onFocusChange?: (focused: boolean) => void;
  readonly root?: ShadowRoot | Document | HTMLElement | null;
  readonly undo?:
    | boolean
    | {
        readonly focusPolicy?: string;
        readonly matchTopEntry?: (entry: any) => boolean;
        readonly mode?: string;
        readonly onBlocked?: (
          direction: 'redo' | 'undo',
          reason: string
        ) => any;
        readonly [key: string]: unknown;
      };
  readonly [key: string]: unknown;
}

const FOREIGN_KEY_DIRS: Readonly<Record<string, string>> = {
  ArrowDown: 'forward',
  ArrowLeft: 'backward',
  ArrowRight: 'forward',
  ArrowUp: 'backward',
};

const SHADOW_EVALUATED_EVENTS = new WeakSet<Event>();

const findPathByPredicate = (
  nodes: readonly Descendant[],
  pred: (node: Descendant, path: Path) => boolean,
  pre: Path = []
): Path | null => {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const p = [...pre, i];
    if (pred(n, p)) return p;
    if (isElementNode(n)) {
      const hit = findPathByPredicate(n.children, pred, p);
      if (hit) return hit;
    }
  }
  return null;
};

export function resolveNodeKeyPath(
  editor: CoreEditor,
  rawKey: string | NodeKey | null | undefined
): Path | null {
  if (rawKey === null || rawKey === undefined) return null;
  const keyStr = String(rawKey);
  return findPathByPredicate(childrenGet(editor), (node) => {
    const k = nodeKey(editor, node);
    return k !== null && k !== undefined && String(k) === keyStr;
  });
}

function resolveHostBlockPath(
  editor: CoreEditor,
  explicitAt: unknown,
  elementCtx: ElementContextValue | null,
  surfaceEl: HTMLElement | null,
  parentEditable: HTMLElement | null
): Path | null {
  if (explicitAt !== undefined) {
    if (Array.isArray(explicitAt)) {
      return explicitAt.length > 0 ? (explicitAt as Path) : null;
    }
    if (isElementNode(explicitAt) || isTextNode(explicitAt)) {
      return findPathByPredicate(childrenGet(editor), (n) => n === explicitAt);
    }
    if (typeof explicitAt === 'string' || typeof explicitAt === 'number') {
      const byKey = resolveNodeKeyPath(
        editor,
        typeof explicitAt === 'number' ? String(explicitAt) : explicitAt
      );
      if (byKey) return byKey;
    }
  }
  if (elementCtx) {
    const byKey = resolveNodeKeyPath(editor, elementCtx.nodeKey);
    if (byKey) return byKey;
    if (elementCtx.path && elementCtx.path.length > 0) {
      return elementCtx.path;
    }
  }
  if (surfaceEl) {
    let cur: HTMLElement | null = surfaceEl;
    while (cur && cur !== parentEditable) {
      const rawKey =
        cur.getAttribute('data-editor-node-key') ??
        cur.getAttribute('data-widget-key');
      if (rawKey) {
        const byKey = resolveNodeKeyPath(editor, rawKey);
        if (byKey) return byKey;
      }
      cur = cur.parentElement;
    }
  }
  return null;
}

function isPathInsideVoid(editor: CoreEditor, path: Path): Path | null {
  const doc = valueGet(editor);
  for (let len = 1; len <= path.length; len += 1) {
    const ancPath = path.slice(0, len);
    const node = getNodeAtDoc(doc, ancPath);
    if (node && isElementNode(node) && editor.state.schema.isVoid(node)) {
      return ancPath;
    }
  }
  return null;
}

function findAdjacentLeaf(
  nodes: readonly Descendant[],
  target: Path,
  direction: 'backward' | 'forward'
): Point | null {
  let prev: Point | null = null;
  let next: Point | null = null;
  const walk = (list: readonly Descendant[], pre: Path): void => {
    for (let i = 0; i < list.length && !next; i += 1) {
      const n = list[i];
      const p = [...pre, i];
      if (isTextNode(n)) {
        const cmp = pathCompare(p, target);
        const inside =
          p.length >= target.length &&
          target.every((seg, idx) => p[idx] === seg);
        if (inside) continue;
        if (cmp < 0) prev = { offset: n.text.length, path: p };
        else if (cmp > 0) next = { offset: 0, path: p };
      } else if (isElementNode(n)) {
        walk(n.children, p);
      }
    }
  };
  walk(nodes, []);
  return direction === 'backward' ? prev : next;
}

export function findAdjacentEditableExitPoint(
  editor: CoreEditor,
  path: Path,
  direction: 'backward' | 'forward'
): Point | null {
  const kids = childrenGet(editor);
  let cursor = path;
  for (let step = 0; step < 64; step += 1) {
    const point = findAdjacentLeaf(kids, cursor, direction);
    if (!point) return null;
    const voidPath = isPathInsideVoid(editor, point.path);
    if (!voidPath) return point;
    if (pathEquals(voidPath, cursor)) return null;
    cursor = voidPath;
  }
  return null;
}

function focusEditableWithSelection(
  editor: CoreEditor,
  editable: HTMLElement | null,
  nextSel: Selection | null,
  origin: string
): void {
  const rootKey =
    (nextSel && 'root' in nextSel && typeof nextSel.root === 'string'
      ? nextSel.root
      : undefined) ?? 'main';
  if (editable && typeof editable.focus === 'function') {
    editable.focus({ preventScroll: true });
    setLastFocusedEditor(editor);
    const model = unwrapParentEditor(editor);
    const rec = { editable, rootKey };
    LAST_FOCUS.set(model, rec);
    if (model !== editor) LAST_FOCUS.set(editor, rec);
    initW(LAST_BY_ROOT, model, () => new Map()).set(rootKey, editable);
    if (rootKey === 'main') {
      Object.assign(model, { __focusedContentRootCopy: null });
      if (model !== editor) {
        Object.assign(editor, { __focusedContentRootCopy: null });
      }
    }
    setLastFocusedModelEditor(model, editable.ownerDocument);
    if (nextSel?.kind === 'node') {
      try {
        clearDOMSelection(editable.ownerDocument.getSelection());
      } catch {
        // ignore selection clear errors
      }
    }
  } else {
    focusEditor(editor);
  }
  if (nextSel) {
    editor.tx(
      (tx) => {
        tx.setSelection(nextSel);
      },
      { origin, save: false }
    );
    saveRootSelection(editor, rootKey, nextSel);
    if (editable && nextSel.kind === 'text') {
      const h = MOUNTED_HANDLE_BY_EDITABLE.get(editable);
      if (typeof h?.syncSelectionToDOM === 'function') {
        h.syncSelectionToDOM(undefined, true, nextSel);
      } else {
        const mv = getMountedViewsForEditor(editor).find(
          (v) => v.editable === editable
        );
        (
          mv?.syncSelectionToDOM as
            | ((t?: undefined, f?: boolean) => void)
            | undefined
        )?.(undefined, true);
      }
    }
  }
}

const isShadowRootOption = (rootOption: unknown): rootOption is ShadowRoot =>
  Boolean(rootOption) &&
  typeof rootOption === 'object' &&
  'host' in (rootOption as object) &&
  typeof (rootOption as ShadowRoot).addEventListener === 'function';

/** Coordinates focus, escape exit, and undo routing for an embedded interactive widget. */
export function useForeignSurface(options?: UseForeignSurfaceOptions) {
  const editor = useCoreOptionalEditor();
  const elementCtx = useContext(ElementContext);
  const elementCtxRef = useLatestRef(elementCtx);
  const ref = useRef<HTMLElement | null>(null);
  const [attachedEl, setAttachedEl] = useState<HTMLElement | null>(null);
  const [focused, setFocused] = useState(false);
  const optionsRef = useLatestRef(options);

  const setSurfaceFocus = useCallback(
    (next: boolean) => {
      setFocused(next);
      optionsRef.current?.onFocusChange?.(next);
    },
    [optionsRef]
  );

  const exit = useCallback(
    (direction = 'forward'): boolean => {
      setSurfaceFocus(false);
      if (optionsRef.current?.onExit?.(direction) === true) return true;
      if (editor) {
        const editable =
          EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          getEditableElement(editor) ??
          null;
        const path = resolveHostBlockPath(
          editor,
          optionsRef.current?.at,
          elementCtxRef.current,
          ref.current,
          editable
        );
        let nextSel: Selection | null = null;
        if (path && path.length > 0) {
          if (direction === 'block') {
            nextSel = {
              kind: 'node',
              mode: 'block',
              paths: [path],
            };
          } else if (direction === 'backward' || direction === 'forward') {
            const point = findAdjacentEditableExitPoint(
              editor,
              path,
              direction
            );
            if (point) {
              nextSel = {
                anchor: point,
                focus: point,
                kind: 'text',
              };
            }
          }
        }
        focusEditableWithSelection(
          editor,
          editable,
          nextSel,
          'foreign-surface:exit'
        );
      }
      return true;
    },
    [editor, elementCtxRef, optionsRef, setSurfaceFocus]
  );

  const handleSurfaceKeyDown = useCallback(
    (
      rawEvent: {
        readonly altKey?: boolean;
        readonly code?: string;
        readonly composedPath?: () => EventTarget[];
        readonly ctrlKey?: boolean;
        readonly defaultPrevented?: boolean;
        readonly isComposing?: boolean;
        readonly key?: string;
        readonly keyCode?: number;
        readonly metaKey?: boolean;
        readonly nativeEvent?: KeyboardEvent;
        readonly preventDefault?: () => void;
        readonly shiftKey?: boolean;
        readonly stopPropagation?: () => void;
        readonly target?: EventTarget | null;
      },
      isFromShadowRoot: boolean
    ) => {
      if (rawEvent.defaultPrevented || isComposingKeyEvent(rawEvent)) return;
      const nativeEv = rawEvent.nativeEvent;
      const composed =
        typeof rawEvent.composedPath === 'function'
          ? rawEvent.composedPath()[0]
          : typeof nativeEv?.composedPath === 'function'
            ? nativeEv.composedPath()[0]
            : undefined;
      const rawTarget = composed ?? rawEvent.target ?? nativeEv?.target ?? null;
      const isNativeText = isNativeTextControlTarget(rawTarget);

      const undoOpt = optionsRef.current?.undo ?? optionsRef.current?.history;
      const undoMode =
        typeof undoOpt === 'object' && undoOpt
          ? undoOpt.mode
          : undoOpt === true
            ? 'host'
            : undefined;
      if (
        undoMode === 'host' &&
        editor &&
        !isNativeText &&
        typeof rawEvent.key === 'string'
      ) {
        const mod = usesAppleDOMHotkeys()
          ? rawEvent.metaKey && !rawEvent.ctrlKey
          : rawEvent.ctrlKey && !rawEvent.metaKey;
        const isRedo = mod
          ? historyKey(rawEvent as unknown as KeyboardEvent)
          : undefined;
        if (
          isRedo !== undefined &&
          hasHistory(editor) &&
          (isRedo ? canRedo(editor) : canUndo(editor))
        ) {
          // native-override: route foreign surface Mod+Z/Mod+Shift+Z to host editor history
          rawEvent.preventDefault?.();
          rawEvent.stopPropagation?.();
          if (isRedo) redo(editor);
          else undo(editor);
          return;
        }
      }

      const escapeMode = optionsRef.current?.exitOnEscape ?? 'escape';
      if (
        escapeMode !== false &&
        escapeMode !== 'none' &&
        rawEvent.key === 'Escape' &&
        !rawEvent.altKey &&
        !rawEvent.ctrlKey &&
        !rawEvent.metaKey &&
        !rawEvent.shiftKey
      ) {
        // native-override: Escape exits a foreign surface and returns focus to the owning editor
        rawEvent.preventDefault?.();
        rawEvent.stopPropagation?.();
        exit(typeof escapeMode === 'string' ? escapeMode : 'escape');
        return;
      }

      if (
        !isNativeText &&
        !isFromShadowRoot &&
        rawEvent.key &&
        rawEvent.key in FOREIGN_KEY_DIRS &&
        !rawEvent.altKey &&
        !rawEvent.ctrlKey &&
        !rawEvent.metaKey &&
        !rawEvent.shiftKey
      ) {
        exit(FOREIGN_KEY_DIRS[rawEvent.key]);
      }
    },
    [editor, exit, optionsRef]
  );

  const handleSurfaceKeyDownRef = useLatestRef(handleSurfaceKeyDown);
  const rootOption = options?.root;

  useEffect(() => {
    if (!isShadowRootOption(rootOption)) return undefined;
    const shadowRoot = rootOption;
    const hostEl =
      attachedEl ?? ref.current ?? (shadowRoot.host as HTMLElement | null);
    if (hostEl && shadowRoot.host === hostEl) {
      registerClosedShadowRoot(hostEl, shadowRoot);
    }
    const onShadowKeyDown = (rawEvent: Event) => {
      const keyEvent = rawEvent as KeyboardEvent;
      SHADOW_EVALUATED_EVENTS.add(keyEvent);
      handleSurfaceKeyDownRef.current(keyEvent, true);
    };
    shadowRoot.addEventListener('keydown', onShadowKeyDown);
    return () => {
      shadowRoot.removeEventListener('keydown', onShadowKeyDown);
    };
  }, [attachedEl, handleSurfaceKeyDownRef, rootOption]);

  const attach = useCallback((node: HTMLElement | null) => {
    ref.current = node;
    if (isShadowRootOption(optionsRef.current?.root)) {
      setAttachedEl((prev) => (prev === node ? prev : node));
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- optionsRef is a stable ref object
  }, []);

  return useMemo(
    () => ({
      attach,
      exit,
      focused,
      surfaceProps: {
        contentEditable: false as const,
        'data-editor-foreign-surface': 'true',
        'data-foreign-surface': 'foreign-widget',
        onBlur: (event?: {
          readonly currentTarget?: EventTarget | null;
          readonly relatedTarget?: EventTarget | null;
        }) => {
          const currentTarget = event?.currentTarget;
          const relatedTarget = event?.relatedTarget;
          if (
            currentTarget instanceof Node &&
            relatedTarget instanceof Node &&
            (currentTarget.contains(relatedTarget) ||
              nsContainsShadowAware(currentTarget, relatedTarget))
          ) {
            return;
          }
          setSurfaceFocus(false);
        },
        onFocus: () => setSurfaceFocus(true),
        onKeyDown: (event: {
          readonly altKey?: boolean;
          readonly code?: string;
          readonly composedPath?: () => EventTarget[];
          readonly ctrlKey?: boolean;
          readonly defaultPrevented?: boolean;
          readonly isComposing?: boolean;
          readonly key?: string;
          readonly keyCode?: number;
          readonly metaKey?: boolean;
          readonly nativeEvent?: KeyboardEvent;
          readonly preventDefault?: () => void;
          readonly shiftKey?: boolean;
          readonly stopPropagation?: () => void;
          readonly target?: EventTarget | null;
        }) => {
          const nativeEv = event?.nativeEvent ?? event;
          if (
            typeof Event !== 'undefined' &&
            nativeEv instanceof Event &&
            SHADOW_EVALUATED_EVENTS.has(nativeEv)
          ) {
            return;
          }
          handleSurfaceKeyDownRef.current(event, false);
        },
      },
    }),
    [attach, exit, focused, handleSurfaceKeyDownRef, setSurfaceFocus]
  );
}
