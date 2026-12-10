import type {
  BaseEditor,
  AnyEditor as Editor,
  EditorCommand,
  EditorCommandResult,
  TransactionSpec,
} from '../interfaces/editor';
import {
  type CommandLiveWriter,
  getCommandRuntime,
} from './command-definition';
import { getEditorRuntimeOwner, getEditorRuntimeRoot } from './editor-runtime';
import {
  applyTransactionSpec,
  getActiveDocumentChangeBuilder,
  getActiveEditorTransaction,
  getTargetRuntime,
  getTransactionSnapshot,
  isInTransaction,
  registerLazyTransactionSpecResolver,
  runWithCoalescedTransactionChange,
  withEditorTargetRuntime,
} from './public-state';
import { withViewPlacement } from './view-carets';

export const runWithCommandPlacement = <T>(
  editor: BaseEditor<any, any>,
  fn: () => T
): T =>
  withViewPlacement(editor, () => {
    const owner = getEditorRuntimeOwner(editor);
    const isolatesOwnerRuntime =
      editor !== owner &&
      getEditorRuntimeRoot(editor) !== getEditorRuntimeRoot(owner) &&
      !getTargetRuntime(editor);

    return isolatesOwnerRuntime
      ? withEditorTargetRuntime(owner, null, fn)
      : fn();
  });

export const createLazySpecSentinel = (
  build: () => EditorCommandResult | undefined
): TransactionSpec => {
  let done = false;
  let value: EditorCommandResult | undefined;
  const materialize = () => {
    if (!done) {
      const built = build();

      value = built;
      done = true;
    }
    return value;
  };
  const resolve = () => {
    const real = materialize();

    return real && typeof real === 'object' ? real : null;
  };
  const no = () => false;
  const lazySentinel = new Proxy(
    {},
    {
      defineProperty: no,
      deleteProperty: no,
      get(_target, prop) {
        const real = resolve();

        return real ? Reflect.get(real, prop, real) : undefined;
      },
      getOwnPropertyDescriptor(_target, prop) {
        const real = resolve();
        const desc = real ? Reflect.getOwnPropertyDescriptor(real, prop) : null;

        return desc ? { ...desc, configurable: true } : undefined;
      },
      has(_target, prop) {
        const real = resolve();

        return real ? Reflect.has(real, prop) : false;
      },
      ownKeys() {
        const real = resolve();

        return real ? Reflect.ownKeys(real) : [];
      },
      preventExtensions: no,
      set: no,
      setPrototypeOf: no,
    }
  ) as unknown as TransactionSpec;

  registerLazyTransactionSpecResolver(
    lazySentinel,
    () => materialize() ?? false
  );

  return lazySentinel;
};

const assertSelectionUnchanged = (commandId: string, changed: boolean) => {
  if (changed) {
    throw new Error(
      `Command "${commandId}" declares selection: true, so it cannot change content.`
    );
  }
};

export const assertSelectionCommandUnchanged = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  spec: TransactionSpec
) => {
  if (getCommandRuntime(command).selection) {
    assertSelectionUnchanged(command.id, !spec.changes.empty);
  }
};

const LIVE_COMMAND_CANCELLED = new Error('cancelled');

export const runTopLevelCommandUpdate = <TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  fn: (
    tx: NonNullable<ReturnType<typeof getActiveEditorTransaction>>
  ) => boolean | undefined
): boolean | undefined => {
  try {
    return editor.update((tx) => {
      if (fn(tx) === false) {
        throw LIVE_COMMAND_CANCELLED;
      }

      return true;
    });
  } catch (error) {
    if (error === LIVE_COMMAND_CANCELLED) return false;
    throw error;
  }
};

export const applyCommandEvaluationResult = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  evaluation: Readonly<{
    liveWriter?: CommandLiveWriter;
    result: EditorCommandResult;
  }>,
  activeTx?: NonNullable<ReturnType<typeof getActiveEditorTransaction>>
): boolean | undefined => {
  const owner = getEditorRuntimeOwner(editor);

  if (evaluation.liveWriter) {
    return runLiveWriterInTransaction(
      editor,
      owner,
      command,
      evaluation.liveWriter,
      activeTx
    );
  }

  const { result } = evaluation;

  if (result === false) return false;
  assertSelectionCommandUnchanged(command, result);

  if (!isInTransaction(owner)) {
    return runTopLevelCommandUpdate(editor, (tx) => {
      tx.tags.add('semantic-command');
      applyTransactionSpec(owner, result);

      return true;
    });
  }

  getActiveEditorTransaction(owner)?.tags.add('semantic-command');
  applyTransactionSpec(owner, result);

  return true;
};

const runLiveWriterInTransaction = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  editor: TEditor,
  owner: Editor,
  command: EditorCommand<Input, TEditor>,
  writer: CommandLiveWriter,
  activeTx?: NonNullable<ReturnType<typeof getActiveEditorTransaction>>
): boolean | undefined => {
  const selectionOnly = getCommandRuntime(command).selection;
  const runInTx = (
    tx: NonNullable<ReturnType<typeof getActiveEditorTransaction>>
  ): boolean => {
    const beforeDoc = selectionOnly
      ? getActiveDocumentChangeBuilder(owner).value
      : undefined;
    const shared = selectionOnly
      ? getTransactionSnapshot(owner)?.stagedSharedFields
      : undefined;
    const beforeShared = shared ? new Map(shared) : undefined;

    return runWithCoalescedTransactionChange(
      owner,
      () => {
        const applied = writer(tx);

        if (applied === false) return false;
        if (selectionOnly) {
          const sharedChanged = Boolean(
            shared &&
            beforeShared &&
            ([...beforeShared.keys()].some((k) => !shared.has(k)) ||
              [...shared].some(([k, entry]) => {
                const prev = beforeShared.get(k);

                return prev
                  ? !entry.compare(prev.value, entry.value) ||
                      Boolean(prev.clearRegister) !==
                        Boolean(entry.clearRegister)
                  : !entry.compare(entry.baselineValue, entry.value) ||
                      (entry.clearRegister === true &&
                        entry.baselineValue !== undefined);
              }))
          );

          assertSelectionUnchanged(
            command.id,
            getActiveDocumentChangeBuilder(owner).value !== beforeDoc ||
              sharedChanged
          );
        }
        tx.tags.add('semantic-command');

        return true;
      },
      (applied) => applied
    );
  };

  const currentTx =
    activeTx ??
    (isInTransaction(owner) ? getActiveEditorTransaction(owner) : null);

  return currentTx
    ? runInTx(currentTx)
    : runTopLevelCommandUpdate(editor, runInTx);
};
