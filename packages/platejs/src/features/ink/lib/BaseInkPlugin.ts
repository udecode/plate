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
  readAuthoredChangeBridge,
  readEditorSyncAccess,
  readRecord,
  readShownDocument,
  readShownElementById,
  readShownRecords,
  recordSetChanges,
  txStored,
} from '../../../facade';
import { readEditorAuthor } from '../../../lib/editor/editorUser.internal';
import {
  marginLineSpanOf,
  matchMarginBlock,
  matchMarkBlock,
} from './inkAnchor.internal';
import { isInkBrushStyle } from './inkBrushStyle.internal';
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
  countInkDecode,
  decodePoints,
  digest,
  encodePoints,
  isInkRefusal,
  refuse,
  roundSample,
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
  COPIES,
  DIGITIZED,
  isInkMarkShown,
  MARKS,
  ROUNDS,
  readInkLiveMarks,
  readInkPlace,
} from './inkPlaces.internal';
import { classifyInkMark } from './inkReflow.internal';
import {
  type InkLifecycleCodec,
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

const recordSetIds = (version: RecordSetVersion) =>
  recordSetChanges(null, version);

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

type InkBlockInput = Omit<InkCopy, 'id'> & Omit<InkMarkBlock, 'copy'>;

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

const copiesOf = ({ copies }: Readonly<Record<string, unknown>>) => {
  const ids = typeof copies === 'string' ? copies.split(' ') : [];

  return ids.length > 0 && ids.every((id) => id !== '') ? ids : null;
};

const pendingSplitReconcile = new WeakSet<object>();

const scheduleConvergedSplitReconcile = (editor: Editor) => {
  const owner = getInternalEditorRuntimeOwner(editor);

  if (pendingSplitReconcile.has(owner)) return;
  pendingSplitReconcile.add(owner);
  queueMicrotask(() => {
    pendingSplitReconcile.delete(owner);
    if (
      isEditorDraftView(editor) ||
      isProposeOnlyView(editor) ||
      readEditorSyncAccess(editor) === 'read'
    ) {
      return;
    }
    try {
      editor.update.result((tx) => {
        tx.tags.add('history-skip');
        reconcileConvergedSplitMarks(editor, tx, inkLifecycleCodec);
      });
    } catch {
      // Editor may have been destroyed before the microtask ran.
    }
  });
};

const inkRecords = defineRuntimePlugin('inkRecords', {
  activate: ({ afterPublish, editor }) => {
    afterPublish(() => {
      if (
        isEditorDraftView(editor) ||
        isProposeOnlyView(editor) ||
        readEditorSyncAccess(editor) === 'read'
      ) {
        return;
      }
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
      reconcileInkLifecycle(editor, tx, inkLifecycleCodec);

      const owner = getInternalEditorRuntimeOwner(editor);
      const duplicates = takePendingDuplicateInk(owner);

      if (duplicates.length > 0) {
        const afterBlocks = collectLowestInkBlocks(
          tx.nodes.children(),
          tx.schema
        );
        const addDuplicateMark = (input: InkMarkInput) => {
          const encoded = encodeMark(
            input,
            readEditorAuthor(editor),
            (block, text) => {
              if (text.length > 0 && !text.includes(INK_VOID)) return undefined;

              const holder = tx.nodes.byId(block);
              const now = holder ? inkText(tx.schema, holder.node) : undefined;

              return now?.text === text ? now.voids : undefined;
            }
          );
          const points = encodeSamples(input.samples);
          const id = `m_${nanoid()}`;

          writeEncodedMark(tx, id, encoded, points, false);

          return id;
        };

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

type SavedRecord = Readonly<Record<string, unknown>>;

// The store keeps an unchanged record as the same object, so each decode is
// cached on its record.
const decodedCopies = new WeakMap<SavedRecord, InkCopy | undefined>();

// A mark's decode also holds the copy record under each id the mark names, or
// `undefined` for a missing one, because a copy dropped or saved later changes
// what the mark decodes to.
const decodedMarks = new WeakMap<
  SavedRecord,
  Readonly<{ mark?: InkMark; named: ReadonlyArray<SavedRecord | undefined> }>
>();

const markLists = new WeakMap<object, WeakMap<object, readonly InkMark[]>>();
const shownMarkLists = new WeakMap<
  object,
  WeakMap<object, WeakMap<object, readonly InkMark[]>>
>();
const EMPTY_SET_VERSION = {};

const cached = <K extends object, V>(
  map: WeakMap<K, V>,
  key: K,
  make: () => V
) => {
  let value = map.get(key);
  if (!value) map.set(key, (value = make()));
  return value;
};

const frozen = <T extends object>(value: T) => {
  for (const field of Object.values(value)) {
    if (typeof field === 'object' && field !== null) frozen(field);
  }
  Object.freeze(value);

  return value;
};

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const numberIn = (
  value: unknown,
  name: string,
  min = -Infinity,
  max = Infinity
) => {
  if (!isNumber(value) || value < min || value > max) {
    return refuse(`${name} must be a finite number from ${min} to ${max}`);
  }

  return value === 0 ? 0 : value;
};

const offsetIn = (value: unknown, name: string, min: number, max?: number) => {
  const offset = numberIn(value, name, min, max);

  return Number.isInteger(offset)
    ? offset
    : refuse(`${name} must be a whole number`);
};

const textIn = (value: unknown, name: string) =>
  typeof value === 'string' && value.length > 0
    ? value
    : refuse(`${name} must be a non-empty string`);

const listIn = <T>(value: unknown, name: string) =>
  Array.isArray(value)
    ? (value as readonly T[])
    : refuse(`${name} must be an array`);

const directionIn = (value: unknown): InkDirection =>
  value === 'ltr' || value === 'rtl'
    ? value
    : refuse("direction must be 'ltr' or 'rtl'");

const sideIn = (value: unknown): InkMargin['side'] =>
  value === 'left' || value === 'right'
    ? value
    : refuse("margin.side must be 'left' or 'right'");

const encodeSamples = (input: unknown) => {
  const samples = listIn<InkSample>(input, 'samples');
  let time = 0;

  if (samples.length === 0) refuse('a mark needs at least one sample');

  const checked = samples.map((sample, at): InkSample => {
    const name = `samples[${at}]`;

    if (!Array.isArray(sample) || sample.length !== 4) {
      refuse(`${name} must be [x, y, pressure, time]`);
    }
    time = numberIn(sample[3], `${name} time`, time);

    return [
      numberIn(sample[0], `${name} x`),
      numberIn(sample[1], `${name} y`),
      numberIn(sample[2], `${name} pressure`, 0, 1),
      time,
    ];
  });

  return encodePoints(checked.map(roundSample));
};

const copyRecord = (
  copy: Readonly<Partial<Record<keyof Omit<InkCopy, 'id'>, unknown>>>,
  name: string
) => {
  const text =
    typeof copy.text === 'string'
      ? copy.text
      : refuse(`${name}.text must be a string`);
  const lines = listIn<InkLine>(copy.lines, `${name}.lines`);
  const flat: number[] = [];
  let end = 0;

  for (const [at, line] of lines.entries()) {
    const lineName = `${name}.lines[${at}]`;

    end = offsetIn(line?.end, `${lineName}.end`, end, text.length);
    flat.push(
      end,
      numberIn(line.left, `${lineName}.left`),
      numberIn(line.top, `${lineName}.top`),
      numberIn(line.width, `${lineName}.width`, 0),
      numberIn(line.height, `${lineName}.height`, 0)
    );
  }
  if (end !== text.length) refuse(`${name}.lines must end where its text ends`);

  return {
    block: textIn(copy.block, `${name}.block`),
    height: numberIn(copy.height, `${name}.height`, 0),
    lines: flat,
    text,
    voids:
      copy.voids === undefined
        ? undefined
        : text.includes(INK_VOID) || text.length === 0
          ? textIn(copy.voids, `${name}.voids`)
          : refuse(`${name}.voids needs an inline void in its text`),
    width: numberIn(copy.width, `${name}.width`, 0),
  };
};

const encodeMark = (
  input: InkMarkInput,
  author: string,
  voidsOf: (block: string, text: string) => string | undefined
) => {
  const list = <T>(values: readonly T[]) => values.join(' ');
  if (typeof input !== 'object' || input === null) {
    refuse('input must be an object');
  }

  const blocks = listIn<InkBlockInput>(input.blocks, 'blocks');
  const { margin } = input;

  if (blocks.length === 0) refuse('a mark needs at least one block');
  if (new Set(blocks.map((block) => block?.block)).size !== blocks.length) {
    refuse('a mark names each block once');
  }

  const copies = blocks.map((block, at) => {
    const {
      block: id,
      height,
      lines,
      text,
      voids: measured,
      width,
    } = typeof block === 'object' && block !== null
      ? copyRecord(block, `blocks[${at}]`)
      : refuse(`blocks[${at}] must be an object`);
    const voids = Object.hasOwn(block, 'voids') ? measured : voidsOf(id, text);
    const record = {
      block: id,
      height,
      lines: list(lines),
      text,
      width,
      ...(voids === undefined ? {} : { voids }),
    };

    return {
      id: `p_${digest(JSON.stringify(record))}`,
      record,
    };
  });
  const origins: number[] = [];
  const runs: number[] = [];

  for (const [at, block] of blocks.entries()) {
    const name = `blocks[${at}]`;
    const { length } = copies[at].record.text;
    const blockRuns = listIn<InkRun>(block.runs, `${name}.runs`);

    origins.push(
      numberIn(block.left, `${name}.left`),
      numberIn(block.top, `${name}.top`)
    );
    if (margin !== undefined && blockRuns.length > 0) {
      refuse('a margin note marks no words');
    }
    if (copies[at].record.lines.length === 0 && blockRuns.length > 0) {
      refuse('a zero-line block marks no words');
    }
    for (const [index, run] of blockRuns.entries()) {
      const runName = `${name}.runs[${index}]`;
      const start = offsetIn(run?.start, `${runName}.start`, 0, length);

      runs.push(
        at,
        start,
        offsetIn(run.end, `${runName}.end`, start, length),
        numberIn(run.left, `${runName}.left`),
        numberIn(run.width, `${runName}.width`, 0)
      );
    }
  }

  const brush =
    typeof input.brush === 'object' && input.brush !== null
      ? input.brush
      : refuse('brush must be an object');
  const style =
    brush.style === undefined || brush.style === 'solid'
      ? undefined
      : isInkBrushStyle(brush.style)
        ? brush.style
        : refuse('brush.style must be a valid ink brush style');
  const place =
    margin === undefined
      ? { runs: list(runs) }
      : {
          reach: numberIn(margin.reach, 'margin.reach', 0),
          side: sideIn(margin.side),
        };

  return {
    copies,
    mark: {
      at: numberIn(input.at, 'at', 0),
      author,
      color: textIn(brush.color, 'brush.color'),
      copies: list(copies.map((copy) => copy.id)),
      direction: directionIn(input.direction),
      opacity: numberIn(brush.opacity, 'brush.opacity', 0, 1),
      origins: list(origins),
      size: numberIn(brush.size, 'brush.size', 0),
      ...(style ? { style } : {}),
      ...place,
    },
  };
};

const readSaved = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch (error) {
    if (isInkRefusal(error)) return undefined;
    throw error;
  }
};

const sameFields = (encoded: SavedRecord, saved: SavedRecord) =>
  Object.entries(encoded).every(([key, value]) => value === saved[key]);

const savedList = (value: unknown, name: string) =>
  typeof value === 'string'
    ? value === ''
      ? []
      : value.split(' ')
    : refuse(`${name} must be a string`);

const savedNumbers = (value: unknown, name: string, stride: number) => {
  const numbers = savedList(value, name).map(Number);

  if (numbers.length % stride !== 0) {
    refuse(`${name} must hold ${stride} numbers per entry`);
  }

  return numbers.map((number, at) => numberIn(number, `${name}[${at}]`));
};

const groupsOf = <T>(
  numbers: readonly number[],
  stride: number,
  build: (at: number) => T
) =>
  Array.from({ length: numbers.length / stride }, (_, index) =>
    build(index * stride)
  );

const decodeCopy = (id: string, record: SavedRecord): InkCopy | undefined =>
  readSaved(() => {
    countInkDecode('copies');

    const numbers = savedNumbers(record.lines, 'lines', 5);
    const lines = groupsOf(numbers, 5, (at) => ({
      end: numbers[at],
      height: numbers[at + 4],
      left: numbers[at + 1],
      top: numbers[at + 2],
      width: numbers[at + 3],
    }));
    const { block, height, text, voids, width, ...written } = copyRecord(
      { ...record, lines },
      'copy'
    );

    if (written.lines.join(' ') !== record.lines) {
      refuse('a saved copy must be what add writes');
    }

    return frozen({
      block,
      height,
      id,
      lines,
      text,
      width,
      ...(voids === undefined ? {} : { voids }),
    });
  });

const decodeMark = (
  id: string,
  record: SavedRecord,
  copyOf: (id: string) => InkCopy | undefined
): InkMark | undefined =>
  readSaved(() => {
    countInkDecode('marks');

    const copies = savedList(record.copies, 'copies').map(
      (copy, at) =>
        copyOf(copy) || refuse(`copies[${at}] must name a saved copy`)
    );
    const origins = savedNumbers(record.origins, 'origins', 2);
    const runs =
      record.runs === undefined ? [] : savedNumbers(record.runs, 'runs', 5);
    const marked = groupsOf(runs, 5, (at) => ({
      copy: runs[at],
      run: {
        end: runs[at + 2],
        left: runs[at + 3],
        start: runs[at + 1],
        width: runs[at + 4],
      },
    }));
    const blocks = copies.map((copy, index) => ({
      copy: copy.id,
      left: origins[index * 2],
      runs: marked
        .filter((entry) => entry.copy === index)
        .map((entry) => entry.run),
      top: origins[index * 2 + 1],
    }));
    const author =
      typeof record.author === 'string'
        ? record.author
        : refuse('author must be a string');
    const style =
      record.style === undefined
        ? undefined
        : isInkBrushStyle(record.style) && record.style !== 'solid'
          ? record.style
          : refuse('style must be a valid non-default ink brush style');
    const mark = {
      at: numberIn(record.at, 'at'),
      brush: {
        color: textIn(record.color, 'color'),
        opacity: numberIn(record.opacity, 'opacity'),
        size: numberIn(record.size, 'size'),
        ...(style ? { style } : {}),
      },
      direction: directionIn(record.direction),
      ...(record.runs === undefined
        ? {
            margin: {
              reach: numberIn(record.reach, 'reach'),
              side: sideIn(record.side),
            },
          }
        : {}),
      samples: decodePoints(textIn(record.points, 'points')),
    };
    const { copies: _, ...written } = encodeMark(
      {
        ...mark,
        blocks: blocks.map(({ copy, ...placed }, index) => ({
          ...placed,
          block: copies[index].block,
          height: copies[index].height,
          lines: copies[index].lines,
          text: copies[index].text,
          voids: copies[index].voids,
          width: copies[index].width,
        })),
      },
      author,
      () => undefined
    ).mark;

    if (!sameFields(written, record)) {
      refuse('a saved mark must be what add writes');
    }

    return frozen({ ...mark, author, blocks, id });
  });

const copyIn = (copies: RecordSetVersion, id: string) => {
  const record = readRecord(copies, id);

  if (record && !decodedCopies.has(record)) {
    decodedCopies.set(record, decodeCopy(id, record));
  }

  return record && decodedCopies.get(record);
};

const markIn = (id: string, record: SavedRecord, copies: RecordSetVersion) => {
  const named = (copiesOf(record) ?? []).map((copy) =>
    readRecord(copies, copy)
  );
  const decoded = decodedMarks.get(record);

  if (decoded?.named.every((copy, at) => copy === named[at])) {
    return decoded.mark;
  }

  const mark = decodeMark(id, record, (copy) => copyIn(copies, copy));

  decodedMarks.set(record, { mark, named });

  return mark;
};

const stringListOf = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined;

  const unique: string[] = [];
  const seen = new Set<string>();

  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      unique.push(item);
    }
  }

  return unique.length > 0 ? Object.freeze(unique) : undefined;
};

const normalizeDigitizedMeta = (
  meta: InkDigitizedMeta
): Readonly<Record<string, unknown>> => {
  const out: Record<string, unknown> = {};

  if (typeof meta.at === 'number' && Number.isFinite(meta.at)) {
    out.at = meta.at;
  }
  if (typeof meta.by === 'string' && meta.by.length > 0) {
    out.by = meta.by;
  }
  const changeIds = stringListOf(meta.changeIds);

  if (changeIds) out.changeIds = [...changeIds];
  if (typeof meta.roundId === 'string' && meta.roundId.length > 0) {
    out.roundId = meta.roundId;
  }
  const threadIds = stringListOf(meta.threadIds);

  if (threadIds) out.threadIds = [...threadIds];

  return out;
};

const decodeDigitizedMeta = (
  record: Readonly<Record<string, unknown>> | undefined
): InkDigitizedMeta | undefined => {
  if (!record) return undefined;

  const at =
    typeof record.at === 'number' && Number.isFinite(record.at)
      ? record.at
      : undefined;
  const by =
    typeof record.by === 'string' && record.by.length > 0
      ? record.by
      : undefined;
  const changeIds = stringListOf(record.changeIds);
  const roundId =
    typeof record.roundId === 'string' && record.roundId.length > 0
      ? record.roundId
      : undefined;
  const threadIds = stringListOf(record.threadIds);

  return Object.freeze({
    ...(at !== undefined ? { at } : {}),
    ...(by !== undefined ? { by } : {}),
    ...(changeIds ? { changeIds } : {}),
    ...(roundId !== undefined ? { roundId } : {}),
    ...(threadIds ? { threadIds } : {}),
  });
};

const changeLinkedDigitizedCache = new WeakMap<
  NonNullable<RecordSetVersion>,
  boolean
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

const hasChangeLinkedDigitized = (digitized: RecordSetVersion): boolean => {
  if (!digitized) return false;

  const cachedFlag = changeLinkedDigitizedCache.get(digitized);

  if (cachedFlag !== undefined) return cachedFlag;

  let linked = false;

  for (const id of recordSetIds(digitized)) {
    const meta = decodeDigitizedMeta(readRecord(digitized, id));

    if (
      meta?.changeIds &&
      meta.changeIds.length > 0 &&
      !(meta.threadIds && meta.threadIds.length > 0)
    ) {
      linked = true;
      break;
    }
  }

  changeLinkedDigitizedCache.set(digitized, linked);

  return linked;
};

const readEffectiveDigitized = (
  editor: Parameters<typeof readAuthoredChangeBridge>[0],
  digitized: RecordSetVersion | undefined,
  id: string
): InkDigitizedMeta | undefined => {
  if (!digitized) return undefined;

  const meta = decodeDigitizedMeta(readRecord(digitized, id));

  if (!meta) return undefined;
  if (
    meta.changeIds &&
    meta.changeIds.length > 0 &&
    !(meta.threadIds && meta.threadIds.length > 0)
  ) {
    const bridge = readAuthoredChangeBridge(editor);

    if (
      bridge &&
      meta.changeIds.every(
        (changeId) => bridge.outcome(changeId) === 'rejected'
      )
    ) {
      return undefined;
    }
  }

  return meta;
};

const decodeRoundRecord = (
  id: string,
  record: Readonly<Record<string, unknown>> | undefined,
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

const canModifyForeignInk = (
  editor: Parameters<typeof readEditorAuthor>[0]
): boolean => {
  if (isProposeOnlyView(editor)) return false;

  const access = readEditorSyncAccess(editor);

  return access !== 'suggest' && access !== 'read';
};

const canRemoveMarkAuthor = (
  editor: Parameters<typeof readEditorAuthor>[0],
  author: unknown
): boolean =>
  canModifyForeignInk(editor) ||
  (typeof author === 'string' && author === readEditorAuthor(editor));

const writeEncodedMark = (
  tx: Readonly<{
    records: Readonly<{
      drop: (set: string, id: string) => void;
      patch: (
        set: string,
        id: string,
        delta: Readonly<{ set?: SavedRecord; unset?: readonly string[] }>
      ) => void;
      put: (set: string, id: string, record: SavedRecord) => void;
    }>;
    value: () => Parameters<typeof getValueRecords>[0];
  }>,
  id: string,
  encoded: Readonly<{
    copies: ReadonlyArray<Readonly<{ id: string; record: SavedRecord }>>;
    mark: SavedRecord;
  }>,
  points: string,
  replaceExisting: boolean
) => {
  const store = getValueRecords(tx.value());
  const existingCopies = getRecordSetVersion(store, COPIES);
  const copyIds: string[] = [];

  for (const copy of encoded.copies) {
    let copyId = copy.id;
    let existing = readRecord(existingCopies, copyId);

    while (
      existing !== undefined &&
      (Object.keys(existing).length !== Object.keys(copy.record).length ||
        !sameFields(copy.record, existing))
    ) {
      copyId = `${copy.id}_${nanoid(6)}`;
      existing = readRecord(existingCopies, copyId);
    }
    copyIds.push(copyId);
    if (existing === undefined) {
      tx.records.put(COPIES, copyId, copy.record);
    }
  }
  if (replaceExisting) {
    const patchSet: Record<string, unknown> = {
      copies: copyIds.join(' '),
      direction: encoded.mark.direction,
      origins: encoded.mark.origins,
      points,
    };
    let patchUnset: readonly string[] | undefined;

    if (typeof encoded.mark.runs === 'string') {
      patchSet.runs = encoded.mark.runs;
      patchUnset = ['reach', 'side'];
    } else if (typeof encoded.mark.side === 'string') {
      patchSet.side = encoded.mark.side;
      patchSet.reach = encoded.mark.reach;
      patchUnset = ['runs'];
    }
    tx.records.patch(MARKS, id, {
      set: patchSet,
      ...(patchUnset ? { unset: patchUnset } : {}),
    });

    return;
  }
  tx.records.put(MARKS, id, {
    ...encoded.mark,
    copies: copyIds.join(' '),
    points,
  });
};

const inkLifecycleCodec: InkLifecycleCodec = {
  canRemoveMarkAuthor,
  copiesOf,
  decodeMark: markIn,
  encodeMark,
  isDigitized: (editor, digitized, id) =>
    readEffectiveDigitized(editor, digitized, id) !== undefined,
  isInkRefusal,
  readCopy: copyIn,
  writeEncodedMark,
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
    {
      event: 'children',
      query: 'root',
      correct: ({ editor, tx }) => {
        if (
          hasPendingInkLifecycle(editor) ||
          hasPendingDuplicateInk(getInternalEditorRuntimeOwner(editor))
        ) {
          tx.inkRecords.cleanup();
        }
      },
    },
    {
      event: 'properties',
      query: 'root',
      correct: ({ editor, tx }) => {
        if (
          hasPendingInkLifecycle(editor) ||
          hasPendingDuplicateInk(getInternalEditorRuntimeOwner(editor))
        ) {
          tx.inkRecords.cleanup();
        }
      },
    },
    {
      event: 'content',
      query: 'root',
      correct: ({ editor, tx }) => {
        if (
          hasPendingInkLifecycle(editor) ||
          hasPendingDuplicateInk(getInternalEditorRuntimeOwner(editor))
        ) {
          tx.inkRecords.cleanup();
        }
      },
    },
  ],
  dataTransferFormats: [
    {
      encode: ({ slice, state }) => {
        const store = getValueRecords(state.value());
        const copies = getRecordSetVersion(store, COPIES);
        const marks = getRecordSetVersion(store, MARKS);
        const digitized = getRecordSetVersion(store, DIGITIZED);

        if (!marks) return null;

        const copyOf = (id: string) => copyIn(copies, id);
        const shown: InkMark[] = [];

        for (const id of recordSetIds(marks)) {
          if (readRecord(digitized, id) !== undefined) continue;
          const record = readRecord(marks, id);
          const mark = record && markIn(id, record, copies);

          if (mark) shown.push(mark);
        }

        const copiedBlocks = collectSelectedInkBlocks(state, slice.content);

        return serializeInkClipboardPayload(
          buildInkClipboardPayloadFromBlocks(shown, copyOf, copiedBlocks)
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
        let byCopies = markLists.get(saved ?? EMPTY_SET_VERSION);

        if (!byCopies) {
          byCopies = new WeakMap();
          markLists.set(saved ?? EMPTY_SET_VERSION, byCopies);
        }

        let marks = byCopies.get(copies ?? EMPTY_SET_VERSION);

        if (!marks) {
          marks = Object.freeze(
            recordSetIds(saved)
              .flatMap((id) => {
                const record = readRecord(saved, id);

                return (record && markIn(id, record, copies)) ?? [];
              })
              .sort(byMark)
          );
          byCopies.set(copies ?? EMPTY_SET_VERSION, marks);
        }

        return marks;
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

        const expandWordLeft = (text: string, at: number) => {
          let cursor = Math.max(0, at);

          while (cursor > 0 && !/\s/u.test(text[cursor - 1])) cursor -= 1;

          return cursor;
        };
        const expandWordRight = (text: string, at: number) => {
          let cursor = Math.min(text.length, at);

          while (cursor < text.length && !/\s/u.test(text[cursor])) cursor += 1;

          return cursor;
        };

        const matchedByBlock = new WeakMap<
          InkMarkBlock,
          ReturnType<typeof matchMarkBlock>
        >();
        const markList = [...new Set(ids)]
          .map((id) => read.mark(id))
          .filter((mark): mark is InkMark => {
            if (!mark) return false;
            if (mark.margin) {
              return mark.blocks.every((block) => {
                const saved = copy(block.copy);

                return (
                  saved !== undefined &&
                  readShownElementById(editor, saved.block) !== undefined
                );
              });
            }

            return mark.blocks.every((block) => {
              const saved = copy(block.copy);

              if (!saved) return false;

              const holder = readShownElementById(editor, saved.block);

              if (!holder) return false;
              if (saved.lines.length === 0) {
                return (
                  (state.schema.isVoid(holder.node) ||
                    state.schema.isObject(holder.node)) &&
                  (saved.voids === undefined ||
                    inkText(state.schema, holder.node).voids === saved.voids)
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

        const mapPassageMarks = (
          entries: ReadonlyArray<{
            block: InkMarkBlock;
            copy: InkCopy;
            mark: InkMark;
            run: Readonly<{ end: number; start: number }> | null;
          }>,
          words: readonly InkPassageWord[]
        ): InkPassageMark[] => {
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
            if (run.end > run.start) {
              let touched = false;

              for (const [index, word] of words.entries()) {
                if (word.start < run.end && word.end > run.start) {
                  item.words.add(index);
                  touched = true;
                }
              }
              if (!touched) {
                const gap = words.findIndex((word) => run.start < word.end);

                item.gaps.add(gap === -1 ? words.length : gap);
              }
            } else {
              const gap = words.findIndex((word) => run.start < word.end);

              item.gaps.add(gap === -1 ? words.length : gap);
            }
          }

          return [...byId.values()]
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
        };

        for (const [blockId, items] of byBlock) {
          const holder = readShownElementById(editor, blockId);

          if (!holder) continue;

          const { path } = holder;

          if (
            items.every((item) => item.copy.lines.length === 0) &&
            (state.schema.isVoid(holder.node) ||
              state.schema.isObject(holder.node))
          ) {
            const passageMarks = mapPassageMarks(
              items.map((item) => ({ ...item, run: null })),
              []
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
                copy: items[0].copy.id,
                marks: passageMarks,
                start: 0,
                text: '',
                words: [],
              },
              path,
            });
            continue;
          }

          const now = inkText(state.schema, holder.node);
          const copyIds = new Set(items.map((item) => item.copy.id));
          const allExactSingleCopy =
            copyIds.size === 1 && inkHolds(items[0].copy, now);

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

            entries.sort((a, b) => a.lo - b.lo || a.hi - b.hi);

            const groups: Array<{
              entries: typeof entries;
              hi: number;
              lo: number;
            }> = [];

            for (const entry of entries) {
              const last = groups.at(-1);

              if (last && entry.lo <= last.hi + 1) {
                last.hi = Math.max(last.hi, entry.hi);
                last.entries.push(entry);
              } else {
                groups.push({
                  entries: [entry],
                  hi: entry.hi,
                  lo: entry.lo,
                });
              }
            }

            for (const group of groups) {
              const start = lineStart(saved.lines, group.lo);
              const { end } = saved.lines[group.hi];
              const text = saved.text.slice(start, end);
              const words = inkPassageWords(text, start);
              const passageMarks = mapPassageMarks(group.entries, words);

              out.push({
                passage: {
                  block: blockId,
                  clusters: clusterPassageMarks(
                    passageMarks,
                    markById,
                    blockId,
                    copy
                  ),
                  copy: saved.id,
                  marks: passageMarks,
                  start,
                  text,
                  words,
                },
                path,
              });
            }
            continue;
          }

          const liveEntries: Array<{
            block: InkMarkBlock;
            copy: InkCopy;
            copyId: string;
            hi: number;
            lo: number;
            mark: InkMark;
            run: Readonly<{ end: number; start: number }> | null;
          }> = [];

          for (const { block, copy: saved, mark } of items) {
            if (mark.margin) {
              const anchor = matchMarginBlock(saved, block, mark, now);
              const rawLo = anchor.liveStart ?? 0;
              const rawHi = anchor.liveEnd ?? now.text.length;
              const lo =
                now.text.length <= LIVE_WHOLE_BLOCK_MAX
                  ? 0
                  : expandWordLeft(now.text, rawLo - LIVE_CONTEXT_CHARS);
              const hi =
                now.text.length <= LIVE_WHOLE_BLOCK_MAX
                  ? now.text.length
                  : expandWordRight(now.text, rawHi + LIVE_CONTEXT_CHARS);

              liveEntries.push({
                block,
                copy: saved,
                copyId: saved.id,
                hi,
                lo,
                mark,
                run: null,
              });
              continue;
            }

            const matched =
              matchedByBlock.get(block) ?? matchMarkBlock(saved, block, now);

            if (matched.kind === 'changed') continue;
            for (const run of matched.runs) {
              const lo =
                now.text.length <= LIVE_WHOLE_BLOCK_MAX
                  ? 0
                  : expandWordLeft(now.text, run.start - LIVE_CONTEXT_CHARS);
              const hi =
                now.text.length <= LIVE_WHOLE_BLOCK_MAX
                  ? now.text.length
                  : expandWordRight(now.text, run.end + LIVE_CONTEXT_CHARS);

              liveEntries.push({
                block,
                copy: saved,
                copyId: saved.id,
                hi,
                lo,
                mark,
                run: { end: run.end, start: run.start },
              });
            }
          }

          if (liveEntries.length === 0) continue;

          liveEntries.sort((a, b) => a.lo - b.lo || a.hi - b.hi);

          const groups: Array<{
            copyId: string;
            entries: typeof liveEntries;
            hi: number;
            lo: number;
          }> = [];

          for (const entry of liveEntries) {
            const last = groups.at(-1);

            if (last && entry.lo <= last.hi + 1) {
              last.hi = Math.max(last.hi, entry.hi);
              last.entries.push(entry);
            } else {
              groups.push({
                copyId: entry.copyId,
                entries: [entry],
                hi: entry.hi,
                lo: entry.lo,
              });
            }
          }

          for (const group of groups) {
            const text = now.text.slice(group.lo, group.hi);
            const words = inkPassageWords(text, group.lo);
            const passageMarks = mapPassageMarks(group.entries, words);

            out.push({
              passage: {
                block: blockId,
                clusters: clusterPassageMarks(
                  passageMarks,
                  markById,
                  blockId,
                  copy
                ),
                copy: group.copyId,
                marks: passageMarks,
                start: group.lo,
                text,
                words,
              },
              path,
            });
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
            Object.freeze(
              recordSetIds(saved)
                .flatMap((id) => {
                  const record =
                    readEffectiveDigitized(editor, digitized, id) === undefined
                      ? readRecord(saved, id)
                      : undefined;

                  return (record && markIn(id, record, copies)) ?? [];
                })
                .sort(byMark)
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
          Object.freeze(
            recordSetIds(saved)
              .flatMap((id) => {
                const record = isInkMarkShown(digitized, id)
                  ? readRecord(saved, id)
                  : undefined;
                return (record && markIn(id, record, copies)) ?? [];
              })
              .sort(byMark)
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
        const list: InkRoundRecord[] = [];

        for (const id of recordSetIds(rounds)) {
          const decoded = decodeRoundRecord(
            id,
            readRecord(rounds, id),
            isDigitized,
            marks
          );

          if (decoded) list.push(decoded);
        }

        return Object.freeze(
          list.sort(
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
    add: txStored((input: InkMarkInput) => {
      const encoded = encodeMark(
        input,
        readEditorAuthor(editor),
        (block, text) => {
          if (text.length > 0 && !text.includes(INK_VOID)) return undefined;

          const holder = tx.nodes.byId(block);
          const now = holder && inkText(tx.schema, holder.node);

          return now?.text === text ? now.voids : undefined;
        }
      );
      const points = encodeSamples(input.samples);
      const id = `m_${nanoid()}`;

      writeEncodedMark(tx, id, encoded, points, false);

      return id;
    }),
    /**
     * Permanently drop digitized marks, their digitized records, and every
     * saved copy no remaining mark references, skipping undo history so purged
     * copies are never left dangling behind a restored mark. Omit `ids` to drop
     * every digitized mark; non-digitized and missing ids are skipped. Returns
     * the dropped mark ids.
     */
    dropDigitized: txLocate(false, (ids?: readonly string[]) => {
      const store = getValueRecords(tx.value());
      const marks = getRecordSetVersion(store, MARKS);
      const digitized = getRecordSetVersion(store, DIGITIZED);
      const copies = getRecordSetVersion(store, COPIES);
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
      const usedCopies = new Set<string>();

      for (const id of recordSetIds(marks)) {
        if (dropSet.has(id)) continue;
        const record = readRecord(marks, id);

        if (!record) continue;
        for (const copyId of copiesOf(record) ?? []) {
          usedCopies.add(copyId);
        }
      }

      const staleCopies = new Set<string>();

      for (const id of toDrop) {
        const record = readRecord(marks, id);

        if (!record) continue;
        for (const copyId of copiesOf(record) ?? []) {
          if (!usedCopies.has(copyId) && readRecord(copies, copyId)) {
            staleCopies.add(copyId);
          }
        }
      }

      const rounds = getRecordSetVersion(store, ROUNDS);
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
      for (const copyId of staleCopies) {
        tx.records.drop(COPIES, copyId);
      }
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
        const store = getValueRecords(tx.value());
        const marks = getRecordSetVersion(store, MARKS);
        const digitized = getRecordSetVersion(store, DIGITIZED);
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
            !record ||
            !canRemoveMarkAuthor(editor, record.author) ||
            readEffectiveDigitized(editor, digitized, id) !== undefined ||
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
          const encoded = encodeMark(
            { ...input, at },
            author,
            (block, text) => {
              if (text.length > 0 && !text.includes(INK_VOID)) return undefined;

              const holder = tx.nodes.byId(block);
              const now = holder && inkText(tx.schema, holder.node);

              return now?.text === text ? now.voids : undefined;
            }
          );
          const points = encodeSamples(input.samples);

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
          const finalStore = getValueRecords(tx.value());
          const finalMarks = getRecordSetVersion(finalStore, MARKS);
          const finalCopies = getRecordSetVersion(finalStore, COPIES);
          const usedCopies = new Set<string>();

          for (const markId of recordSetIds(finalMarks)) {
            const markRecord = readRecord(finalMarks, markId);

            if (!markRecord) continue;
            for (const cid of copiesOf(markRecord) ?? []) {
              usedCopies.add(cid);
            }
          }
          for (const cid of supersededCopies) {
            if (
              !usedCopies.has(cid) &&
              readRecord(finalCopies, cid) !== undefined
            ) {
              tx.records.drop(COPIES, cid);
            }
          }
        }

        return updated;
      }
    ),
    /** Drop the marks `ids` names and their digitized records (skipping foreign marks when restricted). Their copies stay. */
    remove: txLocate(false, (ids: readonly string[]) => {
      const store = getValueRecords(tx.value());
      const marks = getRecordSetVersion(store, MARKS);
      const digitized = getRecordSetVersion(store, DIGITIZED);

      for (const id of new Set(ids)) {
        const record = readRecord(marks, id);

        if (!record || !canRemoveMarkAuthor(editor, record.author)) continue;
        tx.records.drop(MARKS, id);
        if (readRecord(digitized, id)) tx.records.drop(DIGITIZED, id);
      }
    }),
    /**
     * Update brush properties (`color`, `opacity`, `size`) on one or more
     * authorized, non-digitized marks in one atomic undo step. Returns updated
     * mark ids.
     */
    updateMarks: txLocate(
      false,
      (
        ids: readonly string[],
        patch: Readonly<{ brush: Partial<InkBrush> }>
      ): string[] => {
        const { brush } = patch;
        const set: Record<string, unknown> = {};
        const unset: string[] = [];

        if (brush.color !== undefined) {
          if (typeof brush.color !== 'string' || brush.color.length === 0) {
            return [];
          }
          set.color = brush.color;
        }
        if (brush.opacity !== undefined) {
          if (
            !Number.isFinite(brush.opacity) ||
            brush.opacity <= 0 ||
            brush.opacity > 1
          ) {
            return [];
          }
          set.opacity = brush.opacity;
        }
        if (brush.size !== undefined) {
          if (!Number.isFinite(brush.size) || brush.size <= 0) {
            return [];
          }
          set.size = brush.size;
        }
        if (brush.style !== undefined) {
          if (!isInkBrushStyle(brush.style)) {
            return [];
          }
          if (brush.style === 'solid') unset.push('style');
          else set.style = brush.style;
        }
        if (Object.keys(set).length === 0 && unset.length === 0) return [];

        const store = getValueRecords(tx.value());
        const marks = getRecordSetVersion(store, MARKS);
        const digitized = getRecordSetVersion(store, DIGITIZED);
        const updated: string[] = [];

        for (const id of new Set(ids)) {
          const record = readRecord(marks, id);

          if (
            !record ||
            readEffectiveDigitized(editor, digitized, id) !== undefined ||
            !canRemoveMarkAuthor(editor, record.author)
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
        const store = getValueRecords(tx.value());
        const marks = getRecordSetVersion(store, MARKS);
        const copies = getRecordSetVersion(store, COPIES);
        const digitized = getRecordSetVersion(store, DIGITIZED);
        const author = readEditorAuthor(editor);
        const created: string[] = [];

        for (const id of new Set(ids)) {
          const record = readRecord(marks, id);

          if (
            !record ||
            readEffectiveDigitized(editor, digitized, id) !== undefined ||
            !canRemoveMarkAuthor(editor, record.author)
          ) {
            continue;
          }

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
        const store = getValueRecords(tx.value());
        const marks = getRecordSetVersion(store, MARKS);
        const digitized = getRecordSetVersion(store, DIGITIZED);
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
