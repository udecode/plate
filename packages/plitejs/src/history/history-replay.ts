import { classifyDocumentChange } from '../core/change/builder';
import {
  DocumentChange,
  getInternalDocumentChangeClassificationEntries,
  getInternalDocumentChangeRanges,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  isUnboundV4DocumentChange,
  rebaseDocumentChange,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import type { AnyEditor, EditorDocumentValue } from '../interfaces/editor';
import type { Selection } from '../interfaces/selection';
import {
  type HistoryReplaySchema,
  historyReplaySchemaOf,
  replayTransformOptions,
} from './history-replay-schema';
import {
  isPureV4FormatChange,
  mapTextSelectionViaV4,
  splitV4FormatTail,
  tryV4HistoryRebase,
} from './history-v4-adapters';

export { historyReplaySchemaOf };

type RecordedHistoryReplay<T extends JsonEditorValue> = Readonly<{
  structure: DocumentChange;
  after: T;
  format?: DocumentChange;
  structureAfter?: T;
}>;

export type HistoryReplay<T extends JsonEditorValue = JsonEditorValue> =
  Readonly<{
    change: DocumentChange;
    direction: 'undo' | 'redo';
    /**
     * A part of a two-part step, whose letters match only by the tokens its
     * change keeps and the parents it moves whole.
     */
    exact?: 'rest' | 'unsettle';
    /** The take-back and the rest of a step whose commit settled a decision's text. */
    parts?: Readonly<{ rest: HistoryReplay<T>; unsettle: HistoryReplay<T> }>;
    record: () => RecordedHistoryReplay<T>;
    after?: T;
  }>;

/** A two-part step's take-back and rest, each from the document before it. */
export type HistoryReplayParts = Readonly<{
  rest: DocumentChange;
  unsettle: DocumentChange;
}>;

/** @internal */
export type ReplayRules = Readonly<{
  anchor: boolean;
  canRemoveEmptyParent?: boolean;
}>;

const haveDisjointTouchedRoots = (
  a: DocumentChange,
  b: DocumentChange
): boolean => {
  if (
    a.createRoots.size > 0 ||
    a.deleteRoots.size > 0 ||
    b.createRoots.size > 0 ||
    b.deleteRoots.size > 0 ||
    getInternalDocumentChangeRecords(a).size > 0 ||
    getInternalDocumentChangeRecords(b).size > 0 ||
    isUnboundV4DocumentChange(a) ||
    isUnboundV4DocumentChange(b)
  ) {
    return false;
  }

  const aRoots = new Set(getInternalDocumentChangeRootKeys(a));

  if (aRoots.size === 0) return false;
  const bRoots = getInternalDocumentChangeRootKeys(b);

  if (bRoots.length === 0) return false;

  return bRoots.every((root) => !aRoots.has(root));
};

const rebaseForReplay = (
  schema: HistoryReplaySchema,
  edit: DocumentChange,
  editAfter: JsonEditorValue,
  step: DocumentChange,
  stepAfter: JsonEditorValue,
  base: JsonEditorValue,
  anchor: boolean,
  exact = false
): Readonly<{ a: DocumentChange; b: DocumentChange }> => {
  const res = rebaseDocumentChange(edit, step, base, {
    ...replayTransformOptions(schema, { anchor }),
    aAfter: editAfter,
    bAfter: stepAfter,
    bindAfter: true,
    ...(exact ? { exact: true } : {}),
    policy: 'replay',
  });

  if (res.kind === 'pair') return { a: res.a, b: res.b };
  if (res.kind === 'root-lifecycle') {
    throw new Error(
      `Cannot transform concurrent root lifecycle changes for ${res.root}.`
    );
  }
  if (res.kind === 'record') {
    throw new Error('Cannot transform concurrent record changes.');
  }
  if (
    res.kind === 'v4-escalation' &&
    res.reason === 'move-conflict' &&
    haveDisjointTouchedRoots(edit, step)
  ) {
    return { a: edit, b: step };
  }

  return {
    a: step.invert(base).compose(edit, stepAfter),
    b: DocumentChange.empty,
  };
};

export const recordHistoryReplay = <T extends JsonEditorValue>(
  schema: HistoryReplaySchema,
  base: T,
  change: DocumentChange,
  direction: 'undo' | 'redo',
  {
    after,
    parts,
  }: Readonly<{
    after?: T;
    parts?: HistoryReplayParts;
  }> = {}
): HistoryReplay<T> => {
  if (parts) {
    const unsettle = recordPart(
      schema,
      base,
      parts.unsettle,
      direction,
      'unsettle'
    );

    return pairedReplay(
      change,
      direction,
      unsettle,
      recordPart(schema, unsettle.record().after, parts.rest, direction, 'rest')
    );
  }

  let recorded: RecordedHistoryReplay<T> | undefined;
  const known = after ? { after } : {};

  return {
    change,
    direction,
    ...known,
    record: () => (recorded ??= recordReplay(schema, base, change, known)),
  };
};

const recordPart = <T extends JsonEditorValue>(
  schema: HistoryReplaySchema,
  base: T,
  change: DocumentChange,
  direction: 'undo' | 'redo',
  exact: 'rest' | 'unsettle'
): HistoryReplay<T> => {
  const part = classifyDocumentChange(base, change.apply(base), change);
  let recorded: RecordedHistoryReplay<T> | undefined;

  return {
    change: part,
    direction,
    exact,
    record: () =>
      (recorded ??= recordReplay(schema, base, part, {
        exact: exact === 'rest',
      })),
  };
};

const pairedReplay = <T extends JsonEditorValue>(
  change: DocumentChange,
  direction: 'undo' | 'redo',
  unsettle: HistoryReplay<T>,
  rest: HistoryReplay<T>
): HistoryReplay<T> => ({
  change,
  direction,
  parts: { rest, unsettle },
  record: () => ({
    after: rest.record().after,
    structure: change,
  }),
});

const recordReplay = <T extends JsonEditorValue>(
  schema: HistoryReplaySchema,
  base: T,
  change: DocumentChange,
  known: Readonly<{
    after?: T;
    exact?: boolean;
    maybeFormatted?: boolean;
  }> = {}
): RecordedHistoryReplay<T> => {
  const after = known.after ?? change.apply(base);
  const split = known.exact
    ? splitV4FormatTail(
        base,
        change,
        after,
        schema.isSetValued,
        known.maybeFormatted === true || known.exact
      )
    : null;
  const structure = split ? split.structure : change;
  const structureAfter = split ? split.structureAfter : after;

  return {
    after,
    ...(split ? { format: split.format, structureAfter } : {}),
    structure,
  };
};

const composeRepair = (change: DocumentChange, repair: DocumentChange) =>
  repair.empty ? change : change.compose(repair);

type HistoryMapping<T extends JsonEditorValue> = Readonly<{
  absorbDeleted?: true;
  after: T;
  change: DocumentChange;
  isRestore?: true;
  textOnly: boolean;
}>;

/**
 * Map a step through an outside edit from its base. A two-part step maps its
 * take-back first, then its rest through what is left of the edit.
 */
export const mapHistoryReplay = <T extends JsonEditorValue>(
  schema: HistoryReplaySchema,
  replay: HistoryReplay<T>,
  base: T,
  mapping: HistoryMapping<T>,
  rules: ReplayRules
): Readonly<{
  replay: HistoryReplay<T>;
  rest: DocumentChange;
}> => mapReplay(schema, replay, base, mapping, rules);

const mapReplay = <T extends JsonEditorValue>(
  schema: HistoryReplaySchema,
  replay: HistoryReplay<T>,
  base: T,
  mapping: HistoryMapping<T>,
  rules: ReplayRules
): Readonly<{
  replay: HistoryReplay<T>;
  rest: DocumentChange;
}> => {
  if (!replay.parts) return mapOneReplay(schema, replay, base, mapping, rules);

  const partRules = { ...rules, anchor: false };
  const unsettle = mapOneReplay(
    schema,
    replay.parts.unsettle,
    base,
    mapping,
    partRules
  );
  const rest = mapOneReplay(
    schema,
    replay.parts.rest,
    replay.parts.unsettle.record().after,
    {
      after: unsettle.replay.record().after,
      change: unsettle.rest,
      textOnly: false,
    },
    partRules
  );

  return {
    replay: pairedReplay(
      unsettle.replay.change.compose(rest.replay.change),
      replay.direction,
      unsettle.replay,
      rest.replay
    ),
    rest: rest.rest,
  };
};

const rangesApart = (step: DocumentChange, delivered: DocumentChange) =>
  step.createRoots.size === 0 &&
  step.deleteRoots.size === 0 &&
  getInternalDocumentChangeRecords(step).size === 0 &&
  [...getInternalDocumentChangeClassificationEntries(step)].every(
    ([root, kind]) => {
      if (
        !kind.text ||
        kind.properties ||
        kind.structure ||
        delivered.createRoots.has(root) ||
        delivered.deleteRoots.has(root)
      ) {
        return false;
      }

      const theirs = getInternalDocumentChangeRanges(delivered, root);

      return getInternalDocumentChangeRanges(step, root).every(([from, to]) =>
        theirs.every(([theirFrom, theirTo]) => to < theirFrom || theirTo < from)
      );
    }
  );

export const keepsUndoThrough = <T extends JsonEditorValue>(
  schema: HistoryReplaySchema,
  replay: HistoryReplay<T>,
  base: T,
  mapping: HistoryMapping<T>
) => {
  if (
    replay.direction !== 'undo' ||
    replay.after === undefined ||
    replay.exact ||
    replay.parts
  ) {
    return false;
  }

  if (rangesApart(replay.change, mapping.change)) return true;

  const recorded = replay.record();

  try {
    const v4 = tryV4HistoryRebase(
      schema,
      base,
      mapping.change,
      mapping.after,
      replay.change,
      recorded.after
    );

    if (v4) return !v4.b.empty;

    return !rebaseForReplay(
      schema,
      mapping.change,
      mapping.after,
      recorded.structure,
      recorded.structureAfter ?? recorded.after,
      base,
      false
    ).b.empty;
  } catch {
    return false;
  }
};

const mapOneReplay = <T extends JsonEditorValue>(
  schema: HistoryReplaySchema,
  replay: HistoryReplay<T>,
  base: T,
  mapping: HistoryMapping<T>,
  rules: ReplayRules
): Readonly<{
  replay: HistoryReplay<T>;
  rest: DocumentChange;
}> => {
  const { exact } = replay;
  const anchor = rules.anchor && replay.direction === 'redo' && !exact;
  const asReplay = (
    change: DocumentChange,
    record: () => RecordedHistoryReplay<T>
  ): HistoryReplay<T> => {
    if (!exact) return { change, direction: replay.direction, record };

    const part = classifyDocumentChange(mapping.after, record().after, change);

    return { change: part, direction: replay.direction, exact, record };
  };
  const recorded = replay.record();
  const structureAfter = recorded.structureAfter ?? recorded.after;
  const pureFormat =
    anchor || exact === 'rest'
      ? isPureV4FormatChange(
          base,
          replay.change,
          recorded.after,
          schema.isSetValued,
          anchor && !exact
        )
      : false;
  const v4Mapped =
    (!anchor || pureFormat) && (!exact || (exact === 'rest' && pureFormat))
      ? tryV4HistoryRebase(
          schema,
          base,
          mapping.change,
          mapping.after,
          replay.change,
          recorded.after,
          Boolean(exact),
          rules.canRemoveEmptyParent === true,
          mapping.absorbDeleted && replay.direction === 'undo',
          mapping.isRestore === true && replay.direction === 'undo'
        )
      : null;

  const transformed =
    v4Mapped ??
    rebaseForReplay(
      schema,
      mapping.change,
      mapping.after,
      recorded.structure,
      structureAfter,
      base,
      anchor,
      exact === 'rest'
    );
  const mappedStructureAfter = transformed.b.apply(mapping.after);

  let mappedB = transformed.b;
  let mappedA = transformed.a;
  let mappedAfter = mappedStructureAfter;

  if (exact === 'rest' && recorded.format) {
    const structRepair = schema.repairCanonical(
      mapping.after,
      transformed.b,
      mappedStructureAfter
    );
    const repairedStructB = composeRepair(transformed.b, structRepair);
    const repairedStructA = composeRepair(transformed.a, structRepair);
    const repairedStructAfter = structRepair.empty
      ? mappedStructureAfter
      : structRepair.apply(mappedStructureAfter);
    const fmtTransformed =
      tryV4HistoryRebase(
        schema,
        structureAfter,
        repairedStructA,
        repairedStructAfter,
        recorded.format,
        recorded.after
      ) ??
      rebaseForReplay(
        schema,
        repairedStructA,
        repairedStructAfter,
        recorded.format,
        recorded.after,
        structureAfter,
        anchor
      );

    mappedB = repairedStructB.compose(fmtTransformed.b);
    mappedA = fmtTransformed.a;
    mappedAfter = fmtTransformed.b.apply(repairedStructAfter);
  }

  const repair = schema.repairCanonical(mapping.after, mappedB, mappedAfter);
  const change = composeRepair(mappedB, repair);
  const after = repair.empty ? mappedAfter : repair.apply(mappedAfter);
  const rest = composeRepair(mappedA, repair);
  const mapped = asReplay(change, () =>
    recordReplay(schema, mapping.after, change, {
      after,
      exact: exact === 'rest',
      maybeFormatted: Boolean(exact === 'rest' && recorded.format),
    })
  );

  return {
    replay: { ...mapped, after },
    rest,
  };
};

export const mapHistorySelection = (
  editor: AnyEditor,
  selection: Selection,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  root: string,
  exact = false
): Selection =>
  mapTextSelectionViaV4(editor, selection, change, before, after, root, exact);
