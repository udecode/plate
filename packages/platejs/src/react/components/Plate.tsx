import React from 'react';

import type {
  EditorCommit,
  EditorCommitContext,
  EditorDocumentValue,
  EditorLens,
  EditorNodeChangeContext,
  EditorTextChangeContext,
  EditorViewOptions,
  Selection,
} from '../../facade';
import {
  createEditorView,
  didCommitChangePersistedValue,
  getCommitDocumentValue,
  isDocumentView,
  isEditorLensView,
  MAIN_ROOT_KEY,
  projectEditorViewCommit,
  runEditorObserver,
  SelectionApi,
  subscribeEditorNodeChange,
  subscribeEditorTextChange,
  subscribePublishedCommits,
  subscribeSharedEditorViewState,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import { getPlateDecorationSources } from '../../internal/plugin/getPlateDecorationSources';
import type { Editor, EditorReference } from '../editor/Editor';
import { getPlateEditorInstanceKey } from '../internal/getPlateEditorInstanceKey';
import { PlateCaretScope, PlateModelContext } from '../internal/plate-context';
import { EditorRoot as RuntimeEditorRoot } from '../internal/plite-components';
import { usePlateInstancesWarn } from '../internal/usePlateInstancesWarn';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';
import type {
  NestedEditorOptions,
  RenderUnknownElementRenderer,
} from '../plite-react';

const NOOP_SUBSCRIBE = () => () => {};

const createReadOnlyStore = (initial: boolean) => {
  let value = initial;
  const listeners = new Set<() => void>();

  return {
    get: () => value,
    set: (next: boolean) => {
      if (value === next) return;
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export type SelectionChangeContext<E = Editor> = CommitContext<E> & {
  selection: Selection;
};

export type CommitContext<E = Editor> = Omit<EditorCommitContext, 'editor'> & {
  editor: E;
};

/** Context passed to `EditorRoot`'s `onNodeChange` callback. */
export type NodeChangeContext<E = Editor> = Omit<
  EditorNodeChangeContext,
  'editor'
> & {
  editor: E;
};

/** Context passed to `EditorRoot`'s `onTextChange` callback. */
export type TextChangeContext<E = Editor> = Omit<
  EditorTextChangeContext,
  'editor'
> & {
  editor: E;
};

export type ValueChangeContext<E = Editor> = CommitContext<E> & {
  value: EditorDocumentValue;
};

export interface EditorRootProps<E extends EditorReference = Editor> {
  /** Native authored input and projection for this mounted view. */
  authored?: NoInfer<E> extends { read: { authored: unknown } }
    ? EditorViewOptions['authored']
    : never;
  children: React.ReactNode;
  editor: E | null;

  /** Bidirectional writable lens projecting this mounted view. */
  lens?: EditorLens;

  /** Policy when this independent `<EditorRoot>` is physically mounted inside a parent `<EditorContent>`. */
  nested?: NestedEditorOptions;

  /** Observe every published editor commit. */
  onCommit?: (context: CommitContext<E>) => void;

  /** Observe canonical node changes for this editor. */
  onNodeChange?: (context: NodeChangeContext<E>) => void;

  /** Observe commits that change this root's selection. */
  onSelectionChange?: (context: SelectionChangeContext<E>) => void;

  /** Observe canonical text changes for this editor. */
  onTextChange?: (context: TextChangeContext<E>) => void;

  /** Observe commits that change the full serializable document value. */
  onValueChange?: (context: ValueChangeContext<E>) => void;

  /** Whether this editor is the primary editor for its controller. */
  primary?: boolean;

  readOnly?: boolean;

  /** Custom renderer for opaque unknown elements preserved under preserve schema policies. */
  renderUnknownElement?: RenderUnknownElementRenderer;

  suppressInstanceWarning?: boolean;
}

const useIsomorphicLayoutEffect =
  typeof document === 'undefined' ? React.useEffect : React.useLayoutEffect;

function PlateEditorObservers({
  editor,
  onCommit,
  onNodeChange,
  onSelectionChange,
  onTextChange,
  onValueChange,
}: Pick<
  EditorRootProps,
  | 'onCommit'
  | 'onNodeChange'
  | 'onSelectionChange'
  | 'onTextChange'
  | 'onValueChange'
> & {
  editor: Editor;
}) {
  const hasCommitObserver =
    !isDocumentView(editor) &&
    Boolean(onCommit || onSelectionChange || onValueChange);
  const observerBaseline = React.useMemo(
    () =>
      hasCommitObserver
        ? { version: editor.read.lastCommit()?.version ?? 0 }
        : null,
    [editor, hasCommitObserver]
  );
  const observerBaselineRef = React.useRef<typeof observerBaseline>(null);
  const lastVersionRef = React.useRef(observerBaseline?.version ?? 0);
  const observersRef = React.useRef({
    onCommit,
    onNodeChange,
    onSelectionChange,
    onTextChange,
    onValueChange,
  });

  React.useInsertionEffect(() => {
    observersRef.current = {
      onCommit,
      onNodeChange,
      onSelectionChange,
      onTextChange,
      onValueChange,
    };
  }, [onCommit, onNodeChange, onSelectionChange, onTextChange, onValueChange]);

  const hasNodeChange = !isDocumentView(editor) && Boolean(onNodeChange);
  const hasTextChange = !isDocumentView(editor) && Boolean(onTextChange);

  useIsomorphicLayoutEffect(() => {
    const bindChange = <TContext extends object>(
      enabled: boolean,
      subscribe: (
        target: Editor,
        listener: (context: TContext) => void
      ) => () => void,
      phase: 'node-change-listener' | 'text-change-listener',
      key: 'onNodeChange' | 'onTextChange'
    ) =>
      enabled
        ? subscribe(editor, (context) =>
            runEditorObserver(
              editor,
              phase,
              () =>
                (
                  observersRef.current[key] as
                    | ((ctx: TContext & { editor: Editor }) => void)
                    | undefined
                )?.({ ...context, editor }),
              'EditorRoot'
            )
          )
        : undefined;
    const stopNode = bindChange(
      hasNodeChange,
      subscribeEditorNodeChange,
      'node-change-listener',
      'onNodeChange'
    );
    const stopText = bindChange(
      hasTextChange,
      subscribeEditorTextChange,
      'text-change-listener',
      'onTextChange'
    );

    return () => {
      stopNode?.();
      stopText?.();
    };
  }, [editor, hasNodeChange, hasTextChange]);

  useIsomorphicLayoutEffect(() => {
    if (!observerBaseline) {
      observerBaselineRef.current = null;
      return undefined;
    }

    if (observerBaselineRef.current !== observerBaseline) {
      observerBaselineRef.current = observerBaseline;
      lastVersionRef.current = observerBaseline.version;
    }

    const mountedRoot = editor.read((state) => state.view.root()) ?? 'main';

    const observeCommit = (sourceCommit: EditorCommit) => {
      if (sourceCommit.version <= lastVersionRef.current) return;
      lastVersionRef.current = sourceCommit.version;

      const {
        onCommit: innerOnCommit,
        onSelectionChange: innerOnSelectionChange,
        onValueChange: innerOnValueChange,
      } = observersRef.current;
      if (!innerOnCommit && !innerOnSelectionChange && !innerOnValueChange) {
        return;
      }

      const projected = projectEditorViewCommit(editor, sourceCommit);
      const { commit } = projected;
      const snapshot = projected.getSnapshot();
      const valueChanged = didCommitChangePersistedValue(editor, commit);
      const context = { commit, editor, snapshot };

      const runCommitObserver = (fn: () => void) =>
        runEditorObserver(editor, 'commit-listener', fn, 'EditorRoot');

      if (innerOnCommit) runCommitObserver(() => innerOnCommit(context));

      if (valueChanged && innerOnValueChange) {
        const value = getCommitDocumentValue(commit) ?? editor.read.value();
        runCommitObserver(() => innerOnValueChange({ ...context, value }));
      }

      const rootSelectionChanged =
        commit.selectionChanged &&
        ((commit.selectionBefore !== null &&
          (commit.selectionBeforeRoot ?? MAIN_ROOT_KEY) === mountedRoot) ||
          (commit.selectionAfter !== null &&
            (commit.selectionAfterRoot ?? MAIN_ROOT_KEY) === mountedRoot));

      if (
        innerOnSelectionChange &&
        rootSelectionChanged &&
        !SelectionApi.equals(
          projected.getBeforeSnapshot().selection,
          snapshot.selection
        )
      ) {
        runCommitObserver(() =>
          innerOnSelectionChange({ ...context, selection: snapshot.selection })
        );
      }
    };

    if (isEditorLensView(editor)) {
      return editor.subscribeCommit((commit) => {
        observeCommit(commit);
      });
    }

    return subscribePublishedCommits(
      editor,
      (commit) => {
        observeCommit(commit);
      },
      { catchUpFromVersion: lastVersionRef.current }
    );
  }, [editor, observerBaseline]);

  return null;
}

function PlateInner({
  authored,
  children,
  containerRef,
  editor,
  lens,
  nested,
  primary,
  readOnly,
  renderUnknownElement,
  onCommit,
  onNodeChange,
  onSelectionChange,
  onTextChange,
  onValueChange,
}: Omit<EditorRootProps, 'authored'> & {
  authored?: EditorViewOptions['authored'];
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const rawEditor = editor ?? failInvariant('Expected value to be defined');
  const currentEditor = React.useMemo(
    () =>
      lens
        ? (createEditorView(
            rawEditor as unknown as Parameters<typeof createEditorView>[0],
            { lens }
          ) as unknown as Editor)
        : rawEditor,
    [lens, rawEditor]
  );
  const modelRevision = usePlateModelRevision(currentEditor);
  const decorations = React.useMemo(() => {
    void modelRevision;

    return getPlateDecorationSources<React.ReactNode>(currentEditor);
  }, [currentEditor, modelRevision]);
  const editorReadOnly = React.useSyncExternalStore(
    React.useCallback(
      (listener: () => void) =>
        readOnly === undefined
          ? subscribeSharedEditorViewState(currentEditor, 'readOnly', listener)
          : NOOP_SUBSCRIBE(),
      [currentEditor, readOnly]
    ),
    () =>
      readOnly === undefined ? currentEditor.read.view.isReadOnly() : false,
    () =>
      readOnly === undefined ? currentEditor.read.view.isReadOnly() : false
  );
  const plateReadOnly = readOnly ?? editorReadOnly;
  const [readOnlyStore] = React.useState(() =>
    createReadOnlyStore(plateReadOnly)
  );

  useIsomorphicLayoutEffect(() => {
    readOnlyStore.set(plateReadOnly);
  }, [plateReadOnly, readOnlyStore]);

  const model = React.useMemo(
    () => ({
      containerRef,
      editor: currentEditor,
      getReadOnly: readOnlyStore.get,
      subscribeReadOnly: readOnlyStore.subscribe,
    }),
    [containerRef, currentEditor, readOnlyStore]
  );

  const hasObservers = Boolean(
    onCommit ||
    onNodeChange ||
    onSelectionChange ||
    onTextChange ||
    onValueChange
  );

  return (
    <>
      {hasObservers ? (
        <PlateEditorObservers
          editor={currentEditor}
          onCommit={onCommit}
          onNodeChange={onNodeChange}
          onSelectionChange={onSelectionChange}
          onTextChange={onTextChange}
          onValueChange={onValueChange}
        />
      ) : null}
      <RuntimeEditorRoot
        authored={authored}
        decorations={decorations}
        editor={currentEditor}
        nested={nested}
        readOnly={plateReadOnly}
        renderUnknownElement={renderUnknownElement}
      >
        <PlateModelContext value={model}>
          <PlateCaretScope primary={primary ?? true}>
            {children}
          </PlateCaretScope>
        </PlateModelContext>
      </RuntimeEditorRoot>
    </>
  );
}

export function EditorRoot<E extends EditorReference = Editor>(
  props: EditorRootProps<E>
): React.ReactElement | null;
export function EditorRoot(props: EditorRootProps<any>) {
  const containerRef = React.useRef<HTMLDivElement>(null);

  if (!props.editor) return null;

  return (
    <>
      {!props.suppressInstanceWarning &&
      (globalThis.__PLATE_INSTANCES__ ?? 0) > 1 ? (
        <PlateInstancesWarn />
      ) : null}
      <PlateInner
        key={getPlateEditorInstanceKey(props.editor)}
        containerRef={containerRef}
        {...props}
      />
    </>
  );
}

function PlateInstancesWarn() {
  usePlateInstancesWarn(false);

  return null;
}
