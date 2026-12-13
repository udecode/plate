import type {
  AnyEditor as Editor,
  EditorCommitHandler,
  EditorMarks,
  EditorTransaction,
  EditorUpdateContext,
  Selection,
  Value,
} from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { cloneValue } from './clone';
import {
  getCurrentMarks,
  getCurrentSelection,
  setCurrentMarks,
  setCurrentSelection,
  syncImplicitTargetToCurrentSelection,
} from './draft-selection';
import { askImplicitTargetOnce } from './implicit-target';
import {
  getCurrentChildrenRoot,
  getTransactionSnapshot,
  getTransactionSpecContext,
  peekOwnerStore,
} from './owner-store';
import { getChildren } from './state-live-queries';
import { getSelectionMarks } from './state-selection-queries';
import { placeSelection } from './transaction-spec';

export const getUpdateContext = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateContext<Editor<V, TPlugins>> => {
  const transactionSnapshot = getTransactionSnapshot(editor);
  const transactionRoot = getCurrentChildrenRoot(editor);

  return Object.freeze({
    afterCommit(handler) {
      const snapshot = getTransactionSnapshot(editor);

      if (!snapshot || snapshot !== transactionSnapshot) {
        throw new Error(
          'afterCommit can only be registered during editor.update'
        );
      }

      snapshot.afterCommitHandlers.push({
        handler: handler as EditorCommitHandler<Editor>,
        kind: 'commit',
        root: transactionRoot,
      });
    },
  });
};

const resolveImplicitTransactionTarget = (editor: Editor): Selection => {
  const snapshot = getTransactionSnapshot(editor);

  if (snapshot?.implicitTargetResolved) {
    return cloneValue(snapshot.implicitTarget);
  }

  const moved = askImplicitTargetOnce(editor);

  if (moved) setCurrentSelection(editor, cloneValue(moved.target));

  const target = getCurrentSelection(editor);

  if (snapshot) {
    snapshot.implicitTarget = cloneValue(target);
    snapshot.implicitTargetResolved = true;
  }

  return target;
};

const CACHED_TRANSACTION_VIEWS = new WeakMap<Editor, EditorTransaction>();

export const getTransactionView = (editor: Editor): EditorTransaction => {
  const context = getTransactionSpecContext(editor);
  const existing = context?.transactionView;

  if (existing) {
    return existing;
  }
  if (!context) {
    throw new Error('Missing editor transaction draft.');
  }

  const ownerStore = peekOwnerStore(editor);
  const isOwnerEditor = ownerStore?.owner === editor;
  let transaction = isOwnerEditor
    ? ownerStore?.cachedTransactionView
    : CACHED_TRANSACTION_VIEWS.get(editor);

  if (!transaction) {
    transaction = Object.freeze({
      get children() {
        return getChildren(editor);
      },
      getModelSelection() {
        return getCurrentSelection(editor);
      },
      getSelectionMarks() {
        return getSelectionMarks(editor);
      },
      get marks() {
        return getCurrentMarks(editor);
      },
      resolveTarget(options: { at?: Location | NodeSelection } = {}) {
        return options.at !== undefined
          ? options.at
          : resolveImplicitTransactionTarget(editor);
      },
      get selection() {
        return getCurrentSelection(editor);
      },
      setMarks(marks: EditorMarks | null) {
        setCurrentMarks(editor, marks);
      },
      setSelection(selection: Selection) {
        placeSelection(editor, () => {
          if (!SelectionApi.equals(getCurrentSelection(editor), selection)) {
            setCurrentSelection(editor, selection);
          }
          syncImplicitTargetToCurrentSelection(editor);
        });
      },
    }) as unknown as EditorTransaction;

    if (isOwnerEditor && ownerStore) {
      ownerStore.cachedTransactionView = transaction;
    } else {
      CACHED_TRANSACTION_VIEWS.set(editor, transaction);
    }
  }
  context.transactionView = transaction;

  return transaction;
};
