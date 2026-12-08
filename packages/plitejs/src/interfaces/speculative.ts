import type {
  AnchorAssociation,
  AnchorDeletionPolicy,
  RangeAnchorAssociation,
} from '../core/anchor-shared';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type {
  MutationBudget,
  MutationBudgetViolation,
} from '../core/mutation-budget';
import type {
  DecorationAttributes,
  DecorationBlockTag,
  DecorationSource,
} from './decoration';
import type {
  EditorTransactionSpecBuilder,
  EditorUpdateAnnotation,
  EditorUpdatePolicy,
  EditorUpdateTransaction,
  NamedRootKey,
  NodeKey,
} from './editor';
import type { Descendant } from './node';
import type { Path } from './path';
import type { Point } from './point';
import type { Range } from './range';

/** Payload held by a speculative streaming lane: plain text or rich editor descendants. */
export type SpeculativeValue = string | readonly Descendant[];

/** Widen string literal initializers to `string` so later revisions type-check cleanly. */
export type WidenSpeculativeValue<T extends SpeculativeValue> = T extends string
  ? string
  : T;

/** Lifecycle state of a speculative lane. `'aborted'`, `'promoted'`, and `'stale'` are terminal. */
export type SpeculativeLaneStatus = 'aborted' | 'active' | 'promoted' | 'stale';

/** Why a speculative lane transitioned to `'stale'`. */
export type SpeculativeStaleReason =
  | 'anchor-deleted'
  | 'document-replaced'
  | 'editor-destroyed'
  | 'root-deleted'
  | 'target-modified';

/** How a speculative lane responds when a concurrent edit conflicts with its target span. */
export type SpeculativeConflictPolicy = 'abort' | 'remap' | 'stale';

/** Frame/paint coalescing scheduler for decoration and paint notifications. */
export type SpeculativeScheduler =
  | 'microtask'
  | 'raf'
  | 'sync'
  | Readonly<{
      schedule: (flush: () => void) => () => void;
    }>;

/** Anchor target where a speculative lane attaches. Defaults `deletion` to `'drop'`. */
export type SpeculativeAnchorInput =
  | Readonly<{
      association?: AnchorAssociation;
      at: Point;
      deletion?: AnchorDeletionPolicy;
      kind: 'point';
      root?: NamedRootKey;
      side?: number;
    }>
  | Readonly<{
      association?: RangeAnchorAssociation;
      at: Range;
      deletion?: AnchorDeletionPolicy;
      kind: 'range';
      root?: NamedRootKey;
    }>
  | Readonly<{
      at: Path;
      deletion?: AnchorDeletionPolicy;
      kind: 'block';
      root?: NamedRootKey;
      side?: number;
    }>
  | Readonly<{
      deletion?: AnchorDeletionPolicy;
      from: Path;
      kind: 'blocks';
      root?: NamedRootKey;
      to?: Path;
    }>;

/** View-projected resolved anchor of a speculative lane. */
export type ResolvedSpeculativeAnchor =
  | Readonly<{
      at: Point;
      kind: 'point';
      nodeKey: NodeKey | null;
      root: NamedRootKey | undefined;
      side: number;
    }>
  | Readonly<{
      at: Range;
      kind: 'range';
      nodeKeys: readonly NodeKey[];
      root: NamedRootKey | undefined;
    }>
  | Readonly<{
      at: Path;
      kind: 'block';
      nodeKey: NodeKey | null;
      root: NamedRootKey | undefined;
      side: number;
    }>
  | Readonly<{
      from: Path;
      kind: 'blocks';
      nodeKeys: readonly NodeKey[];
      root: NamedRootKey | undefined;
      to: Path;
    }>;

/** Immutable snapshot of a speculative lane projected for a reader view. */
export type SpeculativeLaneSnapshot<
  TValue extends SpeculativeValue = SpeculativeValue,
  TMeta = unknown,
> = Readonly<{
  anchor: ResolvedSpeculativeAnchor | null;
  createdAt: number;
  hypothesisTail: TValue;
  id: string;
  meta: TMeta;
  revision: number;
  root: NamedRootKey | undefined;
  stablePrefix: TValue;
  staleReason: SpeculativeStaleReason | null;
  status: SpeculativeLaneStatus;
  unflushedCount: number;
  updatedAt: number;
}>;

/** Update payload passed to `lane.revise(...)`. Do not pass `stablePrefix` and `appendStable` together. */
export type SpeculativeReviseInput<
  TValue extends SpeculativeValue = string,
  TMeta = unknown,
> = Readonly<{
  appendStable?: TValue;
  hypothesisTail?: TValue;
  meta?: TMeta;
  stablePrefix?: TValue;
}>;

/** Active update transaction or transaction spec builder accepted for staged lane operations. */
export type SpeculativeTransaction =
  | EditorTransactionSpecBuilder<any, any>
  | EditorUpdateTransaction<any, any>;

/** Option to stage a lane mutation on an active transaction or spec builder (dry-run and refusal safe). */
export type SpeculativeTransactionOption = Readonly<{
  tx?: SpeculativeTransaction;
}>;

/** Options for opening a speculative streaming lane. */
export type OpenSpeculativeLaneOptions<
  TValue extends SpeculativeValue = string,
  TMeta = undefined,
> = Readonly<
  {
    anchor: SpeculativeAnchorInput;
    /** Optional per-promotion mutation ceiling enforced on `lane.promote(...)`. */
    budget?: MutationBudget;
    /** Defer paint/decoration flushes while IME composition is active. Default `true`. */
    deferDuringComposition?: boolean;
    hypothesisTail?: TValue;
    id?: string;
    /**
     * Policy when a concurrent edit mutates inside the lane's target span.
     * Defaults to `'remap'` for `point`/`block` and `'stale'` for `range`/`blocks`.
     */
    onConflict?: SpeculativeConflictPolicy;
    /** Coalescing scheduler for paint/decoration refreshes. Defaults to `'raf'`. */
    scheduler?: SpeculativeScheduler;
    stablePrefix?: TValue;
    /** Optional inactivity timeout in positive ms; auto-aborts the lane if no revision arrives before expiry. */
    ttlMs?: number;
    /** Stage opening this lane on an active transaction (dry-run and refusal safe). */
    tx?: SpeculativeTransaction;
  } & ([undefined] extends [TMeta] ? { meta?: TMeta } : { meta: TMeta })
>;

/** Which portion of a speculative lane to promote into the canonical document. */
export type SpeculativePromoteScope = 'all' | 'stable';

/** Context supplied to a custom `promote({ apply })` callback. */
export type SpeculativePromoteContext<
  TValue extends SpeculativeValue = string,
  TMeta = unknown,
> = Readonly<{
  anchor: ResolvedSpeculativeAnchor;
  hypothesisTail: TValue;
  laneId: string;
  meta: TMeta;
  payload: TValue;
  revision: number;
  scope: SpeculativePromoteScope;
  stablePrefix: TValue;
}>;

/** Base options for promoting a speculative lane without a custom `apply` callback. */
export type SpeculativePromoteBaseOptions<
  TValue extends SpeculativeValue = string,
  TMeta = unknown,
> = Readonly<{
  /** Optional per-promotion mutation ceiling (composed with any lane-level `budget` via tightest limit). */
  budget?: MutationBudget;
  /** History policy tag for the promotion commit (ignored on propose-only views). Default `'isolate'`. */
  history?: EditorUpdatePolicy['history'];
  /** `'all'` promotes `stablePrefix + hypothesisTail` and closes the lane; `'stable'` promotes `stablePrefix` only. */
  scope?: SpeculativePromoteScope;
  /** Selection behavior after promotion. Default `'preserve'`. */
  selection?: 'after' | 'preserve' | 'unchanged';
  /** Target editor or confined view (must share owner and satisfy origin confinement). */
  target?: EditorRuntimeCarrier;
  /** Stage promotion directly onto an active transaction instead of starting a new `update`. */
  tx?: SpeculativeTransaction;
}> & { readonly __brand?: [TValue, TMeta] };

/** Options for promoting a speculative lane with a custom `apply` callback. */
export type SpeculativePromoteApplyOptions<
  TValue extends SpeculativeValue = string,
  TMeta = unknown,
  TResult = void,
> = Omit<SpeculativePromoteBaseOptions<TValue, TMeta>, '__brand'> &
  Readonly<{
    apply: (
      tx: SpeculativeTransaction,
      context: SpeculativePromoteContext<TValue, TMeta>
    ) => TResult;
    /** Optional continuation anchor when `scope: 'stable'` uses a custom `apply`. */
    nextAnchor?: (
      tx: SpeculativeTransaction,
      context: SpeculativePromoteContext<TValue, TMeta>,
      result: TResult
    ) => SpeculativeAnchorInput | null | undefined;
  }>;

/** Reason a promotion was blocked before mutating the document. */
export type SpeculativePromoteBlockedReason =
  | 'active-update'
  | 'anchor-deleted'
  | 'anchor-hidden'
  | 'editor-destroyed'
  | 'invalid-target'
  | 'mutation-budget'
  | 'read-only'
  | 'unsupported-payload'
  | 'unsupported-scope'
  | 'write-policy';

/** Outcome of `lane.promote(...)`. */
export type SpeculativePromoteResult<TResult = void> =
  | Readonly<{ commitVersion: number; status: 'promoted'; value: TResult }>
  | Readonly<{ status: 'staged'; value: TResult }>
  | Readonly<{ status: 'aborted' | 'empty' }>
  | Readonly<{ reason: SpeculativeStaleReason; status: 'stale' }>
  | Readonly<{
      budget?: MutationBudgetViolation;
      reason: SpeculativePromoteBlockedReason;
      status: 'blocked';
    }>
  | Readonly<{ refusal: unknown; status: 'refused' }>;

/** Commit annotation payload stamped on commits that promote one or more speculative lanes. */
export type SpeculativePromotionRecord = Readonly<{
  laneId: string;
  revision: number;
  scope: SpeculativePromoteScope;
}>;

/** Live handle for one anchored ephemeral speculative streaming lane. */
export interface SpeculativeLane<
  TValue extends SpeculativeValue = string,
  TMeta = undefined,
> {
  readonly id: string;
  abort: (options?: SpeculativeTransactionOption) => boolean;
  flush: () => void;
  promote: {
    <TResult>(
      options: SpeculativePromoteApplyOptions<TValue, TMeta, TResult>
    ): SpeculativePromoteResult<TResult>;
    (
      options?: Omit<SpeculativePromoteBaseOptions<TValue, TMeta>, '__brand'>
    ): SpeculativePromoteResult;
  };
  revise: (
    input: SpeculativeReviseInput<TValue, TMeta>,
    options?: SpeculativeTransactionOption
  ) => SpeculativeLaneSnapshot<TValue, TMeta>;
  snapshot: (
    view?: EditorRuntimeCarrier
  ) => SpeculativeLaneSnapshot<TValue, TMeta>;
  subscribe: (
    listener: (snapshot: SpeculativeLaneSnapshot<TValue, TMeta>) => void
  ) => () => void;
}

/** Presentation mode for `range` and `blocks` lanes in `createSpeculativeDecorationSource`. */
export type SpeculativeDecorationPresentation = 'replace' | 'widget';

/** Options for `createSpeculativeDecorationSource`. */
export type SpeculativeDecorationSourceOptions<
  TWidget = never,
  TValue extends SpeculativeValue = SpeculativeValue,
  TMeta = unknown,
> = Readonly<{
  /** HTML host tag for block decorations (`'div' | 'li' | 'span' | 'tr'`). */
  as?:
    | DecorationBlockTag
    | ((
        lane: SpeculativeLaneSnapshot<TValue, TMeta>
      ) => DecorationBlockTag | undefined);
  attributes?: (
    lane: SpeculativeLaneSnapshot<TValue, TMeta>
  ) => DecorationAttributes | undefined;
  filter?: (
    lane: SpeculativeLaneSnapshot
  ) => lane is SpeculativeLaneSnapshot<TValue, TMeta>;
  id: string;
  /**
   * Presentation for `range` and `blocks` lanes. Defaults to `'widget'` so live
   * editing semantics remain untouched; `'replace'` uses `#5` inline/block replace
   * when structurally eligible and falls back to `'widget'` otherwise.
   */
  presentation?: SpeculativeDecorationPresentation;
  render: (lane: SpeculativeLaneSnapshot<TValue, TMeta>) => TWidget;
  /** Render lanes even when both `stablePrefix` and `hypothesisTail` are empty. Default `false`. */
  renderEmpty?: boolean;
}>;

/** Annotation type exported alongside `openSpeculativeLane`. */
export type SpeculativePromotionAnnotation = EditorUpdateAnnotation<
  readonly SpeculativePromotionRecord[]
>;

/** Decoration source returned by `createSpeculativeDecorationSource`. */
export type SpeculativeDecorationSource<TWidget = never> = DecorationSource<
  EditorRuntimeCarrier,
  TWidget
>;
