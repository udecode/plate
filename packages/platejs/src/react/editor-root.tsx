import React, {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react';

import {
  AuthoredPolicyPort,
  type Commit,
  type DocumentValue,
  DOMHostPort,
  type Editor,
  HistoryReplayPort,
  isElementNode,
  nodesPath,
  type Path,
  type Point,
  sameValue,
  type Selection,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import type { CoreEditorViewScope } from '../core/editor-types';
import { createCoreEditorView, reviveEditorView } from '../core/scope';
import {
  setEditorViewAuthored,
  type ViewAuthoredState,
} from '../core/view-authored-state';
import {
  getMountedViewsForEditor,
  isComposingKeyEvent,
  isHotkey,
  isNativeTextControlElement,
} from '../dom';
import { findFirstLeafPath, findLastLeafPoint } from '../dom/input-helpers';
import { useOptionalEditor } from './context';
import { Plate } from './plate';
import {
  EditorReadOnlyContext,
  ElementContext,
  MOUNTED_HANDLE_BY_EDITABLE,
  subscribeMountedRoots,
} from './plate-view-shared';

/** Direction passed to `EditorRootNestedOptions.onExit` when leaving a nested editor via keyboard. */
export type EditorRootExitDirection =
  | 'after'
  | 'backward'
  | 'before'
  | 'block'
  | 'forward';

/** Keyboard exit and undo routing options for a nested `EditorRoot`. */
export interface EditorRootNestedOptions {
  readonly exitOnEscape?: 'after' | 'before' | 'block' | 'none' | false;
  readonly exitOnTab?: boolean;
  readonly onExit?: (direction: EditorRootExitDirection) => boolean | void;
  readonly undo?: 'host' | 'local';
}

/** Authored review intent and preview options for `EditorRoot`. */
export interface EditorRootAuthoredOptions {
  readonly authorId?: string;
  readonly intent?: 'edit' | 'propose';
  readonly mode?: string;
  readonly preview?: 'accepted' | 'proposed';
  readonly proposeOnly?: boolean;
}

/** Props for the native AX `EditorRoot` view-scoping component. */
export interface EditorRootProps {
  readonly authored?: EditorRootAuthoredOptions;
  readonly children?: ReactNode;
  readonly editor: Editor;
  readonly lens?: CoreEditorViewScope['lens'] | 'allow-all';
  readonly nested?: boolean | EditorRootNestedOptions;
  readonly onChange?: (event: {
    readonly commit: Commit;
    readonly editor: Editor;
    readonly value: DocumentValue;
  }) => void;
  readonly onCommit?: (commit: Commit) => void;
  readonly readOnly?: boolean;
  readonly root?: string;
}

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

function getMountedEditable(editor: Editor): HTMLElement | null {
  const portEl = editor.getPort(DOMHostPort)?.editable?.() as
    | HTMLElement
    | null
    | undefined;
  if (portEl?.isConnected) return portEl;
  const views = getMountedViewsForEditor(editor);
  for (let i = views.length - 1; i >= 0; i -= 1) {
    if (views[i].editable.isConnected) return views[i].editable;
  }
  return null;
}

function findAdjacentEditableExitPoint(
  editor: Editor,
  hostPath: Path,
  direction: 'backward' | 'forward'
): Point | null {
  if (!hostPath.length) return null;
  const { root } = editor['~state'];
  const children = editor.read.children(root);
  const step = direction === 'backward' ? -1 : 1;
  for (
    let idx = hostPath[0] + step;
    idx >= 0 && idx < children.length;
    idx += step
  ) {
    const candidate = children[idx];
    if (!isElementNode(candidate) || editor.kit.schema.isVoid(candidate.type)) {
      continue;
    }
    const base =
      direction === 'backward'
        ? findLastLeafPoint(candidate, [idx])
        : { offset: 0, path: findFirstLeafPath(candidate.children, [idx]) };
    return root && root !== 'main' ? { ...base, root } : base;
  }
  return null;
}

function resolveHostBlockPath(
  parentEditor: Editor,
  elementCtx: { readonly path: Path } | null,
  nestedEditable: HTMLElement,
  parentEditable: HTMLElement
): Path | null {
  if (elementCtx?.path.length) return elementCtx.path;
  const parentRoot = parentEditor['~state'].root;
  for (
    let cur = nestedEditable.parentElement;
    cur && cur !== parentEditable;
    cur = cur.parentElement
  ) {
    const key =
      cur.getAttribute('data-widget-key') ??
      cur.getAttribute('data-editor-node-key');
    if (key) {
      const path = nodesPath(parentEditor, key, parentRoot);
      if (path?.length) return path;
    }
  }
  return null;
}

function focusParentWithSelection(
  parentEditor: Editor,
  parentEditable: HTMLElement,
  selection: Selection
): void {
  parentEditor.tx(
    (tx) => {
      tx.setSelection(selection);
    },
    { origin: 'nested-editor:exit' }
  );
  const domHost = parentEditor.getPort(DOMHostPort);
  if (domHost?.editable() === parentEditable) {
    domHost.focus({ preventScroll: true });
  } else {
    parentEditable.focus({ preventScroll: true });
  }
  MOUNTED_HANDLE_BY_EDITABLE.get(parentEditable)?.syncSelectionToDOM?.(
    undefined,
    true
  );
}

function buildViewScope(
  editor: Editor,
  props: Pick<EditorRootProps, 'authored' | 'lens' | 'readOnly' | 'root'>
): CoreEditorViewScope {
  const { authored, lens: rawLens, readOnly, root } = props;
  const projectionMode =
    authored?.preview === 'accepted' || authored?.preview === 'proposed'
      ? authored.preview
      : undefined;
  const authoredPort = projectionMode
    ? (editor.getPort(AuthoredPolicyPort) as
        | {
            readonly project?: (
              value: DocumentValue,
              mode: 'accepted' | 'proposed'
            ) => DocumentValue;
          }
        | undefined)
    : undefined;
  const lens =
    rawLens &&
    rawLens !== 'allow-all' &&
    typeof rawLens === 'object' &&
    typeof rawLens.projectValue === 'function'
      ? rawLens
      : undefined;
  const scopedAuthored =
    authored &&
    (authored.preview !== undefined ||
      authored.intent === 'propose' ||
      authored.proposeOnly ||
      authored.mode === 'propose-only')
      ? authored
      : undefined;
  return {
    ...(lens ? { lens } : {}),
    ...(projectionMode
      ? {
          ...(authoredPort?.project
            ? { projectAuthored: authoredPort.project }
            : {}),
          projectionMode,
        }
      : {}),
    rawOptions: {
      ...(scopedAuthored ? { authored: scopedAuthored } : {}),
      ...(lens ? { lens } : {}),
      ...(readOnly !== undefined ? { readOnly } : {}),
      ...(root !== undefined ? { root } : {}),
    },
    ...(readOnly !== undefined ? { readOnly } : {}),
    ...(typeof root === 'string' ? { root } : {}),
    ...(typeof authored?.authorId === 'string'
      ? { userId: authored.authorId }
      : {}),
  };
}

function bindNestedExitKeys(
  activeEditor: Editor,
  parentEditor: Editor,
  nestedRef: React.RefObject<boolean | EditorRootNestedOptions | undefined>,
  parentElCtxRef: React.RefObject<{ readonly path: Path } | null>
): () => void {
  let boundEl: HTMLElement | null = null;
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!boundEl || event.defaultPrevented || isComposingKeyEvent(event)) {
      return;
    }
    const parentEditable = getMountedEditable(parentEditor);
    if (
      !parentEditable ||
      parentEditable === boundEl ||
      !parentEditable.contains(boundEl)
    ) {
      return;
    }
    const rawCfg = nestedRef.current;
    if (!rawCfg) return;
    const cfg: EditorRootNestedOptions =
      typeof rawCfg === 'object' ? rawCfg : {};
    const target = (event.composedPath?.()[0] ?? event.target) as Node | null;
    if (cfg.undo === 'host' && !isNativeTextControlElement(target)) {
      const isRedo = isHotkey(['mod+shift+z', 'mod+y'], event);
      if (isRedo || isHotkey('mod+z', event)) {
        const history =
          (parentEditor.api?.history as
            | {
                readonly canRedo?: () => boolean;
                readonly canUndo?: () => boolean;
                readonly redo: () => unknown;
                readonly undo: () => unknown;
              }
            | undefined) ?? parentEditor.getPort(HistoryReplayPort);
        if (
          history &&
          ((isRedo ? history.canRedo?.() : history.canUndo?.()) ?? true)
        ) {
          // native-override: delegate nested undo and redo shortcut to host editor history
          event.preventDefault();
          event.stopPropagation();
          if (isRedo) history.redo();
          else history.undo();
          return;
        }
      }
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const escapeMode = cfg.exitOnEscape ?? (rawCfg === true ? 'block' : false);
    const direction: EditorRootExitDirection | null =
      event.key === 'Escape' &&
      !event.shiftKey &&
      escapeMode &&
      escapeMode !== 'none'
        ? escapeMode
        : event.key === 'Tab' && cfg.exitOnTab
          ? event.shiftKey
            ? 'backward'
            : 'forward'
          : null;
    if (!direction) return;
    const hostPath = resolveHostBlockPath(
      parentEditor,
      parentElCtxRef.current,
      boundEl,
      parentEditable
    );
    if (!hostPath || cfg.onExit?.(direction) === false) return;
    // native-override: exit nested editor focus back to host block on Escape or Tab
    event.preventDefault();
    event.stopPropagation();
    const exitPoint =
      direction === 'block'
        ? null
        : findAdjacentEditableExitPoint(
            parentEditor,
            hostPath,
            direction === 'before' || direction === 'backward'
              ? 'backward'
              : 'forward'
          );
    focusParentWithSelection(
      parentEditor,
      parentEditable,
      exitPoint
        ? { anchor: exitPoint, focus: exitPoint, kind: 'text' }
        : { kind: 'node', paths: [hostPath] }
    );
  };
  const syncBinding = () => {
    const nextEl = getMountedEditable(activeEditor);
    if (nextEl === boundEl) return;
    if (boundEl) boundEl.removeEventListener('keydown', handleKeyDown, true);
    boundEl = nextEl;
    if (boundEl) boundEl.addEventListener('keydown', handleKeyDown, true);
  };
  syncBinding();
  const unsubRoots = subscribeMountedRoots(activeEditor, syncBinding);
  const unsubCommits = activeEditor.subscribe(syncBinding);
  return () => {
    unsubRoots();
    unsubCommits();
    if (boundEl) boundEl.removeEventListener('keydown', handleKeyDown, true);
    boundEl = null;
  };
}

/**
 * Sole view-scoping React component over `createCoreEditorView`.
 * Isolates root, lens, authored review intent/preview, readOnly, nested keyboard exit,
 * and commit/change observation, retiring its scoped view cleanly on unmount.
 */
export function EditorRoot(props: EditorRootProps): ReactElement {
  const { authored, children, editor, lens, nested, readOnly, root } = props;
  const parentEditor = useOptionalEditor();
  const parentElCtx = useContext(ElementContext);
  const parentElCtxRef = useRef(parentElCtx);
  const nestedRef = useRef(nested);
  const callbacksRef = useRef({
    onChange: props.onChange,
    onCommit: props.onCommit,
  });

  useIsomorphicLayoutEffect(() => {
    parentElCtxRef.current = parentElCtx;
    nestedRef.current = nested;
    callbacksRef.current = {
      onChange: props.onChange,
      onCommit: props.onCommit,
    };
  });

  const authorId = authored?.authorId;
  const intent = authored?.intent;
  const mode = authored?.mode;
  const preview = authored?.preview;
  const proposeOnly = Boolean(
    authored?.proposeOnly || authored?.mode === 'propose-only'
  );

  const needsScopedView = Boolean(
    root !== undefined ||
    (lens !== undefined && lens !== 'allow-all') ||
    authored !== undefined ||
    readOnly !== undefined
  );

  const scopedView = useMemo(
    () =>
      needsScopedView
        ? createCoreEditorView(
            editor,
            buildViewScope(editor, { authored, lens, readOnly, root })
          )
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- intent and preview updates sync in place via setEditorViewAuthored below without recreating the scoped view
    [needsScopedView, editor, root, lens, authorId, mode, proposeOnly, readOnly]
  );
  const activeEditor = scopedView ?? editor;

  useInsertionEffect(() => {
    if (!scopedView) return undefined;
    reviveEditorView(scopedView);
    return () => {
      EDITOR_INTERNALS.get(scopedView)?.retireView?.();
    };
  }, [scopedView]);

  const prevAuthoredRef = useRef<{
    readonly intent?: 'edit' | 'propose';
    readonly preview?: 'accepted' | 'proposed';
    readonly view: Editor | null;
  }>({ intent, preview, view: scopedView });

  useIsomorphicLayoutEffect(() => {
    const prev = prevAuthoredRef.current;
    prevAuthoredRef.current = { intent, preview, view: scopedView };
    if (
      !scopedView ||
      prev.view !== scopedView ||
      proposeOnly ||
      (prev.intent === intent && prev.preview === preview)
    ) {
      return;
    }
    const nextAuthored: ViewAuthoredState | undefined =
      preview !== undefined
        ? { preview }
        : intent !== undefined
          ? { intent }
          : undefined;
    setEditorViewAuthored(scopedView, nextAuthored);
  }, [intent, preview, proposeOnly, scopedView]);

  const hasObservers = Boolean(props.onChange || props.onCommit);
  const isLensed = Boolean(lens && lens !== 'allow-all');

  useIsomorphicLayoutEffect(() => {
    if (!hasObservers) return undefined;
    return activeEditor.subscribe((commit) => {
      if (commit.meta.origin === 'read:invalidate') return;
      if (
        isLensed &&
        commit.docChanged &&
        sameValue(commit.before, commit.after) &&
        sameValue(commit.selectionBefore, commit.selectionAfter)
      ) {
        return;
      }
      const { onChange, onCommit } = callbacksRef.current;
      onCommit?.(commit);
      if (
        onChange &&
        (commit.docChanged ||
          commit.selectionChanged ||
          commit.changed.has('records'))
      ) {
        onChange({ commit, editor: activeEditor, value: commit.after });
      }
    });
  }, [activeEditor, hasObservers, isLensed]);

  const isNested = Boolean(nested);
  useEffect(() => {
    if (!isNested || !parentEditor || parentEditor === activeEditor) {
      return undefined;
    }
    return bindNestedExitKeys(
      activeEditor,
      parentEditor,
      nestedRef,
      parentElCtxRef
    );
  }, [activeEditor, isNested, parentEditor]);

  return createElement(
    Plate,
    { editor: activeEditor },
    readOnly !== undefined
      ? createElement(
          EditorReadOnlyContext.Provider,
          { value: readOnly },
          children
        )
      : createElement(Fragment, null, children)
  );
}
