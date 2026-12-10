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
import { getRootTransaction } from './plugin-dispatch';
import { MAIN_ROOT_KEY } from './public-root';
import {
  applyTransactionSpec,
  getActiveDocumentChangeBuilder,
  getActiveEditorTransaction,
  getEditorUpdateRoot,
  getTargetRuntime,
  isInTransaction,
  registerLazyTransactionSpecResolver,
  withEditorTargetRuntime,
  withLiveTransactionCheckpoint,
} from './public-state';
import { finalizeTransactionRepresentation } from './transaction-spec';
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

export const applyCommandEvaluationResult = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  evaluation: Readonly<{
    liveWriter?: CommandLiveWriter;
    result: EditorCommandResult;
  }>
) => {
  const owner = getEditorRuntimeOwner(editor);

  if (evaluation.liveWriter) {
    return runLiveWriterInTransaction(
      editor,
      owner,
      command,
      evaluation.liveWriter
    );
  }

  const { result } = evaluation;

  if (result === false) return false;
  assertSelectionCommandUnchanged(command, result);

  if (!isInTransaction(owner)) {
    return editor.update({ tags: 'semantic-command' }, () => {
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
  writer: CommandLiveWriter
): boolean | undefined => {
  const selectionOnly = getCommandRuntime(command).selection;
  const runInTx = (
    tx: NonNullable<ReturnType<typeof getActiveEditorTransaction>>,
    finalizeAfter: boolean
  ) => {
    const draft = getActiveDocumentChangeBuilder(owner);
    const wasCanonical = draft.isCanonical;
    const beforeDoc = selectionOnly ? draft.value : undefined;
    const applied = writer(tx);

    if (applied === false) return false;
    tx.tags.add('semantic-command');
    if (selectionOnly) {
      assertSelectionUnchanged(
        command.id,
        getActiveDocumentChangeBuilder(owner).value !== beforeDoc
      );
    }
    if (finalizeAfter && wasCanonical && !selectionOnly) {
      finalizeTransactionRepresentation(owner, { validate: false });
    }

    return true;
  };

  if (isInTransaction(owner)) {
    const targetRoot =
      editor === owner
        ? getEditorUpdateRoot(owner)
        : getEditorRuntimeRoot(editor);
    const activeTx =
      editor !== owner || (targetRoot && targetRoot !== MAIN_ROOT_KEY)
        ? getRootTransaction(owner, targetRoot)
        : getActiveEditorTransaction(owner);

    if (activeTx) {
      return withLiveTransactionCheckpoint(owner, () =>
        runInTx(activeTx, true)
      );
    }
  }

  return editor.update({ tags: 'semantic-command' }, (tx) =>
    runInTx(tx, false)
  );
};
