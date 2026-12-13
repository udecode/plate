import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  RootKey,
  Selection,
  SnapshotIndex,
} from '../interfaces/editor';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import type { DocumentChange } from './change/document-change';
import { cloneValue } from './clone';
import type { ImplicitTargetCrossingPolicy } from './command-definition';
import { getEditorDocumentValue } from './document-revisions';
import {
  applySpeculativeCaretSelection,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getSetSite,
  readCurrentSelection,
  sameTargetPlacement,
  withSelectionRoot,
} from './draft-selection';
import { getEditorRuntimeOwner, getEditorRuntimeRoot } from './editor-runtime';
import {
  getActiveUpdateRoot,
  getTransactionSnapshot,
  getTransactionSpecContext,
  withContextsBelow,
} from './owner-store';
import { MAIN_ROOT_KEY } from './public-root';
import {
  isModelOnlySelection,
  isValidEditorSelection,
  mapSelectionThroughChange,
} from './selection-protocol';
import { crossesMembers, refuseCrossing } from './set-root';
import {
  getTargetRuntime,
  resolveTargetRuntimeImplicitTarget,
} from './target-runtime';

export const transformImplicitTarget = (
  editor: Editor,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  root: RootKey,
  options: Readonly<{
    association?: 'backward' | 'forward' | 'inward' | 'outward';
    preferPositionMapping?: boolean;
    runtimeIndexes?: Readonly<{
      after: SnapshotIndex;
      before: SnapshotIndex;
    }>;
  }> = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot?.implicitTargetResolved || !snapshot.implicitTarget) {
    return;
  }

  snapshot.implicitTarget = mapSelectionThroughChange(
    editor,
    snapshot.implicitTarget,
    change,
    before,
    after,
    root,
    options
  ).selection;
};

const getImplicitTargetContext = (editor: Editor, owner: Editor) => {
  const viewRoot =
    editor !== owner
      ? getEditorRuntimeRoot(editor)
      : getActiveUpdateRoot(owner);
  const storedRoot = getCurrentSelectionRoot(owner);
  const storedSelection = getCurrentSelection(owner);
  const crossRootFallback = viewRoot !== undefined && storedRoot !== viewRoot;
  const fallback = crossRootFallback ? null : storedSelection;
  const fallbackRoot = viewRoot ?? storedRoot;
  const fallbackKey = fallback === null ? `null:${fallbackRoot}` : storedRoot;

  return {
    crossRootFallback,
    fallback,
    fallbackKey,
    fallbackRoot,
    storedRoot,
    storedSelection,
    viewRoot,
  };
};

export const peekImplicitTarget = (editor: Editor): Selection => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot?.implicitTargetResolved) {
    return cloneValue(snapshot.implicitTarget);
  }

  const targetContext = getImplicitTargetContext(editor, owner);

  if (isModelOnlySelection(targetContext.fallback)) {
    return targetContext.fallback;
  }

  const moved = askImplicitTargetOnce(editor, {
    fallback: targetContext.fallback,
    fallbackKey: targetContext.fallbackKey,
  });

  return moved ? cloneValue(moved.target) : targetContext.fallback;
};

const resolveImplicitTargetRuntimeEditor = (
  editor: Editor,
  owner: Editor
): Editor | null => {
  if (getTargetRuntime(editor)) return editor;

  return getEditorRuntimeRoot(editor) === getEditorRuntimeRoot(owner) &&
    getTargetRuntime(owner)
    ? owner
    : null;
};

export const hasCommandTargetRuntime = (editor: Editor): boolean =>
  resolveImplicitTargetRuntimeEditor(editor, getEditorRuntimeOwner(editor)) !==
  null;

const TARGET_ANSWERS = new WeakMap<
  object,
  Readonly<{
    fallbackKey: string;
    moved: Readonly<{ target: Selection }> | null;
    runtime: ReturnType<typeof getTargetRuntime>;
    runtimeEditor: Editor;
    selection: Selection;
    value: unknown;
  }>
>();

export const askImplicitTargetOnce = (
  editor: Editor,
  options?: Readonly<{
    fallback?: Selection;
    fallbackKey?: string;
    runtimeEditor?: Editor;
  }>
) => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);
  const runtimeEditor =
    options?.runtimeEditor ?? resolveImplicitTargetRuntimeEditor(editor, owner);

  if (!runtimeEditor) return null;
  const runtime = getTargetRuntime(runtimeEditor);
  const selection = readCurrentSelection(owner);
  const value = snapshot?.builder.value;
  const currentRoot = getCurrentSelectionRoot(owner);
  const fallbackKey =
    options?.fallbackKey ??
    (selection === null ? `null:${currentRoot}` : currentRoot);
  const answered = snapshot && TARGET_ANSWERS.get(snapshot);

  if (
    answered &&
    answered.runtimeEditor === runtimeEditor &&
    answered.runtime === runtime &&
    answered.fallbackKey === fallbackKey &&
    answered.selection === selection &&
    answered.value === value
  ) {
    return answered.moved;
  }

  const moved = moveImplicitTarget(
    owner,
    runtimeEditor,
    options && 'fallback' in options ? options.fallback : undefined
  );

  if (snapshot) {
    TARGET_ANSWERS.set(snapshot, {
      fallbackKey,
      moved,
      runtime,
      runtimeEditor,
      selection,
      value,
    });
  }

  return moved;
};

const moveImplicitTarget = (
  editor: Editor,
  runtimeEditor: Editor = editor,
  explicitFallback?: Selection
): Readonly<{ target: Selection }> | null => {
  const frame = getTransactionSnapshot(editor)?.implicitTargetFrame;
  const hasFallback = explicitFallback !== undefined;

  if (!frame) {
    return resolveTargetRuntimeImplicitTarget(
      runtimeEditor,
      hasFallback ? explicitFallback : getCurrentSelection(editor)
    );
  }
  const moved = withContextsBelow(editor, frame.context, () =>
    resolveTargetRuntimeImplicitTarget(
      runtimeEditor,
      hasFallback ? explicitFallback : frame.storedSelection
    )
  );

  return moved ? { target: frame.toFrame(moved.target) } : null;
};

export type ImplicitTargetResolution = 'cancel' | (() => void) | null;

export const resolveCommandImplicitTarget = (
  editor: Editor,
  options?: Readonly<{ crossingPolicy?: ImplicitTargetCrossingPolicy }>
): ImplicitTargetResolution => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const snapshot = context?.snapshot;

  if (!context || !snapshot || snapshot.implicitTargetResolved) return null;

  const runtimeEditor = resolveImplicitTargetRuntimeEditor(editor, owner);

  if (!runtimeEditor) return null;

  const { crossRootFallback, fallback, fallbackKey, fallbackRoot, viewRoot } =
    getImplicitTargetContext(editor, owner);

  if (isModelOnlySelection(fallback)) {
    snapshot.implicitTarget = cloneValue(fallback);
    snapshot.implicitTargetResolved = true;

    return null;
  }

  const latchScoped = (target: Selection): (() => void) | null => {
    const previousTarget = snapshot.implicitTarget;
    const previousResolved = snapshot.implicitTargetResolved;
    const beforeCaret = context.caret;
    const beforeSelectionWritten = context.selectionWritten;

    snapshot.implicitTarget = target;
    snapshot.implicitTargetResolved = true;

    if (!crossRootFallback) return null;

    return () => {
      if (
        context.caret === beforeCaret &&
        context.selectionWritten === beforeSelectionWritten &&
        snapshot.implicitTarget === target
      ) {
        snapshot.implicitTarget = previousTarget;
        snapshot.implicitTargetResolved = previousResolved;
      }
    };
  };

  const moved = askImplicitTargetOnce(editor, {
    fallback,
    fallbackKey,
    runtimeEditor,
  });

  if (!moved?.target || !SelectionApi.isSelection(moved.target)) {
    return latchScoped(cloneValue(fallback));
  }

  let explicitTargetRoot: string | undefined;

  try {
    explicitTargetRoot = SelectionApi.root(moved.target);
  } catch {
    return latchScoped(cloneValue(fallback));
  }

  if (
    viewRoot !== undefined &&
    explicitTargetRoot !== undefined &&
    explicitTargetRoot !== viewRoot
  ) {
    return latchScoped(cloneValue(fallback));
  }

  const targetRoot = explicitTargetRoot ?? viewRoot ?? MAIN_ROOT_KEY;
  const normalizedTarget = withSelectionRoot(
    cloneValue(moved.target),
    targetRoot
  );

  if (
    sameTargetPlacement(fallback, fallbackRoot, normalizedTarget, targetRoot)
  ) {
    return latchScoped(cloneValue(fallback));
  }

  const documentValue = getEditorDocumentValue(owner);

  if (
    (snapshot.reservedRoots.has(targetRoot) &&
      !Object.hasOwn(snapshot.roots, targetRoot)) ||
    !isValidEditorSelection(owner, normalizedTarget, documentValue, targetRoot)
  ) {
    return latchScoped(cloneValue(fallback));
  }

  if (
    RangeApi.isRange(normalizedTarget) &&
    crossesMembers(getSetSite(owner), normalizedTarget, targetRoot)
  ) {
    if (options?.crossingPolicy === 'refuse') {
      refuseCrossing(getSetSite(owner), normalizedTarget, targetRoot);
    }
    if (options?.crossingPolicy === 'cancel') {
      return 'cancel';
    }
  }

  applySpeculativeCaretSelection(
    owner,
    context,
    snapshot,
    normalizedTarget,
    targetRoot,
    documentValue
  );

  return null;
};
