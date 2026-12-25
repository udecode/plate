import React, {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
} from 'react';

import {
  childrenGet,
  type Commit,
  type Descendant,
  type DocumentValue,
  DOMHostPort,
  type Editor as CoreEditor,
  getEditableElement,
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
import { collectNodeText } from '../core/node-query';
import { createView, reviveEditorView } from '../core/scope';
import { setEditorViewAuthored } from '../core/view-authored-state';
import { getMountedViewsForEditor, isComposingKeyEvent } from '../dom';
import { findFirstLeafPath, findLastLeafPoint } from '../dom/input-helpers';
import { historyKey } from '../dom/input/android';
import {
  bindEditorPresentation,
  createEditorPresentationStore,
  EditorContext,
  EditorPresentationContext,
  FollowCaretContext,
  useOptionalEditor as useCoreOptionalEditor,
} from './context';
import {
  EditorControllerRootContext,
  type EditorControllerRootMeta,
  EditorProviderContext,
  type EditorProviderContextValue,
} from './controller';
import {
  EDITOR_DOM_RUNTIME,
  editorProviders,
  getEditorBinding,
  isNativeTextControlTarget,
  subscribeDomRuntime,
  unwrapModelEditor,
  useIsomorphicLayoutEffect,
  useLatestRef,
} from './dom-state';
import type { RenderUnknownElementRenderer } from './element';
import {
  EditorReadOnlyContext,
  ElementContext,
  MOUNTED_HANDLE_BY_EDITABLE,
  type PlateViewProps,
  subscribeMountedRoots,
} from './plate-view-shared';
import type { Editor, ReactDecorationSource } from './types';
import { wrapProviders } from './widget-portals';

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
  readonly [key: string]: unknown;
}

/** Authored review intent and preview options for `EditorRoot`. */
export interface EditorRootAuthoredOptions {
  readonly authorId?: string;
  readonly intent?: 'edit' | 'propose';
  readonly mode?: string;
  readonly preview?: 'accepted' | 'proposed' | boolean;
  readonly proposeOnly?: boolean;
  readonly [key: string]: unknown;
}

type DocVal = DocumentValue & { readonly [key: string]: unknown };
type CommitEv<E, X> = (
  event: { readonly commit: Commit; readonly editor: E } & X
) => void;

/** Props for the unified AX `EditorRoot` view-scoping component. */
export interface EditorRootProps<TEditor = Editor> {
  readonly authored?: EditorRootAuthoredOptions;
  readonly children?: ReactNode;
  readonly decorations?:
    | readonly ReactDecorationSource[]
    | PlateViewProps['decorations'];
  readonly editor?: TEditor | null;
  readonly lens?: CoreEditorViewScope['lens'] | 'allow-all';
  readonly nested?: boolean | EditorRootNestedOptions;
  readonly onChange?: (event: {
    readonly commit: Commit;
    readonly editor: TEditor;
    readonly value: DocVal;
  }) => void;
  readonly onCommit?: (commit: Commit) => void;
  readonly onNodeChange?: CommitEv<
    TEditor,
    { readonly node: Descendant | null }
  >;
  readonly onSelectionChange?: CommitEv<
    TEditor,
    { readonly selection: Selection | null }
  >;
  readonly onTextChange?: CommitEv<TEditor, { readonly text: string }>;
  readonly onValueChange?: CommitEv<TEditor, { readonly value: DocVal }>;
  readonly primary?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly unknownWidget?: RenderUnknownElementRenderer;
  readonly [key: string]: unknown;
}

function getMountedEditable(editor: CoreEditor): HTMLElement | null {
  const el =
    EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
    getEditableElement(editor);
  return el?.isConnected
    ? el
    : (getMountedViewsForEditor(editor).findLast((v) => v.editable.isConnected)
        ?.editable ?? null);
}

function findAdjacentEditableExitPoint(
  editor: CoreEditor,
  hostPath: Path,
  backward: boolean
): Point | null {
  if (!hostPath.length) return null;
  const { root } = editor['~state'];
  const children = childrenGet(editor, root);
  const step = backward ? -1 : 1;
  for (let i = hostPath[0] + step; i >= 0 && i < children.length; i += step) {
    const c = children[i];
    if (!isElementNode(c) || editor.state.schema.isVoid(c.type)) continue;
    const base = backward
      ? findLastLeafPoint(c, [i])
      : { offset: 0, path: findFirstLeafPath(c.children, [i]) };
    return root && root !== 'main' ? { ...base, root } : base;
  }
  return null;
}

export function buildViewScope(
  _editor: CoreEditor,
  props: {
    readonly author?: unknown;
    readonly authorId?: unknown;
    readonly authored?: EditorRootAuthoredOptions | Record<string, unknown>;
    readonly lens?: unknown;
    readonly projection?: unknown;
    readonly readOnly?: boolean;
    readonly root?: string | null;
  },
  rawOptions?: Record<string, unknown>
): CoreEditorViewScope {
  const { lens: rawLens, root } = props;
  const lens =
    rawLens && rawLens !== 'allow-all'
      ? (rawLens as CoreEditorViewScope['lens'])
      : undefined;
  return {
    ...(props as CoreEditorViewScope),
    lens,
    rawOptions: rawOptions ?? { ...props, lens },
    root: typeof root === 'string' ? root : undefined,
  };
}

function bindNestedExitKeys(
  activeEditor: CoreEditor,
  parentEditor: CoreEditor,
  nestedRef: React.RefObject<
    | boolean
    | {
        readonly exitOnEscape?: 'after' | 'before' | 'block' | 'none' | false;
        readonly exitOnTab?: boolean;
        readonly onExit?: (direction: any) => any;
        readonly undo?: 'host' | 'local';
      }
    | undefined
  >,
  parentElCtxRef: React.RefObject<any>
): () => void {
  let boundEl: HTMLElement | null = null;
  const handleKeyDown = (event: KeyboardEvent) => {
    const rawCfg = nestedRef.current;
    const parentEditable =
      boundEl &&
      rawCfg &&
      !event.defaultPrevented &&
      !isComposingKeyEvent(event)
        ? getMountedEditable(parentEditor)
        : null;
    if (
      !boundEl ||
      !parentEditable ||
      parentEditable === boundEl ||
      !parentEditable.contains(boundEl)
    ) {
      return;
    }
    const cfg = typeof rawCfg === 'object' ? rawCfg : {};
    const target = (event.composedPath?.()[0] ?? event.target) as Node | null;
    if (cfg.undo === 'host' && !isNativeTextControlTarget(target)) {
      const isRedo = historyKey(event);
      const hp = parentEditor.getPort(HistoryReplayPort);
      if (
        isRedo !== undefined &&
        !parentEditor.state.readOnly &&
        hp?.[isRedo ? 'canRedo' : 'canUndo']()
      ) {
        // native-override: delegate nested undo and redo shortcut to host editor history
        event.preventDefault();
        event.stopPropagation();
        hp[isRedo ? 'redo' : 'undo']();
        return;
      }
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { key, shiftKey } = event;
    const esc = cfg.exitOnEscape ?? (rawCfg === true ? 'block' : false);
    const dir: EditorRootExitDirection | null =
      key === 'Escape' && !shiftKey && esc && esc !== 'none'
        ? esc
        : key === 'Tab' && cfg.exitOnTab
          ? shiftKey
            ? 'backward'
            : 'forward'
          : null;
    if (!dir) return;
    let hostPath: Path | null = parentElCtxRef.current?.path.length
      ? parentElCtxRef.current.path
      : null;
    for (
      let cur = hostPath ? null : boundEl.parentElement;
      cur && cur !== parentEditable && !hostPath;
      cur = cur.parentElement
    ) {
      const id =
        cur.getAttribute('data-widget-key') ??
        cur.getAttribute('data-editor-node-key');
      const p = id
        ? nodesPath(parentEditor, id, parentEditor['~state'].root)
        : null;
      if (p?.length) hostPath = p;
    }
    if (!hostPath || cfg.onExit?.(dir) === false) return;
    // native-override: exit nested editor focus back to host block on Escape or Tab
    event.preventDefault();
    event.stopPropagation();
    const pt =
      dir === 'block'
        ? null
        : findAdjacentEditableExitPoint(
            parentEditor,
            hostPath,
            dir === 'before' || dir === 'backward'
          );
    parentEditor.tx(
      (tx) =>
        tx.setSelection(
          pt
            ? { anchor: pt, focus: pt, kind: 'text' }
            : { kind: 'node', paths: [hostPath] }
        ),
      { origin: 'nested-editor:exit' }
    );
    const domHost = parentEditor.getPort(DOMHostPort);
    (domHost?.editable() === parentEditable ? domHost : parentEditable).focus({
      preventScroll: true,
    });
    MOUNTED_HANDLE_BY_EDITABLE.get(parentEditable)?.syncSelectionToDOM?.(
      undefined,
      true
    );
  };
  const sync = () => {
    const nextEl = getMountedEditable(activeEditor);
    if (nextEl === boundEl) return;
    boundEl?.removeEventListener('keydown', handleKeyDown, true);
    boundEl = nextEl;
    boundEl?.addEventListener('keydown', handleKeyDown, true);
  };
  sync();
  const unsubs = [
    subscribeMountedRoots(activeEditor, sync),
    subscribeDomRuntime(activeEditor, sync),
    activeEditor.subscribe(sync),
  ];
  return () => {
    unsubs.forEach((u) => u());
    boundEl?.removeEventListener('keydown', handleKeyDown, true);
    boundEl = null;
  };
}
export { bindNestedExitKeys };

function LeanEditorRoot(
  props: EditorRootProps & { readonly editor: Editor }
): ReactElement {
  const {
    authored,
    children,
    decorations,
    editor,
    lens,
    nested,
    primary,
    readOnly,
    root,
    unknownWidget,
  } = props;
  const parentEditor = useCoreOptionalEditor();
  const parentElCtxRef = useLatestRef(useContext(ElementContext));
  const nestedRef = useLatestRef(nested);
  const cbRef = useLatestRef(props);
  const {
    authorId,
    intent,
    mode,
    preview,
    proposeOnly: rawProposeOnly,
  } = authored ?? {};
  const proposeOnly = Boolean(rawProposeOnly || mode === 'propose-only');
  const isLensed = Boolean(lens && lens !== 'allow-all');
  const view = useMemo(
    () =>
      createView(
        editor,
        buildViewScope(editor, { authored, lens, readOnly, root })
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- intent and preview sync in place via setEditorViewAuthored
    [editor, root, lens, authorId, mode, proposeOnly, readOnly]
  );
  useInsertionEffect(() => {
    reviveEditorView(view);
    return () => EDITOR_INTERNALS.get(view)?.retireView?.();
  }, [view]);
  const prevAuthored = useRef([intent, preview, view] as const);
  useIsomorphicLayoutEffect(() => {
    const [pi, pp, pv] = prevAuthored.current;
    prevAuthored.current = [intent, preview, view];
    if (pv === view && !proposeOnly && (pi !== intent || pp !== preview)) {
      setEditorViewAuthored(
        view,
        typeof preview === 'string'
          ? { preview }
          : intent !== undefined
            ? { intent }
            : undefined
      );
    }
  }, [intent, preview, proposeOnly, view]);
  const hasObs = Boolean(
    props.onChange || props.onCommit || props.onTextChange
  );
  useIsomorphicLayoutEffect(
    () =>
      hasObs
        ? view.subscribe((commit) => {
            if (
              commit.meta.origin === 'read:invalidate' ||
              (isLensed &&
                commit.docChanged &&
                sameValue(commit.before, commit.after) &&
                sameValue(commit.selectionBefore, commit.selectionAfter))
            ) {
              return;
            }
            const cb = cbRef.current;
            cb.onCommit?.(commit);
            if (cb.onTextChange && commit.docChanged) {
              cb.onTextChange({
                commit,
                editor: view,
                text: childrenGet(view, root).map(collectNodeText).join('\n'),
              });
            }
            if (
              cb.onChange &&
              (commit.docChanged ||
                commit.selectionChanged ||
                commit.changed.has('records'))
            ) {
              cb.onChange({
                commit,
                editor: view,
                value: commit.after as DocVal,
              });
            }
          })
        : undefined,
    [cbRef, hasObs, isLensed, root, view]
  );
  const isNested = Boolean(nested);
  useEffect(
    () =>
      isNested && parentEditor && parentEditor !== view
        ? bindNestedExitKeys(view, parentEditor, nestedRef, parentElCtxRef)
        : undefined,
    [isNested, nestedRef, parentEditor, parentElCtxRef, view]
  );
  const store = useMemo(
    () => createEditorPresentationStore(root || isLensed ? view : editor),
    [editor, isLensed, root, view]
  );
  bindEditorPresentation(view, store);
  const rootContext = useMemo(
    () => ({
      authored,
      decorations,
      meta: {
        createView: (ed: Editor, opts?: Record<string, unknown>) =>
          createView(ed, buildViewScope(ed, opts ?? {}, opts)),
        initialView: view,
        isPrimary: primary !== false,
        nested: isNested,
        readOnly: Boolean(readOnly),
        source: isLensed ? view : editor,
      } satisfies EditorControllerRootMeta,
      primary,
      root,
      unknownWidget,
    }),
    [
      authored,
      decorations,
      editor,
      isLensed,
      isNested,
      primary,
      readOnly,
      root,
      unknownWidget,
      view,
    ]
  );
  return wrapProviders(
    [
      [EditorPresentationContext.Provider, store],
      [EditorControllerRootContext.Provider, rootContext],
      [EditorProviderContext.Provider, null],
      [EditorContext.Provider, view],
      readOnly !== undefined && [EditorReadOnlyContext.Provider, readOnly],
      [FollowCaretContext.Provider, true],
    ],
    children
  );
}

/**
 * Sole view-scoping React component over `createView`.
 * Isolates root, lens, authored review intent/preview, readOnly, nested keyboard exit,
 * and commit/change observation, retiring its scoped view cleanly on unmount.
 */
export function EditorRoot<TEditor = Editor>(
  props: EditorRootProps<TEditor>
): ReactElement {
  const p = props as unknown as EditorRootProps;
  return p.editor
    ? createElement(
        (getEditorBinding(editorProviders, p.editor) ??
          LeanEditorRoot) as React.ComponentType<EditorRootProps>,
        p
      )
    : createElement(Fragment, null, p.children);
}

/** Props for the EditorProvider context component. */
export interface EditorProviderProps<TEditor = Editor> {
  readonly children?: ReactNode;
  readonly editor: TEditor | null;
}

/** Provide an existing editor to controls without creating a model or mounted view. */
export function EditorProvider<TEditor = Editor>({
  children,
  editor,
}: EditorProviderProps<TEditor>): ReactElement {
  const value = useMemo<EditorProviderContextValue>(() => {
    const core = (editor ?? null) as CoreEditor | null;
    if (!core) return { containerRef: null, editableRef: null, editor: null };
    const makeRef = (editable: boolean) => {
      let own: HTMLDivElement | null = null;
      return {
        get current() {
          if (own) return own;
          const rt = EDITOR_DOM_RUNTIME.get(core);
          const m = unwrapModelEditor(core);
          const mrt = m !== core ? EDITOR_DOM_RUNTIME.get(m) : undefined;
          const pick = (r: typeof rt) =>
            editable
              ? (r?.editableRef.current ?? r?.editableElement)
              : r?.containerRef.current;
          return (pick(rt) ??
            (editable ? getEditableElement(core) : null) ??
            pick(mrt) ??
            null) as HTMLDivElement | null;
        },
        set current(next: HTMLDivElement | null) {
          own = next;
        },
      };
    };
    return {
      containerRef: makeRef(false),
      editableRef: makeRef(true),
      editor: core,
    };
  }, [editor]);
  return createElement(EditorProviderContext.Provider, { value }, children);
}
