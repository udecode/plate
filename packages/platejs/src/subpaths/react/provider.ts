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
  type PlateViewProps,
  registryWidgetAdapter,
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
import { setEditorViewAuthored } from '../../view/authored-state';
import { createEditorView } from '../authored/react/view';
import {
  resolveHostBlockPath,
  focusEditableWithSelection,
  findAdjacentEditableExitPoint,
} from '../foreign-surface/react/hooks';
import { getEditorHistoryPort } from '../history/react/port';
import { setEditorViewing } from '../root/base';
import { bindContentPointer } from './content-pointer';
import {
  type EditorControllerRootMeta,
  EditorProviderContext,
  EditorControllerRootContext,
  EditorAuthoredContext,
  EditorUnknownElementContext,
  EditorDecorationsContext,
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
import type { Editor, ReactDecorationSource } from './types';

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
  onKeyDown: (rawEvent: Event, boundEditable: HTMLElement) => void
): () => void {
  let boundEditable: HTMLElement | null = null;
  const handleKeyDown = (rawEvent: Event) => {
    if (boundEditable) {
      onKeyDown(rawEvent, boundEditable);
    }
  };
  const syncChildListener = () => {
    const nextEditable =
      EDITOR_DOM_RUNTIME.get(effectiveEditor)?.editableElement ??
      effectiveEditor.api?.dom?.editable?.() ??
      null;
    if (nextEditable === boundEditable) return;
    if (boundEditable) {
      boundEditable.removeEventListener('keydown', handleKeyDown, true);
    }
    boundEditable = nextEditable;
    if (boundEditable) {
      boundEditable.addEventListener('keydown', handleKeyDown, true);
    }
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

function buildStableAuthoredOptions(params: {
  readonly authoredAuthorId: string | undefined;
  readonly authoredIntent: 'edit' | 'propose' | undefined;
  readonly authoredMode: string | undefined;
  readonly authoredPreview: 'accepted' | 'proposed' | undefined;
  readonly authoredProposeOnly: boolean | undefined;
  readonly needsAuthoredView: boolean;
}) {
  if (!params.needsAuthoredView) return undefined;
  return {
    ...(params.authoredAuthorId !== undefined
      ? { authorId: params.authoredAuthorId }
      : {}),
    ...(params.authoredIntent !== undefined
      ? { intent: params.authoredIntent }
      : {}),
    ...(params.authoredMode !== undefined ? { mode: params.authoredMode } : {}),
    ...(params.authoredPreview !== undefined
      ? { preview: params.authoredPreview }
      : {}),
    ...(params.authoredProposeOnly !== undefined
      ? { proposeOnly: params.authoredProposeOnly }
      : {}),
  };
}

function syncScopedViewAuthoredOptions(
  view: Editor,
  nextAuthored: ReturnType<typeof buildStableAuthoredOptions>
): void {
  const scopedOpts = (
    view as {
      readonly options?: Record<string, unknown>;
    }
  ).options;
  if (!scopedOpts || typeof scopedOpts !== 'object') return;
  if (nextAuthored !== undefined) {
    scopedOpts.authored = nextAuthored;
  } else {
    delete scopedOpts.authored;
  }
}

function EditorRootObservers(
  props: EditorRootProps & { editor: Editor; source: Editor }
) {
  const { editor, source } = props;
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
    if (
      controls
        ?.getViewScopeChain?.()
        .some((scope) => scope.rawOptions?.document)
    ) {
      return undefined;
    }
    const lens = controls?.getViewScopeChain?.().some((scope) => scope.lens);
    const root = editor.read.view.root();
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
            !root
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
    if (
      last.current?.editor === editor &&
      current &&
      current.version > last.current.version
    ) {
      enqueue(current, 'catchUp');
    }
    return () => {
      if (stopNodes) stopNodes();
      if (stopText) stopText();
      stop();
    };
  }, [callbacks, editor, source, watchCommits, watchNodes, watchText]);
  return null;
}

/** Provides an editor instance, view scoping, decorations, and event hooks to descendant components. */
export function EditorRoot({
  authored,
  children,
  decorations,
  editor,
  lens,
  nested,
  onChange,
  onCommit,
  onNodeChange,
  onTextChange,
  onSelectionChange,
  onValueChange,
  primary,
  readOnly,
  unknownWidget,
  root,
}: EditorRootProps): ReactElement {
  const parentEditor = useCoreOptionalEditor();
  const parentElCtx = useContext(ElementContext);
  const nestedRef = useLatestRef(nested);
  const parentElCtxRef = useLatestRef(parentElCtx);

  const authoredRecord = authored as
    | {
        readonly authorId?: string;
        readonly intent?: 'edit' | 'propose';
        readonly mode?: string;
        readonly preview?: 'accepted' | 'proposed';
        readonly proposeOnly?: boolean;
      }
    | undefined;
  const authoredIntent = authoredRecord?.intent;
  const authoredPreview = authoredRecord?.preview;
  const authoredAuthorId = authoredRecord?.authorId;
  const authoredMode = authoredRecord?.mode;
  const authoredProposeOnly = authoredRecord?.proposeOnly;
  const needsAuthoredView = Boolean(
    authoredPreview !== undefined ||
    authoredIntent === 'propose' ||
    authoredProposeOnly ||
    authoredMode === 'propose-only'
  );
  const needsScopedView = Boolean(editor);
  const buildScopedEditor = (): Editor | null => {
    if (!editor || !needsScopedView) return editor ?? null;
    const stableAuthored = buildStableAuthoredOptions({
      authoredAuthorId,
      authoredIntent,
      authoredMode,
      authoredPreview,
      authoredProposeOnly,
      needsAuthoredView,
    });
    const created = createEditorView(editor, {
      ...(stableAuthored !== undefined ? { authored: stableAuthored } : {}),
      ...(lens !== undefined ? { lens: lens as any } : {}),
      ...(readOnly !== undefined ? { readOnly } : {}),
      root: root ?? editor.read.view.root() ?? 'main',
    });
    if (readOnly === true) {
      setEditorViewing(created, true);
    }
    return created;
  };
  const [scopedState, setScopedState] = useState<{
    generation: number;
    authoredAuthorId: unknown;
    authoredMode: unknown;
    authoredProposeOnly: unknown;
    editor: Editor | null | undefined;
    lens: unknown;
    needsScopedView: boolean;
    root: string | undefined;
    view: Editor | null;
  }>(() => ({
    authoredAuthorId,
    authoredMode,
    authoredProposeOnly,
    editor,
    lens,
    needsScopedView,
    root,
    generation: 0,
    view: buildScopedEditor(),
  }));
  const scopedDepsChanged =
    scopedState.authoredAuthorId !== authoredAuthorId ||
    scopedState.authoredMode !== authoredMode ||
    scopedState.authoredProposeOnly !== authoredProposeOnly ||
    scopedState.editor !== editor ||
    scopedState.lens !== lens ||
    scopedState.needsScopedView !== needsScopedView ||
    scopedState.root !== root;
  const scopedEditor = scopedDepsChanged
    ? buildScopedEditor()
    : scopedState.view;
  const generation =
    scopedState.generation + Number(scopedState.editor !== editor);
  if (scopedDepsChanged) {
    setScopedState({
      generation,
      authoredAuthorId,
      authoredMode,
      authoredProposeOnly,
      editor,
      lens,
      needsScopedView,
      root,
      view: scopedEditor,
    });
  }

  React.useInsertionEffect(() => {
    if (!scopedEditor || scopedEditor === editor) return undefined;
    return () => EDITOR_INTERNALS.get(scopedEditor)?.retireView?.();
  }, [editor, scopedEditor]);

  const effectiveEditor = scopedEditor ?? editor ?? null;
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
            registry: registryWidgetAdapter(),
            initialView: effectiveEditor,
            source: lens ? effectiveEditor : editor,
            isPrimary: isPrimaryRoot,
            readOnly: Boolean(readOnly),
            nested: isNestedRoot,
          }
        : null,
    [editor, effectiveEditor, isNestedRoot, isPrimaryRoot, lens, readOnly]
  );

  const prevAuthoredViewPropRef = useRef<{
    readonly editor: Editor | null;
    readonly intent: 'edit' | 'propose' | undefined;
    readonly preview: 'accepted' | 'proposed' | undefined;
  }>({
    editor: effectiveEditor,
    intent: authoredIntent,
    preview: authoredPreview,
  });

  useIsomorphicLayoutEffect(() => {
    const prev = prevAuthoredViewPropRef.current;
    prevAuthoredViewPropRef.current = {
      editor: effectiveEditor,
      intent: authoredIntent,
      preview: authoredPreview,
    };
    if (
      !effectiveEditor ||
      effectiveEditor === editor ||
      prev.editor !== effectiveEditor ||
      authoredProposeOnly ||
      authoredMode === 'propose-only' ||
      (prev.intent === authoredIntent && prev.preview === authoredPreview)
    ) {
      return;
    }
    const nextStableAuthored = buildStableAuthoredOptions({
      authoredAuthorId,
      authoredIntent,
      authoredMode,
      authoredPreview,
      authoredProposeOnly,
      needsAuthoredView,
    });
    syncScopedViewAuthoredOptions(effectiveEditor, nextStableAuthored);
    const nextView =
      authoredPreview !== undefined
        ? ({ preview: authoredPreview } as const)
        : authoredIntent !== undefined
          ? ({ intent: authoredIntent } as const)
          : undefined;
    setEditorViewAuthored(effectiveEditor, nextView);
  }, [
    authoredAuthorId,
    authoredIntent,
    authoredMode,
    authoredPreview,
    authoredProposeOnly,
    editor,
    effectiveEditor,
    needsAuthoredView,
  ]);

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

  const hasNested = Boolean(nested);
  useEffect(() => {
    if (
      !hasNested ||
      !parentEditor ||
      !effectiveEditor ||
      parentEditor === effectiveEditor
    ) {
      return undefined;
    }

    const onKeyDown = (rawEvent: Event, boundEditable: HTMLElement) => {
      const event = rawEvent as KeyboardEvent;
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      const parentEditable =
        EDITOR_DOM_RUNTIME.get(parentEditor)?.editableElement ??
        parentEditor.api?.dom?.editable?.() ??
        null;
      // Require physical DOM containment so portaled editors never hijack the parent editor.
      if (
        !boundEditable ||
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

      if (nestedCfg.undo === 'host') {
        const rawTarget =
          (typeof event.composedPath === 'function'
            ? event.composedPath()[0]
            : undefined) ?? event.target;
        if (!isNativeTextControlTarget(rawTarget)) {
          const isRedo =
            isHotkey('mod+shift+z', event) || isHotkey('mod+y', event);
          const isUndo = !isRedo && isHotkey('mod+z', event);
          if (isUndo || isRedo) {
            const port = getEditorHistoryPort(parentEditor);
            if (port) {
              const canRun = isRedo
                ? (port.canRedo?.() ?? true)
                : (port.canUndo?.() ?? true);
              if (canRun) {
                // native-override: route nested editor Mod+Z/Mod+Shift+Z to parent history when undo is host
                event.preventDefault();
                event.stopPropagation();
                if (isRedo) port.redo();
                else port.undo();
                return;
              }
            }
          }
        }
      }

      const exitOnEscape =
        nestedCfg.exitOnEscape ?? (rawNested === true ? 'block' : false);
      if (
        exitOnEscape &&
        exitOnEscape !== 'none' &&
        event.key === 'Escape' &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        const hostPath = resolveHostBlockPath(
          parentEditor,
          undefined,
          parentElCtxRef.current,
          boundEditable,
          parentEditable
        );
        if (hostPath) {
          if (nestedCfg.onExit?.(exitOnEscape) === false) return;
          // native-override: Escape exits physically-contained nested editor to parent host block
          event.preventDefault();
          event.stopPropagation();
          if (exitOnEscape === 'block') {
            focusEditableWithSelection(
              parentEditor,
              parentEditable,
              { kind: 'node', paths: [hostPath] },
              'nested-editor:exit'
            );
          } else {
            const pt = findAdjacentEditableExitPoint(
              parentEditor,
              hostPath,
              exitOnEscape === 'before' ? 'backward' : 'forward'
            );
            focusEditableWithSelection(
              parentEditor,
              parentEditable,
              pt
                ? { anchor: pt, focus: pt, kind: 'text' }
                : { kind: 'node', paths: [hostPath] },
              'nested-editor:exit'
            );
          }
        }
        return;
      }

      if (
        nestedCfg.exitOnTab &&
        event.key === 'Tab' &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        const hostPath = resolveHostBlockPath(
          parentEditor,
          undefined,
          parentElCtxRef.current,
          boundEditable,
          parentEditable
        );
        if (hostPath) {
          const direction = event.shiftKey ? 'backward' : 'forward';
          if (nestedCfg.onExit?.(direction) === false) return;
          const pt = findAdjacentEditableExitPoint(
            parentEditor,
            hostPath,
            direction
          );
          // native-override: Tab exits physically-contained nested editor into enclosing parent editor
          event.preventDefault();
          event.stopPropagation();
          focusEditableWithSelection(
            parentEditor,
            parentEditable,
            pt
              ? { anchor: pt, focus: pt, kind: 'text' }
              : { kind: 'node', paths: [hostPath] },
            'nested-editor:exit'
          );
        }
      }
    };

    return bindNestedEditableKeyDown(effectiveEditor, onKeyDown);
  }, [effectiveEditor, hasNested, nestedRef, parentElCtxRef, parentEditor]);

  return createElement(
    EditorPresentationContext.Provider,
    { value: presentationStore },
    createElement(
      EditorProviderContext.Provider,
      { value: null },
      createElement(
        EditorControllerRootContext.Provider,
        { value: controllerRootMeta },
        createElement(
          EditorAuthoredContext.Provider,
          { value: authored },
          createElement(
            EditorUnknownElementContext.Provider,
            { value: unknownWidget },
            createElement(
              EditorDecorationsContext.Provider,
              { value: decorations as PlateViewProps['decorations'] },
              effectiveEditor
                ? createElement(
                    EditorContext.Provider,
                    { value: effectiveEditor, key: generation },
                    createElement(EditorRootObservers, {
                      editor: effectiveEditor,
                      source: editor ?? effectiveEditor,
                      onChange,
                      onCommit,
                      onNodeChange,
                      onTextChange,
                      onSelectionChange,
                      onValueChange,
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
        )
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
