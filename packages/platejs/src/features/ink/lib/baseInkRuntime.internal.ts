import {
  nodeText,
  pathCompare,
  childrenGet,
  historySnapshot,
  nodesBlocks,
  nodesById,
  nodesGet,
  recordDelete,
  recordPatch,
  recordSet,
  valueGet,
} from '../../../core';
import { recordInkDigitization } from '../../../core/ink-admission';
import {
  inkNanoid as nanoid,
  type Editor,
  type EditorCoreStateView,
  getRecordSetVersion,
  getValueRecords,
  type InkSchemaLike,
  readEditorAuthor,
  readRecord,
  readShownElementById,
  readShownRecords,
  type RecordSetVersion,
  type RuntimeAnyEditor,
  type Transaction,
} from '../headlessCompat.internal';
import type {
  InkBrush,
  InkCopy,
  InkCopyPlace,
  InkDigitizedMeta,
  InkDocumentSvgOptions,
  InkMark,
  InkMarkBlock,
  InkMarkInput,
  InkPassage,
  InkPassageMark,
  InkRoundRecord,
  InkRoundStatus,
  InkSample,
  InkStrokeTextBinding,
  InkStrokeTextBindingInput,
  InkStrokeTextMode,
  InkSubmitRoundOptions,
} from '../types';
import {
  marginLineSpanOf,
  matchMarginBlock,
  matchMarkBlock,
} from './inkAnchor.internal';
import { clusterPassageMarks } from './inkCluster.internal';
import {
  canRemoveMarkAuthor,
  COPIES,
  copiesOf,
  copyIn,
  DIGITIZED,
  encodeMark,
  encodeSamples,
  isVoidOrObjectBlock,
  MARKS,
  markIn,
  normalizeDigitizedMeta,
  parseInkBrushPatch,
  pruneUnreferencedCopies,
  readEffectiveDigitized,
  recordSetIds,
  ROUNDS,
  roundSample,
  type SavedRecord,
  stringListOf,
  writeEncodedMark,
} from './inkCodec.internal';
import {
  INK_VOID,
  inkHolds,
  inkPassageWords,
  inkText,
  lineOf,
  lineStart,
} from './inkMatch.internal';
import {
  byMark,
  readInkIndexedMark,
  readInkLiveMarks,
  readInkMarks,
  readInkPlace,
  readInkShownMarks,
} from './inkPlaces.internal';
import { classifyInkMark } from './inkReflow.internal';
import {
  INK_STROKE_TEXT_RECORD_SET,
  isInkStrokeBlobUri,
  readStrokeTextBinding,
  readStrokeTextBindings,
  readStrokeTextRecordIdsByBlock,
} from './inkStrokeText.internal';
import {
  overlayInkOnStaticHtmlFor,
  renderInkDocumentPassagesFor,
  renderInkDocumentSvgFor,
  renderInkPassageSvgFor,
} from './inkSvg.internal';

const encodeTxMark = (
  tx: Transaction,
  input: InkMarkInput,
  author: string
) => ({
  encoded: encodeMark(input, author, (block, text) => {
    if (text.length > 0 && !text.includes(INK_VOID)) return undefined;

    const holder = nodesById(tx, block);
    const now = holder ? inkText(tx.schema, holder.node) : undefined;

    return now?.text === text ? now.voids : undefined;
  }),
  points: encodeSamples(input.samples),
});

export const addedInkSteps = new WeakSet<object>();

const addTxMark = (
  tx: Transaction,
  editor: RuntimeAnyEditor,
  input: InkMarkInput
): string => {
  const { encoded, points } = encodeTxMark(tx, input, readEditorAuthor(editor));
  const id = `m_${nanoid()}`;

  const start = editor.state.readOnly ? tx.steps.length : undefined;
  writeEncodedMark(tx, id, encoded, points, false);
  if (start !== undefined) {
    for (const step of tx.steps.slice(start)) addedInkSteps.add(step);
  }

  return id;
};

const readTxInkSets = (tx: Transaction) => {
  const store = getValueRecords(tx.getValue());

  return {
    copies: getRecordSetVersion(store, COPIES),
    digitized: getRecordSetVersion(store, DIGITIZED),
    marks: getRecordSetVersion(store, MARKS),
    rounds: getRecordSetVersion(store, ROUNDS),
  };
};

const canMutateLiveMark = (
  editor: RuntimeAnyEditor,
  digitized: RecordSetVersion,
  id: string,
  record: SavedRecord | undefined
): record is SavedRecord =>
  record !== undefined &&
  canRemoveMarkAuthor(editor, record.author) &&
  readEffectiveDigitized(editor, digitized, id) === undefined;

const decodeRoundRecord = (
  id: string,
  record: SavedRecord | undefined,
  isDigitized: (markId: string) => boolean,
  marks: RecordSetVersion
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

const liveWindow = (
  text: string,
  rawLo: number,
  rawHi: number
): readonly [number, number] => {
  if (text.length <= 400) return [0, text.length];

  let lo = Math.max(0, rawLo - 160);
  let hi = Math.min(text.length, rawHi + 160);

  while (lo > 0 && !/\s/u.test(text[lo - 1])) lo -= 1;
  while (hi < text.length && !/\s/u.test(text[hi])) hi += 1;

  return [lo, hi];
};

type PassageEntry = Readonly<{
  block: InkMarkBlock;
  copy: InkCopy;
  hi: number;
  lo: number;
  mark: InkMark;
  run: Readonly<{ end: number; start: number }> | null;
}>;

const buildPassage = (
  editor: RuntimeAnyEditor,
  digitizedSet: RecordSetVersion,
  markById: ReadonlyMap<string, InkMark>,
  copy: (id: string) => InkCopy | undefined,
  blockId: string,
  copyId: string,
  start: number,
  text: string,
  entries: ReadonlyArray<Omit<PassageEntry, 'hi' | 'lo'>>
): InkPassage => {
  const words = text.length > 0 ? inkPassageWords(text, start) : [];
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
        const meta = readEffectiveDigitized(editor, digitizedSet, mark.id);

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

  return {
    block: blockId,
    clusters: clusterPassageMarks(passageMarks, markById, blockId, copy),
    copy: copyId,
    marks: passageMarks,
    start,
    text,
    words,
  };
};

export const createBaseInkRead = (editor: Editor) => {
  const version = (set: string) =>
    getRecordSetVersion(readShownRecords(editor), set);
  const copy = (id: string) => copyIn(version(COPIES), id);
  const getState = (): EditorCoreStateView => ({
    nodes: {
      blocks: (options?: any) => nodesBlocks(editor, options),
      byId: (id: string) => nodesById(editor, id) ?? undefined,
      children: (root?: string) => childrenGet(editor, root),
      get: (target: any, options?: any) => nodesGet(editor, target, options),
    },
    schema: editor.state.schema,
    value: () => valueGet(editor),
  });
  const getPlaceRead = () => ({ copy, editor, state: getState() });

  const read = {
    canRemoveMark: (id: string): boolean => {
      const record = readRecord(version(MARKS), id);

      return record !== undefined && canRemoveMarkAuthor(editor, record.author);
    },
    copy,
    digitized: (id: string): InkDigitizedMeta | undefined =>
      readEffectiveDigitized(editor, version(DIGITIZED), id),
    documentPassagesExport: (options?: InkDocumentSvgOptions) =>
      renderInkDocumentPassagesFor(editor, read, options),
    documentSvg: (options?: InkDocumentSvgOptions): string | null =>
      renderInkDocumentSvgFor(editor, read, options),
    liveMarks: (): readonly InkMark[] =>
      readInkLiveMarks({ ...getPlaceRead(), marks: read.shownMarks }),
    mark: (id: string): InkMark | undefined => {
      const record = readRecord(version(MARKS), id);

      return record && markIn(id, record, version(COPIES));
    },
    marks: (): readonly InkMark[] =>
      readInkMarks(version(MARKS), version(COPIES)),
    overlayStaticHtml: (
      html: string,
      options?: InkDocumentSvgOptions
    ): string => overlayInkOnStaticHtmlFor(html, editor, read, options),
    passages: (ids: readonly string[]): readonly InkPassage[] => {
      const placeRead = getPlaceRead();
      const markById = new Map<string, InkMark>();
      const byBlock = new Map<
        string,
        Array<{ block: InkMarkBlock; copy: InkCopy; mark: InkMark }>
      >();

      for (const id of new Set(ids)) {
        const mark = read.mark(id);
        const indexed = mark && readInkIndexedMark(placeRead, mark);

        if (!mark || !indexed?.aligned) continue;
        markById.set(mark.id, mark);
        for (let i = 0; i < mark.blocks.length; i += 1) {
          const saved = indexed.copies[i];

          if (!saved) continue;
          let bucket = byBlock.get(saved.block);

          if (!bucket) byBlock.set(saved.block, (bucket = []));
          bucket.push({ block: mark.blocks[i], copy: saved, mark });
        }
      }

      const out: Array<{
        passage: InkPassage;
        path: readonly number[] | undefined;
      }> = [];
      const digitizedSet = version(DIGITIZED);
      const schema = editor.state.schema as InkSchemaLike;

      for (const [blockId, items] of byBlock) {
        const holder = readShownElementById(editor, blockId);

        if (!holder) continue;

        const { path } = holder;

        if (
          items.every((item) => item.copy.lines.length === 0) &&
          isVoidOrObjectBlock(schema, holder.node)
        ) {
          out.push({
            passage: buildPassage(
              editor,
              digitizedSet,
              markById,
              copy,
              blockId,
              items[0].copy.id,
              0,
              '',
              items.map((item) => ({ ...item, run: null }))
            ),
            path,
          });
          continue;
        }

        const now = inkText(schema, holder.node);
        const exactSingleCopy =
          new Set(items.map((item) => item.copy.id)).size === 1 &&
          inkHolds(items[0].copy, now);
        const entries: PassageEntry[] = [];

        for (const { block, copy: saved, mark } of items) {
          if (exactSingleCopy) {
            const lastLine = saved.lines.length - 1;
            const spans =
              block.runs.length === 0
                ? [
                    {
                      run: null,
                      span: marginLineSpanOf(saved.lines, mark, block.top),
                    },
                  ]
                : block.runs.map((run) => {
                    const from = lineOf(saved.lines, run.start);

                    return {
                      run,
                      span: [
                        from,
                        run.end > run.start
                          ? lineOf(saved.lines, run.end - 1)
                          : from,
                      ] as const,
                    };
                  });

            for (const {
              run,
              span: [from, to],
            } of spans) {
              entries.push({
                block,
                copy: saved,
                hi: Math.min(lastLine, to + 1),
                lo: Math.max(0, from - 1),
                mark,
                run,
              });
            }
          } else if (mark.margin) {
            const anchor = matchMarginBlock(saved, block, mark, now);
            const [lo, hi] = liveWindow(
              now.text,
              anchor.liveStart ?? 0,
              anchor.liveEnd ?? now.text.length
            );

            entries.push({ block, copy: saved, hi, lo, mark, run: null });
          } else {
            const matched = matchMarkBlock(saved, block, now);

            if (matched.kind === 'changed') continue;
            for (const run of matched.runs) {
              const [lo, hi] = liveWindow(now.text, run.start, run.end);

              entries.push({
                block,
                copy: saved,
                hi,
                lo,
                mark,
                run: { end: run.end, start: run.start },
              });
            }
          }
        }

        const saved = items[0].copy;

        for (const group of mergeIntervalGroups(entries)) {
          const start = exactSingleCopy
            ? lineStart(saved.lines, group.lo)
            : group.lo;
          const end = exactSingleCopy ? saved.lines[group.hi].end : group.hi;
          const text = (exactSingleCopy ? saved.text : now.text).slice(
            start,
            end
          );

          out.push({
            passage: buildPassage(
              editor,
              digitizedSet,
              markById,
              copy,
              blockId,
              exactSingleCopy ? saved.id : group.entries[0].copy.id,
              start,
              text,
              group.entries
            ),
            path,
          });
        }
      }

      out.sort((a, b) => {
        if (a.path && b.path) {
          const cmp = pathCompare(a.path, b.path);

          if (cmp !== 0) return cmp;
        } else if (a.path || b.path) {
          return a.path ? -1 : 1;
        }

        return (
          a.passage.start - b.passage.start ||
          (a.passage.copy < b.passage.copy
            ? -1
            : a.passage.copy > b.passage.copy
              ? 1
              : 0)
        );
      });

      return out.map(({ passage }) => passage);
    },
    place: (copyId: string): InkCopyPlace | undefined =>
      readInkPlace(getPlaceRead(), copyId),
    renderPassageSvg: (passage: InkPassage, options?: any) =>
      renderInkPassageSvgFor(editor, read, passage, options),
    round: (id: string): InkRoundRecord | undefined => {
      const digitized = version(DIGITIZED);

      return decodeRoundRecord(
        id,
        readRecord(version(ROUNDS), id),
        (markId) =>
          readEffectiveDigitized(editor, digitized, markId) !== undefined,
        version(MARKS)
      );
    },
    rounds: (): readonly InkRoundRecord[] => {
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
    shownMarks: (): readonly InkMark[] =>
      readInkShownMarks(
        getPlaceRead(),
        version(MARKS),
        version(COPIES),
        version(DIGITIZED)
      ),
    strokeText: (blockId: string): InkStrokeTextBinding | null =>
      readStrokeTextBinding(editor, blockId),
    strokeTexts: (): readonly InkStrokeTextBinding[] =>
      readStrokeTextBindings(editor),
  };

  return read;
};

const createBaseInkTxMethods = (
  editor: RuntimeAnyEditor,
  runInTx: <T>(fn: (tx: Transaction) => T) => T
) => ({
  add: (input: InkMarkInput): string =>
    runInTx((tx) => addTxMark(tx, editor, input)),
  bindStrokeText: (input: InkStrokeTextBindingInput): string =>
    runInTx((tx) => {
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

      const entry = nodesById(tx, input.blockId);

      if (!entry) {
        throw new Error(
          `bindStrokeText could not find block "${input.blockId}".`
        );
      }

      const textSnapshot = input.textSnapshot ?? nodeText(entry.node);
      const id = input.id ?? input.blockId;

      recordSet(tx, INK_STROKE_TEXT_RECORD_SET, id, {
        blockId: input.blockId,
        blobUri: input.blobUri,
        endMs: input.endMs,
        mode: input.mode ?? 'stroke',
        startMs: input.startMs,
        textSnapshot,
      });

      return id;
    }),
  dropDigitized: (ids?: readonly string[]): string[] =>
    runInTx((tx) => {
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
        recordDelete(tx, MARKS, id);
        recordDelete(tx, DIGITIZED, id);
      }
      pruneUnreferencedCopies(tx, candidateCopies);
      for (const roundId of staleRounds) {
        recordDelete(tx, ROUNDS, roundId);
      }

      return toDrop;
    }),
  duplicateMarks: (
    ids: readonly string[],
    offset: Readonly<{ dx?: number; dy?: number }> = {}
  ): string[] =>
    runInTx((tx) => {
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

        recordSet(tx, MARKS, nextId, {
          ...record,
          at: Date.now(),
          author,
          points: encodeSamples(shiftedSamples),
        });
        created.push(nextId);
      }

      return created;
    }),
  reanchor: (
    entries: ReadonlyArray<Readonly<{ id: string; input: InkMarkInput }>>
  ): string[] =>
    runInTx((tx) => {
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
          !input.blocks.every((block) => nodesById(tx, block.block))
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
        const { encoded, points } = encodeTxMark(tx, { ...input, at }, author);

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

      if (supersededCopies.size > 0) {
        const { undos, redos } = historySnapshot(editor);
        if (!undos.length && !redos.length) {
          pruneUnreferencedCopies(tx, supersededCopies);
        }
      }

      return updated;
    }),
  remove: (ids: readonly string[]): void => {
    runInTx((tx) => {
      const { digitized, marks } = readTxInkSets(tx);

      for (const id of new Set(ids)) {
        const record = readRecord(marks, id);

        if (!record || !canRemoveMarkAuthor(editor, record.author)) continue;
        recordDelete(tx, MARKS, id);
        if (readRecord(digitized, id)) recordDelete(tx, DIGITIZED, id);
      }
    });
  },
  setDigitized: (
    ids: readonly string[],
    value: boolean | InkDigitizedMeta
  ): void => {
    runInTx((tx) => {
      const { digitized, marks } = readTxInkSets(tx);
      const metaPayload =
        typeof value === 'object' && value !== null
          ? normalizeDigitizedMeta(value)
          : null;

      for (const id of new Set(ids)) {
        if (!readRecord(marks, id)) continue;
        const has = readRecord(digitized, id) !== undefined;

        if (metaPayload !== null) {
          recordSet(tx, DIGITIZED, id, metaPayload);
          recordInkDigitization(tx.getValue(), id);
        } else if (value === true) {
          if (
            !has ||
            readEffectiveDigitized(editor, digitized, id) === undefined
          ) {
            recordSet(tx, DIGITIZED, id, {});
          }
        } else if (value === false && has) {
          recordDelete(tx, DIGITIZED, id);
        }
      }
    });
  },
  setStrokeTextMode: (blockId: string, mode: InkStrokeTextMode): boolean =>
    runInTx((tx) => {
      const store = getValueRecords(tx.getValue());
      const set = getRecordSetVersion(store, INK_STROKE_TEXT_RECORD_SET);
      const ids = readStrokeTextRecordIdsByBlock(set, blockId);
      const recordId = ids[0];

      if (!recordId) return false;

      recordPatch(tx, INK_STROKE_TEXT_RECORD_SET, recordId, {
        set: { mode },
      });

      return true;
    }),
  submitRound: (
    markIds?: readonly string[],
    options?: InkSubmitRoundOptions
  ): InkRoundRecord | null =>
    runInTx((tx) => {
      const status: 'approved' | 'pending' =
        options?.status === 'approved' ? 'approved' : 'pending';
      const store = getValueRecords(tx.getValue());
      const marks = getRecordSetVersion(store, MARKS);
      const validMarkIds = [...new Set(markIds)].filter(
        (id) => readRecord(marks, id) !== undefined
      );

      if (status === 'pending' && validMarkIds.length === 0) return null;

      const author = readEditorAuthor(editor);
      const submittedAt = Date.now();
      const id = `r_${nanoid()}`;

      recordSet(tx, ROUNDS, id, {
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
    }),
  unbindStrokeText: (blockId: string): boolean =>
    runInTx((tx) => {
      const store = getValueRecords(tx.getValue());
      const set = getRecordSetVersion(store, INK_STROKE_TEXT_RECORD_SET);
      const ids = readStrokeTextRecordIdsByBlock(set, blockId);

      if (ids.length === 0) return false;
      for (const id of ids) recordDelete(tx, INK_STROKE_TEXT_RECORD_SET, id);

      return true;
    }),
  updateMarks: (
    ids: readonly string[],
    patch: Readonly<{ brush: Partial<InkBrush> }>
  ): string[] =>
    runInTx((tx) => {
      const parsed = parseInkBrushPatch(patch.brush);

      if (!parsed) return [];

      const { set, unset } = parsed;
      const { digitized, marks } = readTxInkSets(tx);
      const updated: string[] = [];

      for (const id of new Set(ids)) {
        if (!canMutateLiveMark(editor, digitized, id, readRecord(marks, id))) {
          continue;
        }
        recordPatch(tx, MARKS, id, {
          ...(Object.keys(set).length > 0 ? { set } : {}),
          ...(unset.length > 0 ? { unset } : {}),
        });
        updated.push(id);
      }

      return updated;
    }),
});

export const createBaseInkUpdate = (
  editor: RuntimeAnyEditor,
  tx: Transaction
) => createBaseInkTxMethods(editor, (fn) => fn(tx));
