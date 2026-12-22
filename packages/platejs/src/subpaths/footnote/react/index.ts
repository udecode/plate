import React, {
  type HTMLAttributes,
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
} from '../../../core';
import { clearDOMSelection, getMountedViewsForEditor } from '../../../dom';
import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
  clearPendingPagedFootnoteFocus,
  createPageFootnotesLens,
  footnotePageFlowIndex,
  type FootnotePluginState,
  formatFootnoteOrdinal,
  getPagedFootnoteHostEditor,
  getPagedFootnoteOrdinals,
  getPendingPagedFootnoteFocus,
  getProjectedFootnoteTarget,
  isPagedFootnoteHostActive,
  type PagedFootnoteRenderContext,
  paginationFlowSource,
  paginationFootnotesRenderer,
  registerPagedFootnoteHostLink,
  registerProjectedFootnoteTargets,
  setPendingPagedFootnoteFocus,
  subscribePagedFootnoteOrdinals,
} from '../../../features/footnote';
import type {
  LayoutIntrospector,
  PageLayoutPage,
  PagePlacedFootnote,
  PageRect,
  PageSectionSettings,
  PageSettings,
} from '../../../pagination';
import {
  type Editor,
  EditorContent,
  type EditorContentProps,
  EditorRoot,
  NavigationFeedbackPlugin,
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useModelEditor,
  useOptionalEditor,
} from '../../react';

const MAIN_ROOT_KEY = 'main';
const NOOP = () => {};
const NOOP_SUBSCRIBE = () => NOOP;

function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\\n\r\f]/gu, '\\$&');
}

function isLensEditorView(editor: Editor | null | undefined): boolean {
  if (!editor) return false;
  const opts = (
    editor as unknown as {
      readonly options?: { readonly lens?: unknown };
    }
  ).options;
  return Boolean(opts?.lens && opts.lens !== 'allow-all');
}

function unwrapModelEditorSafe(editor: Editor | null): Editor | null {
  let cur = editor;
  for (let depth = 0; depth < 16 && cur; depth += 1) {
    const parent = (cur as unknown as { readonly editor?: unknown }).editor;
    if (typeof parent === 'object' && parent !== null && parent !== cur) {
      cur = parent as Editor;
    } else {
      break;
    }
  }
  return cur;
}

function resolveFirstTextPath(editor: Editor, basePath: Path): Path {
  const node = editor.read.node(basePath);
  if (!isElementNode(node)) return basePath;
  let cur: ElementNode = node;
  const path = [...basePath];
  while (cur.children.length > 0) {
    const first = cur.children[0];
    path.push(0);
    if (!isElementNode(first)) return path;
    cur = first;
  }
  return path;
}

function extractNodeRef(node: ElementNode): string {
  if (typeof node.ref === 'string' && node.ref.trim().length > 0) {
    return node.ref;
  }
  if (
    typeof node.footnoteId === 'string' &&
    node.footnoteId.trim().length > 0
  ) {
    return node.footnoteId;
  }
  return '';
}

function isFootnoteDefinitionNode(node: unknown): node is ElementNode {
  return (
    isElementNode(node) &&
    (node.type === 'footnoteDefinition' || node.type === 'footnote_definition')
  );
}

const FootnoteHostContext = React.createContext<Editor | null>(null);

/** Return the enclosing paginated host editor when inside a projected page-bottom footnote band, or the current editor otherwise. */
export function useFootnoteHostEditor(): Editor {
  const editor = useEditor();
  const ctxHost = React.useContext(FootnoteHostContext);
  return ctxHost ?? getPagedFootnoteHostEditor(editor);
}

/** Resolve the visible DOM element for a footnote node key, preferring a projected page-bottom band when active. */
export function resolveFootnoteTargetDOMNode(
  editor: Editor,
  key: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  footnoteId: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  editorOrId: Editor | NodeKey | string,
  key?: NodeKey | string
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const isEditorArg =
    typeof editorOrId === 'object' &&
    editorOrId !== null &&
    'api' in editorOrId;
  if (isEditorArg && key !== undefined) {
    const hostEditor = getPagedFootnoteHostEditor(editorOrId);
    const projected = getProjectedFootnoteTarget(hostEditor, String(key));
    if (projected) {
      const projectedNode =
        projected.lensEditor.api?.dom?.resolveDOMNode?.(key);
      if (projectedNode instanceof HTMLElement) return projectedNode;
    }
    const resolved = hostEditor.api?.dom?.resolveDOMNode?.(key);
    if (resolved instanceof HTMLElement) return resolved;
  }
  const rawTarget = isEditorArg ? (key ?? '') : editorOrId;
  const targetId = String(rawTarget);
  if (!targetId) return null;
  const escaped = escapeCssAttrValue(targetId);
  return document.querySelector(`[data-footnote-def="${escaped}"]`);
}

type ExitingFootnoteBandState = {
  timer: ReturnType<typeof setTimeout> | null;
};

const EXITING_FOOTNOTE_BAND = new WeakMap<Editor, ExitingFootnoteBandState>();
const EXITING_FOOTNOTE_BAND_MS = 120;
const ACTIVE_PROJECTED_FOCUS_CLEANUPS = new WeakMap<Editor, Set<() => void>>();

function resolveFootnoteExitKey(editor: Editor): Editor {
  const host = getPagedFootnoteHostEditor(editor);
  return unwrapModelEditorSafe(host) ?? host;
}

function registerProjectedFocusCleanup(
  editor: Editor,
  cleanup: () => void
): () => void {
  const key = resolveFootnoteExitKey(editor);
  let set = ACTIVE_PROJECTED_FOCUS_CLEANUPS.get(key);
  if (!set) {
    set = new Set();
    ACTIVE_PROJECTED_FOCUS_CLEANUPS.set(key, set);
  }
  set.add(cleanup);
  return () => {
    set.delete(cleanup);
    if (set.size === 0) ACTIVE_PROJECTED_FOCUS_CLEANUPS.delete(key);
  };
}

function cancelActiveProjectedFocusCleanups(editor: Editor): void {
  const key = resolveFootnoteExitKey(editor);
  const set = ACTIVE_PROJECTED_FOCUS_CLEANUPS.get(key);
  if (!set) return;
  for (const cleanup of [...set]) {
    cleanup();
  }
}

function isExitingFootnoteBand(editor: Editor): boolean {
  return EXITING_FOOTNOTE_BAND.has(resolveFootnoteExitKey(editor));
}

function clearExitingFootnoteBand(editor: Editor): void {
  const key = resolveFootnoteExitKey(editor);
  const existing = EXITING_FOOTNOTE_BAND.get(key);
  if (existing?.timer !== null && existing?.timer !== undefined) {
    clearTimeout(existing.timer);
  }
  EXITING_FOOTNOTE_BAND.delete(key);
}

function markExitingFootnoteBand(editor: Editor): void {
  const key = resolveFootnoteExitKey(editor);
  cancelActiveProjectedFocusCleanups(key);
  clearExitingFootnoteBand(key);
  const state: ExitingFootnoteBandState = { timer: null };
  EXITING_FOOTNOTE_BAND.set(key, state);

  const scheduleClear = () => {
    state.timer = setTimeout(() => {
      if (EXITING_FOOTNOTE_BAND.get(key) === state) {
        EXITING_FOOTNOTE_BAND.delete(key);
      }
    }, EXITING_FOOTNOTE_BAND_MS);
  };

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (EXITING_FOOTNOTE_BAND.get(key) !== state) return;
      scheduleClear();
    });
  } else {
    scheduleClear();
  }
}

function blurActiveProjectedFootnoteBand(): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  const band = active.closest('[data-slot="page-footnotes"]');
  if (!band) return;

  const domSel = active.ownerDocument.getSelection?.();
  if (
    domSel &&
    domSel.rangeCount > 0 &&
    ((domSel.anchorNode && band.contains(domSel.anchorNode)) ||
      (domSel.focusNode && band.contains(domSel.focusNode)))
  ) {
    clearDOMSelection(domSel);
  }
  active.blur();
}

function mountedFootnoteView(editor: Editor) {
  const views = getMountedViewsForEditor(editor);
  const own = views.find((view) => view.editor === editor);
  if (own) return own;
  if (!('options' in editor)) return undefined;
  return views.find((view) => view.editable === editor.api.dom.editable());
}

function isFootnoteHostReadOnly(
  hostEditor: Editor,
  explicitReadOnly?: boolean
): boolean {
  if (explicitReadOnly === true) return true;
  if (
    hostEditor.read.view?.isReadOnly?.() ||
    hostEditor.read.view?.isViewing?.()
  ) {
    return true;
  }
  const editable =
    (hostEditor.api?.dom?.editable?.() as HTMLElement | null | undefined) ??
    hostEditor.api?.dom?.root?.();
  return Boolean(
    editable &&
    typeof editable.getAttribute === 'function' &&
    (editable.getAttribute('aria-readonly') === 'true' ||
      editable.getAttribute('contenteditable') === 'false' ||
      editable.contentEditable === 'false')
  );
}

type IntraDefinitionSelection = Readonly<{
  anchorOffset: number;
  anchorTail: readonly number[];
  focusOffset: number;
  focusTail: readonly number[];
}>;

const resolveHostSelectionInDefinition = (
  hostEditor: Editor,
  definitionKey: string
): IntraDefinitionSelection | null => {
  const hostEditable =
    (hostEditor.api?.dom?.editable?.() as HTMLElement | null | undefined) ??
    hostEditor.api?.dom?.root?.();
  const activeEl = hostEditable?.ownerDocument.activeElement;

  if (!hostEditable || !activeEl || !hostEditable.contains(activeEl)) {
    return null;
  }

  const selection = hostEditor.read.selection();
  if (!selection || selection.kind !== 'text') return null;

  const anchorTop = selection.anchor.path[0];
  const focusTop = selection.focus.path[0];
  if (anchorTop === undefined || anchorTop !== focusTop) return null;

  const rawTopKey = hostEditor.read.key([anchorTop]);
  const topKey =
    rawTopKey === null || rawTopKey === undefined ? null : String(rawTopKey);
  if (topKey !== definitionKey) return null;

  return {
    anchorOffset: selection.anchor.offset,
    anchorTail: selection.anchor.path.slice(1),
    focusOffset: selection.focus.offset,
    focusTail: selection.focus.path.slice(1),
  };
};

interface HostSuppressState {
  activeDepth: number;
  prevSuppress: boolean | undefined;
}

interface HostProjectedState {
  activeDepth: number;
  prevProjected: unknown;
}

const HOST_SUPPRESS_STATES = new WeakMap<HTMLElement, HostSuppressState>();
const HOST_PROJECTED_STATES = new WeakMap<object, HostProjectedState>();

const acquireHostSelectionExportSuppression = (
  hostEditor: Editor,
  lensEditor: Editor | null
): (() => void) => {
  const hostEditable =
    (hostEditor.api?.dom?.editable?.() as HTMLElement | null | undefined) ??
    hostEditor.api?.dom?.root?.() ??
    null;
  const hostSuppressEl:
    | (HTMLElement & { __edVirtualHideSuppress?: boolean })
    | null = hostEditable;
  let suppressState: HostSuppressState | null = null;
  if (hostSuppressEl) {
    suppressState = HOST_SUPPRESS_STATES.get(hostSuppressEl) ?? {
      activeDepth: 0,
      prevSuppress: hostSuppressEl.__edVirtualHideSuppress,
    };
    suppressState.activeDepth += 1;
    HOST_SUPPRESS_STATES.set(hostSuppressEl, suppressState);
    hostSuppressEl.__edVirtualHideSuppress = true;
  }

  const guardHostProjected = hostEditor !== lensEditor;
  const hostProjectedTarget = hostEditor as unknown as {
    __projectedViewSelection?: unknown;
  };
  let projectedState: HostProjectedState | null = null;
  if (guardHostProjected) {
    projectedState = HOST_PROJECTED_STATES.get(hostEditor) ?? {
      activeDepth: 0,
      prevProjected: hostProjectedTarget.__projectedViewSelection,
    };
    projectedState.activeDepth += 1;
    HOST_PROJECTED_STATES.set(hostEditor, projectedState);
    hostProjectedTarget.__projectedViewSelection = {
      owner: 'footnote:focus-definition',
    };
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (hostSuppressEl && suppressState) {
      suppressState.activeDepth -= 1;
      if (suppressState.activeDepth <= 0) {
        hostSuppressEl.__edVirtualHideSuppress = suppressState.prevSuppress;
        HOST_SUPPRESS_STATES.delete(hostSuppressEl);
      }
    }
    if (guardHostProjected && projectedState) {
      projectedState.activeDepth -= 1;
      if (projectedState.activeDepth <= 0) {
        hostProjectedTarget.__projectedViewSelection =
          projectedState.prevProjected;
        HOST_PROJECTED_STATES.delete(hostEditor);
      }
    }
  };
};

const withSuppressedHostSelectionExport = <T>(
  hostEditor: Editor,
  lensEditor: Editor | null,
  fn: () => T
): T => {
  const release = acquireHostSelectionExportSuppression(hostEditor, lensEditor);
  try {
    return fn();
  } finally {
    release();
  }
};

const focusProjectedDefinition = (
  lensEditor: Editor,
  ref: string,
  definitionKey: string,
  readOnly: boolean,
  containerEl: HTMLElement | null,
  preservedSelection: IntraDefinitionSelection | null = null
): boolean => {
  const lensDomRoot =
    lensEditor.api?.dom?.root?.() ?? lensEditor.api?.dom?.editable?.();
  if (!lensDomRoot) return false;

  const entry = lensEditor.plugin(BaseFootnotePlugin).api.definition({ ref });
  if (!entry) return false;

  const [, defPath] = entry;

  if (!readOnly) {
    const hostEditor = getPagedFootnoteHostEditor(lensEditor);
    const applyLensFocus = () => {
      lensEditor.api?.dom?.focus?.();
    };
    const releaseSuppression = acquireHostSelectionExportSuppression(
      hostEditor,
      lensEditor
    );
    let committed = false;
    try {
      committed = (() => {
        applyLensFocus();

        const lensTopIndex = defPath[0];
        let selected = false;

        if (preservedSelection && lensTopIndex !== undefined) {
          const anchorPath: Path = [
            lensTopIndex,
            ...preservedSelection.anchorTail,
          ];
          const focusPath: Path = [
            lensTopIndex,
            ...preservedSelection.focusTail,
          ];
          const anchorNode = lensEditor.read.node(anchorPath);
          const focusNode = lensEditor.read.node(focusPath);

          if (
            isTextNode(anchorNode) &&
            preservedSelection.anchorOffset <= anchorNode.text.length &&
            isTextNode(focusNode) &&
            preservedSelection.focusOffset <= focusNode.text.length
          ) {
            const commit = lensEditor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: {
                    offset: preservedSelection.anchorOffset,
                    path: anchorPath,
                  },
                  focus: {
                    offset: preservedSelection.focusOffset,
                    path: focusPath,
                  },
                  kind: 'text',
                });
              },
              { origin: 'footnote:focus-definition', save: false }
            );
            selected = commit !== null;
          }
        }

        if (!selected) {
          const textPath = resolveFirstTextPath(lensEditor, defPath);
          const commit = lensEditor.tx(
            (tx) => {
              tx.setSelection({
                anchor: { offset: 0, path: textPath },
                focus: { offset: 0, path: textPath },
                kind: 'text',
              });
            },
            { origin: 'footnote:focus-definition', save: false }
          );
          if (commit === null) {
            const curSel = lensEditor.read.selection();
            const alreadyAtTarget =
              curSel?.kind === 'text' &&
              curSel.anchor.offset === 0 &&
              curSel.focus.offset === 0 &&
              curSel.anchor.path.length === textPath.length &&
              curSel.focus.path.length === textPath.length &&
              curSel.anchor.path.every((seg, i) => seg === textPath[i]) &&
              curSel.focus.path.every((seg, i) => seg === textPath[i]);
            if (!alreadyAtTarget) return false;
          }
        }

        return true;
      })();
    } catch (error) {
      releaseSuppression();
      throw error;
    }
    if (!committed) {
      releaseSuppression();
      return false;
    }

    const lensEditable =
      (lensEditor.api?.dom?.editable?.() as HTMLElement | null | undefined) ??
      (lensDomRoot instanceof HTMLElement ? lensDomRoot : null);
    const ownerDoc = lensEditable?.ownerDocument;
    const ownerWin = ownerDoc?.defaultView;
    if (
      lensEditable &&
      ownerDoc &&
      ownerDoc.activeElement !== lensEditable &&
      !lensEditable.contains(ownerDoc.activeElement)
    ) {
      applyLensFocus();
    }
    if (lensEditable && ownerDoc && ownerWin) {
      const hostEditable =
        (hostEditor.api?.dom?.editable?.() as HTMLElement | null | undefined) ??
        hostEditor.api?.dom?.root?.() ??
        null;
      let disarmed = false;
      let cancelled = false;
      let releaseFallbackTimer: ReturnType<
        typeof globalThis.setTimeout
      > | null = null;
      let unregisterCleanup: (() => void) | null = null;
      const finishSuppression = () => {
        unregisterCleanup?.();
        unregisterCleanup = null;
        if (releaseFallbackTimer !== null) {
          globalThis.clearTimeout(releaseFallbackTimer);
          releaseFallbackTimer = null;
        }
        releaseSuppression();
      };
      const disarmListeners = () => {
        if (disarmed) return;
        disarmed = true;
        ownerWin.removeEventListener('mousedown', onNewPointer, true);
        ownerWin.removeEventListener('mouseup', onPointerDone, true);
        ownerWin.removeEventListener('click', onPointerDone, true);
        globalThis.clearTimeout(cleanupTimer);
      };
      const cleanup = (releaseNow = true) => {
        disarmListeners();
        if (releaseNow) {
          cancelled = true;
          finishSuppression();
        }
      };
      const onNewPointer = () => cleanup(true);
      const refocusIfStolen = () => {
        if (
          cancelled ||
          !lensEditable.isConnected ||
          isExitingFootnoteBand(hostEditor)
        ) {
          cleanup(true);
          return;
        }
        const active = ownerDoc.activeElement;
        if (active === lensEditable || lensEditable.contains(active)) return;
        if (
          active === null ||
          active === ownerDoc.body ||
          active === ownerDoc.documentElement ||
          (hostEditable !== null &&
            (active === hostEditable || hostEditable.contains(active)))
        ) {
          applyLensFocus();
        }
      };
      const onPointerDone = () => {
        cleanup(false);
        releaseFallbackTimer = globalThis.setTimeout(() => {
          releaseFallbackTimer = null;
          finishSuppression();
        }, 100);
        queueMicrotask(() => {
          refocusIfStolen();
          ownerWin.requestAnimationFrame(() => {
            finishSuppression();
          });
        });
      };
      const cleanupTimer = globalThis.setTimeout(() => cleanup(true), 400);
      unregisterCleanup = registerProjectedFocusCleanup(hostEditor, () =>
        cleanup(true)
      );
      ownerWin.addEventListener('mousedown', onNewPointer, {
        capture: true,
        once: true,
      });
      ownerWin.addEventListener('mouseup', onPointerDone, {
        capture: true,
        once: true,
      });
      ownerWin.addEventListener('click', onPointerDone, {
        capture: true,
        once: true,
      });
      ownerWin.requestAnimationFrame(refocusIfStolen);
    } else {
      releaseSuppression();
    }
  }

  const definitionNodeKey = definitionKey as NodeKey;
  const domNode =
    (lensEditor.api?.dom?.resolveDOMNode?.(definitionNodeKey) as
      | HTMLElement
      | null
      | undefined) ??
    (lensEditor.api?.dom?.resolveDOMNode?.(defPath) as
      | HTMLElement
      | null
      | undefined) ??
    containerEl;

  if (domNode && typeof domNode.scrollIntoView === 'function') {
    domNode.scrollIntoView({ block: 'nearest' });
  } else {
    lensEditor.api?.dom?.scrollIntoView?.(defPath);
  }

  const navigation = lensEditor.plugin(NavigationFeedbackPlugin);
  if (
    navigation.installed &&
    typeof navigation.api?.flashTarget === 'function'
  ) {
    navigation.api.flashTarget({ key: definitionNodeKey, path: defPath });
  }

  return true;
};

type PagedFootnoteEntry = Readonly<{
  blockIndex: number;
  definitionKey: string;
  ref: string;
}>;

const samePagedEntries = (
  left: readonly PagedFootnoteEntry[],
  right: readonly PagedFootnoteEntry[]
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].blockIndex !== right[i].blockIndex ||
      left[i].definitionKey !== right[i].definitionKey ||
      left[i].ref !== right[i].ref
    ) {
      return false;
    }
  }
  return true;
};

function PagedFootnoteLensBridge({
  containerRef,
  entries,
  hostEditor,
  readOnly,
}: Readonly<{
  containerRef: React.RefObject<HTMLElement | null>;
  entries: readonly PagedFootnoteEntry[];
  hostEditor: Editor;
  readOnly: boolean;
}>): null {
  const lensEditor = useEditor();
  const entriesSignature = entries
    .map((entry) => `${entry.definitionKey}:${entry.ref}`)
    .join('\0');

  useLayoutEffect(() => {
    const definitionKeys = entries.map((entry) => entry.definitionKey);
    const refByKey = new Map(
      entries.map((entry) => [entry.definitionKey, entry.ref] as const)
    );
    const keySet = new Set(definitionKeys);

    const unlinkHost = registerPagedFootnoteHostLink(lensEditor, hostEditor);
    const unregisterTargets = registerProjectedFootnoteTargets(
      hostEditor,
      lensEditor,
      definitionKeys,
      containerRef.current
    );

    let handingOff = false;

    const handoffHostSelectionIfNeeded = () => {
      if (readOnly || handingOff || isExitingFootnoteBand(hostEditor)) return;
      const hostEditable =
        (hostEditor.api?.dom?.editable?.() as HTMLElement | null | undefined) ??
        hostEditor.api?.dom?.root?.();
      const activeEl = hostEditable?.ownerDocument.activeElement;

      if (!hostEditable || !activeEl || !hostEditable.contains(activeEl)) {
        return;
      }

      const selection = hostEditor.read.selection();
      if (!selection || selection.kind !== 'text') return;

      const topIndex = selection.anchor.path[0];
      if (topIndex === undefined) return;

      const rawTopKey = hostEditor.read.key([topIndex]);
      const topKey =
        rawTopKey === null || rawTopKey === undefined
          ? null
          : String(rawTopKey);
      if (!topKey || !keySet.has(topKey)) return;

      const ref = refByKey.get(topKey);
      if (!ref) return;

      handingOff = true;
      try {
        focusProjectedDefinition(
          lensEditor,
          ref,
          topKey,
          false,
          containerRef.current,
          selection.focus.path[0] === topIndex
            ? {
                anchorOffset: selection.anchor.offset,
                anchorTail: selection.anchor.path.slice(1),
                focusOffset: selection.focus.offset,
                focusTail: selection.focus.path.slice(1),
              }
            : null
        );
      } finally {
        handingOff = false;
      }
    };

    const pending = getPendingPagedFootnoteFocus(hostEditor, keySet);
    if (pending) {
      if (
        focusProjectedDefinition(
          lensEditor,
          pending.ref,
          pending.definitionKey,
          pending.readOnly,
          containerRef.current,
          resolveHostSelectionInDefinition(hostEditor, pending.definitionKey)
        )
      ) {
        clearPendingPagedFootnoteFocus(hostEditor, pending);
      }
    } else {
      handoffHostSelectionIfNeeded();
    }

    const unsubCommit = hostEditor.subscribe((commit) => {
      if (
        commit.meta?.origin === 'footnote:focus-definition' ||
        commit.meta?.origin === 'footnote:focus-reference' ||
        isExitingFootnoteBand(hostEditor)
      ) {
        return;
      }
      if (!commit.selectionChanged && !commit.docChanged) return;
      handoffHostSelectionIfNeeded();
    });

    return () => {
      unsubCommit();
      unregisterTargets();
      unlinkHost();
    };
  }, [
    containerRef,
    entries,
    entriesSignature,
    hostEditor,
    lensEditor,
    readOnly,
  ]);

  return null;
}

function PagedFootnoteRun({
  containerRef,
  editorClassName,
  entries,
  hostEditor,
  hostRoot,
  modelEditor,
  pageIndex,
  readOnly,
  runIndex,
}: Readonly<{
  containerRef: React.RefObject<HTMLElement | null>;
  editorClassName?: string;
  entries: readonly PagedFootnoteEntry[];
  hostEditor: Editor;
  hostRoot: string;
  modelEditor: Editor;
  pageIndex: number;
  readOnly: boolean;
  runIndex: number;
}>): ReactElement {
  const refsKey = entries.map((entry) => entry.ref).join('\0');
  const lens = useMemo(
    () =>
      createPageFootnotesLens(refsKey ? refsKey.split('\0') : [], {
        name: `footnote:page:${pageIndex}:${runIndex}:${refsKey}`,
        readOnly,
        root: hostRoot,
      }),
    [hostRoot, pageIndex, readOnly, refsKey, runIndex]
  );

  return React.createElement(
    EditorRoot,
    {
      editor: modelEditor,
      lens,
      readOnly,
    },
    React.createElement(EditorContent, {
      'aria-label': `Page ${pageIndex + 1} footnotes`,
      className: editorClassName,
      'data-slot': 'page-footnotes-editor',
      onMouseDown: (event: React.MouseEvent) => event.stopPropagation(),
      onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
      readOnly,
      root: hostRoot === MAIN_ROOT_KEY ? undefined : hostRoot,
      style: editorClassName ? undefined : { outline: 'none' },
    } as EditorContentProps),
    // Render after EditorContent so lensEditor.api.dom.root() is mounted before the bridge layout effect hands off focus.
    React.createElement(PagedFootnoteLensBridge, {
      containerRef,
      entries,
      hostEditor,
      readOnly,
    })
  );
}

/** Props for `PagedFootnotesBand`, the live page-bottom footnote band rendered above each page footer. */
export interface PagedFootnotesBandProps extends Omit<
  HTMLAttributes<HTMLElement>,
  'children'
> {
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly dividerClassName?: string;
  readonly editorClassName?: string;
  readonly footnotes?: readonly PagePlacedFootnote[];
  readonly introspector?: LayoutIntrospector;
  readonly page?: PageLayoutPage;
  readonly pageCount?: number;
  readonly pageIndex?: number;
  readonly rect?: PageRect;
  readonly section?: PageSectionSettings;
  readonly sectionIndex?: number;
  readonly sectionPageIndex?: number;
  readonly settings?: PageSettings;
}

/**
 * Live page-bottom footnote band projecting one paginated page's cited
 * `footnoteDefinition` blocks via a writable `EditorLens` without changing
 * the stored document schema.
 */
export function PagedFootnotesBand({
  children,
  className,
  dividerClassName,
  editorClassName,
  footnotes,
  introspector: _introspector,
  page,
  pageCount: _pageCount,
  pageIndex,
  rect: _rect,
  section: _section,
  sectionIndex: _sectionIndex,
  sectionPageIndex: _sectionPageIndex,
  settings: _settings,
  style,
  ...props
}: PagedFootnotesBandProps): ReactElement | null {
  const hostEditor = useEditor();
  const modelEditor = useModelEditor();
  const readOnly = useEditorReadOnly();
  const containerRef = useRef<HTMLElement | null>(null);
  const items = footnotes ?? page?.footnotes ?? [];
  const resolvedPageIndex = pageIndex ?? page?.index ?? 0;

  const hostRoot = useEditorSelector(
    hostEditor,
    (current) => current.read.view.root() ?? MAIN_ROOT_KEY,
    { dependsOn: ['state'] }
  );

  const entries = useEditorSelector(
    hostEditor,
    (current): readonly PagedFootnoteEntry[] => {
      if (items.length === 0) return [];
      const topChildren = current.read.children();
      const byKey = new Map<string, { blockIndex: number; ref: string }>();
      const byRef = new Map<string, { blockIndex: number; key: string }>();

      for (let i = 0; i < topChildren.length; i += 1) {
        const child = topChildren[i];
        if (!isFootnoteDefinitionNode(child)) continue;
        const ref = extractNodeRef(child);
        if (!ref) continue;
        const rawKey = current.read.key(child);
        if (rawKey === null || rawKey === undefined) continue;
        const key = String(rawKey);
        if (!key) continue;
        byKey.set(key, { blockIndex: i, ref });
        if (!byRef.has(ref)) {
          byRef.set(ref, { blockIndex: i, key });
        }
      }

      const resolved: PagedFootnoteEntry[] = [];
      const seen = new Set<string>();

      for (const item of items) {
        const raw = item as { readonly id?: string; readonly ref?: string };
        const lookupKey = raw.id ?? '';
        const matchedByKey = lookupKey ? byKey.get(lookupKey) : undefined;
        if (matchedByKey && !seen.has(lookupKey)) {
          seen.add(lookupKey);
          resolved.push({
            blockIndex: matchedByKey.blockIndex,
            definitionKey: lookupKey,
            ref: matchedByKey.ref,
          });
          continue;
        }
        const refCandidate = raw.ref ?? lookupKey;
        const matchedByRef = refCandidate ? byRef.get(refCandidate) : undefined;
        if (matchedByRef && !seen.has(matchedByRef.key)) {
          seen.add(matchedByRef.key);
          resolved.push({
            blockIndex: matchedByRef.blockIndex,
            definitionKey: matchedByRef.key,
            ref: refCandidate,
          });
        }
      }

      return resolved;
    },
    { dependsOn: ['document'], equalityFn: samePagedEntries }
  );

  const runs = useMemo<ReadonlyArray<readonly PagedFootnoteEntry[]>>(
    () => (entries.length > 0 ? [entries] : []),
    [entries]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing
      ) {
        return;
      }

      // native-override: Escape exits projected footnote band back to the body citation
      event.preventDefault();
      event.stopPropagation();

      const activeRef =
        entries.find((entry) => {
          const projected = getProjectedFootnoteTarget(
            hostEditor,
            entry.definitionKey
          );
          const sel = projected?.lensEditor.read.selection();
          const topIndex =
            sel && sel.kind === 'text' ? sel.anchor.path[0] : undefined;
          const block =
            topIndex !== undefined
              ? projected?.lensEditor.read.node([topIndex])
              : undefined;
          return (
            isFootnoteDefinitionNode(block) &&
            extractNodeRef(block) === entry.ref
          );
        })?.ref ?? entries[0]?.ref;

      if (
        !activeRef ||
        !hostEditor
          .plugin(FootnotePlugin)
          .api.focusReference({ ref: activeRef })
      ) {
        markExitingFootnoteBand(hostEditor);
        blurActiveProjectedFootnoteBand();
        hostEditor.api?.dom?.focus?.();
      }
    };

    el.addEventListener('keydown', handleKeyDown);
    return () => {
      el.removeEventListener('keydown', handleKeyDown);
    };
  }, [entries, hostEditor]);

  if (entries.length === 0) return null;

  return React.createElement(
    'aside',
    {
      ...props,
      'aria-label': `Page ${resolvedPageIndex + 1} footnotes`,
      className,
      'data-page-index': resolvedPageIndex,
      'data-slot': 'page-footnotes',
      ref: containerRef,
      style: className
        ? style
        : {
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            ...style,
          },
    },
    React.createElement('div', {
      'aria-hidden': 'true',
      className: dividerClassName,
      'data-slot': 'page-footnotes-divider',
      style: dividerClassName
        ? undefined
        : {
            borderTop: '1px solid var(--border, rgba(0, 0, 0, 0.16))',
            marginBottom: 6,
            marginTop: 5,
            maxWidth: 160,
            width: '33%',
          },
    }),
    React.createElement(
      FootnoteHostContext.Provider,
      { value: hostEditor },
      runs.map((runEntries, runIndex) =>
        React.createElement(PagedFootnoteRun, {
          containerRef,
          editorClassName,
          entries: runEntries,
          hostEditor,
          hostRoot,
          key: runEntries.map((entry) => entry.definitionKey).join('\0'),
          modelEditor,
          pageIndex: resolvedPageIndex,
          readOnly,
          runIndex,
        })
      ),
      children
    )
  );
}

const renderDefaultPagedFootnotes = (props: PagedFootnoteRenderContext) =>
  React.createElement(PagedFootnotesBand, props);

type FootnoteReactApi = {
  readonly focusDefinition: (input: {
    readonly readOnly?: boolean;
    readonly ref: string;
  }) => boolean;
  readonly focusReference: (input: {
    readonly index?: number;
    readonly readOnly?: boolean;
    readonly ref: string;
  }) => boolean;
};

const ReactFootnoteBase = BaseFootnotePlugin.extend<
  Record<never, never>,
  Record<never, never>,
  FootnoteReactApi,
  FootnotePluginState
>({
  api: ({ editor }): FootnoteReactApi => ({
    focusDefinition: ({
      readOnly: explicitReadOnly,
      ref,
    }: {
      readonly readOnly?: boolean;
      readonly ref: string;
    }): boolean => {
      if (!ref) return false;
      const hostEditor = getPagedFootnoteHostEditor(editor);
      const mount = mountedFootnoteView(hostEditor);
      if (!mount) return false;

      clearExitingFootnoteBand(hostEditor);

      const defEntry = hostEditor
        .plugin(BaseFootnotePlugin)
        .api.definition({ ref });
      if (!defEntry) return false;

      const [, defPath] = defEntry;
      const isReadOnly = isFootnoteHostReadOnly(hostEditor, explicitReadOnly);
      const rawDefKey = hostEditor.read.key(defPath);
      const defKey =
        rawDefKey === null || rawDefKey === undefined
          ? null
          : String(rawDefKey);

      if (defKey) {
        const projected = getProjectedFootnoteTarget(hostEditor, defKey);
        if (projected) {
          return focusProjectedDefinition(
            projected.lensEditor,
            ref,
            defKey,
            isReadOnly,
            (projected.containerEl as HTMLElement | null) ?? null
          );
        }

        if (
          isPagedFootnoteHostActive(hostEditor) &&
          hostEditor.plugin(BaseFootnotePlugin).api.references({ ref }).length >
            0
        ) {
          setPendingPagedFootnoteFocus(hostEditor, {
            definitionKey: defKey,
            readOnly: isReadOnly,
            ref,
          });
          if (!isReadOnly) {
            const textPath = resolveFirstTextPath(hostEditor, defPath);
            withSuppressedHostSelectionExport(hostEditor, null, () => {
              hostEditor.tx(
                (tx) => {
                  tx.setSelection({
                    anchor: { offset: 0, path: textPath },
                    focus: { offset: 0, path: textPath },
                    kind: 'text',
                  });
                },
                { origin: 'footnote:focus-definition', save: false }
              );
            });
          }
          return true;
        }
      }

      if (!isReadOnly) {
        const textPath = resolveFirstTextPath(hostEditor, defPath);
        const commit = hostEditor.tx(
          (tx) => {
            tx.setSelection({
              anchor: { offset: 0, path: textPath },
              focus: { offset: 0, path: textPath },
              kind: 'text',
            });
          },
          { origin: 'footnote:focus-definition', save: false }
        );
        if (commit === null) return false;
      }

      if (!isReadOnly) hostEditor.api.dom.focus();
      if (mount.reveal) {
        mount.reveal(
          { path: resolveFirstTextPath(hostEditor, defPath), offset: 0 },
          {
            behavior: 'instant',
            block: 'center',
            scrollMode: 'if-needed',
          }
        );
      }

      const nav = hostEditor.plugin(NavigationFeedbackPlugin);
      if (
        nav.installed &&
        nav.options.enabled !== false &&
        typeof nav.api?.flashTarget === 'function'
      ) {
        nav.api.flashTarget({
          ...(defKey !== null && defKey !== undefined ? { key: defKey } : {}),
          path: defPath,
        });
      }

      return true;
    },
    focusReference: ({
      index = 0,
      readOnly: explicitReadOnly,
      ref,
    }: {
      readonly index?: number;
      readonly readOnly?: boolean;
      readonly ref: string;
    }): boolean => {
      if (!ref) return false;
      const hostEditor = getPagedFootnoteHostEditor(editor);
      const mount = mountedFootnoteView(hostEditor);
      if (!mount) return false;

      const refs = hostEditor
        .plugin(BaseFootnotePlugin)
        .api.references({ ref });
      const target = refs[index] ?? refs[0];
      if (!target) return false;

      const [, refPath] = target;
      const isReadOnly = isFootnoteHostReadOnly(hostEditor, explicitReadOnly);

      markExitingFootnoteBand(hostEditor);
      blurActiveProjectedFootnoteBand();

      if (!isReadOnly) {
        const parentPath = refPath.slice(0, -1);
        const refIdx = refPath.at(-1) ?? 0;
        const afterPath = [...parentPath, refIdx + 1];
        const afterNode = hostEditor.read.node(afterPath);
        hostEditor.tx(
          (tx) => {
            if (afterNode && !isElementNode(afterNode)) {
              tx.setSelection({
                anchor: { offset: 0, path: afterPath },
                focus: { offset: 0, path: afterPath },
                kind: 'text',
              });
            } else {
              tx.setSelection({ kind: 'node', paths: [refPath] });
            }
          },
          { origin: 'footnote:focus-reference', save: false }
        );
      }

      if (!isReadOnly) hostEditor.api.dom.focus();
      if (mount.reveal) {
        mount.reveal(
          { path: resolveFirstTextPath(hostEditor, refPath), offset: 0 },
          {
            behavior: 'instant',
            block: 'center',
            scrollMode: 'if-needed',
          }
        );
      }

      const nav = hostEditor.plugin(NavigationFeedbackPlugin);
      if (
        nav.installed &&
        nav.options.enabled !== false &&
        typeof nav.api?.flashTarget === 'function'
      ) {
        const key = hostEditor.read.key(refPath);
        nav.api.flashTarget({
          ...(key !== null && key !== undefined ? { key } : {}),
          path: refPath,
        });
      }

      return true;
    },
  }),
  contributions: [
    paginationFlowSource.of(footnotePageFlowIndex),
    paginationFootnotesRenderer.of(renderDefaultPagedFootnotes),
  ],
  shortcuts: {
    exitDefinition: {
      handler: ({ editor }): boolean => {
        if (
          editor.read.view?.isReadOnly?.() ||
          editor.read.view?.isViewing?.()
        ) {
          return false;
        }
        if (
          isLensEditorView(editor) ||
          getPagedFootnoteHostEditor(editor) !== editor
        ) {
          return false;
        }
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text' || sel.anchor.path.length === 0) {
          return false;
        }
        const topNode = editor.read.node([sel.anchor.path[0]]);
        if (!isFootnoteDefinitionNode(topNode)) {
          return false;
        }
        const ref = extractNodeRef(topNode);
        if (!ref) return false;
        const fn = editor.plugin(ReactFootnoteBase);
        return Boolean(fn.api?.focusReference?.({ ref }));
      },
      keys: 'escape',
      priority: -10,
    },
    insert: {
      handler: ({ editor }): boolean => {
        if (
          editor.read.view?.isReadOnly?.() ||
          editor.read.view?.isViewing?.()
        ) {
          return false;
        }
        if (
          isLensEditorView(editor) ||
          getPagedFootnoteHostEditor(editor) !== editor
        ) {
          return false;
        }
        if (!editor.read.selection()) return false;
        const fn = editor.plugin(ReactFootnoteBase);
        const nextRef = fn.api?.nextRef?.();
        if (!nextRef) return false;
        const inserted = fn.do?.insert?.({
          focusDefinition: false,
          ref: nextRef,
        });
        if (!inserted) return false;
        if (!fn.api?.definition?.({ ref: nextRef })) {
          return false;
        }
        fn.api?.focusDefinition?.({ ref: nextRef });
        return true;
      },
      keys: ['mod+alt+keyf', 'mod+alt+f'],
    },
  },
});

/** Configuration options for the React footnote plugin. */
export interface FootnoteReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<FootnotePluginState>;
}

/** Typed plugin handle for the React footnote plugin. */
export type FootnoteReactPluginHandle = Omit<
  ReactPluginHandle<typeof ReactFootnoteBase>,
  'configure'
> & {
  readonly __nodeType?: (typeof ReactFootnoteBase)['__nodeType'];
  readonly base: typeof ReactFootnoteBase;
  readonly configure: (
    config: FootnoteReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof ReactFootnoteBase>['configure']>;
  readonly defaultOptions: (typeof ReactFootnoteBase)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof ReactFootnoteBase>['extend'];
  readonly key: (typeof ReactFootnoteBase)['key'];
  readonly name: (typeof ReactFootnoteBase)['key'];
  readonly of: (typeof ReactFootnoteBase)['of'];
  readonly spec: (typeof ReactFootnoteBase)['spec'];
};

/** React plugin for inline footnote reference markers. */
export const FootnotePlugin: FootnoteReactPluginHandle =
  toReactPlugin(ReactFootnoteBase);
/** React plugin for footnote definition blocks. */
export const FootnoteDefinitionPlugin = toReactPlugin(
  BaseFootnoteDefinitionPlugin
);

function computeFootnoteLabel(
  hostEditor: Editor | null,
  documentEditor: Editor | null,
  ref: string
): string {
  if (!ref) return '';
  if (documentEditor) {
    try {
      const plugin = documentEditor.plugin(BaseFootnotePlugin);
      const state = plugin.store?.get?.() as
        | Partial<FootnotePluginState>
        | undefined;
      const numbering = state?.numbering ?? 'document';
      const numberingFormat = state?.numberingFormat ?? 'decimal';

      if (numbering === 'literal') return ref;

      if (numbering === 'page' && hostEditor) {
        const pagedOrdinals = getPagedFootnoteOrdinals(hostEditor);
        if (pagedOrdinals !== null) {
          const canonicalDef = plugin.api.definition({ ref });
          if (canonicalDef && canonicalDef[1].length === 1) {
            const rawDefKey = documentEditor.read.key(canonicalDef[1]);
            const defKey =
              rawDefKey === null || rawDefKey === undefined
                ? null
                : String(rawDefKey);
            const pageOrdinal = defKey ? pagedOrdinals.get(defKey) : undefined;
            if (pageOrdinal !== undefined) {
              return formatFootnoteOrdinal(pageOrdinal, numberingFormat);
            }
          }
          return ref;
        }
      }

      const computed = plugin.api.label({ ref });
      if (computed !== undefined) return computed;
    } catch {
      // Fall through to direct tree ordinal computation.
    }
    const seenRefs: string[] = [];
    const seenSet = new Set<string>();
    const walk = (nodes: readonly unknown[]) => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        if (node.type === 'footnoteReference' || node.type === 'footnote') {
          const r = extractNodeRef(node);
          if (r && !seenSet.has(r)) {
            seenSet.add(r);
            seenRefs.push(r);
          }
        }
        walk(node.children);
      }
    };
    walk(documentEditor.read.children());
    const idx = seenRefs.indexOf(ref);
    if (idx !== -1) {
      return formatFootnoteOrdinal(idx + 1, 'decimal');
    }
  }
  return ref;
}

function getFootnoteStore(
  editor: Editor
): { readonly subscribe: (onChange: () => void) => () => void } | null {
  try {
    const access = editor.plugin(BaseFootnotePlugin);
    if (typeof access?.store?.subscribe === 'function') {
      return access.store;
    }
  } catch {
    // Plugin store unavailable.
  }
  return null;
}

/** Resolves the rendered display label for a footnote reference or index. */
export function useFootnoteLabel(
  input: number | Readonly<{ ref: string }> = 1
): string {
  const currentEditor = useOptionalEditor();
  const ctxHost = React.useContext(FootnoteHostContext);
  const hostEditor =
    ctxHost ??
    (currentEditor ? getPagedFootnoteHostEditor(currentEditor) : null);
  const documentEditor =
    hostEditor && isLensEditorView(hostEditor)
      ? (unwrapModelEditorSafe(hostEditor) ?? hostEditor)
      : hostEditor;
  const numeric = typeof input === 'number' ? String(input) : null;
  const ref =
    numeric === null ? ((input as Readonly<{ ref: string }>).ref ?? '') : '';

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (numeric !== null || !documentEditor) return NOOP_SUBSCRIBE();
      const unsubDoc = documentEditor.subscribe(onChange);
      const unsubOrdinals = hostEditor
        ? subscribePagedFootnoteOrdinals(hostEditor, onChange)
        : NOOP;
      const footnoteStore = getFootnoteStore(documentEditor);
      if (!footnoteStore) {
        return () => {
          unsubDoc();
          unsubOrdinals();
        };
      }
      const unsubStore = footnoteStore.subscribe(onChange);
      return () => {
        unsubDoc();
        unsubStore();
        unsubOrdinals();
      };
    },
    [documentEditor, hostEditor, numeric]
  );

  const getSnapshot = useCallback(
    () =>
      numeric !== null
        ? numeric
        : computeFootnoteLabel(hostEditor, documentEditor, ref),
    [documentEditor, hostEditor, numeric, ref]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
