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

const COMMAND_RUNTIMES = new WeakMap<
  object,
  CommandRuntime<any, BaseEditor<any, any>>
>();
const COMMAND_REGISTRATION_RUNTIMES = new WeakMap<
  object,
  CommandRegistrationRuntime<any, BaseEditor<any, any>>
>();
const COMMAND_INPUT_NORMALIZERS = new WeakMap<
  object,
  (input: unknown) => unknown
>();
export type ImplicitTargetCrossingPolicy = 'cancel' | 'clamp' | 'refuse';

/** @internal */
export const registerCommandInputNormalizer = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  normalize: (input: Input) => Input
) => {
  COMMAND_INPUT_NORMALIZERS.set(
    command,
    normalize as (input: unknown) => unknown
  );
};

/** @internal */
export const normalizeCommandInput = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  input: Input
): Input => {
  const normalize = COMMAND_INPUT_NORMALIZERS.get(command);

  return normalize ? (normalize(input) as Input) : input;
};

const IMPLICIT_TARGET_COMMANDS = new WeakMap<
  object,
  Readonly<{
    crossingPolicy: ImplicitTargetCrossingPolicy;
    isImplicit: (input: unknown) => boolean;
  }>
>();

/** @internal */
export const registerImplicitTargetCommand = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  isImplicit: (input: Input) => boolean = () => true,
  options?: Readonly<{ crossingPolicy?: ImplicitTargetCrossingPolicy }>
) => {
  IMPLICIT_TARGET_COMMANDS.set(command, {
    crossingPolicy: options?.crossingPolicy ?? 'clamp',
    isImplicit: isImplicit as (input: unknown) => boolean,
  });
};

/** @internal */
export const isImplicitTargetCommand = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  input: Input
): boolean => {
  const entry = IMPLICIT_TARGET_COMMANDS.get(command);

  return entry ? entry.isImplicit(input) : false;
};

/** @internal */
export const commandCrossingPolicy = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>
): ImplicitTargetCrossingPolicy =>
  IMPLICIT_TARGET_COMMANDS.get(command)?.crossingPolicy ?? 'clamp';

type CommandProbeEligibility<
  Input = unknown,
  TEditor extends BaseEditor<any, any> = Editor,
> = (context: EditorCommandContext<Input, TEditor>) => boolean;

const COMMAND_PROBE_ELIGIBILITY = new WeakMap<
  object,
  CommandProbeEligibility<any, any>
>();

/** @internal */
export const registerCommandProbeEligibility = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  predicate: CommandProbeEligibility<Input, TEditor>
) => {
  COMMAND_PROBE_ELIGIBILITY.set(command, predicate);
};

/** @internal */
export const canProbeCommandDefault = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  context: EditorCommandContext<Input, TEditor>
): boolean => {
  const predicate = COMMAND_PROBE_ELIGIBILITY.get(command);

  return predicate ? predicate(context) : false;
};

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
  mayCancelInWrite: boolean;
  plan: CommandLivePlanner<Input, TEditor>;
}>;

const COMMAND_LIVE_PLANNERS = new WeakMap<
  object,
  CommandLiveRegistration<any, any>
>();

/** @internal */
export const getCommandLivePlanner = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>
): CommandLiveRegistration<Input, TEditor> | undefined =>
  COMMAND_LIVE_PLANNERS.get(command);

type LiveCommandSpec<Input> = Readonly<
  {
    mayCancelInWrite?: boolean;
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
  const { mayCancelInWrite, plan } = spec;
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

  COMMAND_LIVE_PLANNERS.set(command, {
    mayCancelInWrite: mayCancelInWrite === true,
    plan,
  });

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

  COMMAND_RUNTIMES.set(command, runtime);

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
  const runtime = COMMAND_RUNTIMES.get(command);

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

const COMMAND_FANOUTS = new WeakMap<
  EditorCommand<any, any>,
  (
    context: CommandFanoutContext<any, any>
  ) => CommandFanoutEvaluation | undefined
>();

export const registerCommandFanout = <
  Input,
  TEditor extends BaseEditor<any, any>,
>(
  command: EditorCommand<Input, TEditor>,
  fanout: (
    context: CommandFanoutContext<Input, TEditor>
  ) => CommandFanoutEvaluation | undefined
) => {
  COMMAND_FANOUTS.set(command, fanout);
};

export const getCommandFanout = <Input, TEditor extends BaseEditor<any, any>>(
  command: EditorCommand<Input, TEditor>
):
  | ((
      context: CommandFanoutContext<Input, TEditor>
    ) => CommandFanoutEvaluation | undefined)
  | undefined => COMMAND_FANOUTS.get(command);
