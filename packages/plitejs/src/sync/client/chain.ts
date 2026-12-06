import {
  type ConflictRecords,
  DocumentChange,
  type DocumentChangeJson,
  getInternalDocumentChangeRecords,
  getV4Steps,
  rebaseDocumentChange,
  unequalRecordPuts,
  valueRootIndex,
  documentChangeBetween,
} from '../../core/change/document-change';
import { withInternalDocumentChangeStepFirstAt } from '../../core/change/replay-step-order';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import { applyV4Steps, elementStreamLength } from '../../core/change/v4/apply';
import {
  collectRepairIdsFromSteps,
  type GridSchemaSpec,
  remapRepairIdsInSteps,
} from '../../core/change/v4/grid';
import type { V4Step } from '../../core/change/v4/types';
import { withoutRepairOrphans } from '../../core/document-admission';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import { SYNC_REBASE, type SyncRebaseOptions, sameDocument } from '../protocol';
import { MOVED } from './decision';
import {
  type BatchOrigin,
  conflictOn,
  type KeptReason,
  provenanceOf,
  type SavedBatch,
} from './outbox';
import {
  appendRelevantSince,
  createScopedOrigin,
  keptOriginPast,
  scopeKeptOrigin,
} from './scoped-origin';

export const frameChangeOf = (frame: string) =>
  DocumentChange.fromJSON(JSON.parse(frame).change);

export type ShownBatch = Extract<SavedBatch, { state: 'saved' | 'sent' }>;

export const isShown = (batch: SavedBatch): batch is ShownBatch =>
  batch.state === 'saved' || batch.state === 'sent';

export const shownValue = (
  confirmed: JsonEditorValue,
  batches: readonly SavedBatch[]
) =>
  batches
    .filter(isShown)
    .reduce(
      (value, batch) => DocumentChange.fromJSON(batch.change).apply(value),
      confirmed
    );

/** What a shown batch becomes when it leaves the chain. */
export const leaving = (
  batch: ShownBatch,
  before: JsonEditorValue | undefined,
  reason: KeptReason | null,
  records?: ConflictRecords,
  gap = false,
  keepFullBefore = false
): SavedBatch => {
  const keeps = batch.state === 'saved' || reason !== null;
  const baseOrigin =
    keepFullBefore && before !== undefined
      ? createScopedOrigin(before, batch.change, true)
      : (batch.origin ??
        (before &&
          createScopedOrigin(
            before,
            batch.change,
            batch.decision !== null && !keeps
          )));
  const gapped =
    baseOrigin && gap ? { ...baseOrigin, gap: true as const } : baseOrigin;
  const origin = gapped && keeps ? scopeKeptOrigin(gapped) : gapped;
  const withOrigin = origin ? { origin } : {};

  if (batch.state === 'sent') {
    return reason
      ? {
          ...provenanceOf(batch),
          change: batch.change,
          frame: batch.frame,
          ...withOrigin,
          reason,
          state: 'kept',
        }
      : {
          ...provenanceOf(batch),
          frame: batch.frame,
          ...withOrigin,
          ...(records ? { records } : {}),
          state: 'withheld',
        };
  }

  return {
    ...provenanceOf(batch),
    change: batch.change,
    ...withOrigin,
    reason: reason ?? conflictOn(records),
    state: 'kept',
  };
};

const stepOf = (batch: SavedBatch) => batch.decision?.step ?? null;

export const batchToTakeBack = (
  batches: readonly SavedBatch[],
  step: string
) => {
  const latest = batches.findLast((batch) => stepOf(batch) === step);

  return latest?.decision?.step && !latest.decision.superseded ? latest : null;
};

export const superseded = (
  tail: readonly SavedBatch[],
  settled: SavedBatch
): SavedBatch[] => {
  const step = stepOf(settled);

  return tail.flatMap((batch) =>
    step !== null &&
    batch.state === 'kept' &&
    batch.seq < settled.seq &&
    batch.decision?.step === step &&
    !batch.decision.superseded
      ? [{ ...batch, decision: { ...batch.decision, superseded: true } }]
      : []
  );
};

const mergedBetween = (
  batches: readonly SavedBatch[],
  step: string | null,
  from: number,
  to: number
) =>
  step === null
    ? []
    : batches.filter(
        (other) =>
          other.mergedInto === step && other.seq > from && other.seq < to
      );

export const takeBackGroups = (batches: readonly SavedBatch[]) => {
  const bySeq = new Map(batches.map((batch) => [batch.seq, batch]));
  const groups = new Map<number, number>();

  for (const batch of batches.toReversed()) {
    if (
      batch.state !== 'saved' ||
      batch.takesBackSeq === undefined ||
      groups.has(batch.seq)
    ) {
      continue;
    }

    const target = bySeq.get(batch.takesBackSeq);

    if (!target) continue;

    const group = [
      target,
      ...mergedBetween(batches, stepOf(target), target.seq, batch.seq),
      batch,
    ];

    if (
      group.every(
        (member) => member.state === 'saved' && !groups.has(member.seq)
      )
    ) {
      for (const member of group) groups.set(member.seq, batch.seq);
    }
  }

  return groups;
};

export type KeepAs = (batch: SavedBatch) => KeptReason | null;

/**
 * A shown batch after `carried` moved the document it applies at: the batch
 * rebuilt there, a reason to keep it, or null to rebase it.
 */
export type CrossAs = (
  batch: ShownBatch,
  before: JsonEditorValue,
  carried: DocumentChange
) => KeptReason | ShownBatch | null;

export const shownAt = (
  batches: readonly SavedBatch[],
  at: JsonEditorValue
) => {
  const positions = new Map<number, JsonEditorValue>();
  let before: JsonEditorValue | undefined = at;

  for (const batch of batches) {
    if (!isShown(batch) || !before) continue;
    positions.set(batch.seq, before);
    try {
      before = DocumentChange.fromJSON(batch.change).apply(before);
    } catch {
      before = undefined;
    }
  }

  return positions;
};

export const withdrawn = (
  batches: readonly SavedBatch[],
  at: JsonEditorValue,
  keepAs: KeepAs = () => null
) => {
  const positions = shownAt(batches, at);

  return batches.map((batch) =>
    isShown(batch)
      ? leaving(batch, positions.get(batch.seq), keepAs(batch))
      : batch
  );
};

export type Fits = (before: JsonEditorValue, change: DocumentChange) => boolean;

const INVALID: KeptReason = { kind: 'invalid' };

const crossedRecords = (
  own: DocumentChange,
  entry: DocumentChange,
  held: ConflictRecords = []
) => {
  const added = unequalRecordPuts(entry, own).filter(
    ({ id, set }) =>
      !held.some((record) => record.id === id && record.set === set)
  );

  return added.length > 0 ? [...held, ...added] : null;
};

const withConflictsOfLaterEntry = (
  batch: SavedBatch,
  entry: DocumentChange
): SavedBatch => {
  if (batch.state === 'withheld') {
    const records = crossedRecords(
      frameChangeOf(batch.frame),
      entry,
      batch.records
    );

    return records ? { ...batch, records } : batch;
  }
  if (batch.state === 'kept' && batch.reason.kind === 'conflict') {
    const records = crossedRecords(
      DocumentChange.fromJSON(batch.change),
      entry,
      batch.reason.records
    );

    return records ? { ...batch, reason: conflictOn(records) } : batch;
  }

  return batch;
};

export const withConflictsOfTeammate = (
  batches: readonly SavedBatch[],
  entry: DocumentChange
) =>
  getInternalDocumentChangeRecords(entry).size === 0
    ? batches
    : batches.map((batch) => withConflictsOfLaterEntry(batch, entry));

const crossedOrigin = (
  batch: Readonly<{ decision: SavedBatch['decision']; origin?: BatchOrigin }>,
  change: DocumentChangeJson,
  before: JsonEditorValue,
  carried: DocumentChange
): BatchOrigin =>
  batch.origin
    ? appendRelevantSince(batch.origin, carried.toJSON(), before)
    : appendRelevantSince(
        createScopedOrigin(before, change, batch.decision !== null),
        carried.toJSON(),
        before
      );

export const hiddenPast = (
  batch: SavedBatch,
  carried: DocumentChange,
  beforeDoc?: JsonEditorValue,
  rebaseOptions?: SyncRebaseOptions
): SavedBatch => {
  if (isShown(batch) || carried.empty || !batch.origin) return batch;

  const origin =
    batch.state === 'kept'
      ? keptOriginPast(batch.origin, carried.toJSON(), beforeDoc, rebaseOptions)
      : appendRelevantSince(batch.origin, carried.toJSON(), beforeDoc);

  return origin === batch.origin ? batch : { ...batch, origin };
};

const locateElementInList = (
  nodes: readonly JsonNode[],
  id: string,
  root: string,
  prefix: number[]
): Readonly<{ node: JsonElementNode; path: number[]; root: string }> | null => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (!isElementNode(node)) continue;
    const path = [...prefix, i];

    if (node.id === id) return { node, path, root };
    const nested = locateElementInList(node.children, id, root, path);

    if (nested) return nested;
  }

  return null;
};

const locateElementById = (
  doc: JsonEditorValue,
  id: string
): Readonly<{ node: JsonElementNode; path: number[]; root: string }> | null => {
  const inMain = locateElementInList(doc.children, id, 'main', []);

  if (inMain) return inMain;
  if (!doc.roots) return null;
  for (const [root, children] of Object.entries(doc.roots)) {
    const found = locateElementInList(children, id, root, []);

    if (found) return found;
  }

  return null;
};

const addStepFirstSpot = (
  spots: Map<string, Set<number>>,
  id: string,
  offset: number
) => {
  let set = spots.get(id);

  if (!set) {
    set = new Set();
    spots.set(id, set);
  }
  set.add(offset);
};

const hasSourceZeroInsert = (steps: readonly V4Step[], source: string) =>
  steps.some(
    (step) =>
      (step.op === 'insert_text' &&
        step.target === source &&
        step.offset === 0) ||
      (step.op === 'insert_node' &&
        'id' in step.to &&
        step.to.id === source &&
        'offset' in step.to &&
        step.to.offset === 0)
  );

/**
 * Track join-boundary insertion spots so history undo of a local `join_nodes`
 * keeps a concurrently inserted remote character at offset 0 of `join.source`
 * on the restored second block rather than pulling it into the first.
 */
const updateStepFirstSpots = (
  spots: Map<string, Set<number>>,
  beforeDoc: JsonEditorValue,
  aSteps: readonly V4Step[] | null,
  bSteps: readonly V4Step[] | null,
  allowNewJoin: boolean
) => {
  if (!bSteps?.length) return;
  const hasJoin =
    allowNewJoin && bSteps.some((step) => step.op === 'join_nodes');

  if (spots.size === 0 && !hasJoin) return;

  let curDoc = beforeDoc;

  for (let i = 0; i < bSteps.length; i += 1) {
    const step = bSteps[i];

    if (step.op === 'insert_text') {
      const existing = spots.get(step.target);

      if (existing) {
        const next = new Set<number>();

        for (const offset of existing) {
          next.add(step.offset < offset ? offset + step.text.length : offset);
        }
        spots.set(step.target, next);
      }
    } else if (step.op === 'delete_text') {
      const existing = spots.get(step.target);

      if (existing) {
        const dEnd = step.offset + step.length;
        const next = new Set<number>();

        for (const offset of existing) {
          if (dEnd <= offset) next.add(offset - step.length);
          else if (step.offset < offset) next.add(step.offset);
          else next.add(offset);
        }
        spots.set(step.target, next);
      }
    } else if (step.op === 'split_node') {
      const existing = spots.get(step.id);

      if (existing) {
        const keep = new Set<number>();

        for (const offset of existing) {
          if (step.at < offset) {
            addStepFirstSpot(spots, step.newId, offset - step.at);
          } else {
            keep.add(offset);
          }
        }
        if (keep.size > 0) spots.set(step.id, keep);
        else spots.delete(step.id);
      }
    } else if (step.op === 'join_nodes') {
      const targetInfo = locateElementById(curDoc, step.target);

      if (targetInfo) {
        const leftLen = elementStreamLength(targetInfo.node);
        const moved = spots.get(step.source);

        if (moved) {
          spots.delete(step.source);
          for (const offset of moved) {
            addStepFirstSpot(spots, step.target, leftLen + offset);
          }
        }
        if (
          allowNewJoin &&
          aSteps &&
          hasSourceZeroInsert(aSteps, step.source)
        ) {
          addStepFirstSpot(spots, step.target, leftLen);
        }
      }
    } else if (
      step.op === 'insert_node' &&
      'id' in step.to &&
      'offset' in step.to
    ) {
      const existing = spots.get(step.to.id);

      if (existing) {
        const next = new Set<number>();

        for (const offset of existing) {
          next.add(step.to.offset < offset ? offset + 1 : offset);
        }
        spots.set(step.to.id, next);
      }
    } else if (step.op === 'remove_node') {
      spots.delete(step.id);
    }

    if (i + 1 < bSteps.length) {
      curDoc = applyV4Steps(curDoc, [step]);
    }
  }
};

const attachStepFirstAt = (
  change: DocumentChange,
  doc: JsonEditorValue,
  spots: ReadonlyMap<string, ReadonlySet<number>>
) => {
  if (spots.size === 0 || change.empty) return change;

  const byRoot = new Map<string, Set<number>>();

  for (const [id, offsets] of spots) {
    const located = locateElementById(doc, id);

    if (!located) continue;

    const docIndex = valueRootIndex(doc, located.root);

    for (const streamOffset of offsets) {
      let remaining = streamOffset;
      let position: number | null = null;

      for (let i = 0; i < located.node.children.length; i += 1) {
        const child = located.node.children[i];

        if (isElementNode(child)) {
          if (remaining === 0) {
            position = docIndex.nodeRange([...located.path, i]).from;
            break;
          }
          remaining -= 1;
        } else if (remaining <= child.text.length) {
          position = docIndex.positionAt({
            offset: remaining,
            path: [...located.path, i],
          });
          break;
        } else {
          remaining -= child.text.length;
        }
      }

      position ??= docIndex.nodeRange(located.path).to - 1;
      let rootPositions = byRoot.get(located.root);

      if (!rootPositions) {
        rootPositions = new Set();
        byRoot.set(located.root, rootPositions);
      }
      rootPositions.add(position);
    }
  }

  return withInternalDocumentChangeStepFirstAt(change, byRoot);
};

export const crossChain = (
  change: DocumentChange,
  at: JsonEditorValue,
  batches: readonly SavedBatch[],
  {
    cancels,
    compiledSchema,
    crossAs = () => null,
    fits,
    gridSpec,
    isSetValued,
  }: Readonly<{
    cancels?: ReadonlyMap<number, number>;
    compiledSchema?: CompiledEditorSchema;
    crossAs?: CrossAs;
    fits?: Fits;
    gridSpec?: GridSchemaSpec | null;
    isSetValued?: DocumentSetPropertyResolver;
  }> = {}
) => {
  let carried = change;
  let before = at;
  const next: SavedBatch[] = [];
  const dropped: number[] = [];
  const groupDrops = new Map<number, boolean>();
  const stepFirstAtSpots = new Map<string, Set<number>>();
  const out = new Set(
    batches.flatMap((batch) => (isShown(batch) ? [] : [batch.seq]))
  );

  for (const batch of batches) {
    if (!isShown(batch)) {
      next.push(hiddenPast(batch, carried, before, { gridSpec, isSetValued }));
      continue;
    }

    const own = DocumentChange.fromJSON(batch.change);
    const after = own.apply(before);
    const group = cancels?.get(batch.seq);

    if (group !== undefined && !groupDrops.has(group)) {
      groupDrops.set(group, !carried.empty);
    }
    if (group !== undefined && groupDrops.get(group)) {
      dropped.push(batch.seq);
      carried = own.invert(before).compose(carried, after);
      before = after;
      continue;
    }

    const crossed =
      batch.state === 'saved' &&
      batch.takesBackSeq !== undefined &&
      out.has(batch.takesBackSeq)
        ? MOVED
        : crossAs(batch, before, carried);

    if (crossed && 'state' in crossed) {
      const rebuilt = DocumentChange.fromJSON(crossed.change);
      const moved = carried.apply(before);
      const target = rebuilt.apply(moved);

      next.push(crossed);
      carried = sameDocument(target, after)
        ? documentChangeBetween(after, after, { isSetValued })
        : documentChangeBetween(after, target, { isSetValued });
      before = after;
      continue;
    }

    const rebase = crossed
      ? null
      : rebaseDocumentChange(carried, own, before, {
          ...SYNC_REBASE,
          ...(gridSpec ? { gridSpec } : {}),
          ...(isSetValued ? { isSetValued } : {}),
        });
    let rebasedB = rebase?.kind === 'pair' ? rebase.b : null;
    let rebasedA = rebase?.kind === 'pair' ? rebase.a : null;

    // An unsent ('saved') batch will be submitted at the new confirmed base, where
    // the server rejects peer-submitted `repair.*` IDs. Remint canonicalizer-added
    // `repair.*` IDs into this writer's own elementIdMint so both `rebasedB` and
    // `rebasedA` converge on writer-owned scoped IDs; in-flight ('sent') batches
    // keep deterministic `repair.*` IDs to match the server's rebase of their wire frame.
    if (rebasedB && rebasedA && compiledSchema && batch.state === 'saved') {
      const bSteps = getV4Steps(rebasedB);
      const repairIds = bSteps ? collectRepairIdsFromSteps(bSteps) : null;

      if (repairIds && repairIds.size > 0) {
        const rename = new Map<string, string>();

        for (const id of repairIds) {
          rename.set(id, compiledSchema.elementIdMint.next());
        }

        const bJson = rebasedB.toJSON();
        const aJson = rebasedA.toJSON();

        if (bJson.steps) {
          rebasedB = DocumentChange.fromJSON({
            ...bJson,
            steps: remapRepairIdsInSteps(bJson.steps, rename),
          });
        }
        if (aJson.steps) {
          rebasedA = DocumentChange.fromJSON({
            ...aJson,
            steps: remapRepairIdsInSteps(aJson.steps, rename),
          });
        }
      }
    }

    if (rebasedB && rebasedA && compiledSchema && !carried.empty) {
      const movedBase = carried.apply(before);
      const afterB = rebasedB.apply(movedBase);
      const cleaned = withoutRepairOrphans(compiledSchema, movedBase, {
        change: rebasedB,
        value: afterB,
      });

      if (cleaned.value !== afterB) {
        rebasedB = cleaned.change;
        rebasedA = documentChangeBetween(after, cleaned.value, {
          isSetValued,
        });
      }
    }

    const emptiedRoot =
      rebasedB !== null &&
      after.children.length > 0 &&
      rebasedB.apply(carried.apply(before)).children.length === 0;
    const unfit =
      emptiedRoot ||
      (rebasedB !== null &&
        fits !== undefined &&
        !fits(carried.apply(before), rebasedB));

    if (rebase?.kind === 'pair' && rebasedB && rebasedA && !unfit) {
      updateStepFirstSpots(
        stepFirstAtSpots,
        before,
        getV4Steps(carried),
        getV4Steps(own),
        batch.decision === null
      );
      const moved = rebasedB.toJSON();

      next.push(
        carried.empty
          ? { ...batch, change: moved }
          : {
              ...batch,
              change: moved,
              origin: crossedOrigin(batch, batch.change, before, carried),
            }
      );
      carried = rebasedA;
    } else {
      stepFirstAtSpots.clear();
      next.push(
        leaving(
          carried.empty
            ? batch
            : {
                ...batch,
                origin: crossedOrigin(batch, batch.change, before, carried),
              },
          before,
          crossed ?? (unfit && batch.state === 'saved' ? INVALID : null),
          rebase && rebase.kind !== 'pair' ? rebase.records : undefined
        )
      );
      out.add(batch.seq);
      carried = own.invert(before).compose(carried, after);
    }
    before = after;
  }

  return {
    batches: next,
    carried: attachStepFirstAt(carried, before, stepFirstAtSpots),
    dropped,
  };
};
