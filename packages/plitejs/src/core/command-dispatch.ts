import type {
  BaseEditor,
  AnyEditor as Editor,
  EditorCommand,
  EditorCommandDescriptor,
  EditorCommandInput,
  EditorDirectCommandDispatch,
  EditorCommandResult,
} from '../interfaces/editor';
import {
  type CommandLiveWriter,
  commandCrossingPolicy,
  getCommandRuntime,
  isImplicitTargetCommand,
} from './command-definition';
import { runInEditorCommandFrame, unframedPlace } from './command-frame';
import {
  assertCommandLocated,
  assertSelectionCommandUnchanged,
  assertSelectionUnchanged,
  evaluateCommandChain,
  hasCommandFrame,
  locateCommandInput,
  runWithCommandPlacement,
} from './command-registry';
import {
  getEditorRuntimeOwner,
  getRuntimeActiveTransaction as getActiveEditorTransaction,
} from './editor-runtime';
import {
  hasCommandTargetRuntime,
  type ImplicitTargetResolution,
  resolveCommandImplicitTarget,
} from './implicit-target';
import { isEditorLensView } from './lens-host';
import {
  getActiveDocumentChangeBuilder,
  getTransactionSnapshot,
  hasStagedSharedFieldChange,
  isBuildingTransactionSpec,
  isEditorDryRun,
  isInTransaction,
  type StagedSharedField,
} from './owner-store';
import { EditorRecordConstraintError } from './record-constraints';
import {
  EditorReadOnlyError,
  EditorRefusalError,
  publishEditorRefusalOnce,
} from './refusal';
import { applyTransactionSpec } from './transaction-spec';
import { runWithCoalescedTransactionChange } from './transaction-step';

type CommandDispatchOutcome = 'applied' | 'cancelled' | 'refused';

type LiveCommandTransaction = NonNullable<
  ReturnType<typeof getActiveEditorTransaction>
>;

const LIVE_COMMAND_CANCELLED = new Error('cancelled');

const toPublicCommandOutcome = (
  outcome: CommandDispatchOutcome
): boolean | undefined =>
  outcome === 'applied' ? true : outcome === 'cancelled' ? false : undefined;

const hasSharedFieldsChanged = (
  shared: ReadonlyMap<string, StagedSharedField> | undefined
): boolean => {
  if (!shared) return false;

  for (const entry of shared.values()) {
    if (hasStagedSharedFieldChange(entry)) return true;
  }

  return false;
};

const runTopLevelCommandUpdate = <TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  fn: (tx: LiveCommandTransaction) => Exclude<CommandDispatchOutcome, 'refused'>
): CommandDispatchOutcome => {
  try {
    const committed = editor.update((tx) => {
      if (fn(tx) === 'cancelled') throw LIVE_COMMAND_CANCELLED;

      return true;
    });

    return committed === undefined ? 'refused' : 'applied';
  } catch (error) {
    if (error === LIVE_COMMAND_CANCELLED) return 'cancelled';
    throw error;
  }
};

const runLiveWriterInTransaction = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  editor: TEditor,
  owner: Editor,
  command: EditorCommand<Input, TEditor>,
  writer: CommandLiveWriter,
  activeTx?: LiveCommandTransaction
): CommandDispatchOutcome => {
  const selectionOnly = getCommandRuntime(command).selection;
  const runInTx = (
    tx: LiveCommandTransaction
  ): Exclude<CommandDispatchOutcome, 'refused'> => {
    const builder = selectionOnly
      ? getActiveDocumentChangeBuilder(owner)
      : undefined;
    const beforeChangeRevision = builder?.changeRevision;
    const shared = selectionOnly
      ? getTransactionSnapshot(owner)?.stagedSharedFields
      : undefined;

    return runWithCoalescedTransactionChange(
      owner,
      () => {
        if (writer(tx) === false) return 'cancelled';

        if (builder) {
          const currentBuilder = getActiveDocumentChangeBuilder(owner);
          const contentChanged =
            currentBuilder !== builder ||
            (currentBuilder.changeRevision !== beforeChangeRevision &&
              !currentBuilder.change.empty) ||
            hasSharedFieldsChanged(shared);

          assertSelectionUnchanged(command.id, contentChanged);
        }
        tx.tags.add('semantic-command');

        return 'applied';
      },
      (outcome) => outcome === 'applied',
      { deferObservers: true }
    );
  };

  if (activeTx) {
    return runInTx(activeTx);
  }

  return runTopLevelCommandUpdate(editor, runInTx);
};

const applyCommandEvaluationResult = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  evaluation: Readonly<{
    liveWriter?: CommandLiveWriter;
    result: EditorCommandResult;
  }>,
  activeTx?: LiveCommandTransaction
): CommandDispatchOutcome => {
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

  if (result === false) return 'cancelled';
  assertSelectionCommandUnchanged(command, result);

  if (!isInTransaction(owner)) {
    return runTopLevelCommandUpdate(editor, (tx) => {
      tx.tags.add('semantic-command');
      applyTransactionSpec(owner, result);

      return 'applied';
    });
  }

  getActiveEditorTransaction(owner)?.tags.add('semantic-command');
  applyTransactionSpec(owner, result);

  return 'applied';
};

const runCommandChain = <Input, TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input
): CommandDispatchOutcome =>
  runWithCommandPlacement(editor, () =>
    runPlacedCommandChain(editor, command, input)
  );

const runPlacedCommandChain = <Input, TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input
): CommandDispatchOutcome => {
  const owner = getEditorRuntimeOwner(editor);
  const wasInTransaction = isInTransaction(owner);
  const resolveTargetFor = (nextInput: Input): ImplicitTargetResolution => {
    if (
      !isImplicitTargetCommand(command, nextInput) ||
      !hasCommandTargetRuntime(editor)
    ) {
      return null;
    }
    if (editor.read((state) => state.view.isReadOnly())) {
      throw new EditorReadOnlyError('Cannot update a read-only editor view.');
    }

    return resolveCommandImplicitTarget(editor, {
      crossingPolicy: commandCrossingPolicy(command),
    });
  };
  const resolvesImplicitTarget =
    isImplicitTargetCommand(command, input) && hasCommandTargetRuntime(editor);
  const runUnframed = (
    activeTx?: LiveCommandTransaction
  ): CommandDispatchOutcome => {
    const located = locateCommandInput(command, input, unframedPlace(editor));
    // Live writers run strictly top-level so cancellation rolls back atomically
    // via runTopLevelCommandUpdate without nested draft checkpointing.
    const canRunLive =
      !wasInTransaction &&
      !isEditorLensView(editor) &&
      !isBuildingTransactionSpec(owner);

    if (located === null) return 'cancelled';

    return applyCommandEvaluationResult(
      editor,
      command,
      evaluateCommandChain(
        editor,
        command,
        located,
        resolveTargetFor,
        false,
        canRunLive
      ),
      activeTx
    );
  };
  const run = (activeTx?: LiveCommandTransaction): CommandDispatchOutcome => {
    const resolution = resolveTargetFor(input);

    if (resolution === 'cancel') return 'cancelled';
    try {
      return runUnframed(activeTx);
    } finally {
      resolution?.();
    }
  };

  if (!hasCommandFrame(editor)) {
    if (resolvesImplicitTarget && !wasInTransaction) {
      if (editor.read((state) => state.view.isReadOnly())) {
        throw new EditorReadOnlyError('Cannot update a read-only editor view.');
      }

      return runTopLevelCommandUpdate(editor, (tx) =>
        run(tx) === 'applied' ? 'applied' : 'cancelled'
      );
    }

    if (!wasInTransaction) {
      try {
        return run();
      } catch (error) {
        if (error instanceof EditorRefusalError) {
          if (!isEditorDryRun(editor)) {
            publishEditorRefusalOnce(editor, error);
          }
          if (error instanceof EditorRecordConstraintError) {
            throw error;
          }

          return 'refused';
        }
        throw error;
      }
    }

    return run();
  }

  const { selection } = getCommandRuntime(command);

  if (!selection) assertCommandLocated(command, input);

  const applyWith = (
    located: Input
  ): Exclude<CommandDispatchOutcome, 'refused'> => {
    const { result } = evaluateCommandChain(
      editor,
      command,
      located,
      resolveTargetFor
    );

    if (result === false) return 'cancelled';
    assertSelectionCommandUnchanged(command, result);
    getActiveEditorTransaction(owner)?.tags.add('semantic-command');
    applyTransactionSpec(owner, result);

    return 'applied';
  };
  const apply = (
    activeTx?: LiveCommandTransaction
  ): Exclude<CommandDispatchOutcome, 'refused'> => {
    if (selection) return applyWith(input);

    const resolution = resolveTargetFor(input);

    if (resolution === 'cancel') return 'cancelled';
    try {
      const framed = runInEditorCommandFrame(owner, (place) => {
        const located = locateCommandInput(command, input, place);

        return () => located !== null && applyWith(located) === 'applied';
      });

      if (framed === null) {
        return runUnframed(activeTx) === 'applied' ? 'applied' : 'cancelled';
      }

      return framed ? 'applied' : 'cancelled';
    } finally {
      resolution?.();
    }
  };

  if (wasInTransaction) return apply();

  return runTopLevelCommandUpdate(editor, apply);
};

/**
 * Imperatively dispatch a pure command at a host boundary.
 *
 * @internal
 */
export const dispatchCommand = <TCommand extends EditorCommandDescriptor>(
  editor: Editor,
  command: TCommand,
  ...input: [EditorCommandInput<TCommand>] extends [void]
    ? [] | [input: EditorCommandInput<TCommand>]
    : [input: EditorCommandInput<TCommand>]
): boolean | undefined =>
  toPublicCommandOutcome(
    runCommandChain(
      editor,
      command as unknown as EditorCommand<unknown, Editor>,
      input[0]
    )
  );

/**
 * Bind typed command dispatch to a runtime editor owner.
 *
 * @internal
 */
export const createCommandDispatch =
  <TEditor extends Editor>(
    getEditor: () => TEditor
  ): EditorDirectCommandDispatch<TEditor> =>
  (command: EditorCommand<unknown>, input?: unknown) =>
    toPublicCommandOutcome(
      runCommandChain(
        getEditor(),
        command as unknown as EditorCommand<unknown, TEditor>,
        input
      )
    );
