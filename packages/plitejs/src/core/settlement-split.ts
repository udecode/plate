import type {
  AnyEditor as Editor,
  EditorDocumentValue,
} from '../interfaces/editor';
import type { DocumentChangeStep } from './change/builder';
import {
  createInternalDocumentChange,
  DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentRootChange,
  rebaseDocumentChange,
  valueRootIndex,
  withDocumentChangeRecords,
} from './change/document-change';
import type { DocumentIndex } from './change/document-index';
import type {
  DocumentSetPropertyResolver,
  RootChange,
} from './change/root-change';
import { type JsonEditorValue, PROPERTY_SECTION_LENGTH } from './change/tokens';
import type { GridSchemaSpec } from './change/v4/grid';
import type {
  ApplyDocumentChangeOptions,
  SettlementSplit,
  TransactionSnapshot,
} from './owner-store';
import {
  getChangeValue,
  getProtectedInlineSpacerNodes,
} from './projection-index';
import { NO_RECORD_OPS } from './record-store';
import { constructCanonicalDocumentChange } from './representation';

const DROPPED_SPLIT: SettlementSplit = Object.freeze({ kind: 'dropped' });

const touchesRootLifecycle = (change: DocumentChange, edit: DocumentChange) =>
  [...edit.createRoots, ...edit.deleteRoots].some(
    (root) =>
      change.createRoots.has(root) ||
      change.deleteRoots.has(root) ||
      !!getInternalDocumentRootChange(change, root)
  );

type ChangeReach = Readonly<{
  covered: ReadonlyArray<readonly [number, number]>;
  points: readonly number[];
}>;

/**
 * Where a root change acts in its input: the token ranges it removes or
 * writes, a write covering the whole node it writes, and the points it
 * inserts at.
 */
const reachOf = (change: RootChange, document: DocumentIndex): ChangeReach => {
  const covered: Array<readonly [number, number]> = [];
  const points: number[] = [];
  let position = 0;

  for (let section = 0; section < change.sections.length; section += 2) {
    const length = change.sections[section];
    const inserted = change.sections[section + 1];

    if (inserted === PROPERTY_SECTION_LENGTH) {
      covered.push([
        position,
        document.nodeStartingAt(position)?.to ?? position + length,
      ]);
    } else if (inserted >= 0) {
      if (length > 0) covered.push([position, position + length]);
      if (inserted > 0) points.push(position);
    }
    position += length;
  }

  return { covered, points };
};

const reachesInto = (from: ChangeReach, into: ChangeReach) =>
  from.covered.some(([start, end]) =>
    into.covered.some(
      ([intoStart, intoEnd]) => start < intoEnd && intoStart < end
    )
  ) ||
  from.points.some((point) =>
    into.covered.some(([start, end]) => start < point && point < end)
  );

/**
 * Whether `edit` and the take-back act on the same content: a token both
 * remove or write, or a point one inserts at inside what the other removes
 * or writes. The transform settles such a pair by values, so the update
 * undoes as one change instead.
 */
const reachesTakeBack = (
  takeBack: DocumentChange,
  edit: DocumentChange,
  value: JsonEditorValue
) =>
  [...getInternalDocumentChangeEntries(edit)].some(([root, change]) => {
    const taken = getInternalDocumentRootChange(takeBack, root);

    if (!taken) return false;

    const document = valueRootIndex(value, root);
    const takeBackReach = reachOf(taken, document);
    const editReach = reachOf(change, document);

    return (
      reachesInto(takeBackReach, editReach) ||
      reachesInto(editReach, takeBackReach)
    );
  });

/**
 * Move the update's settlement split past `step`: an ordinary step moves the
 * take-back and joins the rest, and a settling step joins the take-back.
 */
export const advanceSettlementSplit = (
  snapshot: TransactionSnapshot,
  step: DocumentChangeStep,
  settles: ApplyDocumentChangeOptions['settles'],
  isSetValued?: DocumentSetPropertyResolver,
  gridSpec?: GridSchemaSpec | null
): SettlementSplit | undefined => {
  const split = snapshot.settlementSplit;

  if (split?.kind === 'dropped') return split;
  if (!split && !settles) return undefined;

  const preStepChange = step.change.empty
    ? snapshot.builder.change
    : snapshot.builder.changeBeforeLastStep();

  if (split && preStepChange !== split.at) return DROPPED_SPLIT;

  const { before } = step;
  let carried = split ?? {
    rest: preStepChange.invert(
      getChangeValue(snapshot.roots, snapshot.records)
    ),
    takeBack: DocumentChange.empty,
    unsettled: before,
  };
  const ordinary = (edit: DocumentChange) => {
    if (
      touchesRootLifecycle(carried.takeBack, edit) ||
      reachesTakeBack(carried.takeBack, edit, before)
    ) {
      return false;
    }

    // The take-back and the edit are two edits even where they match, so a
    // re-inserted struck leaf never takes over a leaf the update inserted.
    const rebased = rebaseDocumentChange(carried.takeBack, edit, before, {
      bindAfter: true,
      gridSpec,
      isSetValued,
      keepEqualEdits: true,
      keepRecordWrites: true,
    });

    if (rebased.kind !== 'pair') return false;

    const { a, b } = rebased;

    carried = {
      rest: b.invert(carried.unsettled).compose(carried.rest),
      takeBack: a,
      unsettled: b.apply(carried.unsettled),
    };
    return true;
  };

  if (!settles) {
    if (!ordinary(step.change)) return DROPPED_SPLIT;
  } else {
    const records = getInternalDocumentChangeRecords(step.change);
    const settled =
      settles === 'content'
        ? withDocumentChangeRecords(step.change, NO_RECORD_OPS)
        : step.change;

    if (
      settles === 'content' &&
      records.size > 0 &&
      !ordinary(
        withDocumentChangeRecords(
          createInternalDocumentChange(new Map()),
          records
        )
      )
    ) {
      return DROPPED_SPLIT;
    }
    carried = {
      ...carried,
      takeBack: settled.invert(before).compose(carried.takeBack),
    };
  }

  return { ...carried, at: snapshot.builder.change, kind: 'carried' };
};

/**
 * The update's settlement split as its commit keeps it, or `null` when the
 * draft's change left the split behind or taking the settlement back would
 * need a canonical repair, so the commit undoes as one change.
 */
export const committedSettlementSplit = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  after: EditorDocumentValue
) => {
  const split = snapshot.settlementSplit;

  if (split?.kind !== 'carried') return null;
  if (split.at !== snapshot.activeChange.change) return null;

  const { rest, takeBack } = split;
  const unsettled = takeBack.apply(after);

  if (
    !constructCanonicalDocumentChange(editor, unsettled, takeBack, {
      before: after,
      displacement: 'none',
      preserveInlineSpacersAdjacentTo: (root) =>
        getProtectedInlineSpacerNodes(editor, unsettled, root),
    }).empty
  ) {
    return null;
  }

  return { rest, takeBack };
};
