import { nanoid } from 'nanoid';

import { definePlugin, type Editor, txLocate } from '../../../core';
import {
  defineRuntimePlugin,
  editorReads,
  getActiveEditorUpdateId,
  getInternalEditorRuntimeOwner,
  getRecordSetVersion,
  getSnapshotVersion,
  getValueRecords,
  isEditorDraftView,
  isProposeOnlyView,
  NodeApi,
  type NodeKey,
  PathApi,
  property,
  type RecordSetVersion,
  readEditorSyncAccess,
  readRecord,
  readShownDocument,
  readShownElementById,
  readShownRecords,
  type RuntimeAnyEditor,
  txStored,
} from '../../../facade';
import { readEditorAuthor } from '../../../lib/editor/editorUser.internal';
import {
  marginLineSpanOf,
  matchMarginBlock,
  matchMarkBlock,
} from './inkAnchor.internal';
import {
  buildInkClipboardPayloadFromBlocks,
  collectLowestInkBlocks,
  collectSelectedInkBlocks,
  consumeStagedDuplicateInk,
  hasPendingDuplicateInk,
  INK_CLIPBOARD_MIME,
  promoteExportedDuplicateInk,
  queuePendingDuplicateInk,
  rebindInkClipboardMarks,
  recordExportedInkPayload,
  resolveClipboardTargetBlocks,
  serializeInkClipboardPayload,
  takePendingDuplicateInk,
} from './inkClipboard.internal';
import { clusterPassageMarks } from './inkCluster.internal';
import {
  cached,
  canRemoveMarkAuthor,
  COPIES,
  copiesOf,
  copyIn,
  DIGITIZED,
  encodeMark,
  encodeSamples,
  hasChangeLinkedDigitized,
  isLiveVoidBlock,
  isVoidOrObjectBlock,
  MARKS,
  markIn,
  normalizeDigitizedMeta,
  parseInkBrushPatch,
  pruneUnreferencedCopies,
  ROUNDS,
  readEffectiveDigitized,
  recordSetIds,
  roundSample,
  type SavedRecord,
  stringListOf,
  writeEncodedMark,
} from './inkCodec.internal';
import {
  type InkDocumentSvgOptions,
  overlayInkOnStaticHtmlFor,
  renderInkDocumentPassagesFor,
  renderInkDocumentSvgFor,
} from './inkDocumentSvg.internal';
import {
  hasPendingInkLifecycle,
  reconcileInkLifecycle,
  recordInkTransactionChange,
} from './inkLifecycle.internal';
import {
  INK_VOID,
  inkHolds,
  inkPassageWords,
  inkText,
  lineOf,
  lineStart,
} from './inkMatch.internal';
import {
  advanceInkPlaces,
  byMark,
  isInkMarkShown,
  readInkLiveMarks,
  readInkPlace,
} from './inkPlaces.internal';
import { classifyInkMark } from './inkReflow.internal';
import {
  type LifecycleTx,
  reconcileConvergedSplitMarks,
} from './inkSplitReconcile.internal';
import {
  encodeInkStrokePayload,
  type InkPlaybackStroke,
  type InkStrokePlaybackPayload,
  type InkStrokeTextBinding,
  type InkStrokeTextBindingInput,
  type InkStrokeTextMode,
  inkStrokeTextBindingIndex,
  inkStrokeTextBindingsIndex,
  inkStrokeTextByBlockIndex,
  inkStrokeTextRecordSet,
  inkStrokeTextRecords,
  isInkStrokeBlobUri,
} from './inkStrokeText.internal';
import {
  type InkPassageSvg,
  type InkPassageSvgBlockLayout,
  type InkPassageSvgLineBox,
  type InkPassageSvgOptions,
  type InkPassageSvgSuggestion,
  renderInkPassageSvgFor,
} from './inkSvg.internal';

export { encodeInkStrokePayload };

export type {
  InkDocumentSvgOptions,
  InkPassageSvg,
  InkPassageSvgBlockLayout,
  InkPassageSvgLineBox,
  InkPassageSvgOptions,
  InkPassageSvgSuggestion,
  InkPlaybackStroke,
  InkStrokePlaybackPayload,
  InkStrokeTextBinding,
  InkStrokeTextBindingInput,
  InkStrokeTextMode,
};

/** Which way a mark's text runs. */
export type InkDirection = 'ltr' | 'rtl';

/** Visual nib/stroke style of an opaque ink pen. Defaults to `'solid'`. */
export type InkBrushStyle =
  | 'calligraphy'
  | 'dashed'
  | 'dotted'
  | 'fountain'
  | 'pencil'
  | 'solid';

/**
 * The pen a mark was drawn with. `opacity` runs from 0 to 1. `size` is the
 * line's width at full pressure, and a lighter press paints thinner.
 */
export type InkBrush = Readonly<{
  color: string;
  opacity: number;
  size: number;
  style?: InkBrushStyle;
}>;

/**
 * One pen sample: where it was in the mark's space, its pressure from 0 to 1,
 * and its time in milliseconds after the mark's `at`.
 */
export type InkSample = readonly [
  x: number,
  y: number,
  pressure: number,
  time: number,
];

/** A rectangle in ink-layer or block-local CSS pixels. */
export type InkBox = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/**
 * One visual line of a copied block: the text offset its line ends at, and its
 * box inside the block's box.
 */
export type InkLine = Readonly<{
  end: number;
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/**
 * Words a mark marks in one block: the text offsets of the run, and where the
 * run sat on its line, inside the block's box. A run with `start` equal to
 * `end` marks the point between two words.
 */
export type InkRun = Readonly<{
  end: number;
  left: number;
  start: number;
  width: number;
}>;

/**
 * A note drawn in the margin beside its block: the side it sits on, and how
 * far past the block's edge it reaches.
 */
export type InkMargin = Readonly<{
  reach: number;
  side: 'left' | 'right';
}>;

/**
 * A block as it was when a mark was drawn on it: its element id, its text,
 * each visual line and its box's size. Marks drawn on the same block state
 * share one copy.
 */
export type InkCopy = Readonly<{
  block: string;
  height: number;
  id: string;
  lines: readonly InkLine[];
  text: string;
  /**
   * A digest of the content properties of the block's inline voids in document
   * order, excluding metadata such as ids and review marks, so a mention
   * swapped for another reads as changed while prefix text edits stay live.
   */
  voids?: string;
  width: number;
}>;

/**
 * A block a mark crosses: its copy, where the block's box sat in the mark's
 * space, and the words the mark marks in it.
 */
export type InkMarkBlock = Readonly<{
  copy: string;
  left: number;
  runs: readonly InkRun[];
  top: number;
}>;

/**
 * One pen contact on the document. Its samples and its blocks' boxes share
 * one space. A margin note has one block, no runs and a `margin`.
 */
export type InkMark = Readonly<{
  /** When the pen touched down, in milliseconds since the epoch. */
  at: number;
  author: string;
  blocks: readonly InkMarkBlock[];
  brush: InkBrush;
  direction: InkDirection;
  id: string;
  margin?: InkMargin;
  samples: readonly InkSample[];
}>;

/**
 * What `add` saves: one pen contact, measured on the blocks it crosses. Each
 * block's `text` is its ink text, with each inline void as one U+FFFC, and its
 * `runs` hold every word the stroke touches, one run per line of a word that
 * wraps. Words split on white space, and a run of Han, Hiragana, Katakana or
 * Thai splits into the words `Intl.Segmenter` finds. A block's `voids` digests
 * its inline voids as the stroke measured them. A block that leaves `voids`
 * out takes the document block's, or none when that block's ink text is not
 * `text`, so a copy over a void then reads as changed.
 */
export type InkMarkInput = Readonly<{
  at: number;
  blocks: ReadonlyArray<Omit<InkCopy, 'id'> & Omit<InkMarkBlock, 'copy'>>;
  brush: InkBrush;
  direction: InkDirection;
  margin?: InkMargin;
  samples: readonly InkSample[];
}>;

/**
 * A Draw tool. `draw` draws marks with its brush. `erase` removes each mark
 * whose ink its path, `size` pixels wide, touches. `lasso` picks the marks
 * with more than half their samples inside its loop.
 */
export type InkTool =
  | Readonly<{ brush: InkBrush; type: 'draw' }>
  | Readonly<{
      mode?: 'partial' | 'stroke';
      only?: 'all' | 'highlighter';
      size: number;
      type: 'erase';
    }>
  | Readonly<{ color?: string; type: 'laser' }>
  | Readonly<{ type: 'lasso' }>;

/** How a view renders digitized marks: hidden, dimmed at 30% opacity, or full opacity. */
export type InkDigitizedMode = 'dim' | 'hide' | 'show';

/** Position, orientation, and visibility of the on-screen ink straightedge ruler. */
export type InkRulerState = Readonly<{
  angle: number;
  visible: boolean;
  x: number;
  y: number;
}>;

/**
 * What one view shows and does with ink: the tool a pen uses, or `null` when
 * drawing is off, whether ink is hidden, how digitized marks display, whether
 * finger touches draw instead of scrolling, and the ids of the marks picked.
 */
export type InkViewState = {
  digitizedMode: InkDigitizedMode;
  fingerDraws: boolean;
  hidden: boolean;
  hiddenAuthors: readonly string[];
  picked: readonly string[];
  printInk: boolean;
  replaying: boolean;
  ruler: InkRulerState;
  tool: InkTool | null;
};

/**
 * Where a copy's block stands now. `live` while the block that holds the
 * copy's id holds its text and inline voids, and `changed` while it holds
 * other text or voids.
 */
export type InkCopyPlace = Readonly<{
  key: NodeKey;
  kind: 'changed' | 'live';
}>;

/** A word's character offsets in its saved copy's text. */
export type InkPassageWord = Readonly<{
  end: number;
  start: number;
}>;

/** Provenance metadata recorded when an ink mark is digitized/addressed. */
export type InkDigitizedMeta = Readonly<{
  /** Unix epoch milliseconds when the mark was digitized. */
  at?: number;
  /** Actor id that addressed the mark. */
  by?: string;
  /** Authored suggestion change ids created to address this mark. */
  changeIds?: readonly string[];
  /** Synced ink review round id that included this mark. */
  roundId?: string;
  /** Comment thread ids created to answer or discuss this mark. */
  threadIds?: readonly string[];
}>;

/** Lifecycle status of an ink review round. `'answered'` is derived once all marks in the round are digitized. */
export type InkRoundStatus = 'answered' | 'approved' | 'pending';

/** One synced ink review round submitted or approved by an author. */
export type InkRoundRecord = Readonly<{
  /** Actor id that submitted or approved the round. */
  author: string;
  /** Unique identifier of the round record. */
  id: string;
  /** Mark ids included in this round. */
  markIds: readonly string[];
  /** Current round status (`'answered'` is derived when all `markIds` are digitized). */
  status: InkRoundStatus;
  /** Unix epoch milliseconds when the round was submitted. */
  submittedAt: number;
}>;

/** Options for `tx.plugin(BaseInkPlugin).submitRound`. */
export type InkSubmitRoundOptions = Readonly<{
  /** Stored owner-written status. Defaults to `'pending'`. */
  status?: 'approved' | 'pending';
}>;

/** One spatial cluster of nearby ink marks inside an `InkPassage`. */
export type InkPassageCluster = Readonly<{
  /** Passage-local cluster identifier (`'c1'`, `'c2'`, ...). */
  id: string;
  /** Mark ids grouped into this cluster, in mark order. */
  markIds: readonly string[];
  /** Whether the cluster sits purely in the margin or over document text. */
  position: 'margin' | 'text';
  /** Sorted, deduplicated passage word indices touched by marks in this cluster. */
  words: readonly number[];
}>;

/**
 * One mark's metadata, touched words, and point gaps inside an `InkPassage`,
 * plus its margin side when the mark is a margin note beside the passage's lines.
 */
export type InkPassageMark = Readonly<{
  /** Actor id that drew the mark. */
  author: string;
  gaps: readonly number[];
  id: string;
  /** Whether the mark was drawn with a translucent highlighter or an opaque pen. */
  kind: 'highlighter' | 'pen';
  margin?: InkMargin['side'];
  /** Round id recorded on the mark's digitized metadata, if any. */
  roundId?: string;
  /** Geometry hint inferred for the mark (`'box'`, `'flow'`, `'rigid'`, or `'span'`). Only `'flow'` and `'span'` morph across wraps; `'box'` and `'rigid'` stay rigid. */
  shape: 'box' | 'flow' | 'rigid' | 'span';
  words: readonly number[];
}>;

/**
 * One run of marked lines on a live block, with its block id, representative
 * copy id, live text, character offsets, spatial clusters, and the words and
 * gaps each mark touches.
 */
export type InkPassage = Readonly<{
  block: string;
  clusters: readonly InkPassageCluster[];
  copy: string;
  marks: readonly InkPassageMark[];
  start: number;
  text: string;
  words: readonly InkPassageWord[];
}>;

const encodeTxMark = (
  tx: Pick<LifecycleTx, 'nodes' | 'schema'>,
  input: InkMarkInput,
  author: string
) => ({
  encoded: encodeMark(input, author, (block, text) => {
    if (text.length > 0 && !text.includes(INK_VOID)) return undefined;

    const holder = tx.nodes.byId(block);
    const now = holder ? inkText(tx.schema, holder.node) : undefined;

    return now?.text === text ? now.voids : undefined;
  }),
  points: encodeSamples(input.samples),
});

const addTxMark = (
  tx: LifecycleTx,
  editor: RuntimeAnyEditor,
  input: InkMarkInput
): string => {
  const { encoded, points } = encodeTxMark(tx, input, readEditorAuthor(editor));
  const id = `m_${nanoid()}`;

  writeEncodedMark(tx, id, encoded, points, false);

  return id;
};

const isInkWriteBlocked = (editor: RuntimeAnyEditor) =>
  isEditorDraftView(editor) ||
  isProposeOnlyView(editor) ||
  readEditorSyncAccess(editor) === 'read';

const readTxInkSets = (tx: Pick<LifecycleTx, 'value'>) => {
  const store = getValueRecords(tx.value());

  return {
    copies: getRecordSetVersion(store, COPIES),
    digitized: getRecordSetVersion(store, DIGITIZED),
    marks: getRecordSetVersion(store, MARKS),
    rounds: getRecordSetVersion(store, ROUNDS),
  };
};

const canMutateLiveMark = (
  editor: RuntimeAnyEditor,
  digitized: RecordSetVersion | undefined,
  id: string,
  record: SavedRecord | undefined
): record is SavedRecord =>
  record !== undefined &&
  canRemoveMarkAuthor(editor, record.author) &&
  readEffectiveDigitized(editor, digitized, id) === undefined;

const pendingSplitReconcile = new WeakSet<object>();

const scheduleConvergedSplitReconcile = (editor: Editor) => {
  const owner = getInternalEditorRuntimeOwner(editor);

  if (pendingSplitReconcile.has(owner)) return;
  pendingSplitReconcile.add(owner);
  queueMicrotask(() => {
    pendingSplitReconcile.delete(owner);
    if (isInkWriteBlocked(editor)) return;
    try {
      editor.update.result((tx) => {
        tx.tags.add('history-skip');
        reconcileConvergedSplitMarks(editor, tx);
      });
    } catch {
      // Editor may have been destroyed before the microtask ran.
    }
  });
};

const inkRecords = defineRuntimePlugin('inkRecords', {
  activate: ({ afterPublish, editor }) => {
    afterPublish(() => {
      if (isInkWriteBlocked(editor)) return;
      const store = readShownRecords(editor);
      const digitized = getRecordSetVersion(store, DIGITIZED);
      if (!digitized) return;
      const marks = getRecordSetVersion(store, MARKS);
      const orphans = recordSetIds(digitized).filter(
        (id) => !readRecord(marks, id)
      );
      if (orphans.length === 0) return;
      editor.update.result((tx) => {
        tx.tags.add('history-skip');
        const currentMarks = getRecordSetVersion(
          getValueRecords(tx.value()),
          MARKS
        );
        for (const id of orphans) {
          if (!readRecord(currentMarks, id)) tx.records.drop(DIGITIZED, id);
        }
      });
    });
  },
  schema: {
    records: {
      [COPIES]: {
        history: 'retain',
        namedBy: { names: copiesOf, set: MARKS },
        suggestWritable: true,
      },
      [DIGITIZED]: {
        fields: {
          at: property.number(),
          by: property.string(),
          changeIds: property.set(property.string()),
          roundId: property.string(),
          threadIds: property.set(property.string()),
        },
        mutable: true,
        suggestWritable: true,
      },
      [MARKS]: { mutable: true, ownerField: 'author', suggestWritable: true },
      [ROUNDS]: {
        history: 'retain',
        ownerField: 'author',
        suggestWritable: true,
      },
    },
  },
  update: ({ editor, tx }) => ({
    cleanup: txLocate(false, () => {
      reconcileInkLifecycle(editor, tx);

      const owner = getInternalEditorRuntimeOwner(editor);
      const duplicates = takePendingDuplicateInk(owner);

      if (duplicates.length > 0) {
        const afterBlocks = collectLowestInkBlocks(
          tx.nodes.children(),
          tx.schema
        );
        const addDuplicateMark = (input: InkMarkInput) =>
          addTxMark(tx, editor, input);

        for (const entry of duplicates) {
          const insertedCount = afterBlocks.filter(
            (block) => !entry.beforeIds.has(block.id)
          ).length;

          if (insertedCount === 0) {
            queuePendingDuplicateInk(owner, entry);
            continue;
          }

          const targetIds = resolveClipboardTargetBlocks(
            entry.payload,
            afterBlocks,
            entry.beforeIds
          );

          rebindInkClipboardMarks(entry.payload, targetIds, addDuplicateMark);
        }
      }
    }),
  }),
});

const markLists = new WeakMap<object, WeakMap<object, readonly InkMark[]>>();
const shownMarkLists = new WeakMap<
  object,
  WeakMap<object, WeakMap<object, readonly InkMark[]>>
>();
const derivedShownMarksCache = new WeakMap<
  object,
  Readonly<{
    copies: object;
    digitized: RecordSetVersion;
    list: readonly InkMark[];
    saved: object;
    version: number;
  }>
>();
const EMPTY_SET_VERSION = {};

const collectDecodedMarks = (
  saved: RecordSetVersion,
  copies: RecordSetVersion,
  include?: (id: string) => boolean
): readonly InkMark[] =>
  Object.freeze(
    recordSetIds(saved)
      .flatMap((id) => {
        if (include && !include(id)) return [];
        const record = readRecord(saved, id);

        return (record && markIn(id, record, copies)) ?? [];
      })
      .sort(byMark)
  );

const decodeRoundRecord = (
  id: string,
  record: SavedRecord | undefined,
  isDigitized: (markId: string) => boolean,
  marks: RecordSetVersion | undefined
): InkRoundRecord | undefined => {
  if (!record) return undefined;

  const author = typeof record.author === 'string' ? record.author : null;
  const storedStatus =
    record.status === 'pending' || record.status === 'approved'
      ? record.status
      : null;
  const submittedAt =
    typeof record.submittedAt === 'number' &&
    Number.isFinite(record.submittedAt)
      ? record.submittedAt
      : null;

  if (author === null || storedStatus === null || submittedAt === null) {
    return undefined;
  }

  const markIds = stringListOf(record.markIds) ?? Object.freeze([]);
  const status: InkRoundStatus =
    storedStatus === 'pending' &&
    markIds.length > 0 &&
    markIds.every(
      (markId) =>
        (marks !== undefined && readRecord(marks, markId) === undefined) ||
        isDigitized(markId)
    )
      ? 'answered'
      : storedStatus;

  return Object.freeze({
    author,
    id,
    markIds,
    status,
    submittedAt,
  });
};

const mergeIntervalGroups = <T extends Readonly<{ hi: number; lo: number }>>(
  entries: T[]
): Array<{ entries: T[]; hi: number; lo: number }> => {
  entries.sort((a, b) => a.lo - b.lo || a.hi - b.hi);

  const groups: Array<{ entries: T[]; hi: number; lo: number }> = [];

  for (const entry of entries) {
    const last = groups.at(-1);

    if (last && entry.lo <= last.hi + 1) {
      last.hi = Math.max(last.hi, entry.hi);
      last.entries.push(entry);
    } else {
      groups.push({ entries: [entry], hi: entry.hi, lo: entry.lo });
    }
  }

  return groups;
};

const cleanupInkRoot = ({
  editor,
  tx,
}: Readonly<{
  editor: RuntimeAnyEditor;
  tx: Readonly<{ inkRecords: Readonly<{ cleanup: () => void }> }>;
}>) => {
  if (
    hasPendingInkLifecycle(editor) ||
    hasPendingDuplicateInk(getInternalEditorRuntimeOwner(editor))
  ) {
    tx.inkRecords.cleanup();
  }
};

/**
 * Pen marks on a document's text or void blocks, saved as records of the
 * document value. Deleting a marked block, emptying a marked text block, or
 * purely deleting a mark's anchored words removes its marks in the same
 * transaction so undo restores both together. Splitting or merging paragraphs
 * migrates surviving marks onto the surviving block while preserving mark ids.
 */
export const BaseInkPlugin = definePlugin('ink', {
  corrections: [
    { correct: cleanupInkRoot, event: 'children', query: 'root' },
    { correct: cleanupInkRoot, event: 'properties', query: 'root' },
    { correct: cleanupInkRoot, event: 'content', query: 'root' },
  ],
  dataTransferFormats: [
    {
      encode: ({ slice, state }) => {
        const store = getValueRecords(state.value());
        const copies = getRecordSetVersion(store, COPIES);
        const marks = getRecordSetVersion(store, MARKS);
        const digitized = getRecordSetVersion(store, DIGITIZED);

        if (!marks) return null;

        const shown = collectDecodedMarks(
          marks,
          copies,
          (id) => readRecord(digitized, id) === undefined
        );
        const copiedBlocks = collectSelectedInkBlocks(state, slice.content);

        return serializeInkClipboardPayload(
          buildInkClipboardPayloadFromBlocks(
            shown,
            (id) => copyIn(copies, id),
            copiedBlocks
          )
        );
      },
      mimeType: INK_CLIPBOARD_MIME,
      scope: 'document',
    },
  ],
  dependencies: [inkRecords, inkStrokeTextRecords],
  initialViewState: (): InkViewState => ({
    digitizedMode: 'hide',
    fingerDraws: false,
    hidden: false,
    hiddenAuthors: [],
    picked: [],
    printInk: true,
    replaying: false,
    ruler: { angle: 0, visible: false, x: 260, y: 180 },
    tool: null,
  }),
  on: {
    commit: ({ commit, editor }) => {
      advanceInkPlaces(editor, commit);
      if (
        (commit.tags.includes('collaboration') ||
          commit.tags.includes('history-isolate')) &&
        getRecordSetVersion(readShownRecords(editor), MARKS) !== undefined
      ) {
        scheduleConvergedSplitReconcile(editor);
      }
    },
    transactionChange: ({ after, before, change, changed, editor, tx }) => {
      recordInkTransactionChange({
        after,
        before,
        change,
        changed,
        editor,
        tx,
      });

      const owner = getInternalEditorRuntimeOwner(editor);
      const staged = consumeStagedDuplicateInk(owner);

      if (
        staged &&
        !tx.tags.has('collaboration') &&
        !tx.tags.has('historic') &&
        !isEditorDraftView(editor)
      ) {
        const beforeBlocks = collectLowestInkBlocks(before.children, tx.schema);

        queuePendingDuplicateInk(owner, {
          beforeIds: new Set(beforeBlocks.map((block) => block.id)),
          payload: staged,
        });
      }
      if (
        (change.deleteRoots.size > 0 && hasPendingInkLifecycle(editor)) ||
        hasPendingDuplicateInk(owner)
      ) {
        tx.inkRecords.cleanup();
      }
    },
  },
  read: ({ editor, state }) => {
    const version = (set: string) =>
      getRecordSetVersion(readShownRecords(editor), set);
    const copy = (id: string) => copyIn(version(COPIES), id);

    const read = {
      /**
       * Whether the current editor view is allowed to remove or drop mark `id`
       * (always true when editing foreign records is permitted, else only for
       * marks owned by the current author).
       */
      canRemoveMark: (id: string) => {
        const record = readRecord(version(MARKS), id);

        return (
          record !== undefined && canRemoveMarkAuthor(editor, record.author)
        );
      },
      /** The copy saved under `id`, or `undefined`. */
      copy,
      /** The decoded digitized metadata saved for mark `id`, or `undefined` if not digitized (including marks auto-restored after all linked suggestions were rejected). */
      digitized: (id: string) =>
        readEffectiveDigitized(editor, version(DIGITIZED), id),
      /**
       * Every shown (non-digitized) mark currently attached to live document
       * text, oldest first, frozen.
       */
      liveMarks: () =>
        readInkLiveMarks({ copy, editor, marks: read.shownMarks, state }),
      /** The mark saved under `id`, or `undefined`. */
      mark: (id: string) => {
        const record = readRecord(version(MARKS), id);

        return record && markIn(id, record, version(COPIES));
      },
      /**
       * Every saved mark, oldest first, frozen, as the same list while the
       * saved marks and copies stay the same. Each mark stays the same object
       * while its record and the copies it names stay the same.
       */
      marks: () => {
        const saved = version(MARKS);
        const copies = version(COPIES);
        const byCopies = cached(
          markLists,
          saved ?? EMPTY_SET_VERSION,
          () => new WeakMap()
        );

        return cached(byCopies, copies ?? EMPTY_SET_VERSION, () =>
          collectDecodedMarks(saved, copies)
        );
      },
      /**
       * One passage per run of marked lines for the marks `ids` names, in
       * document order. On an unchanged single-copy block each run covers the
       * lines its marks touch plus one line on each side. On an edited or
       * multi-copy live block, folded marks are omitted and live attached
       * marks are grouped into live-block passages (`block` set).
       */
      passages: (ids: readonly string[]): readonly InkPassage[] => {
        const LIVE_CONTEXT_CHARS = 160;
        const LIVE_WHOLE_BLOCK_MAX = 400;

        const liveWindow = (
          text: string,
          rawLo: number,
          rawHi: number
        ): readonly [number, number] => {
          if (text.length <= LIVE_WHOLE_BLOCK_MAX) return [0, text.length];

          let lo = Math.max(0, rawLo - LIVE_CONTEXT_CHARS);
          let hi = Math.min(text.length, rawHi + LIVE_CONTEXT_CHARS);

          while (lo > 0 && !/\s/u.test(text[lo - 1])) lo -= 1;
          while (hi < text.length && !/\s/u.test(text[hi])) hi += 1;

          return [lo, hi];
        };

        const matchedByBlock = new WeakMap<
          InkMarkBlock,
          ReturnType<typeof matchMarkBlock>
        >();
        const markList = [...new Set(ids)]
          .map((id) => read.mark(id))
          .filter((mark): mark is InkMark => {
            if (!mark) return false;

            return mark.blocks.every((block) => {
              const saved = copy(block.copy);
              const holder = saved && readShownElementById(editor, saved.block);

              if (!saved || !holder) return false;
              if (mark.margin) return true;
              if (saved.lines.length === 0) {
                return isLiveVoidBlock(
                  state.schema,
                  holder.node,
                  saved.voids,
                  () => inkText(state.schema, holder.node).voids
                );
              }

              const matched = matchMarkBlock(
                saved,
                block,
                inkText(state.schema, holder.node)
              );

              matchedByBlock.set(block, matched);

              return matched.kind !== 'changed';
            });
          });

        const byBlock = new Map<
          string,
          Array<{
            block: InkMarkBlock;
            copy: InkCopy;
            mark: InkMark;
          }>
        >();

        for (const mark of markList) {
          for (const block of mark.blocks) {
            const saved = copy(block.copy);

            if (!saved) continue;

            const bucket = byBlock.get(saved.block) ?? [];

            bucket.push({ block, copy: saved, mark });
            byBlock.set(saved.block, bucket);
          }
        }

        const out: Array<{
          path: readonly number[] | undefined;
          passage: InkPassage;
        }> = [];
        const digitizedSet = version(DIGITIZED);
        const markById = new Map(markList.map((mark) => [mark.id, mark]));

        const pushPassage = (
          blockId: string,
          path: readonly number[] | undefined,
          copyId: string,
          start: number,
          text: string,
          words: readonly InkPassageWord[],
          entries: ReadonlyArray<{
            block: InkMarkBlock;
            copy: InkCopy;
            mark: InkMark;
            run: Readonly<{ end: number; start: number }> | null;
          }>
        ) => {
          const byId = new Map<
            string,
            {
              block: InkMarkBlock;
              copy: InkCopy;
              gaps: Set<number>;
              mark: InkMark;
              words: Set<number>;
            }
          >();

          for (const { block, copy: savedCopy, mark, run } of entries) {
            let item = byId.get(mark.id);

            if (!item) {
              item = {
                block,
                copy: savedCopy,
                gaps: new Set(),
                mark,
                words: new Set(),
              };
              byId.set(mark.id, item);
            }
            if (!run) continue;

            let touched = false;

            if (run.end > run.start) {
              for (const [index, word] of words.entries()) {
                if (word.start < run.end && word.end > run.start) {
                  item.words.add(index);
                  touched = true;
                }
              }
            }
            if (!touched) {
              const gap = words.findIndex((word) => run.start < word.end);

              item.gaps.add(gap === -1 ? words.length : gap);
            }
          }

          const passageMarks = [...byId.values()]
            .sort((a, b) => byMark(a.mark, b.mark))
            .map(
              ({
                block,
                copy: savedCopy,
                gaps,
                mark,
                words: markWords,
              }): InkPassageMark => {
                const meta = readEffectiveDigitized(
                  editor,
                  digitizedSet,
                  mark.id
                );

                return {
                  author: mark.author,
                  gaps: [...gaps].sort((a, b) => a - b),
                  id: mark.id,
                  kind: mark.brush.opacity < 1 ? 'highlighter' : 'pen',
                  ...(mark.margin ? { margin: mark.margin.side } : {}),
                  ...(meta?.roundId ? { roundId: meta.roundId } : {}),
                  shape: classifyInkMark(mark, savedCopy, block),
                  words: [...markWords].sort((a, b) => a - b),
                };
              }
            );

          out.push({
            passage: {
              block: blockId,
              clusters: clusterPassageMarks(
                passageMarks,
                markById,
                blockId,
                copy
              ),
              copy: copyId,
              marks: passageMarks,
              start,
              text,
              words,
            },
            path,
          });
        };

        for (const [blockId, items] of byBlock) {
          const holder = readShownElementById(editor, blockId);

          if (!holder) continue;

          const { path } = holder;

          if (
            items.every((item) => item.copy.lines.length === 0) &&
            isVoidOrObjectBlock(state.schema, holder.node)
          ) {
            pushPassage(
              blockId,
              path,
              items[0].copy.id,
              0,
              '',
              [],
              items.map((item) => ({ ...item, run: null }))
            );
            continue;
          }

          const now = inkText(state.schema, holder.node);
          const allExactSingleCopy =
            new Set(items.map((item) => item.copy.id)).size === 1 &&
            inkHolds(items[0].copy, now);

          if (allExactSingleCopy) {
            const saved = items[0].copy;
            const entries: Array<{
              block: InkMarkBlock;
              copy: InkCopy;
              hi: number;
              lo: number;
              mark: InkMark;
              run: InkRun | null;
            }> = [];

            for (const { block, mark } of items) {
              if (block.runs.length === 0) {
                const [from, to] = marginLineSpanOf(
                  saved.lines,
                  mark,
                  block.top
                );

                entries.push({
                  block,
                  copy: saved,
                  hi: Math.min(saved.lines.length - 1, to + 1),
                  lo: Math.max(0, from - 1),
                  mark,
                  run: null,
                });
                continue;
              }
              for (const run of block.runs) {
                const from = lineOf(saved.lines, run.start);
                const to =
                  run.end > run.start ? lineOf(saved.lines, run.end - 1) : from;

                entries.push({
                  block,
                  copy: saved,
                  hi: Math.min(saved.lines.length - 1, to + 1),
                  lo: Math.max(0, from - 1),
                  mark,
                  run,
                });
              }
            }

            for (const group of mergeIntervalGroups(entries)) {
              const start = lineStart(saved.lines, group.lo);
              const { end } = saved.lines[group.hi];
              const text = saved.text.slice(start, end);

              pushPassage(
                blockId,
                path,
                saved.id,
                start,
                text,
                inkPassageWords(text, start),
                group.entries
              );
            }
            continue;
          }

          const liveEntries: Array<{
            block: InkMarkBlock;
            copy: InkCopy;
            hi: number;
            lo: number;
            mark: InkMark;
            run: Readonly<{ end: number; start: number }> | null;
          }> = [];

          for (const { block, copy: saved, mark } of items) {
            if (mark.margin) {
              const anchor = matchMarginBlock(saved, block, mark, now);
              const [lo, hi] = liveWindow(
                now.text,
                anchor.liveStart ?? 0,
                anchor.liveEnd ?? now.text.length
              );

              liveEntries.push({ block, copy: saved, hi, lo, mark, run: null });
              continue;
            }

            const matched =
              matchedByBlock.get(block) ?? matchMarkBlock(saved, block, now);

            if (matched.kind === 'changed') continue;
            for (const run of matched.runs) {
              const [lo, hi] = liveWindow(now.text, run.start, run.end);

              liveEntries.push({
                block,
                copy: saved,
                hi,
                lo,
                mark,
                run: { end: run.end, start: run.start },
              });
            }
          }

          for (const group of mergeIntervalGroups(liveEntries)) {
            const text = now.text.slice(group.lo, group.hi);

            pushPassage(
              blockId,
              path,
              group.entries[0].copy.id,
              group.lo,
              text,
              inkPassageWords(text, group.lo),
              group.entries
            );
          }
        }

        out.sort((a, b) => {
          if (a.path && b.path) {
            const cmp = PathApi.compare(a.path, b.path);

            if (cmp !== 0) return cmp;
          } else if (a.path || b.path) {
            return a.path ? -1 : 1;
          }
          if (a.passage.start !== b.passage.start) {
            return a.passage.start - b.passage.start;
          }

          return a.passage.copy < b.passage.copy
            ? -1
            : a.passage.copy > b.passage.copy
              ? 1
              : 0;
        });

        return out.map(({ passage }) => passage);
      },
      /**
       * Where the block of the copy saved under `copyId` stands now, or
       * `undefined` for a copy that is not saved or whose block was deleted.
       */
      place: (copyId: string): InkCopyPlace | undefined =>
        readInkPlace({ copy, editor, state }, copyId),
      /** Every saved mark with no effective digitized record, oldest first, frozen. */
      shownMarks: () => {
        const digitized = version(DIGITIZED);
        if (!digitized) return read.marks();
        const saved = version(MARKS);
        const copies = version(COPIES);

        if (hasChangeLinkedDigitized(digitized)) {
          const savedKey = saved ?? EMPTY_SET_VERSION;
          const copiesKey = copies ?? EMPTY_SET_VERSION;
          const build = () =>
            collectDecodedMarks(
              saved,
              copies,
              (id) =>
                readEffectiveDigitized(editor, digitized, id) === undefined
            );

          if (readShownDocument(editor) || getActiveEditorUpdateId(editor)) {
            return build();
          }

          const owner = getInternalEditorRuntimeOwner(editor);
          const snapshotVersion = getSnapshotVersion(owner);
          const hit = derivedShownMarksCache.get(owner);

          if (
            hit &&
            hit.version === snapshotVersion &&
            hit.saved === savedKey &&
            hit.copies === copiesKey &&
            hit.digitized === digitized
          ) {
            return hit.list;
          }

          const list = build();

          derivedShownMarksCache.set(owner, {
            copies: copiesKey,
            digitized,
            list,
            saved: savedKey,
            version: snapshotVersion,
          });

          return list;
        }

        const byCopies = cached(
          shownMarkLists,
          saved ?? EMPTY_SET_VERSION,
          () => new WeakMap()
        );
        const byDigitized = cached(
          byCopies,
          copies ?? EMPTY_SET_VERSION,
          () => new WeakMap()
        );
        return cached(byDigitized, digitized, () =>
          collectDecodedMarks(saved, copies, (id) =>
            isInkMarkShown(digitized, id)
          )
        );
      },
      /** One saved ink review round by id, with `'answered'` derived once all its surviving marks are digitized. */
      round: (id: string) => {
        const digitized = version(DIGITIZED);

        return decodeRoundRecord(
          id,
          readRecord(version(ROUNDS), id),
          (markId) =>
            readEffectiveDigitized(editor, digitized, markId) !== undefined,
          version(MARKS)
        );
      },
      /** All saved ink review rounds ordered chronologically by `(submittedAt, id)`, frozen. */
      rounds: () => {
        const rounds = version(ROUNDS);
        const digitized = version(DIGITIZED);
        const marks = version(MARKS);
        const isDigitized = (markId: string) =>
          readEffectiveDigitized(editor, digitized, markId) !== undefined;

        return Object.freeze(
          recordSetIds(rounds)
            .flatMap(
              (id) =>
                decodeRoundRecord(
                  id,
                  readRecord(rounds, id),
                  isDigitized,
                  marks
                ) ?? []
            )
            .sort(
              (a, b) =>
                a.submittedAt - b.submittedAt ||
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
            )
        );
      },
      /** Pure-JS standalone HTML section of inline SVGs for every live ink passage, or `null` when none exist. */
      documentSvg: (options?: InkDocumentSvgOptions): string | null =>
        renderInkDocumentSvgFor(editor, read, options),
      /** Pure-JS passage exports (overlay SVG, standalone SVG, and passive PNG) for HTML and DOCX export. */
      documentPassagesExport: (options?: InkDocumentSvgOptions) =>
        renderInkDocumentPassagesFor(editor, read, options),
      /** Overlay transparent ink SVGs directly onto matching blocks in rendered static HTML, with fallback section for unmatched blocks. */
      overlayStaticHtml: (
        html: string,
        options?: InkDocumentSvgOptions
      ): string => overlayInkOnStaticHtmlFor(html, editor, read, options),
      /** Resolved stroke-backed editable text binding for `blockId`, or `null`. */
      strokeText: (blockId: string): InkStrokeTextBinding | null =>
        state.index(inkStrokeTextBindingIndex, blockId),
      /** Every active stroke-backed editable text binding in the document. */
      strokeTexts: (): readonly InkStrokeTextBinding[] =>
        state.index(inkStrokeTextBindingsIndex),
    };

    return read;
  },
  update: ({ editor, tx }) => ({
    /**
     * Save one mark and each copy not saved yet, as one undo step, and
     * return the mark's id. Each sample saves rounded to a hundredth of a
     * pixel, a thousandth of pressure and a whole millisecond. Refuses
     * malformed input, and a sample whose hundredths of a pixel or
     * milliseconds pass a quarter of `Number.MAX_SAFE_INTEGER`, or a block
     * whose `voids` comes with no inline void in its `text`, writing nothing.
     * A block that leaves `voids` out takes the document block's, as
     * `InkMarkInput` says.
     */
    add: txStored((input: InkMarkInput) => addTxMark(tx, editor, input)),
    /**
     * Permanently drop digitized marks, their digitized records, and every
     * saved copy no remaining mark references, skipping undo history so purged
     * copies are never left dangling behind a restored mark. Omit `ids` to drop
     * every digitized mark; non-digitized and missing ids are skipped. Returns
     * the dropped mark ids.
     */
    dropDigitized: txLocate(false, (ids?: readonly string[]) => {
      const { digitized, marks, rounds } = readTxInkSets(tx);
      const candidates =
        ids === undefined ? recordSetIds(digitized) : [...new Set(ids)];
      const toDrop = candidates.filter((id) => {
        const record = readRecord(marks, id);

        return (
          record !== undefined &&
          readEffectiveDigitized(editor, digitized, id) !== undefined &&
          canRemoveMarkAuthor(editor, record.author)
        );
      });

      if (toDrop.length === 0) return [];

      tx.history.skip();

      const dropSet = new Set(toDrop);
      const candidateCopies = new Set<string>();

      for (const id of toDrop) {
        const record = readRecord(marks, id);

        if (!record) continue;
        for (const copyId of copiesOf(record) ?? []) {
          candidateCopies.add(copyId);
        }
      }

      const staleRounds: string[] = [];

      for (const roundId of recordSetIds(rounds)) {
        const record = readRecord(rounds, roundId);

        if (!record || !canRemoveMarkAuthor(editor, record.author)) continue;

        const roundMarkIds = stringListOf(record.markIds);

        if (
          roundMarkIds &&
          roundMarkIds.length > 0 &&
          roundMarkIds.every(
            (markId) => dropSet.has(markId) || !readRecord(marks, markId)
          )
        ) {
          staleRounds.push(roundId);
        }
      }

      for (const id of toDrop) {
        tx.records.drop(MARKS, id);
        tx.records.drop(DIGITIZED, id);
      }
      pruneUnreferencedCopies(tx, candidateCopies);
      for (const roundId of staleRounds) {
        tx.records.drop(ROUNDS, roundId);
      }

      return toDrop;
    }),
    /**
     * Re-anchor one or more existing marks in place under their original ids as
     * one atomic undo step, patching copies, origins, direction, runs/margin,
     * and samples while keeping author, brush, rounds, and selection identity.
     * Skips missing, digitized, or unauthorized marks. Returns the re-anchored
     * mark ids.
     */
    reanchor: txStored(
      (
        entries: ReadonlyArray<Readonly<{ id: string; input: InkMarkInput }>>
      ): string[] => {
        const { digitized, marks } = readTxInkSets(tx);
        const prepared: Array<
          Readonly<{
            encoded: ReturnType<typeof encodeMark>;
            id: string;
            points: string;
            record: SavedRecord;
          }>
        > = [];
        const seen = new Set<string>();

        for (const { id, input } of entries) {
          if (seen.has(id)) continue;
          seen.add(id);

          const record = readRecord(marks, id);

          if (
            !canMutateLiveMark(editor, digitized, id, record) ||
            !input.blocks.every((block) => tx.nodes.byId(block.block))
          ) {
            continue;
          }

          const author =
            typeof record.author === 'string'
              ? record.author
              : readEditorAuthor(editor);
          const at =
            typeof record.at === 'number' && Number.isFinite(record.at)
              ? record.at
              : input.at;
          const { encoded, points } = encodeTxMark(
            tx,
            { ...input, at },
            author
          );

          prepared.push({ encoded, id, points, record });
        }

        const updated: string[] = [];
        const supersededCopies = new Set<string>();

        for (const { encoded, id, points, record } of prepared) {
          for (const cid of copiesOf(record) ?? []) {
            supersededCopies.add(cid);
          }
          writeEncodedMark(tx, id, encoded, points, true);
          updated.push(id);
        }

        if (tx.tags.has('history-skip') && supersededCopies.size > 0) {
          pruneUnreferencedCopies(tx, supersededCopies);
        }

        return updated;
      }
    ),
    /** Drop the marks `ids` names and their digitized records (skipping foreign marks when restricted). Their copies stay. */
    remove: txLocate(false, (ids: readonly string[]) => {
      const { digitized, marks } = readTxInkSets(tx);

      for (const id of new Set(ids)) {
        const record = readRecord(marks, id);

        if (!record || !canRemoveMarkAuthor(editor, record.author)) continue;
        tx.records.drop(MARKS, id);
        if (readRecord(digitized, id)) tx.records.drop(DIGITIZED, id);
      }
    }),
    /**
     * Update brush properties (`color`, `opacity`, `size`, `style`) on one or
     * more authorized, non-digitized marks in one atomic undo step. Returns
     * updated mark ids.
     */
    updateMarks: txLocate(
      false,
      (
        ids: readonly string[],
        patch: Readonly<{ brush: Partial<InkBrush> }>
      ): string[] => {
        const parsed = parseInkBrushPatch(patch.brush);

        if (!parsed) return [];

        const { set, unset } = parsed;
        const { digitized, marks } = readTxInkSets(tx);
        const updated: string[] = [];

        for (const id of new Set(ids)) {
          if (
            !canMutateLiveMark(editor, digitized, id, readRecord(marks, id))
          ) {
            continue;
          }
          tx.records.patch(MARKS, id, {
            ...(Object.keys(set).length > 0 ? { set } : {}),
            ...(unset.length > 0 ? { unset } : {}),
          });
          updated.push(id);
        }

        return updated;
      }
    ),
    /**
     * Duplicate one or more authorized, non-digitized marks with an optional
     * pixel offset (`dx`, `dy`, default 12px each) in one atomic undo step.
     * Returns the newly created mark ids.
     */
    duplicateMarks: txStored(
      (
        ids: readonly string[],
        offset: Readonly<{ dx?: number; dy?: number }> = {}
      ): string[] => {
        const dx = Number.isFinite(offset.dx) ? (offset.dx as number) : 12;
        const dy = Number.isFinite(offset.dy) ? (offset.dy as number) : 12;
        const { copies, digitized, marks } = readTxInkSets(tx);
        const author = readEditorAuthor(editor);
        const created: string[] = [];

        for (const id of new Set(ids)) {
          const record = readRecord(marks, id);

          if (!canMutateLiveMark(editor, digitized, id, record)) continue;

          const decoded = markIn(id, record, copies);

          if (!decoded) continue;

          const shiftedSamples: InkSample[] = decoded.samples.map(
            ([x, y, p, t]) => roundSample([x + dx, y + dy, p, t])
          );
          const nextId = `m_${nanoid()}`;

          tx.records.put(MARKS, nextId, {
            ...record,
            at: Date.now(),
            author,
            points: encodeSamples(shiftedSamples),
          });
          created.push(nextId);
        }

        return created;
      }
    ),
    /**
     * Mark or unmark `ids` as digitized. Passing `InkDigitizedMeta` always
     * writes the normalized metadata so round and provenance fields update
     * even on already-digitized marks.
     */
    setDigitized: txStored(
      (ids: readonly string[], value: boolean | InkDigitizedMeta) => {
        const { digitized, marks } = readTxInkSets(tx);
        const metaPayload =
          typeof value === 'object' && value !== null
            ? normalizeDigitizedMeta(value)
            : null;

        for (const id of new Set(ids)) {
          if (!readRecord(marks, id)) continue;
          const has = readRecord(digitized, id) !== undefined;

          if (metaPayload !== null) {
            tx.records.put(DIGITIZED, id, metaPayload);
          } else if (value === true) {
            if (
              !has ||
              readEffectiveDigitized(editor, digitized, id) === undefined
            ) {
              tx.records.put(DIGITIZED, id, {});
            }
          } else if (value === false && has) {
            tx.records.drop(DIGITIZED, id);
          }
        }
      }
    ),
    /**
     * Record a synced ink review round (`'pending'` or `'approved'`) in
     * `ink-rounds` (`history: 'retain'`, `ownerField: 'author'`). Returns
     * `null` when submitting a `'pending'` round with no existing mark ids.
     */
    submitRound: txStored(
      (
        markIds: readonly string[],
        options?: InkSubmitRoundOptions
      ): InkRoundRecord | null => {
        const status: 'approved' | 'pending' =
          options?.status === 'approved' ? 'approved' : 'pending';
        const store = getValueRecords(tx.value());
        const marks = getRecordSetVersion(store, MARKS);
        const validMarkIds = [...new Set(markIds)].filter(
          (id) => readRecord(marks, id) !== undefined
        );

        if (status === 'pending' && validMarkIds.length === 0) return null;

        const author = readEditorAuthor(editor);
        const submittedAt = Date.now();
        const id = `r_${nanoid()}`;

        tx.records.put(ROUNDS, id, {
          author,
          markIds: validMarkIds,
          status,
          submittedAt,
        });

        return Object.freeze({
          author,
          id,
          markIds: Object.freeze(validMarkIds),
          status,
          submittedAt,
        });
      }
    ),
    /** Bind content-addressed stroke-playback geometry to an editable text block. */
    bindStrokeText: txLocate(
      false,
      (input: InkStrokeTextBindingInput): string => {
        if (!isInkStrokeBlobUri(input.blobUri)) {
          throw new TypeError(
            `bindStrokeText expected a blob:<64-hex> URI, received "${input.blobUri}".`
          );
        }
        if (!Number.isFinite(input.startMs) || !Number.isFinite(input.endMs)) {
          throw new RangeError(
            'bindStrokeText requires finite startMs and endMs.'
          );
        }

        const entry = tx.nodes.byId(input.blockId);

        if (!entry) {
          throw new Error(
            `bindStrokeText could not find block "${input.blockId}".`
          );
        }

        const textSnapshot = input.textSnapshot ?? NodeApi.string(entry.node);
        const id = input.id ?? input.blockId;

        tx.records.put(inkStrokeTextRecordSet, id, {
          blockId: input.blockId,
          blobUri: input.blobUri,
          endMs: input.endMs,
          mode: input.mode ?? 'stroke',
          startMs: input.startMs,
          textSnapshot,
        });

        return id;
      }
    ),
    /** Switch a bound text block between `'stroke'` and `'text'` display modes. */
    setStrokeTextMode: txLocate(
      false,
      (blockId: string, mode: InkStrokeTextMode): boolean => {
        const ids = tx.index(inkStrokeTextByBlockIndex, blockId);
        const recordId = ids[0];

        if (!recordId) return false;

        tx.records.patch(inkStrokeTextRecordSet, recordId, {
          set: { mode },
        });

        return true;
      }
    ),
    /** Remove every stroke-backed text binding attached to `blockId`. */
    unbindStrokeText: txLocate(false, (blockId: string): boolean => {
      const ids = tx.index(inkStrokeTextByBlockIndex, blockId);

      if (ids.length === 0) return false;
      for (const id of ids) tx.records.drop(inkStrokeTextRecordSet, id);

      return true;
    }),
  }),
}).extend(({ editor }) => ({
  readMiddleware: ({ around }) => [
    around(editorReads.slice.export, ({ input, next, state }) => {
      const result = next();
      const owner = getInternalEditorRuntimeOwner(editor);
      const { read } = editor.plugin(BaseInkPlugin);
      const shown = read.shownMarks();

      if (shown.length > 0 && result.content.length > 0) {
        const copiedBlocks = collectSelectedInkBlocks(
          state,
          result.content,
          input.options.at
        );

        recordExportedInkPayload(
          owner,
          buildInkClipboardPayloadFromBlocks(shown, read.copy, copiedBlocks)
        );
      } else {
        recordExportedInkPayload(owner, null);
      }

      return result;
    }),
    around(editorReads.slice.landing, ({ input, next }) => {
      if (input.intent === 'copy' && input.target.kind === 'beside') {
        promoteExportedDuplicateInk(getInternalEditorRuntimeOwner(editor));
      }

      return next();
    }),
  ],
}));

/**
 * Pure-JS zero-DOM SVG renderer for an `InkPassage`, producing standalone
 * `inkAlone` and `inkOnText` SVGs, per-mark bounding boxes, and inline void
 * labels usable in Node, sync servers, and WebMCP without a browser DOM.
 */
export function renderInkPassageSvg(
  editor: Editor,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null {
  return renderInkPassageSvgFor(
    editor,
    editor.plugin(BaseInkPlugin).read,
    passage,
    options
  );
}

/**
 * Pure-JS zero-DOM HTML/SVG renderer for every live ink passage in `editor`,
 * returning a self-contained `<section data-ink-export="true">` markup string
 * or `null` when no live marks exist.
 */
export function renderInkDocumentSvg(
  editor: Editor,
  options?: InkDocumentSvgOptions
): string | null {
  return renderInkDocumentSvgFor(
    editor,
    editor.plugin(BaseInkPlugin).read,
    options
  );
}
