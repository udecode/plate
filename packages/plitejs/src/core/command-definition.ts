import type {
  BaseEditor,
  EditorCommand,
  EditorCommandAroundHandler,
  EditorCommandContext,
  EditorCommandDescriptor,
  EditorCommandHandler,
  EditorCommandInput,
  EditorCommandPlace,
  EditorCommandRegistration,
  EditorCommandResult,
  EditorStateView,
  EditorTransactionSpecBuilder,
  Editor,
} from '../interfaces/editor';

type CommandLocate<Input> = (
  input: Input,
  place: EditorCommandPlace
) => Input | null;

type VoidCommandDefinitionSpec<
  Input extends void,
  TEditor extends BaseEditor<any, any>,
> = Readonly<
  {
    build?: (
      context: EditorCommandContext<Input, TEditor>
    ) => EditorCommandResult;
  } & (
    | {
        /**
         * Map the input's stored locations to where they land in the
         * document the command decides on, or return null when they have no
         * place there, so the command does nothing. `false` says the input
         * holds no location.
         */
        locate?: CommandLocate<Input> | false;
        selection?: never;
      }
    | {
        locate?: never;
        /** The command changes only the selection, so it runs as stored. */
        selection: true;
      }
  )
>;

type ParameterizedCommandDefinitionSpec<
  Input,
  TEditor extends BaseEditor<any, any>,
> = Readonly<
  {
    build?: (
      context: EditorCommandContext<Input, TEditor>
    ) => EditorCommandResult;
  } & (
    | {
        /**
         * Map the input's stored locations to where they land in the
         * document the command decides on, or return null when they have no
         * place there, so the command does nothing. `false` says the input
         * holds no location.
         */
        locate: CommandLocate<Input> | false;
        selection?: never;
      }
    | {
        locate?: never;
        /** The command changes only the selection, so it runs as stored. */
        selection: true;
      }
  )
>;

type CommandRuntime<Input, TEditor extends BaseEditor<any, any>> = Readonly<{
  build: (context: EditorCommandContext<Input, TEditor>) => EditorCommandResult;
  locate: CommandLocate<Input> | false | undefined;
  selection: boolean;
}>;

type CommandRegistrationRuntime<
  Input,
  THandlerEditor extends BaseEditor<any, any>,
> = Readonly<{
  command: EditorCommandDescriptor;
  kind: 'around' | 'handle';
  run:
    | EditorCommandAroundHandler<Input, THandlerEditor>
    | EditorCommandHandler<Input, THandlerEditor>;
}>;

export type ImplicitTargetCrossingPolicy = 'cancel' | 'clamp' | 'refuse';

type CommandProbeEligibility<
  Input = unknown,
  TEditor extends BaseEditor<any, any> = Editor,
> = (context: EditorCommandContext<Input, TEditor>) => boolean;

export type CommandLiveWriter = (
  tx: EditorTransactionSpecBuilder
) => boolean | void;

type CommandLivePlanner<
  Input = unknown,
  TEditor extends BaseEditor<any, any> = Editor,
> = (
  context: EditorCommandContext<Input, TEditor>
) => false | CommandLiveWriter;

type CommandLiveRegistration<
  Input = unknown,
  TEditor extends BaseEditor<any, any> = Editor,
> = Readonly<{
  plan: CommandLivePlanner<Input, TEditor>;
}>;

export type CommandFanoutEvaluation = Readonly<{
  materialHandlers: readonly string[];
  nativeEquivalent: boolean;
  result: EditorCommandResult;
}>;

export type CommandFanoutContext<
  Input,
  TEditor extends BaseEditor<any, any>,
> = Readonly<{
  editor: TEditor;
  evaluate: (nextInput: Input) => CommandFanoutEvaluation;
  input: Input;
  state: EditorStateView<any, any>;
}>;

type CommandDescriptorRecord = {
  fanout?: (
    context: CommandFanoutContext<any, any>
  ) => CommandFanoutEvaluation | undefined;
  implicitTarget?: Readonly<{
    crossingPolicy: ImplicitTargetCrossingPolicy;
    isImplicit: (input: unknown) => boolean;
  }>;
  livePlanner?: CommandLiveRegistration<any, any>;
  normalizeInput?: (input: unknown) => unknown;
  probeEligibility?: CommandProbeEligibility<any, any>;
  runtime?: CommandRuntime<any, BaseEditor<any, any>>;
};

const COMMAND_RECORDS = new WeakMap<object, CommandDescriptorRecord>();
const COMMAND_REGISTRATION_RUNTIMES = new WeakMap<
  object,
  CommandRegistrationRuntime<any, BaseEditor<any, any>>
>();

const ensureCommandRecord = (command: object): CommandDescriptorRecord => {
  let record = COMMAND_RECORDS.get(command);

  if (!record) {
    record = {};
    COMMAND_RECORDS.set(command, record);
  }

  return record;
};

/** @internal */
export const registerCommandInputNormalizer = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  normalize: (input: Input) => Input
) => {
  ensureCommandRecord(command).normalizeInput = normalize as (
    input: unknown
  ) => unknown;
};

/** @internal */
export const normalizeCommandInput = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  input: Input
): Input => {
  const normalize = COMMAND_RECORDS.get(command)?.normalizeInput;

  return normalize ? (normalize(input) as Input) : input;
};

/** @internal */
export const registerImplicitTargetCommand = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  isImplicit: (input: Input) => boolean = () => true,
  options?: Readonly<{ crossingPolicy?: ImplicitTargetCrossingPolicy }>
) => {
  ensureCommandRecord(command).implicitTarget = {
    crossingPolicy: options?.crossingPolicy ?? 'clamp',
    isImplicit: isImplicit as (input: unknown) => boolean,
  };
};

/** @internal */
export const isImplicitTargetCommand = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  input: Input
): boolean => {
  const entry = COMMAND_RECORDS.get(command)?.implicitTarget;

  return entry ? entry.isImplicit(input) : false;
};

/** @internal */
export const commandCrossingPolicy = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>
): ImplicitTargetCrossingPolicy =>
  COMMAND_RECORDS.get(command)?.implicitTarget?.crossingPolicy ?? 'clamp';

/** @internal */
export const registerCommandProbeEligibility = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  predicate: CommandProbeEligibility<Input, TEditor>
) => {
  ensureCommandRecord(command).probeEligibility = predicate;
};

/** @internal */
export const canProbeCommandDefault = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  context: EditorCommandContext<Input, TEditor>
): boolean => {
  const predicate = COMMAND_RECORDS.get(command)?.probeEligibility;

  return predicate ? predicate(context) : false;
};

/** @internal */
export const getCommandLivePlanner = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>
): CommandLiveRegistration<Input, TEditor> | undefined =>
  COMMAND_RECORDS.get(command)?.livePlanner;

type LiveCommandSpec<Input> = Readonly<
  {
    plan: CommandLivePlanner<Input>;
  } & (
    | {
        locate?:
          | ((input: Input, place: EditorCommandPlace) => Input | null)
          | false;
        selection?: never;
      }
    | {
        locate?: never;
        selection: true;
      }
  )
>;

/** @internal */
export const defineLiveCommand = <Input = void>(
  id: string,
  spec: LiveCommandSpec<Input>
): EditorCommand<Input> => {
  const { plan } = spec;
  const build = (context: Parameters<CommandLivePlanner<Input>>[0]) => {
    const writer = plan(context);

    if (writer === false) return false;
    let cancelled = false;
    const txSpec = context.state.transaction((tx) => {
      if (writer(tx) === false) cancelled = true;
    });

    return cancelled ? false : txSpec;
  };
  const command =
    spec.selection === true
      ? defineCommand<Input>(id, { build, selection: true })
      : defineCommand<Input>(id, {
          build,
          locate: spec.locate ?? false,
        });

  ensureCommandRecord(command).livePlanner = {
    plan,
  };

  return command;
};

export const createCommandRegistration = <
  TCommand extends EditorCommandDescriptor,
  THandlerEditor extends BaseEditor<any, any>,
>(
  command: TCommand,
  kind: 'around' | 'handle',
  run:
    | EditorCommandAroundHandler<EditorCommandInput<TCommand>, THandlerEditor>
    | EditorCommandHandler<EditorCommandInput<TCommand>, THandlerEditor>
): EditorCommandRegistration<THandlerEditor> => {
  const registration = Object.freeze(
    {}
  ) as EditorCommandRegistration<THandlerEditor>;

  COMMAND_REGISTRATION_RUNTIMES.set(registration, {
    command,
    kind,
    run,
  });

  return registration;
};

type ResolvedCommandEditor<TEditor extends BaseEditor<any, any> | undefined> = [
  TEditor,
] extends [undefined]
  ? Editor
  : Exclude<TEditor, undefined>;

/** Define a semantic command with descriptor-owned identity and pure behavior. */
export function defineCommand<
  Input extends void = void,
  TEditor extends BaseEditor<any, any> | undefined = undefined,
>(
  id: string,
  spec?: VoidCommandDefinitionSpec<Input, ResolvedCommandEditor<TEditor>>
): EditorCommand<Input, TEditor>;
export function defineCommand<
  Input,
  TEditor extends BaseEditor<any, any> | undefined = undefined,
>(
  id: string,
  spec: ParameterizedCommandDefinitionSpec<
    Input,
    ResolvedCommandEditor<TEditor>
  >
): EditorCommand<Input, TEditor>;
export function defineCommand<
  Input = void,
  TEditor extends BaseEditor<any, any> | undefined = undefined,
>(
  id: string,
  spec: Readonly<{
    build?: (
      context: EditorCommandContext<Input, ResolvedCommandEditor<TEditor>>
    ) => EditorCommandResult;
    locate?: CommandLocate<Input> | false;
    selection?: boolean;
  }> = {}
): EditorCommand<Input, TEditor> {
  if (id.length === 0) {
    throw new Error('Editor command ids must not be empty.');
  }

  const runtime = Object.freeze({
    build: spec.build ?? (() => false),
    locate: spec.locate,
    selection: spec.selection === true,
  });
  const command = {
    id,
  } as unknown as EditorCommand<Input, TEditor>;

  ensureCommandRecord(command).runtime = runtime;

  Object.freeze(command);

  return command;
}

/**
 * Resolve private descriptor preparation and default behavior.
 *
 * @internal
 */
export const getCommandRuntime = <Input, TEditor extends BaseEditor<any, any>>(
  command: EditorCommand<Input, TEditor>
): CommandRuntime<Input, TEditor> => {
  const runtime = COMMAND_RECORDS.get(command)?.runtime;

  if (!runtime) {
    throw new Error(
      `Editor command "${command.id}" must be created with defineCommand.`
    );
  }

  return runtime;
};

/**
 * Resolve one opaque registration created by an plugin factory.
 *
 * @internal
 */
export const getCommandRegistrationRuntime = <
  TEditor extends BaseEditor<any, any>,
>(
  registration: EditorCommandRegistration<TEditor>
): CommandRegistrationRuntime<any, TEditor> => {
  const runtime = COMMAND_REGISTRATION_RUNTIMES.get(registration);

  if (!runtime) {
    throw new Error(
      'Editor command registrations must be created by the plugin command factory.'
    );
  }

  return runtime;
};

export const registerCommandFanout = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  fanout: (
    context: CommandFanoutContext<Input, TEditor>
  ) => CommandFanoutEvaluation | undefined
) => {
  ensureCommandRecord(command).fanout = fanout;
};

export const getCommandFanout = <Input, TEditor extends BaseEditor<any, any>>(
  command: EditorCommand<Input, TEditor>
):
  | ((
      context: CommandFanoutContext<Input, TEditor>
    ) => CommandFanoutEvaluation | undefined)
  | undefined => COMMAND_RECORDS.get(command)?.fanout;
