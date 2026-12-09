import type {
  BaseEditor,
  AnyEditor as Editor,
  EditorCommand,
  EditorCommandDescriptor,
  EditorCommandContext,
  EditorCommandInput,
  EditorCommandContinuation,
  EditorDirectCommandDispatch,
  EditorCommandPlace,
  EditorCommandRegistration,
  EditorCommandResult,
  EditorStateView,
  TransactionSpec,
} from '../interfaces/editor';
import {
  canProbeCommandDefault,
  type CommandLiveWriter,
  commandCrossingPolicy,
  getCommandFanout,
  getCommandLivePlanner,
  getCommandRegistrationRuntime,
  getCommandRuntime,
  isImplicitTargetCommand,
  normalizeCommandInput,
} from './command-definition';
import { getEditorCommandDocument } from './command-document';
import {
  type EditorFrameBody,
  unframedPlace,
  evaluateInEditorCommandFrame,
  probeInEditorCommandFrame,
  runInEditorCommandFrame,
} from './command-frame';
import {
  applyCommandEvaluationResult,
  assertSelectionCommandUnchanged,
  createLazySpecSentinel,
  runLiveWriterInTransaction,
  runWithCommandPlacement,
} from './command-live';
import { getEditorRuntimeOwner } from './editor-runtime';
import { isEditorLensView } from './lens-host';
import {
  type CompiledCommandPipeline,
  type CompiledCommandRegistry,
  getPluginRegistry,
} from './plugin-registry';
import { isCoreProfilingActive, profileCoreDuration } from './profiling';
import {
  applyTransactionSpec,
  continueTransactionSpec,
  enterEditorRead,
  getActiveEditorUpdateTags,
  getActiveEditorTransaction,
  hasCommandTargetRuntime,
  type ImplicitTargetResolution,
  isBuildingTransactionSpec,
  isEditorDryRun,
  isInTransaction,
  isTransactionSpec,
  isTransactionSpecContinuation,
  resolveCommandImplicitTarget,
  withTransactionSpecDraftRead,
} from './public-state';
import {
  EditorReadOnlyError,
  EditorRefusalError,
  publishEditorRefusal,
} from './refusal';

export { defineCommand } from './command-definition';

type RegisteredCommand = Readonly<{
  command: Readonly<{ id: string }>;
  kind: 'around' | 'handle';
  owner: string;
  run: (context: unknown) => EditorCommandResult;
}>;

export type EditorCommandEvaluation = Readonly<{
  /** Installed plugin names that materially changed the default result. */
  materialHandlers: readonly string[];
  /** True only when every installed handler delegated the original input unchanged. */
  nativeEquivalent: boolean;
  result: EditorCommandResult;
}>;

export type EditorCommandNativeProbe = Readonly<{
  materialHandlers: readonly string[];
  nativeEquivalent: boolean;
}>;

const EMPTY_MATERIAL_HANDLERS = Object.freeze([]) as readonly string[];
const NATIVE_EQUIVALENT_PROBE = Object.freeze({
  materialHandlers: EMPTY_MATERIAL_HANDLERS,
  nativeEquivalent: true,
}) satisfies EditorCommandNativeProbe;

const commandStacks = new WeakMap<Editor, Array<EditorCommand<unknown>>>();
const activeCommandEditors: Editor[] = [];

/** Read the editor whose synchronous command chain is currently evaluating. */
export const getActiveCommandEditor = (): Editor => {
  const editor = activeCommandEditors.at(-1);

  if (!editor) throw new Error('No editor command is currently evaluating.');

  return editor;
};

const getCommandRegistry = (editor: Editor) =>
  getPluginRegistry(editor).commands.byDescriptor as ReadonlyMap<
    object,
    Readonly<{ entries: readonly RegisteredCommand[] }>
  >;

/** Compile one pure command registration into a detached plugin registry. */
export const registerCommandInRegistry = <TEditor extends BaseEditor<any, any>>(
  commands: CompiledCommandRegistry,
  registration: EditorCommandRegistration<TEditor>,
  owner: string
) => {
  const byDescriptor = commands.byDescriptor as Map<
    object,
    CompiledCommandPipeline
  >;
  const byId = commands.byId as Map<string, object>;
  const { command, kind, run } = getCommandRegistrationRuntime(registration);

  if (command.id.length === 0) {
    throw new Error('Editor command ids must not be empty.');
  }

  const known = byId.get(command.id);

  if (known && known !== command) {
    throw new Error(
      `Editor command id "${command.id}" cannot install multiple descriptor identities.`
    );
  }

  const pipeline = byDescriptor.get(command);
  const entries = (pipeline?.entries ?? []) as RegisteredCommand[];
  const compiled = Object.freeze({
    command,
    kind,
    owner,
    run: run as (context: unknown) => EditorCommandResult,
  });
  if (kind === 'around') {
    const firstHandlerIndex = entries.findIndex(
      (entry) => entry.kind === 'handle'
    );

    entries.splice(
      firstHandlerIndex === -1 ? entries.length : firstHandlerIndex,
      0,
      compiled
    );
  } else {
    entries.push(compiled);
  }
  byDescriptor.set(command, {
    descriptor: command,
    entries,
    hasAround: entries.some((entry) => entry.kind === 'around'),
    id: command.id,
  });
  byId.set(command.id, command);

  return () => {
    const current = byDescriptor.get(command)?.entries as
      | RegisteredCommand[]
      | undefined;

    if (!current) return;

    const index = current.indexOf(compiled);
    if (index !== -1) current.splice(index, 1);
    if (current.length === 0) {
      byDescriptor.delete(command);
      byId.delete(command.id);
      return;
    }

    byDescriptor.set(command, {
      descriptor: command,
      entries: current,
      hasAround: current.some((entry) => entry.kind === 'around'),
      id: command.id,
    });
  };
};

const assertCommandResult = (
  id: string,
  result: unknown,
  probeSentinel?: TransactionSpec
): EditorCommandResult => {
  if (result === false) return false;
  if (probeSentinel !== undefined && result === probeSentinel) {
    return probeSentinel;
  }
  if (isTransactionSpec(result)) return result;

  throw new Error(`Command "${id}" must return false or a transaction spec.`);
};

type LiveCommandDispatch = Readonly<{
  releaseRead: () => void;
  run: (writer: CommandLiveWriter) => boolean;
}>;

const evaluateCommandChainInRead = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input,
  state: EditorStateView<any, any>,
  resolveImplicit?: (nextInput: Input) => ImplicitTargetResolution,
  probeMode = false,
  liveDispatch?: LiveCommandDispatch
): EditorCommandEvaluation & Readonly<{ liveApplied?: boolean }> => {
  if (state.view.isReadOnly()) {
    throw new EditorReadOnlyError('Cannot update a read-only editor view.');
  }

  const owner = getEditorRuntimeOwner(editor);
  const fanout = getCommandFanout(command);

  if (fanout) {
    const fanned = fanout({
      editor,
      evaluate: (nextInput) =>
        evaluateCommandChain(
          editor,
          command,
          nextInput,
          resolveImplicit,
          probeMode
        ),
      input: normalizeCommandInput(command, input),
      state,
    });

    if (fanned !== undefined) return fanned;
  }

  const entries = getCommandRegistry(owner).get(command)?.entries ?? [];
  const runtime = getCommandRuntime(command);
  const livePlanner = liveDispatch ? getCommandLivePlanner(command) : undefined;
  const restores: Array<() => void> = [];
  let cachedReadState = state as unknown as
    | EditorCommandContext<Input, TEditor>['state']
    | undefined;
  const readState = () =>
    (cachedReadState ??= (isBuildingTransactionSpec(owner) ||
    isInTransaction(owner)
      ? withTransactionSpecDraftRead(owner, () =>
          editor.read((innerState) => innerState as EditorStateView)
        )
      : editor.read(
          (innerState2) => innerState2 as EditorStateView
        )) as unknown as EditorCommandContext<Input, TEditor>['state']);
  const resolveDelegatedImplicitTarget = (
    hasDifferentInput: boolean,
    nextInput: Input
  ) => {
    if (!hasDifferentInput || !resolveImplicit || !isInTransaction(owner)) {
      return true;
    }

    const resolution = resolveImplicit(nextInput);

    if (resolution === 'cancel') return false;
    if (resolution) restores.push(resolution);
    cachedReadState = undefined;

    return true;
  };
  const tags = () => getActiveEditorUpdateTags(owner);
  let defaultResult: EditorCommandResult | undefined;
  let probeSentinel: TransactionSpec | undefined;
  let pendingLiveWriter: CommandLiveWriter | undefined;
  let pendingLiveSentinel: TransactionSpec | undefined;
  let liveMaterialized = false;
  let liveMaterializedResult: EditorCommandResult | undefined;
  let inputOverridden = false;
  let materialHandlers: Set<string> | null = null;
  const markMaterial = (name: string) => {
    materialHandlers ??= new Set();
    materialHandlers.add(name);
  };

  const dispatch = (
    index: number,
    nextInput: Input,
    prepared = false
  ): EditorCommandResult => {
    const preparedInput = prepared
      ? nextInput
      : normalizeCommandInput(command, nextInput);
    const profiling = isCoreProfilingActive();
    const registration = profiling
      ? profileCoreDuration(
          `command-${command.id}-read-handler`,
          () => entries[index]
        )
      : entries[index];

    if (!registration) {
      if (
        liveDispatch &&
        livePlanner &&
        !livePlanner.mayCancelInWrite &&
        !probeMode &&
        !isBuildingTransactionSpec(owner)
      ) {
        const currentState = readState();
        const writer = livePlanner.plan({
          input: preparedInput,
          state: currentState,
          tags: tags(),
        });

        if (writer === false) {
          defaultResult = false;

          return false;
        }

        const lazySentinel = createLazySpecSentinel(() => {
          liveMaterialized = true;
          liveMaterializedResult = currentState.transaction((tx) => {
            writer(tx);
          });

          return liveMaterializedResult;
        });

        probeSentinel = lazySentinel;
        pendingLiveSentinel = lazySentinel;
        pendingLiveWriter = writer;
        defaultResult = lazySentinel;

        return lazySentinel;
      }

      const runDefault = () =>
        assertCommandResult(
          command.id,
          runtime.build({
            input: preparedInput,
            state: readState(),
            tags: tags(),
          })
        );

      if (
        probeMode &&
        !inputOverridden &&
        materialHandlers === null &&
        canProbeCommandDefault(command, {
          input: preparedInput,
          state: readState(),
          tags: tags(),
        })
      ) {
        const lazySentinel = createLazySpecSentinel(() =>
          profiling
            ? profileCoreDuration(`command-${command.id}-default`, runDefault)
            : runDefault()
        );

        probeSentinel = lazySentinel;
        defaultResult = lazySentinel;

        return lazySentinel;
      }

      defaultResult = profiling
        ? profileCoreDuration(`command-${command.id}-default`, runDefault)
        : runDefault();

      return defaultResult;
    }

    if (registration.kind === 'handle') {
      const runHandler = () =>
        registration.run({
          input: preparedInput as Readonly<Input>,
          state: readState(),
          tags: tags(),
        });
      const result = profiling
        ? profileCoreDuration(`command-${command.id}-handler`, runHandler)
        : runHandler();
      const commandResult = assertCommandResult(
        command.id,
        result,
        probeSentinel
      );

      if (commandResult !== false) {
        markMaterial(registration.owner);
      }

      return commandResult === false
        ? dispatch(index + 1, preparedInput, true)
        : commandResult;
    }

    let delegated = false;
    let delegatedResult: EditorCommandResult | undefined;
    const beginDelegation = () => {
      if (delegated) {
        throw new Error(
          `Command "${command.id}" handlers may delegate only once.`
        );
      }
      delegated = true;
    };
    const next = Object.assign(
      (...overrideInput: [] | [Input]) => {
        beginDelegation();
        const hasDifferentInput =
          overrideInput.length > 0 && overrideInput[0] !== preparedInput;
        const resolvedInput = hasDifferentInput
          ? (overrideInput[0] as Input)
          : preparedInput;

        inputOverridden ||= hasDifferentInput;
        if (hasDifferentInput) {
          markMaterial(registration.owner);
        }
        if (!resolveDelegatedImplicitTarget(hasDifferentInput, resolvedInput)) {
          delegatedResult = false;
          return false;
        }
        delegatedResult = dispatch(
          index + 1,
          resolvedInput,
          !hasDifferentInput
        );
        return delegatedResult;
      },
      {
        after(prefix: TransactionSpec, ...overrideInput: [] | [Input]) {
          beginDelegation();
          const hasDifferentInput =
            overrideInput.length > 0 && overrideInput[0] !== preparedInput;
          const resolvedInput = hasDifferentInput
            ? (overrideInput[0] as Input)
            : preparedInput;

          inputOverridden ||= hasDifferentInput;
          markMaterial(registration.owner);
          delegatedResult = continueTransactionSpec(owner, prefix, () => {
            cachedReadState = undefined;

            if (
              !resolveDelegatedImplicitTarget(hasDifferentInput, resolvedInput)
            ) {
              return false;
            }

            return dispatch(index + 1, resolvedInput, !hasDifferentInput);
          });
          return delegatedResult;
        },
      }
    ) as EditorCommandContinuation<Input>;
    const runAround = () =>
      registration.run({
        input: preparedInput as Readonly<Input>,
        next: next as EditorCommandContinuation<unknown>,
        state: readState(),
        tags: tags(),
      });
    const result = profiling
      ? profileCoreDuration(`command-${command.id}-around`, runAround)
      : runAround();
    const commandResult = assertCommandResult(
      command.id,
      result,
      probeSentinel
    );

    if (
      commandResult !== false &&
      (!delegated || commandResult !== delegatedResult)
    ) {
      markMaterial(registration.owner);
    }

    if (delegated) {
      if (
        commandResult !== delegatedResult &&
        !(
          commandResult !== false &&
          delegatedResult !== undefined &&
          delegatedResult !== false &&
          isTransactionSpecContinuation(commandResult, delegatedResult)
        )
      ) {
        throw new Error(
          `Command "${command.id}" handlers must return their delegated result.`
        );
      }
      return commandResult;
    }

    return commandResult;
  };

  const stack = commandStacks.get(owner) ?? [];
  if (stack.includes(command)) {
    throw new Error(
      `Command recursion cycle: ${[
        ...stack.map((item) => item.id),
        command.id,
      ].join(' -> ')}`
    );
  }
  if (stack.length >= 64) {
    throw new Error('Command recursion depth exceeded 64.');
  }

  stack.push(command);
  commandStacks.set(owner, stack);
  activeCommandEditors.push(editor);
  try {
    if (entries.length === 0 && liveDispatch && livePlanner) {
      const preparedInput = normalizeCommandInput(command, input);
      const writer = livePlanner.plan({
        input: preparedInput,
        state: readState(),
        tags: tags(),
      });

      if (writer === false) {
        return NOTHING_EVALUATED;
      }

      liveDispatch.releaseRead();
      const applied = liveDispatch.run(writer);

      return {
        liveApplied: applied,
        materialHandlers: EMPTY_MATERIAL_HANDLERS,
        nativeEquivalent: true,
        result: false,
      };
    }

    const result = isCoreProfilingActive()
      ? profileCoreDuration(`command-${command.id}-dispatch`, () =>
          dispatch(0, input)
        )
      : dispatch(0, input);

    if (
      liveDispatch &&
      pendingLiveWriter &&
      result === pendingLiveSentinel &&
      !liveMaterialized
    ) {
      liveDispatch.releaseRead();
      const applied = liveDispatch.run(pendingLiveWriter);

      return {
        liveApplied: applied,
        materialHandlers: EMPTY_MATERIAL_HANDLERS,
        nativeEquivalent: true,
        result: false,
      };
    }

    const resolvedResult =
      result === pendingLiveSentinel && liveMaterialized
        ? (liveMaterializedResult ?? false)
        : result;
    const nativeEquivalent =
      resolvedResult !== false &&
      result === defaultResult &&
      !inputOverridden &&
      materialHandlers === null;

    return Object.freeze({
      materialHandlers:
        materialHandlers === null
          ? EMPTY_MATERIAL_HANDLERS
          : Object.freeze([...materialHandlers]),
      nativeEquivalent,
      result: resolvedResult,
    });
  } finally {
    liveDispatch?.releaseRead();
    for (let index = restores.length - 1; index >= 0; index -= 1) {
      restores[index]?.();
    }
    activeCommandEditors.pop();
    stack.pop();
    if (stack.length === 0) commandStacks.delete(owner);
  }
};

const evaluateCommandChain = <Input, TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input,
  resolveImplicit?: (nextInput: Input) => ImplicitTargetResolution,
  probeMode = false,
  liveRun?: (writer: CommandLiveWriter) => boolean
): EditorCommandEvaluation & Readonly<{ liveApplied?: boolean }> => {
  const owner = getEditorRuntimeOwner(editor);
  const readState = () => editor.read((state) => state);
  const state =
    isBuildingTransactionSpec(owner) || isInTransaction(owner)
      ? withTransactionSpecDraftRead(owner, readState)
      : readState();
  const exitRead = enterEditorRead(owner);
  let readReleased = false;
  const releaseRead = () => {
    if (!readReleased) {
      readReleased = true;
      exitRead();
    }
  };

  try {
    return evaluateCommandChainInRead(
      editor,
      command,
      input,
      state,
      resolveImplicit,
      probeMode,
      liveRun ? { releaseRead, run: liveRun } : undefined
    );
  } finally {
    releaseRead();
  }
};

const runCommandChain = <Input, TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input
): boolean | undefined =>
  runWithCommandPlacement(editor, () =>
    runPlacedCommandChain(editor, command, input)
  );

const runPlacedCommandChain = <Input, TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input
): boolean | undefined => {
  const owner = getEditorRuntimeOwner(editor);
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
  const runUnframed = () => {
    const located = locateCommandInput(command, input, unframedPlace(editor));
    const canRunLive =
      !isEditorLensView(editor) && !isBuildingTransactionSpec(owner);

    return (
      located !== null &&
      applyCommandEvaluationResult(
        editor,
        command,
        evaluateCommandChain(
          editor,
          command,
          located,
          resolveTargetFor,
          false,
          canRunLive
            ? (writer) =>
                runLiveWriterInTransaction(editor, owner, command, writer)
            : undefined
        )
      )
    );
  };
  const run = () => {
    const resolution = resolveTargetFor(input);

    if (resolution === 'cancel') return false;
    try {
      return runUnframed();
    } finally {
      resolution?.();
    }
  };

  if (!hasCommandFrame(editor)) {
    if (resolvesImplicitTarget && !isInTransaction(owner)) {
      if (editor.read((state) => state.view.isReadOnly())) {
        throw new EditorReadOnlyError('Cannot update a read-only editor view.');
      }

      return editor.update({ tags: 'semantic-command' }, run);
    }

    if (!isInTransaction(owner)) {
      try {
        return run();
      } catch (error) {
        if (error instanceof EditorRefusalError) {
          if (!isEditorDryRun(editor)) {
            publishEditorRefusal(editor, error.refusal);
          }

          return false;
        }
        throw error;
      }
    }

    return run();
  }

  const { selection } = getCommandRuntime(command);

  if (!selection) assertCommandLocated(command, input);

  const applyWith = (located: Input) => {
    const { result } = evaluateCommandChain(
      editor,
      command,
      located,
      resolveTargetFor
    );

    if (result === false) return false;
    assertSelectionCommandUnchanged(command, result);
    applyTransactionSpec(owner, result);

    return true;
  };
  const apply = () => {
    getActiveEditorTransaction(owner)?.tags.add('semantic-command');

    if (selection) return applyWith(input);

    const resolution = resolveTargetFor(input);

    if (resolution === 'cancel') return false;
    try {
      return (
        runInEditorCommandFrame(owner, (place) => {
          const located = locateCommandInput(command, input, place);

          return () => located !== null && applyWith(located);
        }) ?? runUnframed()
      );
    } finally {
      resolution?.();
    }
  };

  if (isInTransaction(owner)) return apply();

  return editor.update({ tags: 'semantic-command' }, apply);
};

const assertCommandLocated = <Input, TEditor extends BaseEditor<any, any>>(
  command: EditorCommand<Input, TEditor>,
  input: Input
) => {
  if (input !== undefined && getCommandRuntime(command).locate === undefined) {
    throw new Error(
      `Command "${command.id}" takes input, so it must declare locate, locate: false or selection: true while a command document is registered.`
    );
  }
};

const locateCommandInput = <Input, TEditor extends BaseEditor<any, any>>(
  command: EditorCommand<Input, TEditor>,
  input: Input,
  place: EditorCommandPlace
): Input | null => {
  const { locate } = getCommandRuntime(command);

  return locate ? locate(input, place) : input;
};

const NOTHING_EVALUATED: EditorCommandEvaluation = Object.freeze({
  materialHandlers: EMPTY_MATERIAL_HANDLERS,
  nativeEquivalent: false,
  result: false,
});

/**
 * Whether commands from `editor` run in its owner's command frame. A frame
 * places inputs in the owner's document, so a lens view, whose inputs and
 * state use lens paths, runs its commands unframed.
 */
const hasCommandFrame = (editor: BaseEditor<any, any>) =>
  !isEditorLensView(editor) &&
  !!getEditorCommandDocument(getEditorRuntimeOwner(editor));

const getCommandFrameBody = <Input, TEditor extends BaseEditor<any, any>>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input,
  probeMode = false
): EditorFrameBody<EditorCommandEvaluation> | null => {
  if (!hasCommandFrame(editor) || getCommandRuntime(command).selection) {
    return null;
  }
  assertCommandLocated(command, input);

  return (place) => {
    const located = locateCommandInput(command, input, place);

    return () =>
      located === null
        ? NOTHING_EVALUATED
        : evaluateCommandChain(editor, command, located, undefined, probeMode);
  };
};

const evaluateUnframedCommandChain = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  editor: TEditor,
  command: EditorCommand<Input, TEditor>,
  input: Input,
  probeMode = false
): EditorCommandEvaluation => {
  const located = locateCommandInput(command, input, unframedPlace(editor));

  return located === null
    ? NOTHING_EVALUATED
    : evaluateCommandChain(editor, command, located, undefined, probeMode);
};

/**
 * Evaluate one pure command without publishing its transaction.
 *
 * @internal
 */
export const evaluateCommand = <TCommand extends EditorCommandDescriptor>(
  editor: Editor,
  command: TCommand,
  ...input: [EditorCommandInput<TCommand>] extends [void]
    ? [] | [input: EditorCommandInput<TCommand>]
    : [input: EditorCommandInput<TCommand>]
): EditorCommandEvaluation =>
  runWithCommandPlacement(editor, () => {
    const typed = command as unknown as EditorCommand<unknown, Editor>;
    const body = getCommandFrameBody(editor, typed, input[0]);

    return (
      (body &&
        evaluateInEditorCommandFrame(getEditorRuntimeOwner(editor), body)) ??
      evaluateUnframedCommandChain(editor, typed, input[0])
    );
  });

/** Evaluate one pure command against an explicit detached draft state. */
export const evaluateCommandWithState = <
  TCommand extends EditorCommandDescriptor,
>(
  editor: Editor,
  command: TCommand,
  state: object,
  ...input: [EditorCommandInput<TCommand>] extends [void]
    ? [] | [input: EditorCommandInput<TCommand>]
    : [input: EditorCommandInput<TCommand>]
): EditorCommandEvaluation =>
  runWithCommandPlacement(editor, () => {
    const typed = command as unknown as EditorCommand<unknown, Editor>;
    const located = locateCommandInput(typed, input[0], unframedPlace(editor));

    if (located === null) return NOTHING_EVALUATED;

    const owner = getEditorRuntimeOwner(editor);
    const exitRead = enterEditorRead(owner);

    try {
      return evaluateCommandChainInRead(
        editor,
        typed,
        located,
        state as EditorStateView
      );
    } finally {
      exitRead();
    }
  });

/**
 * Probe whether installed handlers preserve the default command unchanged.
 *
 * @internal
 */
export const probeCommandNativeEquivalent = <
  TCommand extends EditorCommandDescriptor,
>(
  editor: Editor,
  command: TCommand,
  ...input: [EditorCommandInput<TCommand>] extends [void]
    ? [] | [input: EditorCommandInput<TCommand>]
    : [input: EditorCommandInput<TCommand>]
): EditorCommandNativeProbe =>
  runWithCommandPlacement(editor, () => {
    const typed = command as unknown as EditorCommand<unknown, Editor>;
    const body = getCommandFrameBody(editor, typed, input[0], true);
    const framed =
      body && probeInEditorCommandFrame(getEditorRuntimeOwner(editor), body);
    const evaluation =
      framed?.value ??
      evaluateUnframedCommandChain(editor, typed, input[0], true);

    return evaluation.nativeEquivalent && !framed?.moved
      ? NATIVE_EQUIVALENT_PROBE
      : Object.freeze({
          materialHandlers: evaluation.materialHandlers,
          nativeEquivalent: false,
        });
  });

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
  runCommandChain(
    editor,
    command as unknown as EditorCommand<unknown, Editor>,
    input[0]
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
    runCommandChain(
      getEditor(),
      command as unknown as EditorCommand<unknown, TEditor>,
      input
    );
