import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorUpdateTag,
  Selection,
} from '../interfaces/editor';
import type { Range } from '../interfaces/range';
import type { DraftStep } from './change/builder';
import type { DocumentChange } from './change/document-change';
import type { DocumentIndex } from './change/document-index';
import type { BlockWindow } from './change/window';
import type { CommandProjection } from './command-document';
import type { CompositionStamp } from './composition-stamp';
import { getEditorRuntimeOwner } from './editor-runtime';
import type { RecordedDeleteGroupingInput } from './native-grouping-input';
import { EditorRefusalError } from './refusal';

/**
 * Rewrites a transaction's canonical change before the recorded draft guards
 * run. It sees the document and selection before the transaction, every draft
 * step with the edit that made it, the composed change, and the selection
 * after it. It returns the change and the selection in `selectionRoot` to
 * commit instead, with the indexes it built for the committed document when it
 * has them, or `null` to keep the transaction.
 *
 * @internal
 */
export type EditorDocumentRecorder = (
  input: Readonly<{
    after: EditorDocumentValue;
    before: EditorDocumentValue;
    /** Views' bookmarks in `after`, each in its own root. */
    bookmarks: ReadonlyArray<Readonly<{ root: string; selection: Selection }>>;
    /** From `before`, or in a command frame from the projected document. */
    change: DocumentChange;
    /** The composition commit a command frame carries. */
    composition?: CompositionStamp | null;
    /**
     * The stored range a removal names, or the expanded selection it
     * removes. When the command frame shows none of it, the frame writes
     * nothing and a recorder may return `null`.
     */
    removal?: Readonly<{ root: string; selection: Range }>;
    /**
     * The projection of `before` a command frame's commands wrote the steps
     * on, which hides content they never saw.
     */
    projection?: CommandProjection;
    selection: Selection;
    selectionBefore: Selection;
    selectionBeforeRoot: string;
    selectionRoot: string;
    steps: readonly DraftStep[];
    tags: readonly EditorUpdateTag[];
    /** One identity per update, shared by every recording in it. */
    update: object;
  }>
) => Readonly<{
  /**
   * A change from the draft commands wrote to the committed draft that only
   * maps positions, so anchors made while commands ran follow the rewrite.
   */
  anchorChange?: (written: (root: string) => DocumentIndex) => DocumentChange;
  /** The input bookmarks in the committed draft, in order; omitted, unmoved. */
  bookmarks?: readonly Selection[];
  change: DocumentChange;
  deleteGrouping?: RecordedDeleteGroupingInput | null;
  /** The commit starts an undo step that no later commit joins. */
  historyBoundary?: true;
  indexedAfter?: ReadonlyMap<string, DocumentIndex>;
  /**
   * Maps a position in the draft commands wrote to the committed draft, as a
   * node's edge maps, so a node the commands inserted keeps its key.
   */
  mapPosition?: (root: string, position: number, assoc: -1 | 1) => number;
  selection: Selection;
}> | null;

/** @internal */
export type EditorDraftGuardPhase = 'plain' | 'recorded';

export type PositionMap = (
  root: string,
  position: number,
  assoc: -1 | 1
) => number | null;

/**
 * A command frame's draft: `mapPosition` maps a position of `stored` to what
 * the frame wrote, and `start` is the projection of `stored` its commands
 * started from.
 */
export type DraftGuardFrame = Readonly<{
  mapPosition: PositionMap;
  start: CommandProjection;
  stored: EditorDocumentValue;
}>;

/** @internal */
export type DraftGuardWindowTrack = Readonly<{
  changesRoots: boolean;
  dirty: boolean;
  initial: readonly BlockWindow[];
  recordChanged: boolean;
  seenOther: boolean;
  windows: readonly BlockWindow[];
  writtenRecords: ReadonlyArray<readonly [string, string, string | undefined]>;
}>;

/** @internal */
export type DraftGuardReplayOrigin = Readonly<{
  base: EditorDocumentValue;
  change: DocumentChange;
  outside: DocumentChange | null;
  track: DraftGuardWindowTrack | null;
}>;

/** @internal */
export type DraftGuardUpdate = Readonly<{
  before: EditorDocumentValue;
  change: DocumentChange;
  replayOrigin?: DraftGuardReplayOrigin | null;
}>;

type DraftGuard = (
  written: EditorDocumentValue,
  frame?: DraftGuardFrame,
  update?: DraftGuardUpdate
) => void;

const ACTIVE_REPLAY_ORIGIN = new WeakMap<
  object,
  DraftGuardReplayOrigin | null
>();

/** @internal */
export const setActiveHistoryReplayOrigin = (
  editor: Editor,
  origin: DraftGuardReplayOrigin | null | undefined
) => {
  const owner = getEditorRuntimeOwner(editor);

  if (origin === undefined) ACTIVE_REPLAY_ORIGIN.delete(owner);
  else ACTIVE_REPLAY_ORIGIN.set(owner, origin);
};

/** @internal */
export const getActiveHistoryReplayOrigin = (editor: Editor) =>
  ACTIVE_REPLAY_ORIGIN.get(getEditorRuntimeOwner(editor));

const DOCUMENT_RECORDERS = new WeakMap<object, EditorDocumentRecorder>();
type FitsByLook = (stored: EditorDocumentValue) => boolean;
const BY_LOOK_FITS = new WeakMap<object, FitsByLook>();
const DRAFT_GUARDS = new WeakMap<
  object,
  Record<EditorDraftGuardPhase, Set<DraftGuard>> & {
    transaction: Set<() => void>;
    transactionGuards: Set<DraftGuard>;
  }
>();

/** @internal */
export const registerEditorDocumentRecorder = (
  editor: Editor,
  recorder: EditorDocumentRecorder
) => {
  const owner = getEditorRuntimeOwner(editor);

  if (DOCUMENT_RECORDERS.has(owner)) {
    throw new Error('An editor accepts one document recorder.');
  }
  DOCUMENT_RECORDERS.set(owner, recorder);

  return () => {
    if (DOCUMENT_RECORDERS.get(owner) === recorder) {
      DOCUMENT_RECORDERS.delete(owner);
    }
  };
};

/** @internal */
export const getEditorDocumentRecorder = (editor: Editor) =>
  DOCUMENT_RECORDERS.get(getEditorRuntimeOwner(editor));

/** @internal */
export const registerEditorFitsByLook = (
  editor: Editor,
  fitsByLook: FitsByLook
) => {
  const owner = getEditorRuntimeOwner(editor);

  BY_LOOK_FITS.set(owner, fitsByLook);

  return () => {
    if (BY_LOOK_FITS.get(owner) === fitsByLook) BY_LOOK_FITS.delete(owner);
  };
};

/** @internal */
export const getEditorFitsByLook = (editor: Editor) =>
  BY_LOOK_FITS.get(getEditorRuntimeOwner(editor));

const DRAFT_VIEWS = new WeakMap<object, () => boolean>();

/**
 * Register whether the active update's plain draft is a view the recorder
 * judges, such as a proposal, which is never stored, so its canonical pass
 * drops what its places cannot hold instead of refusing it.
 *
 * @internal
 */
export const registerEditorDraftView = (
  editor: Editor,
  isView: () => boolean
) => {
  const owner = getEditorRuntimeOwner(editor);

  DRAFT_VIEWS.set(owner, isView);

  return () => {
    if (DRAFT_VIEWS.get(owner) === isView) DRAFT_VIEWS.delete(owner);
  };
};

/** @internal */
export const isEditorDraftView = (editor: Editor) =>
  DRAFT_VIEWS.get(getEditorRuntimeOwner(editor))?.() ?? false;

/**
 * Register an internal guard over a transaction's draft. A `recorded` guard,
 * the default, sees the draft the transaction commits, in the projection the
 * update wrote, before authored publication reduces it to accepted content. A
 * `plain` guard sees the draft commands wrote, before a recorder rewrites it.
 *
 * @internal
 */
export const registerEditorDraftGuard = (
  editor: Editor,
  guard: DraftGuard,
  phase: EditorDraftGuardPhase = 'recorded',
  lifetime: 'release' | 'transaction' = 'release'
) => {
  const owner = getEditorRuntimeOwner(editor);
  const guards = DRAFT_GUARDS.get(owner) ?? {
    plain: new Set<DraftGuard>(),
    recorded: new Set<DraftGuard>(),
    transaction: new Set<() => void>(),
    transactionGuards: new Set<DraftGuard>(),
  };
  const release = () => {
    guards[phase].delete(guard);
    guards.transaction.delete(release);
    guards.transactionGuards.delete(guard);
    if (
      guards.plain.size === 0 &&
      guards.recorded.size === 0 &&
      DRAFT_GUARDS.get(owner) === guards
    ) {
      DRAFT_GUARDS.delete(owner);
    }
  };

  guards[phase].add(guard);
  if (lifetime === 'transaction') {
    guards.transaction.add(release);
    guards.transactionGuards.add(guard);
  }
  DRAFT_GUARDS.set(owner, guards);

  return release;
};

/** @internal */
export const hasEditorDraftGuards = (
  editor: Editor,
  phase: EditorDraftGuardPhase
): boolean =>
  (DRAFT_GUARDS.get(getEditorRuntimeOwner(editor))?.[phase].size ?? 0) > 0;

const REFUSALS_IGNORED = new WeakSet<Editor>();

/** @internal */
export const ignoreEditorDraftGuardRefusals = (editor: Editor) => {
  REFUSALS_IGNORED.add(getEditorRuntimeOwner(editor));
};

/** @internal */
export type DraftGuardsCheckpoint = Readonly<{
  hadRefusalsIgnored: boolean;
  hadReplayOrigin: boolean;
  prevGuards: ReturnType<typeof DRAFT_GUARDS.get>;
  prevReplayOrigin: ReturnType<typeof ACTIVE_REPLAY_ORIGIN.get>;
}>;

/** @internal */
export const checkpointDraftGuards = (
  editor: Editor
): DraftGuardsCheckpoint => {
  const owner = getEditorRuntimeOwner(editor);
  const guards = DRAFT_GUARDS.get(owner);

  return {
    hadRefusalsIgnored: REFUSALS_IGNORED.has(owner),
    hadReplayOrigin: ACTIVE_REPLAY_ORIGIN.has(owner),
    prevGuards: guards
      ? {
          plain: new Set(guards.plain),
          recorded: new Set(guards.recorded),
          transaction: new Set(guards.transaction),
          transactionGuards: new Set(guards.transactionGuards),
        }
      : undefined,
    prevReplayOrigin: ACTIVE_REPLAY_ORIGIN.get(owner),
  };
};

/** @internal */
export const restoreDraftGuards = (
  editor: Editor,
  checkpoint: DraftGuardsCheckpoint
): void => {
  const owner = getEditorRuntimeOwner(editor);

  if (checkpoint.hadReplayOrigin) {
    ACTIVE_REPLAY_ORIGIN.set(owner, checkpoint.prevReplayOrigin ?? null);
  } else {
    ACTIVE_REPLAY_ORIGIN.delete(owner);
  }
  if (checkpoint.hadRefusalsIgnored) {
    REFUSALS_IGNORED.add(owner);
  } else {
    REFUSALS_IGNORED.delete(owner);
  }
  if (checkpoint.prevGuards) {
    DRAFT_GUARDS.set(owner, {
      plain: new Set(checkpoint.prevGuards.plain),
      recorded: new Set(checkpoint.prevGuards.recorded),
      transaction: new Set(checkpoint.prevGuards.transaction),
      transactionGuards: new Set(checkpoint.prevGuards.transactionGuards),
    });
  } else {
    DRAFT_GUARDS.delete(owner);
  }
};

/** @internal */
export const isolateEditorTransactionDraftGuards = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const hadReplayOrigin = ACTIVE_REPLAY_ORIGIN.has(owner);
  const prevReplayOrigin = ACTIVE_REPLAY_ORIGIN.get(owner);
  const hadRefusalsIgnored = REFUSALS_IGNORED.has(owner);
  const prevGuards = DRAFT_GUARDS.get(owner);

  ACTIVE_REPLAY_ORIGIN.delete(owner);
  REFUSALS_IGNORED.delete(owner);
  if (prevGuards) {
    DRAFT_GUARDS.set(owner, {
      plain: new Set(
        [...prevGuards.plain].filter(
          (guard) => !prevGuards.transactionGuards.has(guard)
        )
      ),
      recorded: new Set(
        [...prevGuards.recorded].filter(
          (guard) => !prevGuards.transactionGuards.has(guard)
        )
      ),
      transaction: new Set(),
      transactionGuards: new Set(),
    });
  } else {
    DRAFT_GUARDS.delete(owner);
  }

  try {
    return fn();
  } finally {
    if (hadReplayOrigin) {
      ACTIVE_REPLAY_ORIGIN.set(owner, prevReplayOrigin ?? null);
    } else {
      ACTIVE_REPLAY_ORIGIN.delete(owner);
    }
    if (hadRefusalsIgnored) {
      REFUSALS_IGNORED.add(owner);
    } else {
      REFUSALS_IGNORED.delete(owner);
    }
    if (prevGuards) {
      DRAFT_GUARDS.set(owner, prevGuards);
    } else {
      DRAFT_GUARDS.delete(owner);
    }
  }
};

/** @internal */
export const endEditorTransactionDraftGuards = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);

  ACTIVE_REPLAY_ORIGIN.delete(owner);
  REFUSALS_IGNORED.delete(owner);
  const guards = DRAFT_GUARDS.get(owner);

  if (!guards || guards.transaction.size === 0) return;
  for (const release of [...guards.transaction]) {
    release();
  }
};

/** @internal */
export const runEditorDraftGuards = (
  editor: Editor,
  phase: EditorDraftGuardPhase,
  written: EditorDocumentValue,
  frame?: DraftGuardFrame,
  update?: DraftGuardUpdate
) => {
  const owner = getEditorRuntimeOwner(editor);
  const phaseGuards = DRAFT_GUARDS.get(owner)?.[phase];

  if (!phaseGuards || phaseGuards.size === 0) return;

  for (const guard of [...phaseGuards]) {
    try {
      guard(written, frame, update);
    } catch (error) {
      if (
        !(error instanceof EditorRefusalError) ||
        !REFUSALS_IGNORED.has(owner)
      ) {
        throw error;
      }
    }
  }
};
