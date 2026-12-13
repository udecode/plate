import type {
  AnyEditor as Editor,
  EditorCoreStateView,
  EditorUpdateTransaction,
  Value,
  NodeTarget,
} from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import type { NodeSelection } from '../interfaces/selection';
import type { LensWriteAdapter } from './lens-write-adapter';
import type {
  NodeTargetOptions,
  NormalizedNodeMatchOptions,
  ResolvedNodeTargetOptions,
  TransactionSnapshot,
  TransactionToken,
} from './owner-store';
import type { ViewScope } from './view-scope';

export type NodeMutationTargetOptions = {
  at?: NodeSelection | NodeTarget;
};

export type ResolvedNodeMutationTargetOptions<
  TOptions extends NodeMutationTargetOptions,
> = Omit<NormalizedNodeMatchOptions<TOptions>, 'at'> & {
  at?: Location | NodeSelection;
};

export type TxExecContext<V extends Value = Value> = Readonly<{
  assertActive: () => void;
  editor: Editor<V>;
  getTxRecord: () => EditorUpdateTransaction<V, any>;
  lens?: LensWriteAdapter<V>;
  owner: Editor<V>;
  ownerState: EditorCoreStateView<V>;
  runActive: <T>(fn: () => T) => T;
  runImplicitSelectionMutation: <T>(
    options: { at?: unknown } | undefined,
    fn: () => T
  ) => T | undefined;
  runLocationMutation: <T>(location: Location, fn: () => T) => T;
  runNodeTargetMutation: <TOptions extends NodeMutationTargetOptions, TResult>(
    options: TOptions | undefined,
    fn: (
      options: ResolvedNodeMutationTargetOptions<TOptions> | undefined
    ) => TResult
  ) => TResult | undefined;
  runRootScoped: <T>(fn: () => T) => T;
  runSelectionMutation: <T>(fn: () => T) => T | undefined;
  runSelectionWrite: <T>(fn: () => T) => T | undefined;
  runTargetMutation: <TOptions extends NodeTargetOptions, TResult>(
    options: TOptions | undefined,
    fn: (options: ResolvedNodeTargetOptions<TOptions> | undefined) => TResult
  ) => TResult | undefined;
  scope: ViewScope | undefined;
  state: EditorCoreStateView<V>;
  token: TransactionToken;
  transactionSnapshot: TransactionSnapshot;
}>;
