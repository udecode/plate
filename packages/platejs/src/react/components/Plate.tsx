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
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import { getPlateDecorationSources } from '../../internal/plugin/getPlateDecorationSources';
import type { Editor, EditorReference } from '../editor/Editor';
import { getPlateEditorInstanceKey } from '../internal/getPlateEditorInstanceKey';
import {
  PlateCaretScope,
  PlateModelContext,
  PlateModelRevisionContext,
  PlateReadOnlyContext,
} from '../internal/plate-context';
import { EditorRoot as RuntimeEditorRoot } from '../internal/plite-components';
import { usePlateInstancesWarn } from '../internal/usePlateInstancesWarn';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';
import type {
  NestedEditorOptions,
  RenderUnknownElementRenderer,
} from '../plite-react';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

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
    const cleanups: Array<() => void> = [];

    if (hasNodeChange) {
      cleanups.push(
        subscribeEditorNodeChange(editor, (context) => {
          runEditorObserver(
            editor,
            'node-change-listener',
            () => {
              observersRef.current.onNodeChange?.({
                ...context,
                editor,
              });
            },
            'EditorRoot'
          );
        })
      );
    }

    if (hasTextChange) {
      cleanups.push(
        subscribeEditorTextChange(editor, (context) => {
          runEditorObserver(
            editor,
            'text-change-listener',
            () => {
              observersRef.current.onTextChange?.({
                ...context,
                editor,
              });
            },
            'EditorRoot'
          );
        })
      );
    }

    return () => {
      cleanups.forEach((cleanup) => cleanup());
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

      runEditorObserver(
        editor,
        'commit-listener',
        () => {
          innerOnCommit?.(context);
        },
        'EditorRoot'
      );

      if (valueChanged && innerOnValueChange) {
        const value = getCommitDocumentValue(commit) ?? editor.read.value();

        runEditorObserver(
          editor,
          'commit-listener',
          () => {
            innerOnValueChange({
              ...context,
              value,
            });
          },
          'EditorRoot'
        );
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
        runEditorObserver(
          editor,
          'commit-listener',
          () => {
            innerOnSelectionChange({
              ...context,
              selection: snapshot.selection,
            });
          },
          'EditorRoot'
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
  const editorReadOnly = useEditorSelector(
    currentEditor,
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const plateReadOnly = readOnly ?? editorReadOnly;
  const model = React.useMemo(
    () => ({ editor: currentEditor, containerRef }),
    [containerRef, currentEditor]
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
        <PlateReadOnlyContext value={plateReadOnly}>
          <PlateModelContext value={model}>
            <PlateModelRevisionContext value={modelRevision}>
              <PlateCaretScope primary={primary ?? true}>
                {children}
              </PlateCaretScope>
            </PlateModelRevisionContext>
          </PlateModelContext>
        </PlateReadOnlyContext>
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
