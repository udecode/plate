import type { AuthoredPolicyPortApi } from '../core';
import type { ViewAuthoredState } from '../core/view-authored-state';
import type { SuggestionRecord } from './projection';
import type {
  AuthoredRefusal,
  AuthoredReview,
  AuthoredRewindTarget,
} from './types';

export const GRID_DELETED_MESSAGE =
  'This edit is inside or across a table, row or column whose deletion is pending; decide that table, row or column first.';
export const GRID_PENDING_MESSAGE =
  'Review cannot hold this table change because it conflicts with a pending row, column, or column-width suggestion on the same target. Decide its pending change first.';
export const GRID_UNSUPPORTED_MESSAGE =
  'Review cannot hold this table change: Suggesting cannot add or remove a single cell or apply a structural change that breaks a merged cell. Switch to Editing to make it.';
export const GRID_CONTAINER_MESSAGE =
  'Review cannot hold adding, deleting, wrapping or unwrapping a block that holds a table. Switch to Editing to change it.';
export const GRID_REPLAY_MESSAGE =
  'Review cannot hold this table undo or redo because another edit or decision changed the table since that step.';

export const DECIDE_NON_PROGRESS_ABORT = new Error(
  'authored.decide.nonProgress'
);

/** Default number of palette slots for authored suggestion colors. */
export const AUTHORED_COLOR_COUNT = 7;

/** Maps an author identifier to a deterministic suggestion color index. */
export function suggestionColorOf(
  authorId: string,
  options?: Readonly<{
    count?: number;
    userId?: string;
  }>
): number {
  const count = options?.count ?? AUTHORED_COLOR_COUNT;
  if (count <= 1) return 0;
  if (options?.userId !== undefined && authorId === options.userId) return 0;
  let value = 0x81_1c_9d_c5;
  for (let i = 0; i < authorId.length; i += 1) {
    value = Math.imul(value ^ authorId.charCodeAt(i), 0x01_00_01_93) >>> 0;
  }
  return options?.userId !== undefined
    ? 1 + (value % (count - 1))
    : value % count;
}

/** Error thrown when an authored change references an invalid document place. */
export class AuthoredPlaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthoredPlaceError';
  }
}

/** Checks whether a value is a structured authored refusal payload. */
export function isAuthoredRefusal(
  value: unknown
): value is import('./types').AuthoredRefusal {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    (rec.code === 'generated-values' ||
      rec.code === 'unrepresentable' ||
      rec.code === 'veto') &&
    typeof rec.message === 'string' &&
    Array.isArray(rec.reasons)
  );
}

/** Configuration options for the authored suggestions capability and plugin. */
export interface AuthoredOptions {
  readonly authorId?: string | (() => string | undefined);
  readonly createChangeId?: () => string;
  readonly inlineReview?: boolean;
  readonly intent?: 'edit' | 'propose';
  readonly mode?: 'editing' | 'suggesting';
  readonly now?: () => number;
  readonly vetoes?: boolean;
  readonly viewMode?: 'accepted' | 'proposed' | 'raw';
}

/** Mutable session state tracking authored mode, view mode, and suggestion IDs. */
export interface AuthoredState {
  mode: 'editing' | 'suggesting';
  nextSugId: number;
  viewMode: 'accepted' | 'proposed' | 'raw';
}

/** Options passed when activating a transaction-scoped authored proposal. */
export interface AuthoredProposeOptions {
  readonly changeId?: string;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly id?: string;
}

/** Outcome returned when rewinding authored changes to a target. */
export type AuthoredRewindResult = Readonly<{
  reason?: string;
  status: 'applied' | 'blocked' | 'busy' | 'empty';
}>;

/** Public API surface for managing authored suggestions and review modes. */
export interface AuthoredApi extends AuthoredPolicyPortApi {
  readonly acceptAll: () => void;
  readonly acceptSuggestion: (id: string) => boolean;
  readonly activateTxPropose?: (opts?: AuthoredProposeOptions) => string;
  readonly canRewind?: (target?: AuthoredRewindTarget) => boolean;
  readonly clampSelection?: (
    sel: import('../core').Selection | null,
    doc: import('../core').DocumentValue,
    rawDoc?: import('../core').DocumentValue
  ) => import('../core').Selection | null;
  readonly getSuggestions: () => readonly SuggestionRecord[];
  readonly getViewMode: () => 'accepted' | 'proposed' | 'raw';
  readonly projectTransaction?: import('../core/commit-pipeline').ProjectedTxWrapper;
  readonly refreshRead?: () => void;
  readonly rejectAll: () => void;
  readonly rejectSuggestion: (id: string) => boolean;
  readonly reviewOf?: (node: unknown) => AuthoredReview;
  readonly rewind?: (target?: AuthoredRewindTarget) => AuthoredRewindResult;
  readonly setAuthor?: (authorId?: string) => void;
  readonly setMode: (mode: 'editing' | 'suggesting') => void;
  readonly setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') => void;
  readonly subscribeRefusals?: (
    listener: (refusal: AuthoredRefusal) => void
  ) => () => void;
  readonly withAuthor?: <T>(authorId: string, fn: () => T) => T;
  readonly withDecidingBypass?: <T>(fn: () => T) => T;
  readonly withViewAuthored?: <T>(view: ViewAuthoredState, fn: () => T) => T;
}

/** Unique symbol identifying the authored suggestions capability slot. */
export const AUTHORED_CAPABILITY_ID = Symbol.for('platejs.vnext.authored');

export const DEFAULT_AUTHORED_OPTIONS: AuthoredOptions = {
  authorId: undefined,
  createChangeId: undefined,
  inlineReview: undefined,
  intent: undefined,
  mode: 'editing',
  now: undefined,
  vetoes: undefined,
  viewMode: 'raw',
};
