import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type {
  HistoryMissingParentPolicy,
  HistoryReplayOptions,
  HistoryResult,
  HistoryRevertOptions,
  HistoryRevertTarget,
  HistoryScopeFilter,
  NamedRootKey,
  RootKey,
} from '../..';
import {
  hasEditorHistorySessionFlushOwners,
  readEditorHistoryHeadRoots,
  withPreFlushedEditorHistorySession,
} from '../../core/history-bridge';
import {
  getEditorHistoryCoordinator,
  subscribeEditorHistoryCoordinator,
} from '../../core/history-coordinator';
import { subscribeRootViewPresentation } from '../../core/root-target';
import type { ViewPresentation } from '../../core/view-presentation';
import { isComposingKeyEvent } from '../../dom';
import type { EditorHistoryFocusPolicy as EditableEditorHistoryFocusPolicy } from '../editable/editable-dom-runtime';
import {
  getHistoryDirectionFromNativeEvent,
  type HistoryDirection,
} from '../editable/history-keyboard';
import {
  applyModelOwnedHistoryIntent,
  applyModelOwnedHistoryRevert,
  type HistoryGateAnswer,
  readHistoryGate,
  readRevertGate,
} from '../editable/mutation-history';
import { failInvariant } from '../editable/runtime-editor-api';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import type { Editor } from '../plugin/with-react';
import { MAIN_ROOT_KEY } from '../root-key';
import { useOptionalEditorContext } from './use-editor-context';
import { useEditorSelector } from './use-editor-selector';
import { useGenericSelector } from './use-generic-selector';
import { useOptionalPliteRuntimeContext } from './use-plite-runtime';

/** Focus behavior after mounted undo or redo applies a history batch. */
export type EditorHistoryFocusPolicy = EditableEditorHistoryFocusPolicy;

/** Options for history commands and shortcut handling. */
export type UseEditorHistoryOptions<TRoot extends RootKey = RootKey> = {
  /** Scope undo/redo availability and replay to matching authors or origins. */
  filter?: HistoryScopeFilter;
  focusPolicy?: EditorHistoryFocusPolicy;
  /** Policy when selective replay encounters a deleted parent block. */
  onMissingParent?: HistoryMissingParentPolicy;
} & (
  | {
      /** Bind commands and focus to this existing view, including outside an editor root. */
      editor: Editor<any, any>;
      root?: never;
    }
  | {
      editor?: undefined;
      root?: NamedRootKey<TRoot>;
    }
);

/** Undo/redo availability and command handlers for the document's history. */
export type EditorHistoryController = {
  canRedo: boolean;
  canUndo: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  pending: HistoryDirection | null;
  redo: () => void;
  revert: (
    target: HistoryRevertTarget,
    options?: HistoryRevertOptions
  ) => HistoryResult;
  undo: () => void;
};

type HistoryAnswer = HistoryGateAnswer | Readonly<{ status: 'unchecked' }>;

type HistoryGates = Readonly<{
  presentation: ViewPresentation | null;
  redo: HistoryAnswer;
  undo: HistoryAnswer;
}>;

const EMPTY: HistoryAnswer = Object.freeze({ status: 'empty' });

const UNCHECKED: HistoryAnswer = Object.freeze({ status: 'unchecked' });

const readUncheckedAnswer = (
  editor: Editor,
  direction: HistoryDirection,
  replayOptions?: HistoryReplayOptions
) =>
  readEditorHistoryHeadRoots(
    editor,
    direction,
    replayOptions,
    replayOptions?.onMissingParent
  ) === null
    ? EMPTY
    : UNCHECKED;

const isReady = (answer: HistoryAnswer | undefined) =>
  answer?.status === 'open' || answer?.status === 'unchecked';

const openView = (answer: HistoryAnswer | undefined) =>
  answer?.status === 'open' ? (answer.view as ReactRuntimeEditor) : undefined;

const sameGateAnswer = (a: HistoryAnswer, b: HistoryAnswer) =>
  a === b ||
  (a.status === b.status &&
    openView(a) === openView(b) &&
    (a.status !== 'refused' ||
      (b.status === 'refused' && a.reason === b.reason)));

const historyGatesEquality = (a: HistoryGates | null, b: HistoryGates | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.presentation === b.presentation &&
    sameGateAnswer(a.redo, b.redo) &&
    sameGateAnswer(a.undo, b.undo));

const selectHistoryPending = (state: unknown): HistoryDirection | null =>
  (
    state as { history?: { pending?: () => HistoryDirection | null } }
  ).history?.pending?.() ?? null;

/**
 * Create undo/redo commands and keyboard handling.
 *
 * Without `editor` or `root`, they run through the shown writable view used
 * last, and are on only while a shown writable `Editable` reaches every root
 * the next undo or redo changes. With `editor` or `root`, they replay the next
 * batch whatever roots it changes. With `root`, they are off while no view of
 * it is shown. With `editor`, they can stay on while no `Editable` runs that
 * editor, and a click then does nothing. They are off while their view is
 * read-only or composes text.
 */
const serializeScopeList = (list: readonly string[] | undefined) =>
  list ? list.map((item) => JSON.stringify(item)).join(',') : '';

const subscribeEditorCoordinator = (
  source: Editor,
  listener: () => void
): (() => void) => {
  let stopInner = getEditorHistoryCoordinator(source)?.subscribe(listener);
  const stopBinding = subscribeEditorHistoryCoordinator(source, () => {
    stopInner?.();
    stopInner = getEditorHistoryCoordinator(source)?.subscribe(listener);
    listener();
  });
  const stopCommits = source.subscribeCommit(listener);

  return () => {
    stopInner?.();
    stopBinding();
    stopCommits();
  };
};

export function useEditorHistory<const TRoot extends RootKey = RootKey>({
  editor: providedEditor,
  filter,
  focusPolicy = 'restore-root',
  onMissingParent,
  root: fixedRoot,
}: UseEditorHistoryOptions<TRoot> = {}): EditorHistoryController {
  if (fixedRoot === MAIN_ROOT_KEY) {
    throw new Error('Omit root to bind history to the primary document.');
  }

  const authorsKey = serializeScopeList(filter?.authors);
  const originsKey = serializeScopeList(filter?.origins);
  const ignoredOriginsKey = serializeScopeList(filter?.ignoredOrigins);
  const hasAuthors = filter?.authors !== undefined;
  const hasOrigins = filter?.origins !== undefined;
  const hasIgnoredOrigins = filter?.ignoredOrigins !== undefined;
  const replayOptions = useMemo<HistoryReplayOptions | undefined>(() => {
    if (!hasAuthors && !hasOrigins && !hasIgnoredOrigins && !onMissingParent) {
      return undefined;
    }

    return Object.freeze({
      ...(hasAuthors && filter?.authors
        ? { authors: Object.freeze([...filter.authors]) }
        : {}),
      ...(hasIgnoredOrigins && filter?.ignoredOrigins
        ? { ignoredOrigins: Object.freeze([...filter.ignoredOrigins]) }
        : {}),
      ...(onMissingParent !== undefined ? { onMissingParent } : {}),
      ...(hasOrigins && filter?.origins
        ? { origins: Object.freeze([...filter.origins]) }
        : {}),
    });
    // Stabilize inline filter literals by serialized value so hooks do not re-subscribe every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    authorsKey,
    hasAuthors,
    hasIgnoredOrigins,
    hasOrigins,
    ignoredOriginsKey,
    onMissingParent,
    originsKey,
  ]);

  const context = useOptionalPliteRuntimeContext();
  const contextEditor = useOptionalEditorContext();
  const source =
    providedEditor ??
    context?.runtime ??
    failInvariant('useEditorHistory requires an editor or an EditorRoot.');
  const coordinatorTarget = providedEditor ?? contextEditor ?? source;
  const follows = !providedEditor && !fixedRoot;
  const targetContext = fixedRoot ? context : null;
  const subscribeTarget = useCallback(
    (listener: () => void) =>
      targetContext && fixedRoot
        ? targetContext.subscribeRootTarget(fixedRoot, listener)
        : () => {},
    [fixedRoot, targetContext]
  );
  const readTarget = useCallback(
    () =>
      targetContext && fixedRoot
        ? targetContext.getRootTarget(fixedRoot)
        : null,
    [fixedRoot, targetContext]
  );
  const target = useSyncExternalStore(subscribeTarget, readTarget, readTarget);
  const fixedView = providedEditor ?? target?.view;
  const contextScope = context?.historyScope;
  const readGates = useCallback((): HistoryGates | null => {
    if (!follows) {
      return {
        presentation: null,
        redo: readUncheckedAnswer(source, 'redo', replayOptions),
        undo: readUncheckedAnswer(source, 'undo', replayOptions),
      };
    }

    return contextScope
      ? {
          presentation: contextScope.presentation,
          redo: readHistoryGate(contextScope, 'redo', undefined, replayOptions),
          undo: readHistoryGate(contextScope, 'undo', undefined, replayOptions),
        }
      : null;
  }, [contextScope, follows, replayOptions, source]);
  const [gates, updateGates] = useGenericSelector(
    readGates,
    historyGatesEquality
  );
  const presentation = gates?.presentation;

  useEffect(() => {
    const stopCommits = source.subscribeCommit(() => updateGates());
    const stopNotice = presentation
      ? subscribeRootViewPresentation(presentation, updateGates)
      : undefined;

    updateGates();

    return () => {
      stopCommits();
      stopNotice?.();
    };
  }, [presentation, source, updateGates]);

  const undoView = follows ? openView(gates?.undo) : fixedView;
  const redoView = follows ? openView(gates?.redo) : fixedView;
  const shown = providedEditor || follows ? true : (target?.shown ?? false);
  const undoReadOnly = useEditorSelector(
    undoView ?? source,
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const redoReadOnly = useEditorSelector(
    redoView ?? source,
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const undoComposing = useEditorSelector(
    undoView ?? source,
    (current) => current.read.view.isComposing(),
    { dependsOn: 'composing' }
  );
  const redoComposing = useEditorSelector(
    redoView ?? source,
    (current) => current.read.view.isComposing(),
    { dependsOn: 'composing' }
  );
  const pending = useEditorSelector(source, (current) =>
    current.read(selectHistoryPending)
  );
  const usesCoordinator = !fixedRoot;
  const subscribeCoordinator = useCallback(
    (listener: () => void) =>
      usesCoordinator
        ? subscribeEditorCoordinator(coordinatorTarget, listener)
        : () => {},
    [coordinatorTarget, usesCoordinator]
  );
  const readCoordinatorState = useCallback((): string => {
    if (!usesCoordinator) return '';
    const coord = getEditorHistoryCoordinator(coordinatorTarget);
    if (!coord) return '';
    const busy = coord.isBusy() ? '1' : '0';
    const reveal = coord.canRevealHiddenRoot ? '1' : '0';
    const u = coord.canRun('undo', replayOptions) || '0';
    const r = coord.canRun('redo', replayOptions) || '0';

    return `${busy}:${reveal}:${u}:${r}`;
  }, [coordinatorTarget, replayOptions, usesCoordinator]);
  const coordinatorState = useSyncExternalStore(
    subscribeCoordinator,
    readCoordinatorState,
    readCoordinatorState
  );
  const [coordBusyFlag, coordRevealFlag, coordUndoRaw, coordRedoRaw] =
    coordinatorState ? coordinatorState.split(':') : [];
  const coordBusy = coordBusyFlag === '1';
  const coordCanRevealHidden = coordRevealFlag === '1';
  const coordUndoKind: 'action' | 'editor' | 'retained' | false | null =
    coordUndoRaw === undefined
      ? null
      : coordUndoRaw === '0'
        ? false
        : (coordUndoRaw as 'action' | 'editor' | 'retained');
  const coordRedoKind: 'action' | 'editor' | 'retained' | false | null =
    coordRedoRaw === undefined
      ? null
      : coordRedoRaw === '0'
        ? false
        : (coordRedoRaw as 'action' | 'editor' | 'retained');
  const undoReady = isReady(gates?.undo);
  const redoReady = isReady(gates?.redo);
  const undoHiddenRevealable =
    coordCanRevealHidden &&
    coordUndoKind === 'editor' &&
    gates?.undo?.status === 'refused' &&
    gates.undo.reason === 'hidden';
  const redoHiddenRevealable =
    coordCanRevealHidden &&
    coordRedoKind === 'editor' &&
    gates?.redo?.status === 'refused' &&
    gates.redo.reason === 'hidden';

  const applyHistory = useCallback(
    (direction: HistoryDirection, repeat = false) => {
      if (usesCoordinator) {
        const coord = getEditorHistoryCoordinator(coordinatorTarget);

        if (coord) {
          return coord.dispatchControl(direction, {
            focusPolicy,
            ...(repeat ? { repeat: true } : {}),
            replayOptions,
          });
        }
      }
      const flushTarget = providedEditor ?? source;
      const run = () => {
        const editor = follows
          ? contextScope &&
            openView(
              readHistoryGate(contextScope, direction, undefined, replayOptions)
            )
          : (providedEditor ??
            (targetContext && fixedRoot
              ? targetContext.getRootTarget(fixedRoot)?.view
              : undefined));

        return editor
          ? applyModelOwnedHistoryIntent({
              direction,
              editor,
              focusPolicy,
              origin: 'control',
              replayOptions,
              rootCheck: follows ? 'check' : 'skip',
            })
          : false;
      };

      return withPreFlushedEditorHistorySession(flushTarget, direction, run);
    },
    [
      contextScope,
      coordinatorTarget,
      fixedRoot,
      focusPolicy,
      follows,
      providedEditor,
      replayOptions,
      source,
      targetContext,
      usesCoordinator,
    ]
  );
  const revert = useCallback(
    (
      revertTarget: HistoryRevertTarget,
      revertOptions?: HistoryRevertOptions
    ): HistoryResult => {
      const mergedOptions: HistoryRevertOptions | undefined =
        onMissingParent !== undefined &&
        revertOptions?.onMissingParent === undefined
          ? { ...revertOptions, onMissingParent }
          : revertOptions;
      const flushTarget = providedEditor ?? source;

      return withPreFlushedEditorHistorySession(flushTarget, 'undo', () => {
        let editor: ReactRuntimeEditor | undefined;

        if (follows) {
          if (!contextScope) {
            return Object.freeze({ reason: 'unmounted', status: 'blocked' });
          }

          const gate = readRevertGate(
            contextScope,
            revertTarget,
            mergedOptions?.onMissingParent
          );

          if (gate.status === 'empty') {
            return Object.freeze({ status: 'empty' });
          }
          if (gate.status === 'refused') {
            return Object.freeze({ reason: gate.reason, status: 'blocked' });
          }

          editor = gate.view as ReactRuntimeEditor;
        } else {
          editor = (providedEditor ??
            (targetContext && fixedRoot
              ? targetContext.getRootTarget(fixedRoot)?.view
              : undefined)) as ReactRuntimeEditor | undefined;
        }

        if (!editor) {
          return Object.freeze({ reason: 'unmounted', status: 'blocked' });
        }

        return applyModelOwnedHistoryRevert({
          editor,
          focusPolicy,
          options: mergedOptions,
          origin: 'control',
          target: revertTarget,
        });
      });
    },
    [
      contextScope,
      fixedRoot,
      focusPolicy,
      follows,
      onMissingParent,
      providedEditor,
      source,
      targetContext,
    ]
  );
  const undo = useCallback(() => {
    applyHistory('undo');
  }, [applyHistory]);
  const redo = useCallback(() => {
    applyHistory('redo');
  }, [applyHistory]);
  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;

      const direction = getHistoryDirectionFromNativeEvent(event.nativeEvent);

      if (!direction) return;

      const coordKind = direction === 'undo' ? coordUndoKind : coordRedoKind;
      const isCoordCrossTarget =
        coordKind === 'action' || coordKind === 'retained';
      const branchReadOnly = direction === 'undo' ? undoReadOnly : redoReadOnly;
      const branchComposing =
        direction === 'undo' ? undoComposing : redoComposing;

      if (branchComposing || (!isCoordCrossTarget && branchReadOnly)) return;

      const branchReady =
        direction === 'undo'
          ? undoReady || undoHiddenRevealable
          : redoReady || redoHiddenRevealable;
      const ready =
        coordKind === null
          ? direction === 'undo'
            ? undoReady
            : redoReady
          : isCoordCrossTarget || (coordKind === 'editor' && branchReady);

      if (
        !pending &&
        !ready &&
        !hasEditorHistorySessionFlushOwners(providedEditor ?? source)
      ) {
        return;
      }
      if (!applyHistory(direction, Boolean(event.repeat))) return;

      // native-override: model history handled the undo or redo shortcut so the browser must not also run native undo
      event.preventDefault();
      event.stopPropagation();
    },
    [
      applyHistory,
      coordRedoKind,
      coordUndoKind,
      pending,
      providedEditor,
      redoComposing,
      redoHiddenRevealable,
      redoReadOnly,
      redoReady,
      source,
      undoComposing,
      undoHiddenRevealable,
      undoReadOnly,
      undoReady,
    ]
  );

  return useMemo(
    () => ({
      canRedo:
        shown &&
        !redoComposing &&
        pending === null &&
        !coordBusy &&
        (coordRedoKind === 'action' || coordRedoKind === 'retained'
          ? true
          : !redoReadOnly &&
            (redoReady || redoHiddenRevealable) &&
            coordRedoKind !== false),
      canUndo:
        shown &&
        !undoComposing &&
        pending === null &&
        !coordBusy &&
        (coordUndoKind === 'action' || coordUndoKind === 'retained'
          ? true
          : !undoReadOnly &&
            (undoReady || undoHiddenRevealable) &&
            coordUndoKind !== false),
      onKeyDown,
      pending,
      redo,
      revert,
      undo,
    }),
    [
      coordBusy,
      coordRedoKind,
      coordUndoKind,
      onKeyDown,
      pending,
      redo,
      redoComposing,
      redoHiddenRevealable,
      redoReadOnly,
      redoReady,
      revert,
      shown,
      undo,
      undoComposing,
      undoHiddenRevealable,
      undoReadOnly,
      undoReady,
    ]
  );
}
