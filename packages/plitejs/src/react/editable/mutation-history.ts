import { getEditorDocumentValue } from '../../core/document-revisions';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
} from '../../core/editor-runtime';
import {
  hasEditorHistoryRuntime,
  readEditorHistoryHeadRoots,
  readEditorHistoryRevertRoots,
} from '../../core/history-bridge';
import { getEditableHistoryCoordinator } from '../../core/history-coordinator';
import type { EditorHistoryHeadRoots } from '../../core/owner-store';
import { toInternalRoot } from '../../core/public-root';
import {
  readLatestShownWritableView,
  readRootViewPresentationRevision,
  readShownWritableRootViews,
  type ShownWritableViews,
} from '../../core/root-target';
import type { ViewPresentation } from '../../core/view-presentation';
import { isProposeOnlyView } from '../../core/view-scope';
import { countCoreWork } from '../../core/work';
import { closestShadowAware } from '../../dom';
import type {
  Editor,
  EditorDocumentValue,
  HistoryMissingParentPolicy,
  HistoryReplayOptions,
  HistoryResult,
  HistoryRevertOptions,
  HistoryRevertTarget,
  RootKey,
} from '../../interfaces/editor';
import { readNamedRootChildren } from '../../internal/root-location';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { MAIN_ROOT_KEY } from '../root-key';
import type {
  EditableDOMRuntime,
  EditorHistoryFocusPolicy,
  HistoryReplayOrigin,
  HistoryRootCheck,
} from './editable-dom-runtime';
import {
  getMountedEditableDOMRuntime,
  getMountedEditableDOMRuntimes,
} from './mounted-dom-runtimes';

export type HistoryGateScope = Readonly<{
  owner: Editor;
  presentation: ViewPresentation;
}>;

export type HistoryGateAnswer =
  | Readonly<{ status: 'empty' }>
  | Readonly<{
      reason: 'hidden' | 'read-only';
      root: RootKey;
      status: 'refused';
    }>
  | Readonly<{ status: 'open'; view: Editor }>;

type Reach = 'hidden' | 'reached' | 'read-only';

type GateMemo = Readonly<{
  answer: HistoryGateAnswer;
  head: EditorHistoryHeadRoots;
  owners: OwnerRoots | null;
  revision: number;
}>;

type OwnerRoots = ReadonlyMap<RootKey, readonly RootKey[]>;

const EMPTY_GATE: HistoryGateAnswer = Object.freeze({ status: 'empty' });

const OWNER_READS = new WeakMap<
  Editor,
  { readonly owners: OwnerRoots; value: EditorDocumentValue }
>();

const GATES = new WeakMap<object, Partial<Record<'redo' | 'undo', GateMemo>>>();

const sameRoots = (a: EditorDocumentValue, b: EditorDocumentValue) => {
  if (a === b) return true;
  if (a.children !== b.children) return false;

  const left = Object.entries(a.roots ?? {});

  countCoreWork('historyGateRootComparisons', left.length);

  return (
    left.length === Object.keys(b.roots ?? {}).length &&
    left.every(
      ([root, children]) => readNamedRootChildren(b.roots, root) === children
    )
  );
};

const sameHead = (a: EditorHistoryHeadRoots, b: EditorHistoryHeadRoots) =>
  a === b ||
  (Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((root, index) => root === b[index]));

const readOwnerRoots = (owner: Editor) => {
  const value = getEditorDocumentValue(owner);
  const known = OWNER_READS.get(owner);

  if (known && sameRoots(known.value, value)) {
    known.value = value;

    return known.owners;
  }

  const owners = getEditorSchema(owner).readContentRootOwnerRoots(value);

  OWNER_READS.set(owner, { owners, value });

  return owners;
};

const viewRoot = (view: Editor) => toInternalRoot(view.read.view.root());

const judgeHistoryHead = (
  { owner, presentation }: HistoryGateScope,
  head: EditorHistoryHeadRoots,
  from: Editor | undefined
): Pick<GateMemo, 'answer' | 'owners'> => {
  if (head === null) return { answer: EMPTY_GATE, owners: null };

  const openThroughUsedView = (root: RootKey): HistoryGateAnswer => {
    if (from) return { status: 'open', view: from };

    const { shown, view } = readLatestShownWritableView(owner, presentation);

    return view
      ? { status: 'open', view }
      : { reason: shown ? 'read-only' : 'hidden', root, status: 'refused' };
  };

  if (head === 'broken' || head === 'blocked' || head.length === 0) {
    return { answer: openThroughUsedView(MAIN_ROOT_KEY), owners: null };
  }

  const fromRoot = from && viewRoot(from);
  const viewsOf = (root: RootKey): ShownWritableViews => {
    const found = readShownWritableRootViews(owner, presentation, root);

    if (!from || root !== fromRoot) return found;

    countCoreWork('shownWritableViewChecks');
    const others = found.views.filter((view) => view !== from);

    return {
      shown: true,
      views: from.read.view.isReadOnly() ? others : [from, ...others],
    };
  };
  let owners: OwnerRoots | null = null;
  const reachThroughOwners = (root: RootKey): Reach => {
    owners ??= readOwnerRoots(owner);
    const visited = new Set([root]);
    const pending = [root];
    let lockedOwner = false;

    for (const at of pending) {
      for (const ownerRoot of owners.get(at) ?? []) {
        if (visited.has(ownerRoot)) continue;
        visited.add(ownerRoot);

        const { shown, views } = viewsOf(ownerRoot);

        if (!shown) pending.push(ownerRoot);
        else if (views.length > 0) return 'reached';
        else lockedOwner = true;
      }
    }

    return lockedOwner ? 'read-only' : 'hidden';
  };

  for (const root of head) {
    const { shown, views } = viewsOf(root);
    const reach = shown
      ? views.length > 0
        ? 'reached'
        : 'read-only'
      : reachThroughOwners(root);

    if (reach !== 'reached') {
      return { answer: { reason: reach, root, status: 'refused' }, owners };
    }
  }

  return { answer: openThroughUsedView(head[0]), owners };
};

const hasReplayScope = (options: HistoryReplayOptions | undefined): boolean =>
  Boolean(
    options &&
    (options.authors !== undefined ||
      options.origins !== undefined ||
      options.ignoredOrigins !== undefined ||
      options.onMissingParent !== undefined)
  );

export const readHistoryGate = (
  scope: HistoryGateScope,
  direction: 'redo' | 'undo',
  from?: Editor,
  replayOptions?: HistoryReplayOptions
): HistoryGateAnswer => {
  if (hasReplayScope(replayOptions)) {
    const head = readEditorHistoryHeadRoots(
      scope.owner,
      direction,
      replayOptions,
      replayOptions?.onMissingParent
    );

    return judgeHistoryHead(scope, head, from).answer;
  }

  const head = readEditorHistoryHeadRoots(scope.owner, direction);
  const revision = readRootViewPresentationRevision(scope.presentation);
  const key = from ?? scope.presentation;
  const gates = GATES.get(key) ?? {};
  const known = gates[direction];

  if (
    known?.revision === revision &&
    sameHead(known.head, head) &&
    (!known.owners || readOwnerRoots(scope.owner) === known.owners)
  ) {
    return known.answer;
  }

  const { answer, owners } = judgeHistoryHead(scope, head, from);

  gates[direction] = { answer, head, owners, revision };
  GATES.set(key, gates);

  return answer;
};

export const readRevertGate = (
  scope: HistoryGateScope,
  target: HistoryRevertTarget,
  onMissingParent?: HistoryMissingParentPolicy
): HistoryGateAnswer => {
  const head = readEditorHistoryRevertRoots(
    scope.owner,
    target,
    onMissingParent
  );

  return judgeHistoryHead(scope, head, undefined).answer;
};

export const getHistoryRuntime = (editor: ReactRuntimeEditor) => {
  const picked = getMountedEditableDOMRuntime(editor);

  if (picked && !picked.readOnly) return picked;

  const mounted = getMountedEditableDOMRuntimes(editor).filter((runtime) =>
    Object.is(runtime.editor, editor)
  );

  return mounted.find((runtime) => !runtime.readOnly) ?? picked ?? mounted[0];
};

export const applyModelOwnedHistoryIntent = ({
  direction,
  editor,
  focusPolicy = 'restore-root',
  origin = 'view',
  replayOptions,
  requireHandled = false,
  rootCheck = 'check',
  runtime,
}: {
  direction: 'redo' | 'undo';
  editor: ReactRuntimeEditor;
  focusPolicy?: EditorHistoryFocusPolicy;
  origin?: HistoryReplayOrigin;
  replayOptions?: HistoryReplayOptions;
  requireHandled?: boolean;
  rootCheck?: HistoryRootCheck;
  runtime?: EditableDOMRuntime | null;
}) => {
  const historyRuntime = runtime ?? getHistoryRuntime(editor);

  if (!historyRuntime || editor.read.view.isReadOnly()) return false;

  const handled = historyRuntime.dispatchHistory(
    direction,
    focusPolicy,
    undefined,
    rootCheck,
    origin,
    replayOptions
  );

  return requireHandled ? handled : true;
};

export const applyModelOwnedHistoryRevert = ({
  editor,
  focusPolicy = 'restore-root',
  options,
  origin = 'control',
  runtime,
  target,
}: {
  editor: ReactRuntimeEditor;
  focusPolicy?: EditorHistoryFocusPolicy;
  options?: HistoryRevertOptions;
  origin?: HistoryReplayOrigin;
  runtime?: EditableDOMRuntime | null;
  target: HistoryRevertTarget;
}): HistoryResult => {
  const historyRuntime = runtime ?? getHistoryRuntime(editor);

  if (historyRuntime) {
    return historyRuntime.dispatchRevert(target, options, focusPolicy, origin);
  }
  if (!hasEditorHistoryRuntime(editor)) {
    return Object.freeze({ reason: 'not-installed', status: 'blocked' });
  }
  if (editor.read.view.isReadOnly()) {
    return Object.freeze({ reason: 'read-only', status: 'blocked' });
  }

  return editor.api.history.revert(target, options);
};

export const shouldForceRenderAfterModelOwnedHistory = (
  editor: ReactRuntimeEditor
) => {
  const commit = editor.read((state) => state.lastCommit());

  return (
    !commit ||
    commit.changed.hasAny('structure') ||
    commit.changed.hasAny('properties') ||
    commit.changed.hasAny('root-order') ||
    commit.changed.hasAny('replace')
  );
};

export const dispatchEditableCoordinatedHistory = ({
  direction,
  editor,
  readOnly = false,
  repeat = false,
  runtime,
}: {
  direction: 'redo' | 'undo';
  editor: ReactRuntimeEditor;
  readOnly?: boolean;
  repeat?: boolean;
  runtime?: EditableDOMRuntime | null;
}): 'blocked' | 'handled' | 'unmanaged' => {
  const coordinator = getEditableHistoryCoordinator(editor);

  if (!coordinator) return 'unmanaged';

  const historyRuntime = runtime ?? getHistoryRuntime(editor);

  if (
    readOnly ||
    !historyRuntime ||
    historyRuntime.readOnly ||
    historyRuntime.hasForeignComposing() ||
    editor.read.view.isReadOnly() ||
    isProposeOnlyView(editor) ||
    editor.read.view.isComposing() ||
    !historyRuntime.settleInput()
  ) {
    return 'blocked';
  }

  const ownerId = getEditorRuntimeOwner(editor).id;
  const scopedAttr = historyRuntime.rootElement
    ? closestShadowAware(
        historyRuntime.rootElement,
        '[data-editor-history-editor]'
      )?.getAttribute('data-editor-history-editor')
    : null;
  const scopedEditorId =
    scopedAttr && (scopedAttr === editor.id || scopedAttr === ownerId)
      ? scopedAttr
      : undefined;

  return coordinator.dispatchFromEditable(direction, {
    ...(scopedEditorId ? { editorId: scopedEditorId } : {}),
    focusPolicy: 'restore-root',
    origin: 'view',
    ...(repeat ? { repeat: true } : {}),
  })
    ? 'handled'
    : 'unmanaged';
};

export const applyModelOwnedNativeHistoryEvent = ({
  editor,
  event,
  readOnly = false,
  runtime,
}: {
  editor: ReactRuntimeEditor;
  event: InputEvent;
  readOnly?: boolean;
  runtime?: EditableDOMRuntime | null;
}) => {
  if (readOnly) return false;

  const direction =
    event.inputType === 'historyUndo'
      ? 'undo'
      : event.inputType === 'historyRedo'
        ? 'redo'
        : null;

  if (!direction) return false;

  const coordinated = dispatchEditableCoordinatedHistory({
    direction,
    editor,
    readOnly,
    runtime,
  });

  if (coordinated === 'handled') return true;
  if (coordinated === 'blocked') return false;

  return applyModelOwnedHistoryIntent({ direction, editor, runtime });
};
