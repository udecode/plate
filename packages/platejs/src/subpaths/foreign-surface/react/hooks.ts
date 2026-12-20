import {
  useContext,
  useRef,
  useState,
  useCallback,
  useEffect,
  useMemo,
} from 'react';

import {
  type Editor as CoreEditor,
  type NodeKey,
  type Path,
  isElementNode,
  isTextNode,
  type Point,
  pathEquals,
  type Selection,
} from '../../../core';
import { clearDOMSelection, isComposingKeyEvent, isHotkey } from '../../../dom';
import { registerClosedShadowRoot } from '../../../dom/hotkeys';
import {
  type ElementContextValue,
  recordFocusedRootEditable,
  saveRootSelection,
  useOptionalEditor as useCoreOptionalEditor,
  ElementContext,
} from '../../../react';
import { writeSelectionToMountedEditable } from '../../../react/plate-view-lazy-shared';
import { getEditorHistoryPort } from '../../history/react/port';
import {
  setLastFocusedEditor,
  useLatestRef,
  EDITOR_DOM_RUNTIME,
} from '../../react/dom-state';
import { isNativeTextControlTarget } from '../../react/shortcuts';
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

export function resolveNodeKeyPath(
  editor: CoreEditor,
  rawKey: string | NodeKey | null | undefined
): Path | null {
  if (rawKey === null || rawKey === undefined) return null;
  try {
    const direct = editor.read.nodes.path(rawKey);
    if (direct && direct.length > 0) return direct;
  } catch {
    // fall through to linear key match
  }
  const keyStr = String(rawKey);
  for (const [node, path] of editor.read.nodes()) {
    if (path.length === 0) continue;
    const k = editor.read.key(node);
    if (k !== null && k !== undefined && String(k) === keyStr) {
      return path;
    }
  }
  return null;
}

export function resolveHostBlockPath(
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
      return editor.read.nodes.path(explicitAt) ?? null;
    }
    const hit = editor.read.nodes.get(explicitAt as any)?.[1];
    if (hit && hit.length > 0) return hit;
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
  for (let len = 1; len <= path.length; len += 1) {
    const ancPath = path.slice(0, len);
    const node = editor.read.node(ancPath);
    if (node && isElementNode(node) && editor.read.schema.isVoid(node)) {
      return ancPath;
    }
  }
  return null;
}

export function findAdjacentEditableExitPoint(
  editor: CoreEditor,
  path: Path,
  direction: 'backward' | 'forward'
): Point | null {
  let cursor = path;
  for (let step = 0; step < 64; step += 1) {
    const point =
      direction === 'backward'
        ? editor.read.points.before(cursor)
        : editor.read.points.after(cursor);
    if (!point) return null;
    const voidPath = isPathInsideVoid(editor, point.path);
    if (!voidPath) return point;
    if (pathEquals(voidPath, cursor)) return null;
    cursor = voidPath;
  }
  return null;
}

export function focusEditableWithSelection(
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
    recordFocusedRootEditable(editor, rootKey, editable);
    if (nextSel?.kind === 'node') {
      try {
        clearDOMSelection(editable.ownerDocument.getSelection());
      } catch {
        // ignore selection clear errors
      }
    }
  } else {
    editor.api?.dom?.focus?.();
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
      writeSelectionToMountedEditable(editor, rootKey, editable, nextSel);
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
          editor.api?.dom?.editable?.() ??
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
        const hotkeyEv = {
          altKey: rawEvent.altKey,
          code: rawEvent.code,
          ctrlKey: rawEvent.ctrlKey,
          key: rawEvent.key,
          metaKey: rawEvent.metaKey,
          shiftKey: rawEvent.shiftKey,
        };
        const isRedo =
          isHotkey('mod+shift+z', hotkeyEv) || isHotkey('mod+y', hotkeyEv);
        const isUndo = !isRedo && isHotkey('mod+z', hotkeyEv);
        if (isUndo || isRedo) {
          const port = getEditorHistoryPort(editor) as
            | (ReturnType<typeof getEditorHistoryPort> & {
                readonly pending?: () => 'redo' | 'undo' | null;
              })
            | undefined;
          if (port) {
            const canRun = isRedo
              ? (port.canRedo?.() ?? true)
              : (port.canUndo?.() ?? true);
            if (canRun) {
              // native-override: route foreign surface Mod+Z/Mod+Shift+Z to host editor history
              rawEvent.preventDefault?.();
              rawEvent.stopPropagation?.();
              if (isRedo) port.redo();
              else port.undo();
              return;
            }
          }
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
