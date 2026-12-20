import React, {
  type ReactNode,
  useRef,
  type ReactElement,
  useContext,
  useState,
  useMemo,
  useEffect,
  createElement,
  Fragment,
} from 'react';

import {
  type DocumentValue,
  type Commit,
  type Descendant,
  type Editor as CoreEditor,
  type Selection,
  SelectionApi,
  sameValue,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { isComposingKeyEvent, isHotkey } from '../../dom';
import {
  EditorReadOnlyContext,
  type PlateViewProps,
  useOptionalEditor as useCoreOptionalEditor,
  ElementContext,
  EditorContext,
} from '../../react';
import {
  createEditorPresentationStore,
  bindEditorPresentation,
  EditorPresentationContext,
  FollowCaretContext,
} from '../../react/context';
import {
  setEditorViewAuthored,
  type ViewAuthoredState,
} from '../../view/authored-state';
import { createEditorView } from '../authored/react/view';
import {
  resolveHostBlockPath,
  focusEditableWithSelection,
  findAdjacentEditableExitPoint,
} from '../foreign-surface/react/hooks';
import { getEditorHistoryPort } from '../history/react/port';
import { setEditorViewing } from '../root/base';
import { bindContentPointer } from './content-pointer';
import { editorProviders, findContentRuntime } from './content-runtime';
import {
  type EditorControllerRootMeta,
  EditorProviderContext,
  EditorControllerRootContext,
  type EditorProviderContextValue,
} from './controller';
import {
  EDITOR_DOM_RUNTIME,
  subscribeDomRuntime,
  useLatestRef,
  useIsomorphicLayoutEffect,
  getOrCreateDomRuntime,
  notifyDomRuntime,
  unwrapModelEditor,
} from './dom-state';
import type { RenderUnknownElementRenderer } from './elements';
import { EditorLock } from './lock';
import { isNativeTextControlTarget } from './shortcuts';
import type { Editor, EditorViewOptions, ReactDecorationSource } from './types';

/** Keyboard exit and undo routing options for a nested EditorRoot. */
export interface EditorRootNestedOptions {
  readonly exitOnEscape?: 'after' | 'before' | 'block' | 'none' | false;
  readonly exitOnTab?: boolean;
  readonly onExit?: (direction: string) => any;
  readonly undo?: 'host' | 'local';
  readonly [key: string]: unknown;
}

/** Props for the EditorRoot provider component. */
export interface EditorRootProps<TEditor = Editor> {
  readonly authored?: {
    readonly intent?: 'edit' | 'propose';
    readonly preview?: 'accepted' | 'proposed' | boolean;
    readonly [key: string]: unknown;
  };
  readonly children?: ReactNode;
  readonly decorations?:
    | readonly ReactDecorationSource[]
    | PlateViewProps['decorations'];
  readonly editor?: TEditor | null;
  readonly lens?: unknown;
  readonly nested?: boolean | EditorRootNestedOptions;
  readonly onChange?: (event: {
    readonly editor: TEditor;
    readonly value: DocumentValue & { readonly [key: string]: unknown };
  }) => void;
  readonly onCommit?: (commit: Commit) => void;
  readonly onNodeChange?: (event: {
    readonly node: Descendant | null;
    readonly commit: Commit;
    readonly editor: TEditor;
  }) => void;
  readonly onTextChange?: (event: {
    readonly text: string;
    readonly commit: Commit;
    readonly editor: TEditor;
  }) => void;
  readonly onSelectionChange?: (event: {
    readonly commit: Commit;
    readonly editor: TEditor;
    readonly selection: import('../../core').Selection | null;
  }) => void;
  readonly onValueChange?: (event: {
    readonly commit: import('../../core').Commit;
    readonly editor: TEditor;
    readonly value: DocumentValue & { readonly [key: string]: unknown };
  }) => void;
  readonly primary?: boolean;
  readonly readOnly?: boolean;
  readonly unknownWidget?: RenderUnknownElementRenderer;
  readonly root?: string;
  readonly [key: string]: unknown;
}

function bindNestedEditableKeyDown(
  effectiveEditor: CoreEditor,
  onKeyDown: (event: KeyboardEvent, boundEditable: HTMLElement) => void
): () => void {
  let boundEditable: HTMLElement | null = null;
  const handleKeyDown = (event: KeyboardEvent) => {
    if (boundEditable) onKeyDown(event, boundEditable);
  };
  const syncChildListener = () => {
    const nextEditable =
      EDITOR_DOM_RUNTIME.get(effectiveEditor)?.editableElement ??
      effectiveEditor.api?.dom?.editable?.() ??
      null;
    if (nextEditable === boundEditable) return;
    boundEditable?.removeEventListener('keydown', handleKeyDown, true);
    boundEditable = nextEditable;
    boundEditable?.addEventListener('keydown', handleKeyDown, true);
  };
  syncChildListener();
  const unsub = subscribeDomRuntime(effectiveEditor, syncChildListener);
  return () => {
    unsub();
    if (boundEditable) {
      boundEditable.removeEventListener('keydown', handleKeyDown, true);
      boundEditable = null;
    }
  };
}

function syncViewAuthored(
  view: ReturnType<typeof createEditorView>,
  authored: EditorViewOptions['authored'],
  state: ViewAuthoredState | undefined
) {
  const options: Record<string, unknown> = view.options;
  if (authored) options.authored = authored;
  else delete options.authored;
  setEditorViewAuthored(view, state);
}

function EditorRootObservers({
  editor,
  source,
  props,
}: {
  editor: Editor;
  source: Editor;
  props: EditorRootProps;
}) {
  const callbacks = useLatestRef(props);
  const watchNodes = Boolean(props.onNodeChange);
  const watchText = Boolean(props.onTextChange);
  const watchCommits = Boolean(
    props.onChange ||
    props.onCommit ||
    props.onSelectionChange ||
    props.onValueChange
  );
  const last = useRef<{ editor: Editor; version: number } | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!watchCommits && !watchNodes && !watchText) {
      last.current = null;
      return undefined;
    }
    const controls = EDITOR_INTERNALS.get(editor);
    const scopes = controls?.getViewScopeChain?.();
    if (scopes?.some((scope) => scope.rawOptions?.document)) return undefined;
    const lens = scopes?.some((scope) => scope.lens);
    const root = props.root ?? editor.read.view.root();
    const scoped = (sel: Selection | null) =>
      !root || (sel && SelectionApi.root(sel) === root) ? sel : null;
    const observed = lens ? editor : source;
    const invoke = (fn: () => void, phase = 'commit-listener') => {
      try {
        fn();
      } catch (error) {
        controls
          ?.getRawSession()
          .getActiveHost()
          ?.reportError?.({ cause: error, phase, pluginName: 'EditorRoot' });
      }
    };
    type Phase = 'nodeChange' | 'textChange' | 'commit' | 'catchUp';
    const deliver = (commit: Commit, phase: Phase) => {
      if (commit.meta.origin === 'read:invalidate') return;
      if (
        lens &&
        commit.docChanged &&
        sameValue(commit.before, commit.after) &&
        sameValue(commit.selectionBefore, commit.selectionAfter)
      ) {
        return;
      }
      last.current = { editor, version: commit.version };
      const cb = callbacks.current;
      const event = { commit, editor: observed };
      if (
        (phase === 'nodeChange' || phase === 'catchUp') &&
        cb.onNodeChange &&
        (commit.changed.has('structure') || commit.changed.has('properties'))
      ) {
        invoke(() => {
          const children = (value: DocumentValue) =>
            !root || root === 'main'
              ? value.children
              : value.roots && Object.hasOwn(value.roots, root)
                ? value.roots[root]
                : [];
          const previous = children(commit.before);
          const node =
            children(commit.after).find(
              (item, i) => !sameValue(previous[i], item)
            ) ?? null;
          cb.onNodeChange?.({ ...event, node });
        }, 'node-change-listener');
      }
      if (
        (phase === 'textChange' || phase === 'catchUp') &&
        cb.onTextChange &&
        commit.changed.has('text')
      ) {
        invoke(
          () =>
            cb.onTextChange?.({
              ...event,
              text: editor.read.text.string([]),
            }),
          'text-change-listener'
        );
      }
      if (phase !== 'commit' && phase !== 'catchUp') return;
      if (cb.onCommit) invoke(() => cb.onCommit?.(commit));
      const valueChanged = commit.docChanged || commit.changed.has('records');
      const selection = scoped(commit.selectionAfter);
      const selectionChanged =
        commit.selectionChanged &&
        !sameValue(selection, scoped(commit.selectionBefore));
      const value = commit.after as DocumentValue & {
        readonly [key: string]: unknown;
      };
      if ((valueChanged || selectionChanged) && cb.onChange) {
        invoke(() => cb.onChange?.({ ...event, value }));
      }
      if (valueChanged && cb.onValueChange) {
        invoke(() => cb.onValueChange?.({ ...event, value }));
      }
      if (selectionChanged && cb.onSelectionChange) {
        invoke(() => cb.onSelectionChange?.({ ...event, selection }));
      }
    };
    const pending: Array<[Commit, Phase]> = [];
    const enqueue = (commit: Commit, phase: Phase) => {
      if (pending.push([commit, phase]) > 1) return;
      try {
        for (const next of pending) deliver(...next);
      } finally {
        pending.length = 0;
      }
    };
    const observer = EDITOR_INTERNALS.get(observed);
    const stopNodes =
      watchNodes &&
      observer?.subscribeChange('nodeChange', (commit) =>
        enqueue(commit, 'nodeChange')
      );
    const stopText =
      watchText &&
      observer?.subscribeChange('textChange', (commit) =>
        enqueue(commit, 'textChange')
      );
    const stop = observed.subscribe((commit) => enqueue(commit, 'commit'));
    if (last.current?.editor !== editor) {
      last.current = { editor, version: editor.read.version() };
    }
    const current = observed.lastCommit();
    if (current && current.version > last.current.version) {
      enqueue(current, 'catchUp');
    }
    return () => {
      if (stopNodes) stopNodes();
      if (stopText) stopText();
      stop();
    };
  }, [
    callbacks,
    editor,
    props.root,
    source,
    watchCommits,
    watchNodes,
    watchText,
  ]);
  return null;
}

/** Provides an editor instance, view scoping, decorations, and event hooks to descendant components. */
export function EditorRoot(props: EditorRootProps): ReactElement {
  const { editor, decorations, authored, root, unknownWidget, readOnly } =
    props;
  const Root =
    editor &&
    (editorProviders.get(editor) ?? findContentRuntime(editor.kit)?.Root);
  if (Root) return createElement(Root, props);
  if (!editor) return createElement(Fragment, null, props.children);
  if (props.lens || props.nested || authored) {
    throw new Error('Use createEditor from platejs/react for scoped views.');
  }
  return createElement(
    EditorProviderContext.Provider,
    { value: null },
    createElement(
      EditorContext.Provider,
      { value: editor },
      createElement(EditorRootObservers, { editor, source: editor, props }),
      createElement(
        EditorReadOnlyContext.Provider,
        { value: Boolean(readOnly) },
        createElement(
          EditorControllerRootContext.Provider,
          {
            value: {
              authored,
              decorations: decorations as PlateViewProps['decorations'],
              meta: null,
              primary: props.primary,
              root,
              unknownWidget,
            },
          },
          props.children
        )
      )
    )
  );
}

export function ScopedEditorRoot(props: EditorRootProps): ReactElement {
  const {
    authored,
    children,
    decorations,
    editor,
    lens,
    nested,
    primary,
    readOnly,
    unknownWidget,
    root,
  } = props;
  const parentEditor = useCoreOptionalEditor();
  const parentElCtx = useContext(ElementContext);
  const nestedRef = useLatestRef(nested);
  const parentElCtxRef = useLatestRef(parentElCtx);

  const { authorId, intent, mode, preview, proposeOnly } = (authored ?? {}) as {
    readonly authorId?: string;
    readonly intent?: 'edit' | 'propose';
    readonly mode?: string;
    readonly preview?: 'accepted' | 'proposed';
    readonly proposeOnly?: boolean;
  };
  const isProposeOnly = proposeOnly || mode === 'propose-only';
  const scopedAuthored = useMemo(() => {
    if (preview === undefined && intent !== 'propose' && !isProposeOnly) {
      return undefined;
    }
    return {
      ...(authorId !== undefined && { authorId }),
      ...(intent !== undefined && { intent }),
      ...(mode !== undefined && { mode }),
      ...(preview !== undefined && { preview }),
      ...(proposeOnly !== undefined && { proposeOnly }),
    };
  }, [authorId, intent, isProposeOnly, mode, preview, proposeOnly]);

  const createScope = (generation: number) => {
    const view = editor
      ? createEditorView(editor, {
          ...(scopedAuthored && { authored: scopedAuthored }),
          ...(lens !== undefined && { lens }),
          ...(readOnly !== undefined && { readOnly }),
          root: root ?? editor.read.view.root() ?? 'main',
        })
      : null;
    if (view && readOnly === true) setEditorViewing(view, true);
    return {
      authorId,
      editor,
      generation,
      lens,
      mode,
      proposeOnly,
      root,
      view,
    };
  };
  const [scope, setScope] = useState(() => createScope(0));
  let current = scope;
  if (
    scope.authorId !== authorId ||
    scope.editor !== editor ||
    scope.lens !== lens ||
    scope.mode !== mode ||
    scope.proposeOnly !== proposeOnly ||
    scope.root !== root
  ) {
    current = createScope(scope.generation + Number(scope.editor !== editor));
    setScope(current);
  }
  const { generation, view: effectiveEditor } = current;
  React.useInsertionEffect(() => {
    if (!effectiveEditor) return undefined;
    return () => EDITOR_INTERNALS.get(effectiveEditor)?.retireView?.();
  }, [effectiveEditor]);

  const caretSource = root || lens ? effectiveEditor : editor;
  const presentationStore = useMemo(
    () => createEditorPresentationStore(caretSource),
    [caretSource]
  );
  if (effectiveEditor) {
    bindEditorPresentation(effectiveEditor, presentationStore);
  }
  const isPrimaryRoot = primary !== false;
  const isNestedRoot = Boolean(nested);
  const controllerRootMeta = useMemo<EditorControllerRootMeta | null>(
    () =>
      editor && effectiveEditor
        ? {
            pointer: bindContentPointer,
            createView: createEditorView,
            initialView: effectiveEditor,
            source: lens ? effectiveEditor : editor,
            isPrimary: isPrimaryRoot,
            readOnly: Boolean(readOnly),
            nested: isNestedRoot,
          }
        : null,
    [editor, effectiveEditor, isNestedRoot, isPrimaryRoot, lens, readOnly]
  );

  const rootContext = useMemo(
    () => ({
      authored,
      decorations: decorations as PlateViewProps['decorations'],
      meta: controllerRootMeta,
      unknownWidget,
    }),
    [authored, controllerRootMeta, decorations, unknownWidget]
  );
  const previous = useRef({ view: effectiveEditor, intent, preview });
  useIsomorphicLayoutEffect(() => {
    const prev = previous.current;
    previous.current = { view: effectiveEditor, intent, preview };
    if (
      !effectiveEditor ||
      prev.view !== effectiveEditor ||
      isProposeOnly ||
      (prev.intent === intent && prev.preview === preview)
    ) {
      return;
    }
    syncViewAuthored(
      effectiveEditor,
      scopedAuthored,
      preview !== undefined ? { preview } : intent ? { intent } : undefined
    );
  }, [effectiveEditor, intent, isProposeOnly, preview, scopedAuthored]);

  useEffect(() => {
    if (!effectiveEditor) return;
    const runtime = getOrCreateDomRuntime(effectiveEditor);
    if (runtime.authored !== authored) {
      runtime.authored = authored;
      notifyDomRuntime(effectiveEditor);
    }
    (
      effectiveEditor as Editor & {
        readonly setViewState?: (
          patch: Readonly<Record<string, unknown>>
        ) => void;
      }
    ).setViewState?.({ authored });
  }, [authored, effectiveEditor]);

  useEffect(() => {
    if (
      !isNestedRoot ||
      !parentEditor ||
      !effectiveEditor ||
      parentEditor === effectiveEditor
    ) {
      return undefined;
    }

    const onKeyDown = (event: KeyboardEvent, boundEditable: HTMLElement) => {
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      const parentEditable =
        EDITOR_DOM_RUNTIME.get(parentEditor)?.editableElement ??
        parentEditor.api?.dom?.editable?.() ??
        null;
      // Require physical DOM containment so portaled editors never hijack the parent editor.
      if (
        !parentEditable ||
        parentEditable === boundEditable ||
        !parentEditable.contains(boundEditable)
      ) {
        return;
      }

      const rawNested = nestedRef.current;
      if (!rawNested) return;
      const nestedCfg: EditorRootNestedOptions =
        typeof rawNested === 'object' ? rawNested : {};

      if (
        nestedCfg.undo === 'host' &&
        !isNativeTextControlTarget(event.composedPath?.()[0] ?? event.target)
      ) {
        const redo = isHotkey(['mod+shift+z', 'mod+y'], event);
        if (redo || isHotkey('mod+z', event)) {
          const port = getEditorHistoryPort(parentEditor);
          const canRun = redo ? port?.canRedo?.() : port?.canUndo?.();
          if (port && (canRun ?? true)) {
            // native-override: nested editors can route undo and redo to host history.
            event.preventDefault();
            event.stopPropagation();
            if (redo) port.redo();
            else port.undo();
            return;
          }
        }
      }

      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const escape = nestedCfg.exitOnEscape ?? (rawNested === true && 'block');
      let exit: 'after' | 'before' | 'block' | 'backward' | 'forward';
      if (
        event.key === 'Escape' &&
        !event.shiftKey &&
        escape &&
        escape !== 'none'
      ) {
        exit = escape;
      } else if (event.key === 'Tab' && nestedCfg.exitOnTab) {
        exit = event.shiftKey ? 'backward' : 'forward';
      } else return;
      const hostPath = resolveHostBlockPath(
        parentEditor,
        undefined,
        parentElCtxRef.current,
        boundEditable,
        parentEditable
      );
      if (!hostPath || nestedCfg.onExit?.(exit) === false) return;
      // native-override: Escape and Tab leave a physically contained editor through its host block.
      event.preventDefault();
      event.stopPropagation();
      const point =
        exit === 'block'
          ? null
          : findAdjacentEditableExitPoint(
              parentEditor,
              hostPath,
              exit === 'before' || exit === 'backward' ? 'backward' : 'forward'
            );
      focusEditableWithSelection(
        parentEditor,
        parentEditable,
        point
          ? { anchor: point, focus: point, kind: 'text' }
          : { kind: 'node', paths: [hostPath] },
        'nested-editor:exit'
      );
    };

    return bindNestedEditableKeyDown(effectiveEditor, onKeyDown);
  }, [effectiveEditor, isNestedRoot, nestedRef, parentElCtxRef, parentEditor]);

  return createElement(
    EditorPresentationContext.Provider,
    { value: presentationStore },
    createElement(
      EditorProviderContext.Provider,
      { value: null },
      createElement(
        EditorControllerRootContext.Provider,
        { value: rootContext },
        effectiveEditor
          ? createElement(
              EditorContext.Provider,
              { value: effectiveEditor, key: generation },
              createElement(EditorRootObservers, {
                editor: effectiveEditor,
                source: editor ?? effectiveEditor,
                props,
              }),
              createElement(
                FollowCaretContext.Provider,
                { value: true },
                children
              ),
              controllerRootMeta &&
                createElement(EditorLock, { meta: controllerRootMeta })
            )
          : createElement(Fragment, null, children)
      )
    )
  );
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
    const coreEditor = (editor ?? null) as CoreEditor | null;
    if (!coreEditor) {
      return { containerRef: null, editableRef: null, editor: null };
    }

    let ownContainer: HTMLDivElement | null = null;
    let ownEditable: HTMLDivElement | null = null;

    return {
      containerRef: {
        get current() {
          const rt = EDITOR_DOM_RUNTIME.get(coreEditor);
          const model = unwrapModelEditor(coreEditor);
          const modelRt =
            model !== coreEditor ? EDITOR_DOM_RUNTIME.get(model) : undefined;
          return (
            ownContainer ??
            rt?.containerRef.current ??
            modelRt?.containerRef.current ??
            null
          );
        },
        set current(next) {
          ownContainer = next;
        },
      },
      editableRef: {
        get current() {
          const rt = EDITOR_DOM_RUNTIME.get(coreEditor);
          const model = unwrapModelEditor(coreEditor);
          const modelRt =
            model !== coreEditor ? EDITOR_DOM_RUNTIME.get(model) : undefined;
          return (
            ownEditable ??
            rt?.editableRef.current ??
            (rt?.editableElement as HTMLDivElement | null) ??
            (coreEditor.api?.dom?.editable?.() as
              | HTMLDivElement
              | null
              | undefined) ??
            modelRt?.editableRef.current ??
            (modelRt?.editableElement as HTMLDivElement | null) ??
            null
          );
        },
        set current(next) {
          ownEditable = next;
        },
      },
      editor: coreEditor,
    };
  }, [editor]);

  return createElement(EditorProviderContext.Provider, { value }, children);
}
