import type {
  AnyEditor as Editor,
  EditorUpdateTag,
  Value,
} from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import { withActiveReadViewScope } from './active-scope';
import {
  getAuthoredViewCommit,
  hasAuthoredRuntime,
  withAuthoredUpdateView,
} from './authored-runtime';
import { createCommandDispatch } from './command-dispatch';
import {
  assertNoDocumentViewRead,
  withDocumentViewRead,
} from './document-view-read';
import { getCurrentSelectionRoot } from './draft-selection';
import type { InternalEditorRuntime } from './editor-runtime';
import { withEditorUpdateRoot } from './owner-store';
import { MAIN_ROOT_KEY } from './public-root';
import { withElementIdMint } from './reserved-element-id';
import { readSyncActorElementMint } from './shared-room';
import { getStateView } from './state-view';
import { getTargetRuntime, withEditorTargetRuntime } from './target-runtime';
import { getUpdateView } from './transaction-view';
import {
  notifyViewCommitListener,
  readLensLastVisibleCommit,
  withLensDraftScope,
  withViewUpdateContext,
} from './view-commit';
import {
  HISTORY_PROPOSE_ONLY_TAGS,
  isProposeOnlyPresentation,
  PRIVILEGED_PROPOSE_ONLY_TAGS,
  refuseWritePolicy,
} from './view-presentation';
import {
  assertViewWritable,
  getViewAuthor,
  isShown,
  isViewReadOnly,
  ownsFocus,
  viewFocus,
  type ViewScope,
  withRootGenerator,
  withRootRead,
  withViewSelection,
  withViewSnapshot,
} from './view-scope';

export const createViewRuntime = <V extends Value>(
  editor: Editor<V>,
  baseRuntime: InternalEditorRuntime<V>,
  viewScope: ViewScope,
  getViewEditor: () => Editor<V> | null
): InternalEditorRuntime<V> => {
  const rootRead = <TMethod extends (...args: any[]) => any>(
    method: TMethod
  ): TMethod =>
    ((...args: Parameters<TMethod>): ReturnType<TMethod> =>
      withDocumentViewRead(getViewEditor() ?? editor, () =>
        withRootRead(editor, viewScope, () => method(...args))
      )) as TMethod;

  const rootGen = <TMethod extends (...args: any[]) => Iterable<any>>(
    method: TMethod
  ): TMethod =>
    ((...args: Parameters<TMethod>) =>
      withRootGenerator(
        editor,
        viewScope,
        () => method(...args),
        false
      )) as unknown as TMethod;

  return Object.freeze({
    above: rootRead(baseRuntime.above),
    after: rootRead(baseRuntime.after),
    before: rootRead(baseRuntime.before),
    can: (fn, canOptions) => {
      if (isViewReadOnly(viewScope)) return false;

      const confined = isProposeOnlyPresentation(viewScope.presentation);

      if (confined && !hasAuthoredRuntime(editor)) {
        throw new Error(
          'A propose-only view requires the authored plugin to be installed.'
        );
      }

      const tags =
        confined || canOptions?.tags
          ? [
              ...(canOptions?.tags ?? []),
              ...(confined ? (['history-skip'] as const) : []),
            ]
          : undefined;

      const activeView = getViewEditor() ?? editor;
      const runCan = () =>
        withLensDraftScope(editor, viewScope, true, () =>
          baseRuntime.can(() => fn(getUpdateView(activeView)), {
            ...canOptions,
            placement: viewScope.presentation,
            root: viewScope.root,
            tags,
          })
        );
      const targetRuntime = getViewEditor()
        ? getTargetRuntime(getDefined(getViewEditor()))
        : null;

      if (targetRuntime) {
        return withAuthoredUpdateView(editor, activeView, () =>
          withEditorTargetRuntime(editor, targetRuntime, runCan)
        );
      }
      if (viewScope.root !== MAIN_ROOT_KEY) {
        return withAuthoredUpdateView(editor, activeView, () =>
          withEditorTargetRuntime(editor, null, runCan)
        );
      }

      return withAuthoredUpdateView(editor, activeView, runCan);
    },
    edges: rootRead(baseRuntime.edges),
    elementReadOnly: rootRead(baseRuntime.elementReadOnly),
    first: rootRead(baseRuntime.first),
    fragment: rootRead(baseRuntime.fragment),
    getChildList: rootRead(baseRuntime.getChildList),
    getChildren: rootRead(baseRuntime.getChildren),
    getFragment: rootRead(baseRuntime.getFragment),
    getLastCommit: () => {
      if (viewScope.document) return null;
      if (viewScope.lensSession) {
        return readLensLastVisibleCommit(
          editor,
          viewScope,
          getViewEditor(),
          viewScope.lensSession
        );
      }

      const commit = baseRuntime.getLastCommit();

      return commit
        ? getAuthoredViewCommit(getViewEditor() ?? editor, commit)
        : null;
    },
    getNodeKey: rootRead(baseRuntime.getNodeKey),
    getPathByNodeKey: rootRead(baseRuntime.getPathByNodeKey),
    getSelection: () =>
      withDocumentViewRead(getViewEditor() ?? editor, () =>
        withRootRead(editor, viewScope, () =>
          withViewSelection(
            baseRuntime.getSelection(),
            viewScope,
            getCurrentSelectionRoot(editor)
          )
        )
      ),
    getSnapshot: () =>
      withDocumentViewRead(getViewEditor() ?? editor, () =>
        withRootRead(editor, viewScope, () =>
          withViewSnapshot(
            baseRuntime.getSnapshot(),
            viewScope,
            getCurrentSelectionRoot(editor)
          )
        )
      ),
    getViewState: (key) =>
      key === 'composing'
        ? (viewFocus(viewScope)?.composing ?? false)
        : key === 'focused'
          ? (viewFocus(viewScope)?.focused ?? false)
          : isViewReadOnly(viewScope),
    hasBlocks: baseRuntime.hasBlocks,
    hasInlines: baseRuntime.hasInlines,
    hasPath: rootRead(baseRuntime.hasPath),
    hasSurface: () => isShown(viewScope),
    hasTexts: baseRuntime.hasTexts,
    install: baseRuntime.install,
    isBlock: baseRuntime.isBlock,
    isEdge: rootRead(baseRuntime.isEdge),
    isEmpty: baseRuntime.isEmpty,
    isEnd: rootRead(baseRuntime.isEnd),
    isStart: rootRead(baseRuntime.isStart),
    last: rootRead(baseRuntime.last),
    leaf: rootRead(baseRuntime.leaf),
    levels: rootGen(baseRuntime.levels),
    mountedIn: viewScope.mountedIn,
    next: rootRead(baseRuntime.next),
    ownerRuntime: viewScope.document ? undefined : baseRuntime,
    parent: rootRead(baseRuntime.parent),
    path: rootRead(baseRuntime.path),
    point: rootRead(baseRuntime.point),
    policySource: viewScope.policySource,
    positions: rootGen(baseRuntime.positions),
    preparePluginPublication: baseRuntime.preparePluginPublication,
    presentation: viewScope.presentation,
    previous: rootRead(baseRuntime.previous),
    range: rootRead(baseRuntime.range),
    read: (fn) => {
      if (!viewScope.document) assertNoDocumentViewRead(editor);

      const activeView = getViewEditor() ?? editor;

      return withDocumentViewRead(activeView, () =>
        baseRuntime.read(() =>
          withActiveReadViewScope(
            editor,
            (inner) => withRootRead(editor, viewScope, inner),
            () => fn(getStateView(activeView))
          )
        )
      );
    },
    registerSurface: (readOnly) => {
      const kind = readOnly ? 'readOnly' : 'writable';

      viewScope.surfaces[kind] += 1;

      return () => {
        viewScope.surfaces[kind] -= 1;
      };
    },
    runCommand: createCommandDispatch(() => {
      assertViewWritable(viewScope);

      const viewEditor = getViewEditor();

      if (!viewEditor) {
        throw new Error('Editor view is not initialized.');
      }

      return viewEditor;
    }),
    schema: baseRuntime.schema,
    setViewState: (key, value) => {
      if (viewScope.document) return false;
      if (key === 'readOnly') {
        const changed = viewScope.readOnly !== value;
        viewScope.readOnly = value;
        return changed;
      }
      if (!ownsFocus(viewScope)) return false;

      const changed = viewScope[key] !== value;
      viewScope[key] = value;
      return changed;
    },
    shouldMergeNodesRemovePrevNode: baseRuntime.shouldMergeNodesRemovePrevNode,
    string: rootRead(baseRuntime.string),
    subscribe: (listener) => {
      if (viewScope.document) return () => {};

      return baseRuntime.subscribe((sourceChange) =>
        notifyViewCommitListener(
          editor,
          viewScope,
          getViewEditor,
          sourceChange,
          listener
        )
      );
    },
    subscribeCommit: (listener) => {
      if (viewScope.document) return () => {};

      return baseRuntime.subscribeCommit((sourceChange) =>
        notifyViewCommitListener(
          editor,
          viewScope,
          getViewEditor,
          sourceChange,
          listener
        )
      );
    },
    subscribeFence: (listener) => {
      if (viewScope.document) return () => {};

      return baseRuntime.subscribeFence((sourceChange) =>
        notifyViewCommitListener(
          editor,
          viewScope,
          getViewEditor,
          sourceChange,
          listener
        )
      );
    },
    unhangRange: rootRead(baseRuntime.unhangRange),
    update: (fn, updateOptions) => {
      assertViewWritable(viewScope);

      const confined = isProposeOnlyPresentation(viewScope.presentation);
      let privilegedTag: string | undefined;
      let effectiveOptions = updateOptions;

      if (confined) {
        if (!hasAuthoredRuntime(editor)) {
          throw new Error(
            'A propose-only view requires the authored plugin to be installed.'
          );
        }

        const filteredTags: EditorUpdateTag[] = [];

        for (const tag of updateOptions?.tags ?? []) {
          if (PRIVILEGED_PROPOSE_ONLY_TAGS.has(tag)) {
            privilegedTag ??= tag;
          } else if (
            !HISTORY_PROPOSE_ONLY_TAGS.has(tag) &&
            tag !== 'history-skip'
          ) {
            filteredTags.push(tag);
          }
        }
        filteredTags.push('history-skip');
        effectiveOptions = {
          ...updateOptions,
          tags: filteredTags,
        };
      }

      const activeView = getViewEditor() ?? editor;
      const runUpdate = () =>
        withLensDraftScope(editor, viewScope, false, () =>
          withEditorUpdateRoot(editor, viewScope.root, () =>
            baseRuntime.update(
              (_ownerTransaction, context) => {
                if (privilegedTag !== undefined) {
                  refuseWritePolicy(`tag "${privilegedTag}"`);
                }

                return fn(
                  getUpdateView(activeView),
                  withViewUpdateContext(
                    editor,
                    context,
                    viewScope,
                    getViewEditor
                  )
                );
              },
              { ...effectiveOptions, placement: viewScope.presentation }
            )
          )
        );
      const targetRuntime = getViewEditor()
        ? getTargetRuntime(getDefined(getViewEditor()))
        : null;
      const viewAuthor = getViewAuthor(activeView);
      const actorMint =
        viewAuthor === undefined
          ? null
          : readSyncActorElementMint(editor, viewAuthor);
      const runInView = () => {
        if (targetRuntime) {
          return withAuthoredUpdateView(editor, activeView, () =>
            withEditorTargetRuntime(editor, targetRuntime, runUpdate)
          );
        }
        if (viewScope.root !== MAIN_ROOT_KEY) {
          return withAuthoredUpdateView(editor, activeView, () =>
            withEditorTargetRuntime(editor, null, runUpdate)
          );
        }

        return withAuthoredUpdateView(editor, activeView, runUpdate);
      };

      return actorMint ? withElementIdMint(actorMint, runInView) : runInView();
    },
    void: rootRead(baseRuntime.void),
  }) satisfies InternalEditorRuntime<V>;
};
