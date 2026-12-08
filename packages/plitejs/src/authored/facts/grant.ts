import type {
  ChangeClaim,
  SyncAtHead,
  SyncDecision,
  SyncGrant,
  SyncHead,
  SyncJudgeView,
  SyncTakeBack,
} from '../../core/authored-runtime';
import {
  bindV4DocumentChange,
  DocumentChange,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
  isLoweredV4DocumentChange,
  isUnboundV4DocumentChange,
  rebaseDocumentChange,
  withDocumentChangeRecords,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
  nodeProps,
} from '../../core/change/tokens';
import { extractV4Between } from '../../core/change/v4/extract';
import { gridSchemaSpecOf } from '../../core/change/v4/grid';
import { collectIntroducedIdsOfSteps } from '../../core/change/v4/ids';
import { rootsOwnedOnlyWithin } from '../../core/element-owned-root-index';
import {
  collectNamedIdsInStore,
  isEditExternalRecordWriteAllowed,
  isSuggestExternalRecordWriteAllowed,
} from '../../core/record-policy';
import {
  composeRecordOps,
  getRecordEntries,
  getRecordText,
  getValueRecords,
  type RecordStore,
} from '../../core/record-store';
import {
  getCompiledPropertyMergeStrategy,
  type CompiledEditorSchema,
} from '../../core/schema-compiler';
import { gridHoldersOf } from '../../core/survival';
import { readDocumentRootChildren } from '../../internal/root-location';
import {
  type DecisionRequest,
  type DecisionSite,
  storedDecisionSiteOf,
} from '../decision';
import { rootOf } from '../ledger/roots';
import {
  type FormatTag,
  keyTips,
  type LayerValue,
  sameValue,
} from '../tree/layers';
import {
  AUTHORED_MARKS_KEY,
  isAuthoredSetValued,
  isClaim,
  type MarkBase,
  readAuthoredMarks,
} from '../tree/marks';
import {
  isCompletionNodeEveryEditorBuilds,
  isSpareEveryEditorBuilds,
  isUnreachedSpare,
} from '../tree/reserves';
import { editingChangeOf, isEditingChange } from './editing';
import { claimsOf, factsOf, type ReviewFacts } from './facts';
import {
  type EventRecord,
  eventRecordOf,
  incarnationOf,
  parseVerdict,
  putEvents,
  VERDICTS,
} from './records';
import {
  claimBasesIn,
  contentMembersOf,
  decideAtHead,
  decideForReplay,
  decidesStructure,
  decisionJudgeView,
  keepingGapSpares,
  ownChangesRemovedBy,
  ownIncarnationsRemovedBy,
  type Replay,
  replayAt,
  replaysWithdrawal,
  sameDocument,
  sameSettledStructure,
  type VerdictBatch,
  verdictBatchOf,
  type VerdictDrops,
} from './replay';
import {
  AUTHORED_SETS,
  type AuthoredStep,
  type AuthoredWrite,
  type AuthoredWrites,
  authoredWritesOf,
  type Carrier,
  type Claim,
  claimKeyOf,
  type HeadClaim,
  type SetKey,
} from './writes';

export type Refusal =
  | Readonly<{ kind: 'uncovered'; write: AuthoredWrite }>
  /**
   * It puts and drops verdict records, drops one its base lacks, or names an
   * Editing change, two tokens or two verdicts.
   */
  | Readonly<{ kind: 'unreadable' }>
  /** No request its verdict records name gives its result at its base. */
  | Readonly<{ kind: 'unreplayed' }>;

export type Cover =
  | Readonly<{
      claims: readonly ChangeClaim[];
      change?: DocumentChange;
      judge?: SyncJudgeView;
      kind: 'covered';
      matchesRebased?: (
        rebased: JsonEditorValue,
        decided: JsonEditorValue
      ) => boolean;
      replayedIds?: ReadonlySet<string>;
      structure?: true;
    }>
  | Readonly<{ kind: 'refused'; why: Refusal }>
  | Readonly<{ kind: 'stale' }>
  | SyncTakeBack;

type Kind = AuthoredWrite['kind'];
type OrdinaryKind = Exclude<Kind, 'verdict'>;
type WriteOf<K extends Kind> = Extract<AuthoredWrite, Readonly<{ kind: K }>>;

type Span = Readonly<{ from: number; root: string; to: number }>;

type TakenGridParts = Readonly<{
  roots: ReadonlySet<string>;
  spans: readonly Span[];
}>;

type CompletionFills = Readonly<{
  carriers: ReadonlySet<string>;
  inserts: ReadonlySet<string>;
}>;

type RekeyedJoinCopies = Readonly<{
  carriers: ReadonlySet<string>;
  claims: ReadonlySet<string>;
}>;

type ShiftedCutEnds = Readonly<{
  born: ReadonlySet<string>;
  released: ReadonlySet<string>;
}>;

const carrierKey = ({ at, node, root }: Carrier) => `${root}:${node}:${at}`;

const NO_COMPLETION_FILLS: CompletionFills = {
  carriers: new Set(),
  inserts: new Set(),
};

const NO_REKEYED_JOIN_COPIES: RekeyedJoinCopies = {
  carriers: new Set(),
  claims: new Set(),
};

const NO_SHIFTED_CUT_ENDS: ShiftedCutEnds = {
  born: new Set(),
  released: new Set(),
};

type Judge = Readonly<{
  after: JsonEditorValue;
  allowEditExternalRecords?: boolean;
  completionFills: () => CompletionFills;
  spareEveryEditorBuilds: (write: WriteOf<'reserve'>) => boolean;
  cutHalves: () => ReadonlySet<string>;
  grant: SyncGrant;
  head: ReviewFacts;
  headCutHalves: () => ReadonlySet<string>;
  namedIdsInAfter: (set: string) => ReadonlySet<string> | null;
  promotesChildDeletion: (write: WriteOf<'claimed'>) => boolean;
  rekeyedJoinCopies: () => RekeyedJoinCopies;
  schema: CompiledEditorSchema;
  separatesForeignCut: (write: WriteOf<'born'>) => boolean;
  shiftedCutEnds: () => ShiftedCutEnds;
  takenGridParts: () => TakenGridParts;
  unreachedSpare: (write: WriteOf<'reserve'>) => boolean;
  writes: AuthoredWrites;
}>;

type Check<K extends OrdinaryKind> = (
  write: WriteOf<K>,
  judge: Judge
) => boolean;

type Rule<K extends OrdinaryKind> = Readonly<{
  editing: Check<K>;
  own: Check<K>;
}>;

const isOwn = (claim: MarkBase, { grant }: Judge) =>
  claim.author === grant.actor &&
  (!isEditingChange(claim.change) ||
    claim.change === editingChangeOf(grant.actor));

const isOwnPending = (claim: MarkBase, judge: Judge) =>
  isOwn(claim, judge) &&
  !isEditingChange(claim.change) &&
  !judge.head.hasVerdict(incarnationOf(claim));

const isForeignDeletion = (claim: Claim, judge: Judge) =>
  claim.kind === 'delete' && !isOwn(claim, judge);

const underNoForeignDeletion = (under: readonly Claim[], judge: Judge) =>
  !under.some((claim) => isForeignDeletion(claim, judge));

const NO_TAKEN_PARTS: TakenGridParts = { roots: new Set(), spans: [] };

const inSpan = ({ at, root }: Carrier, span: Span) =>
  span.root === root && span.from <= at && at < span.to;

const insideTakenGridPart = (
  carrier: Carrier,
  { roots, spans }: TakenGridParts
) => roots.has(carrier.root) || spans.some((span) => inSpan(carrier, span));

const underOwnInsertion = (under: readonly Claim[], judge: Judge) =>
  under.some((claim) => claim.kind === 'insert' && isOwnPending(claim, judge));

const underOwnStructure = (
  { carrier, under }: Readonly<{ carrier: Carrier; under: readonly Claim[] }>,
  judge: Judge
) =>
  under.some(
    (claim) =>
      (claim.kind === 'insert' ||
        (carrier.node === 'element' &&
          (claim.kind === 'wrap' || claim.kind === 'split'))) &&
      isOwnPending(claim, judge)
  );

const formatsOn = (claims: readonly Claim[], key: string) =>
  claims.filter(
    (claim): claim is FormatTag => claim.kind === 'format' && claim.key === key
  );

const AS_KEY = `${AUTHORED_MARKS_KEY}:as`;

const asValuesOf = (value: unknown): Readonly<Record<string, LayerValue>> =>
  value &&
  typeof value === 'object' &&
  'kind' in value &&
  (value as { kind?: unknown }).kind === 'as' &&
  'values' in value &&
  typeof (value as { values?: unknown }).values === 'object' &&
  (value as { values?: unknown }).values !== null
    ? (value as { values: Record<string, LayerValue> }).values
    : {};

const isUniqueElementProp = (prop: string, judge: Judge) =>
  prop === 'id' ||
  [...judge.schema.properties.byId.values()].some(
    (compiled) =>
      compiled.placement === 'element' &&
      compiled.key === prop &&
      compiled.lifecycle.unique
  );

const isOwnPendingInsertionSet = (
  { key }: SetKey,
  write: WriteOf<'set'>,
  judge: Judge
) =>
  key !== AS_KEY &&
  key !== 'childRoots' &&
  !(write.carrier.node === 'element' && isUniqueElementProp(key, judge)) &&
  write.ownInserts.length > 0 &&
  write.headOwnInserts.length > 0 &&
  write.ownInserts.every((claim) => isOwnPending(claim, judge)) &&
  write.headOwnInserts.every((claim) => isOwnPending(claim, judge)) &&
  underNoForeignDeletion(write.under, judge) &&
  !write.under.some(
    (claim) =>
      claim.kind === 'format' &&
      claim.key === key &&
      !judge.head.hasVerdict(incarnationOf(claim))
  );

const isUniqueAsRelocation = (
  key: SetKey,
  write: WriteOf<'set'>,
  judge: Judge
) => {
  if (write.carrier.node !== 'element') return false;
  if (!write.under.some((claim) => isOwnPending(claim, judge))) return false;

  const asWrite = write.keys.find((entry) => entry.key === AS_KEY);

  if (!asWrite) return false;

  const beforeAs = asValuesOf(asWrite.before);
  const afterAs = asValuesOf(asWrite.after);
  const isUniqueProp = (prop: string) => isUniqueElementProp(prop, judge);

  if (key.key === AS_KEY) {
    const props = new Set([...Object.keys(beforeAs), ...Object.keys(afterAs)]);

    return [...props].every((prop) => {
      if (sameValue(beforeAs[prop], afterAs[prop])) return true;
      if (!isUniqueProp(prop)) return false;

      const propWrite = write.keys.find((entry) => entry.key === prop);

      if (!propWrite) return false;

      if (beforeAs[prop] === undefined && afterAs[prop] !== undefined) {
        return sameValue(afterAs[prop], propWrite.before);
      }
      if (beforeAs[prop] !== undefined && afterAs[prop] === undefined) {
        return sameValue(beforeAs[prop], propWrite.after);
      }

      return false;
    });
  }

  if (!isUniqueProp(key.key)) return false;

  return (
    (beforeAs[key.key] === undefined &&
      afterAs[key.key] !== undefined &&
      sameValue(afterAs[key.key], key.before)) ||
    (beforeAs[key.key] !== undefined &&
      afterAs[key.key] === undefined &&
      sameValue(beforeAs[key.key], key.after))
  );
};

const endsAtOwnTopWrite = (
  { after, key }: SetKey,
  under: readonly Claim[],
  judge: Judge
) => {
  const tags = formatsOn(under, key);
  const tips = new Set(keyTips(tags));

  return tags.some(
    (tag) =>
      tips.has(tag.id) &&
      isOwnPending(tag, judge) &&
      sameValue(tag.write.kind === 'set' ? tag.write.value : undefined, after)
  );
};

const isForeignPendingFormat = (claim: Claim, key: string, judge: Judge) =>
  claim.kind === 'format' &&
  claim.key === key &&
  !isOwn(claim, judge) &&
  !isEditingChange(claim.change) &&
  !judge.head.hasVerdict(incarnationOf(claim));

const stacksOrReleasesOwnEditingTag = (
  { key }: SetKey,
  {
    added,
    under,
    was,
  }: Readonly<{
    added: readonly Claim[];
    under: readonly Claim[];
    was: readonly HeadClaim[];
  }>,
  judge: Judge
) =>
  !under.some((claim) => isForeignPendingFormat(claim, key, judge)) ||
  [
    ...added,
    ...was.flatMap(({ claim, released }) => (released ? [claim] : [])),
  ].some(
    (tag) =>
      tag.kind === 'format' &&
      tag.key === key &&
      isOwn(tag, judge) &&
      tag.change === editingChangeOf(judge.grant.actor)
  );

const WITHDRAWAL_KEEPS: ReadonlySet<Claim['kind']> = new Set([
  'delete',
  'held',
  'join',
  'unwrap',
]);

const takes = ({ taker }: WriteOf<'removed'>, carrier: Carrier) =>
  !!taker &&
  taker.root === carrier.root &&
  taker.at === carrier.at &&
  taker.node === carrier.node;

const cutHalfKeyOf = (half: MarkBase, cut: string, side: 'end' | 'start') =>
  JSON.stringify([half.author, incarnationOf(half), cut, side]);

const halfKeyOf = (claim: Claim) =>
  claim.kind === 'split' && claim.cut !== undefined
    ? cutHalfKeyOf(claim, claim.cut, claim.side)
    : null;

const joinsOtherHalfOfCut = (
  { carrier, claim }: Readonly<{ carrier: Carrier; claim: Claim }>,
  { headCutHalves, writes }: Judge
) => {
  if (claim.kind !== 'split' || claim.cut === undefined) return false;

  const { cut } = claim;
  const other = cutHalfKeyOf(
    claim,
    cut,
    claim.side === 'end' ? 'start' : 'end'
  );

  return (
    writes.writes.filter(
      (write) =>
        write.kind === 'released' &&
        write.claim.kind === 'split' &&
        write.claim.cut === cut
    ).length === 1 &&
    (writes.writes.some(
      (write) =>
        write.kind === 'removed' &&
        write.under.some((half) => halfKeyOf(half) === other) &&
        takes(write, carrier)
    ) ||
      !headCutHalves().has(other))
  );
};

const joinsOwnCut = ({ taker, under }: WriteOf<'removed'>, judge: Judge) =>
  !!taker &&
  under.some((half) => halfKeyOf(half) !== null && isOwn(half, judge));

const otherCutsCanRejoin = (write: WriteOf<'removed'>, judge: Judge) =>
  !joinsOwnCut(write, judge) ||
  write.under.every((half) => {
    const key = halfKeyOf(half);

    return key === null || isOwn(half, judge) || judge.cutHalves().has(key);
  });

const isOwnEditingReserve = (base: MarkBase, judge: Judge) =>
  isOwn(base, judge) && base.change === editingChangeOf(judge.grant.actor);

const reserveStands = ({
  batchPutsSlotAgain,
  op,
  stands,
}: WriteOf<'reserve'>) =>
  op === 'put' ? stands : !stands || batchPutsSlotAgain;

const dropsUnreached = (write: WriteOf<'reserve'>, judge: Judge) =>
  write.op === 'drop' && judge.unreachedSpare(write);

const NEVER = () => false;

const endPlaced = ({ placed }: WriteOf<'end'>) => placed;

const STRUCTURE_KINDS: ReadonlySet<Claim['kind']> = new Set([
  'join',
  'joined',
  'split',
  'wrap',
]);

const sameOrJoinedClaim = (headClaim: Claim, resultClaim: Claim) =>
  claimKeyOf(headClaim) === claimKeyOf(resultClaim) ||
  (headClaim.kind === 'join' &&
    resultClaim.kind === 'joined' &&
    headClaim.at === resultClaim.at &&
    headClaim.author === resultClaim.author &&
    headClaim.change === resultClaim.change &&
    headClaim.inc === resultClaim.inc &&
    headClaim.key === resultClaim.key);

const transfersJoinedToTaker = (
  { carrier, claim }: WriteOf<'claimed'>,
  { writes }: Judge
) =>
  claim.kind === 'joined' &&
  carrier.node === 'element' &&
  writes.writes.some(
    (write) =>
      write.kind === 'removed' &&
      write.carrier.node === 'element' &&
      takes(write, carrier) &&
      write.under.some((each) => sameOrJoinedClaim(each, claim))
  );

const mintsJoinedForTaker = (claim: Claim, judge: Judge) => {
  if (claim.kind !== 'joined') return false;

  const key = claimKeyOf(claim);
  let transferred = false;

  for (const write of judge.writes.writes) {
    if (write.kind === 'claimed' && claimKeyOf(write.claim) === key) {
      if (!transfersJoinedToTaker(write, judge)) return false;
      transferred = true;
    } else if (
      write.kind === 'born' &&
      write.unheld.some((each) => claimKeyOf(each) === key)
    ) {
      return false;
    }
  }

  return transferred;
};

const isRekeyedJoinCopyClaim = (
  carrier: Carrier,
  claim: Claim,
  judge: Judge
) => {
  if (claim.kind !== 'join' && claim.kind !== 'joined') return false;

  const copies = judge.rekeyedJoinCopies();

  return (
    copies.carriers.has(carrierKey(carrier)) &&
    copies.claims.has(claimKeyOf(claim))
  );
};

const isCompletionFillClaim = (
  carrier: Carrier,
  claim: Claim,
  judge: Judge
) => {
  if (claim.kind !== 'insert') return false;

  const fills = judge.completionFills();

  return (
    fills.carriers.has(carrierKey(carrier)) &&
    fills.inserts.has(claimKeyOf(claim))
  );
};

const isShiftedCutEndBorn = (carrier: Carrier, claim: Claim, judge: Judge) =>
  claim.kind === 'split' &&
  claim.cut !== undefined &&
  claim.side === 'end' &&
  judge
    .shiftedCutEnds()
    .born.has(`${carrierKey(carrier)}:${claimKeyOf(claim)}`);

const isShiftedCutEndReleased = (
  carrier: Carrier,
  claim: Claim,
  judge: Judge
) =>
  claim.kind === 'split' &&
  claim.cut !== undefined &&
  claim.side === 'end' &&
  judge
    .shiftedCutEnds()
    .released.has(`${carrierKey(carrier)}:${claimKeyOf(claim)}`);

const bornUnheldCovered = (
  { carrier, unheld }: WriteOf<'born'>,
  judge: Judge
) =>
  unheld.every(
    (claim) =>
      isOwn(claim, judge) ||
      isCompletionFillClaim(carrier, claim, judge) ||
      isRekeyedJoinCopyClaim(carrier, claim, judge) ||
      isShiftedCutEndBorn(carrier, claim, judge)
  );

const eventWriteCovered = (write: WriteOf<'event'>, judge: Judge) => {
  if (write.op === 'drop') return false;

  const { record } = write;

  if (record.author !== judge.grant.actor) return false;
  if (
    isEditingChange(record.member.change) &&
    record.member.change !== editingChangeOf(judge.grant.actor)
  ) {
    return false;
  }
  if (record.vv[record.scope] !== record.clock) return false;
  if (record.clock <= judge.head.maxClockOf(record.scope)) return false;
  for (const existing of judge.head.allEvents().values()) {
    if (existing.scope === record.scope && existing.author !== record.author) {
      return false;
    }
  }
  for (const [seenScope, seenClock] of Object.entries(record.vv)) {
    if (
      seenScope !== record.scope &&
      seenClock > judge.head.maxClockOf(seenScope)
    ) {
      return false;
    }
  }

  const expectedLamport =
    1 + judge.head.maxLamportForVv(record.vv, record.scope, record.clock);

  if (record.lamport < expectedLamport) return false;

  return judge.writes.claims.some(
    (claim) =>
      claim.author === record.author && incarnationOf(claim) === record.id
  );
};

const RULES: { [K in OrdinaryKind]: Rule<K> } = {
  born: {
    editing: (write, judge) =>
      bornUnheldCovered(write, judge) && !judge.separatesForeignCut(write),
    own: (write, judge) =>
      underOwnStructure(write, judge) &&
      bornUnheldCovered(write, judge) &&
      !judge.separatesForeignCut(write),
  },
  claimed: {
    editing: (write, judge) =>
      (isOwn(write.claim, judge) ||
        transfersJoinedToTaker(write, judge) ||
        judge.promotesChildDeletion(write)) &&
      underNoForeignDeletion(write.was, judge),
    own: ({ claim, was }, judge) =>
      isOwnPending(claim, judge) &&
      (claim.kind !== 'insert' || underOwnInsertion(was, judge)),
  },
  end: { editing: endPlaced, own: endPlaced },
  'moved-standing': {
    editing: ({ moved, op }, judge) =>
      op === 'drop' || (isOwn(moved, judge) && isEditingChange(moved.change)),
    own: NEVER,
  },
  event: {
    editing: (write, judge) =>
      eventWriteCovered(write, judge) &&
      write.op === 'put' &&
      isEditingChange(write.record.member.change),
    own: (write, judge) =>
      eventWriteCovered(write, judge) &&
      write.op === 'put' &&
      !isEditingChange(write.record.member.change),
  },
  'external-record': {
    editing: (write) => isEditExternalRecordWriteAllowed(write, AUTHORED_SETS),
    own: (write, judge) =>
      isSuggestExternalRecordWriteAllowed(
        write,
        judge.grant.actor,
        judge.schema,
        judge.namedIdsInAfter
      ),
  },
  context: {
    editing: NEVER,
    own: (write, judge) =>
      write.op === 'put' &&
      (write.carried ||
        (write.minted && isOwn(write.record.member, judge)) ||
        judge
          .completionFills()
          .inserts.has(
            claimKeyOf({ ...write.record.member, kind: 'insert' })
          ) ||
        judge.head.hasVerdict(incarnationOf(write.record.member))),
  },
  landed: {
    editing: (write, { grant }) =>
      (write.op === 'put' ? write.record : write.was)?.member.change ===
      editingChangeOf(grant.actor),
    own: NEVER,
  },
  meta: {
    editing: (write) => write.op === 'drop' && !write.liveAfter,
    own: (write, judge) =>
      write.op === 'put'
        ? write.id === incarnationOf(write.record) &&
          isOwn(write.record, judge) &&
          !isEditingChange(write.record.change) &&
          write.liveAfter &&
          write.liveAuthor === judge.grant.actor
        : !write.liveAfter ||
          (write.replacedByOwn &&
            write.liveAfter &&
            write.liveAuthor === judge.grant.actor),
  },
  minted: {
    editing: ({ claim }, judge) =>
      (isOwn(claim, judge) &&
        claim.change === editingChangeOf(judge.grant.actor)) ||
      (claim.kind === 'insert' &&
        judge.completionFills().inserts.has(claimKeyOf(claim))) ||
      mintsJoinedForTaker(claim, judge),
    own: ({ claim }, judge) =>
      (isOwnPending(claim, judge) &&
        claim.kind !== 'joined' &&
        ((claim.kind !== 'delete' && claim.kind !== 'insert') ||
          claim.move === undefined ||
          judge.writes.writes.some(
            (other) =>
              other.kind === 'minted' &&
              other.claim.kind ===
                (claim.kind === 'delete' ? 'insert' : 'delete') &&
              other.claim.move === claim.move &&
              other.claim.author === claim.author &&
              incarnationOf(other.claim) === incarnationOf(claim)
          )) &&
        (claim.kind !== 'split' ||
          claim.cut === undefined ||
          (claim.side === 'end'
            ? judge.writes.writes.some(
                (other) =>
                  other.kind === 'minted' &&
                  other.claim.kind === 'split' &&
                  other.claim.cut === claim.cut &&
                  other.claim.side === 'start' &&
                  other.claim.author === claim.author &&
                  incarnationOf(other.claim) === incarnationOf(claim)
              )
            : claim.kept === undefined ||
              (() => {
                const findEndNode = (
                  nodes: readonly JsonNode[]
                ): JsonNode | null => {
                  for (const node of nodes) {
                    if (!isElementNode(node)) continue;
                    if (
                      readAuthoredMarks(node).some(
                        (mark) =>
                          mark.kind === 'split' &&
                          mark.cut === claim.cut &&
                          mark.side === 'end' &&
                          mark.author === claim.author &&
                          incarnationOf(mark) === incarnationOf(claim)
                      )
                    ) {
                      return node;
                    }
                    const nested = findEndNode(node.children);

                    if (nested) return nested;
                  }

                  return null;
                };
                let endNode = findEndNode(judge.after.children);

                if (!endNode && judge.after.roots) {
                  for (const nodes of Object.values(judge.after.roots)) {
                    endNode = findEndNode(nodes);
                    if (endNode) break;
                  }
                }
                if (!endNode) return false;
                const endProps = nodeProps(endNode);

                return Object.entries(claim.kept).every(([key, keptVal]) => {
                  let isUnique = false;

                  for (const prop of judge.schema.properties.byId.values()) {
                    if (
                      prop.placement === 'element' &&
                      prop.key === key &&
                      prop.lifecycle.unique
                    ) {
                      isUnique = true;
                      break;
                    }
                  }

                  return isUnique && jsonEqual(endProps[key], keptVal);
                });
              })()))) ||
      (claim.kind === 'insert' &&
        judge.completionFills().inserts.has(claimKeyOf(claim))) ||
      judge.rekeyedJoinCopies().claims.has(claimKeyOf(claim)),
  },
  released: {
    editing: (write, judge) =>
      !('value' in write) &&
      isShiftedCutEndReleased(write.carrier, write.claim, judge),
    own: (write, judge) =>
      'value' in write
        ? isEditingChange(write.claim.change) &&
          isOwn(write.claim, judge) &&
          sameValue(write.claim.before, write.value.after)
        : (isOwn(write.claim, judge) &&
            (WITHDRAWAL_KEEPS.has(write.claim.kind) ||
              joinsOtherHalfOfCut(write, judge))) ||
          isShiftedCutEndReleased(write.carrier, write.claim, judge),
  },
  removed: {
    editing: (write, judge) =>
      otherCutsCanRejoin(write, judge) &&
      (underNoForeignDeletion(write.under, judge) ||
        (write.carrier.node === 'element' && !write.whole) ||
        insideTakenGridPart(write.carrier, judge.takenGridParts())),
    own: (write, judge) =>
      otherCutsCanRejoin(write, judge) && underOwnStructure(write, judge),
  },
  rehomed: {
    editing: () => true,
    own: ({ headBlock, resultBlock, under }, judge) =>
      underOwnInsertion(under, judge) ||
      [...headBlock, ...resultBlock].some(
        (claim) => STRUCTURE_KINDS.has(claim.kind) && isOwnPending(claim, judge)
      ),
  },
  reserve: {
    editing: (write, judge) =>
      dropsUnreached(write, judge) ||
      (write.op === 'put' &&
        (isOwnEditingReserve(write.base, judge) ||
          judge.spareEveryEditorBuilds(write)) &&
        reserveStands(write)),
    own: (write, judge) =>
      dropsUnreached(write, judge) ||
      ((write.op === 'drop' ||
        isOwnPending(write.base, judge) ||
        judge.spareEveryEditorBuilds(write)) &&
        reserveStands(write)),
  },
  set: {
    editing: (write, judge) =>
      underNoForeignDeletion(write.under, judge) &&
      write.keys.every((key) =>
        stacksOrReleasesOwnEditingTag(key, write, judge)
      ),
    own: (write, judge) =>
      write.keys.every(
        (key) =>
          endsAtOwnTopWrite(key, write.under, judge) ||
          isUniqueAsRelocation(key, write, judge) ||
          isOwnPendingInsertionSet(key, write, judge)
      ),
  },
};

const isCovered = <K extends OrdinaryKind>(
  kind: K,
  write: WriteOf<K>,
  judge: Judge
) => {
  if (judge.grant.access === 'read') return false;

  const rule = RULES[kind];

  return (
    rule.own(write, judge) ||
    ((judge.grant.access === 'edit' ||
      (kind === 'external-record' &&
        judge.allowEditExternalRecords === true)) &&
      rule.editing(write, judge))
  );
};

const putBaseOf = (write: AuthoredWrite) => {
  if (write.kind === 'minted') return write.claim;
  if (write.kind === 'event' && write.op === 'put') {
    return { ...write.record.member, author: write.record.author };
  }
  if (write.kind === 'reserve' && write.op === 'put') return write.base;
  if (write.kind === 'context' && write.op === 'put') {
    return write.record.member;
  }
  if (write.kind === 'meta' && write.op === 'put') return write.record;

  return null;
};

const namesItsAuthor = ({ author, change }: MarkBase) =>
  !isEditingChange(change) || change === editingChangeOf(author);

const firstUncovered = (writes: AuthoredWrites, judge: Judge) =>
  writes.writes.find((write) => {
    const base = putBaseOf(write);

    return (
      (base && !namesItsAuthor(base)) ||
      write.kind === 'verdict' ||
      !isCovered(write.kind, write, judge)
    );
  });

const changeClaimsOf = (bases: readonly MarkBase[]) => {
  const claims = new Map<string, ChangeClaim>();

  for (const { author, change } of bases) {
    if (!isEditingChange(change)) {
      claims.set(JSON.stringify([author, change]), { author, change });
    }
  }

  return [...claims.values()];
};

const cutHalvesIn = (document: JsonEditorValue) =>
  new Set(
    contentMembersOf(document).flatMap((member) => {
      const key = isClaim(member) ? halfKeyOf(member) : null;

      return key === null ? [] : [key];
    })
  );

export const changeClaimsIn = (
  document: JsonEditorValue
): readonly ChangeClaim[] => changeClaimsOf(claimBasesIn(document));

export const decidedChangesIn = (
  document: JsonEditorValue
): readonly string[] => [
  ...new Set(
    [...getRecordEntries(getValueRecords(document), VERDICTS)].flatMap(
      ([id, json]) => {
        const change = parseVerdict(id, json)?.member.change;

        return change === undefined || isEditingChange(change) ? [] : [change];
      }
    )
  ),
];

const requestsOf = (
  { actions, token }: VerdictBatch,
  grant: SyncGrant,
  step: AuthoredStep,
  { book }: DecisionSite
): readonly DecisionRequest[] => {
  if (grant.access === 'read') return [];

  const mint = () => token;
  const withdraws = [...actions].every(([change, verdict]) => {
    const list = book.occurrences(change);

    return (
      verdict === 'reject' &&
      list.length > 0 &&
      list.every(({ mark }) => mark.author === grant.actor)
    );
  });

  return [
    ...(grant.decide ? [{ actions, token: mint, withdraws: false }] : []),
    ...(withdraws
      ? [
          {
            actions: new Map([
              ...actions,
              ...ownChangesRemovedBy(step, grant.actor).map(
                (change) => [change, 'reject'] as const
              ),
            ]),
            token: mint,
            withdraws: true,
          },
        ]
      : []),
  ];
};

const decisionReplayOf = (
  step: AuthoredStep,
  batch: VerdictBatch,
  grant: SyncGrant,
  schema: CompiledEditorSchema
) => {
  const site = storedDecisionSiteOf(schema, step.before);

  return replayAt(step, requestsOf(batch, grant, step, site), site, schema);
};

type CompoundSplit = Readonly<{
  decidedW: NonNullable<ReturnType<typeof decideForReplay>>;
  mid: JsonEditorValue;
  replayW: Replay;
  residualP: DocumentChange;
}>;

const setValuedFromSchema =
  (schema: CompiledEditorSchema): DocumentSetPropertyResolver =>
  (_node, key, context) =>
    getCompiledPropertyMergeStrategy(
      schema,
      context.placement,
      key,
      context
    ) === 'set';

const compoundResidualChangeOf = (
  step: AuthoredStep,
  decided: Readonly<{ change: DocumentChange; value: JsonEditorValue }>,
  schema: CompiledEditorSchema
): DocumentChange => {
  const mid = decided.value;
  const composed = stripNoopRecordOps(
    decided.change.invert(step.before).compose(step.change, mid),
    mid
  );

  if (
    !isLoweredV4DocumentChange(step.change) ||
    getV4RecordSteps(composed).length > 0
  ) {
    return composed;
  }

  const schemaSetValued = setValuedFromSchema(schema);
  const isSetValued: DocumentSetPropertyResolver = (node, key, context) =>
    isAuthoredSetValued(node, key) || schemaSetValued(node, key, context);

  try {
    const steps = extractV4Between(mid, step.after, { isSetValued });

    if (steps.length === 0) return composed;

    const residual = withDocumentChangeRecords(
      bindV4DocumentChange(DocumentChange.fromJSON({ steps, version: 4 }), mid),
      getInternalDocumentChangeRecords(composed)
    );

    if (!sameDocument(residual.apply(mid), step.after)) {
      return composed;
    }

    return residual;
  } catch {
    return composed;
  }
};

const nodeTreeHasAuthoredMark = (node: unknown): boolean => {
  if (typeof node !== 'object' || node === null) return false;
  const record = node as Record<string, unknown>;

  if (
    AUTHORED_MARKS_KEY in record &&
    record[AUTHORED_MARKS_KEY] !== undefined
  ) {
    return true;
  }
  const { children } = record;

  if (!Array.isArray(children)) return false;

  for (const child of children) {
    if (nodeTreeHasAuthoredMark(child)) return true;
  }

  return false;
};

const mayBeCompoundWithdrawalChange = (change: DocumentChange): boolean => {
  let hasRemoval = false;
  let hasAuthoredWrite = false;

  const records = getInternalDocumentChangeRecords(change);

  for (const [set, ops] of records) {
    if (ops.size === 0) continue;
    if (
      set === VERDICTS ||
      set === 'authored-contexts' ||
      set === 'authored-reserves'
    ) {
      hasRemoval = true;
      hasAuthoredWrite = true;
    } else if (set.startsWith('authored-')) {
      hasAuthoredWrite = true;
    }
    if (hasRemoval && hasAuthoredWrite) return true;
  }

  const steps = getV4Steps(change);

  if (!steps) return true;
  if (steps.length === 0) return false;

  for (const step of steps) {
    switch (step.op) {
      case 'delete_text':
      case 'remove_node':
      case 'unwrap_inline':
      case 'delete_root': {
        hasRemoval = true;
        break;
      }
      case 'split_node': {
        hasRemoval = true;
        if (step.props !== undefined && AUTHORED_MARKS_KEY in step.props) {
          hasAuthoredWrite = true;
        }
        break;
      }
      case 'join_nodes':
      case 'move_node': {
        hasRemoval = true;
        hasAuthoredWrite = true;
        break;
      }
      case 'format_text':
      case 'set_props': {
        if (
          (step.set !== undefined && AUTHORED_MARKS_KEY in step.set) ||
          (step.unset !== undefined &&
            step.unset.includes(AUTHORED_MARKS_KEY)) ||
          (step.add !== undefined && AUTHORED_MARKS_KEY in step.add) ||
          (step.remove !== undefined && AUTHORED_MARKS_KEY in step.remove)
        ) {
          hasRemoval = true;
          hasAuthoredWrite = true;
        }
        break;
      }
      case 'insert_text': {
        if (step.marks !== undefined && AUTHORED_MARKS_KEY in step.marks) {
          hasAuthoredWrite = true;
        }
        break;
      }
      case 'insert_node':
      case 'wrap_inline': {
        if (nodeTreeHasAuthoredMark(step.node)) {
          hasAuthoredWrite = true;
        }
        break;
      }
      default: {
        break;
      }
    }
    if (hasRemoval && hasAuthoredWrite) return true;
  }

  return false;
};

const splitCompoundWithdrawalProposal = (
  step: AuthoredStep,
  actor: string,
  schema: CompiledEditorSchema,
  access: SyncGrant['access'] = 'suggest'
): CompoundSplit | null => {
  const boundStep: AuthoredStep = isUnboundV4DocumentChange(step.change)
    ? { ...step, change: bindV4DocumentChange(step.change, step.before) }
    : step;
  const batch = verdictBatchOf(boundStep.change);

  if (typeof batch === 'string' || (batch !== null && 'drops' in batch)) {
    return null;
  }

  let site: ReturnType<typeof storedDecisionSiteOf>;
  let request: DecisionRequest;

  if (batch !== null) {
    site = storedDecisionSiteOf(schema, boundStep.before);
    const withdrawsOnlyOwn = [...batch.actions].every(([change, verdict]) => {
      const list = site.book.occurrences(change);

      return (
        verdict === 'reject' &&
        list.length > 0 &&
        list.every(({ mark }) => mark.author === actor)
      );
    });

    if (!withdrawsOnlyOwn) return null;

    request = {
      actions: new Map([
        ...batch.actions,
        ...ownIncarnationsRemovedBy(boundStep, actor).map(
          (change) => [change, 'reject'] as const
        ),
      ]),
      token: () => batch.token,
      withdraws: true,
    };
  } else {
    const removed = ownIncarnationsRemovedBy(boundStep, actor);

    if (removed.length === 0) return null;

    site = storedDecisionSiteOf(schema, boundStep.before);
    request = {
      actions: new Map(removed.map((change) => [change, 'reject'] as const)),
      token: () => 'withdraw',
      withdraws: true,
    };
  }

  const decidedW = decideForReplay(boundStep.before, request, site, schema);

  if (!decidedW) return null;

  const mid = decidedW.value;
  const residualP = compoundResidualChangeOf(boundStep, decidedW, schema);

  if (residualP.empty) return null;

  const proposalGrant: SyncGrant = {
    access,
    actor,
    decide: false,
  };

  if (
    validateResidualProposal(
      mid,
      boundStep.after,
      residualP,
      proposalGrant,
      schema
    ) !== null
  ) {
    return null;
  }

  return {
    decidedW,
    mid,
    replayW: {
      before: boundStep.before,
      decided: decidedW,
      request,
      site,
    },
    residualP: isUnboundV4DocumentChange(residualP)
      ? bindV4DocumentChange(residualP, mid)
      : residualP,
  };
};

const replayCompoundAtHead = (
  split: CompoundSplit,
  head: SyncHead,
  actor: string,
  schema: CompiledEditorSchema,
  access: SyncGrant['access'] = 'suggest'
): Readonly<{
  change: DocumentChange;
  claims: readonly ChangeClaim[];
  replayedIds: ReadonlySet<string>;
}> | null => {
  try {
    const decidedWH = decideAtHead(split.replayW, head.value, schema);

    if (!decidedWH) return null;

    const boundGap: DocumentChange[] = [];
    let gapCursor = split.replayW.before;

    for (const entry of head.gap) {
      const bound = isUnboundV4DocumentChange(entry)
        ? bindV4DocumentChange(entry, gapCursor)
        : entry;

      boundGap.push(bound);
      gapCursor = bound.apply(gapCursor);
    }

    const wH = keepingGapSpares(
      decidedWH.change,
      split.replayW.before,
      boundGap,
      head.value
    );
    const afterWH = wH.apply(head.value);
    const gridSpec = gridSchemaSpecOf(schema);
    const isSetValued = setValuedFromSchema(schema);
    const rebaseOpts = {
      crossedMoves: 'first-wins' as const,
      gridSpec,
      isSetValued,
      keepEqualInserts: true,
    };

    // Transport boundGap across W via two-sided v4 rebase (never invert W).
    let wCur = isUnboundV4DocumentChange(split.decidedW.change)
      ? bindV4DocumentChange(split.decidedW.change, split.replayW.before)
      : split.decidedW.change;
    let baseCur = split.replayW.before;
    let midCur = split.mid;
    const gapAfterW: DocumentChange[] = [];

    for (const g of boundGap) {
      const pair = rebaseDocumentChange(wCur, g, baseCur, rebaseOpts);

      if (pair.kind !== 'pair') return null;

      const gPrime = bindV4DocumentChange(pair.b, midCur);

      gapAfterW.push(gPrime);
      baseCur = g.apply(baseCur);
      midCur = gPrime.apply(midCur);
      wCur = bindV4DocumentChange(pair.a, baseCur);
    }

    const matches = decidesStructure(split.replayW)
      ? sameSettledStructure
      : sameDocument;

    if (!matches(midCur, afterWH)) return null;

    // Rebase residual proposal P along gapAfterW starting at mid.
    let pCur = split.residualP;
    let pAt = split.mid;

    for (const gPrime of gapAfterW) {
      const pRebased = rebaseDocumentChange(gPrime, pCur, pAt, rebaseOpts);

      if (pRebased.kind !== 'pair') return null;
      pAt = gPrime.apply(pAt);
      pCur = bindV4DocumentChange(pRebased.b, pAt);
    }

    if (pCur.empty) return null;

    const pAtWH = bindV4DocumentChange(pCur, afterWH);
    const afterPPrime = pAtWH.apply(afterWH);
    const pCover = ordinaryCover(
      { after: afterPPrime, before: afterWH, change: pAtWH },
      { access: 'suggest', actor, decide: false },
      schema,
      access === 'edit'
    );

    if (pCover.kind !== 'covered') return null;

    const finalP = pCover.change ?? pAtWH;
    const composed = stripNoopRecordOps(
      wH.compose(finalP, afterWH),
      head.value
    );
    const replayedIds = collectIntroducedIdsOfSteps(getV4Steps(wH) ?? []);

    return {
      change: composed,
      claims: pCover.claims,
      replayedIds,
    };
  } catch {
    return null;
  }
};

/** Whether `step` is a valid compound `withdraw + propose` owned by `actor`. */
export const isCompoundWithdrawalStep = (
  step: AuthoredStep,
  actor: string,
  schema: CompiledEditorSchema
): boolean => {
  if (!mayBeCompoundWithdrawalChange(step.change)) return false;

  const boundStep: AuthoredStep = isUnboundV4DocumentChange(step.change)
    ? { ...step, change: bindV4DocumentChange(step.change, step.before) }
    : step;
  const pureWithdrawn = ownChangesRemovedBy(boundStep, actor);

  if (
    pureWithdrawn.length > 0 &&
    replaysWithdrawal(boundStep, pureWithdrawn, schema) !== null
  ) {
    return false;
  }

  return splitCompoundWithdrawalProposal(boundStep, actor, schema) !== null;
};

/**
 * Whether `step`'s verdict records withdraw only `actor`'s own pending
 * suggestions (either a pure own-actor withdrawal or a compound
 * `withdraw + propose` for `actor`), with zero foreign verdicts or plain edits.
 */
export const withdrawsOnlyActor = (
  step: AuthoredStep,
  actor: string,
  schema: CompiledEditorSchema
): boolean => {
  const boundStep: AuthoredStep = isUnboundV4DocumentChange(step.change)
    ? { ...step, change: bindV4DocumentChange(step.change, step.before) }
    : step;
  const batch = verdictBatchOf(boundStep.change);

  if (batch === null || typeof batch === 'string' || 'drops' in batch) {
    return false;
  }

  const site = storedDecisionSiteOf(schema, boundStep.before);
  const allOwnReject = [...batch.actions].every(([change, verdict]) => {
    const list = site.book.occurrences(change);

    return (
      verdict === 'reject' &&
      list.length > 0 &&
      list.every(({ mark }) => mark.author === actor)
    );
  });

  if (!allOwnReject) return false;

  const suggestGrant: SyncGrant = { access: 'suggest', actor, decide: false };

  return (
    decisionReplayOf(boundStep, batch, suggestGrant, schema) !== null ||
    splitCompoundWithdrawalProposal(boundStep, actor, schema) !== null
  );
};

/** What `step` decides, or null when it puts no verdict or compound withdrawal the tab can replay. */
export const syncDecisionOf = (
  step: AuthoredStep,
  actor: string,
  schema: CompiledEditorSchema
): SyncDecision | null => {
  const boundStep: AuthoredStep = isUnboundV4DocumentChange(step.change)
    ? { ...step, change: bindV4DocumentChange(step.change, step.before) }
    : step;
  const batch = verdictBatchOf(boundStep.change);

  if (typeof batch === 'string' || (batch !== null && 'drops' in batch)) {
    return null;
  }

  if (batch !== null) {
    const replay = decisionReplayOf(
      boundStep,
      batch,
      { access: 'edit', actor, decide: true },
      schema
    );

    if (replay) {
      return {
        atHead: (head) => decideAtHead(replay, head, schema)?.change ?? null,
        decidesStructure: decidesStructure(replay),
        matchesRebased: sameSettledStructure,
      };
    }
  }

  const compound = splitCompoundWithdrawalProposal(boundStep, actor, schema);

  if (!compound) return null;

  return {
    atHead: (head, gap = []) =>
      replayCompoundAtHead(compound, { gap, value: head }, actor, schema)
        ?.change ?? null,
    decidesStructure: false,
    skipJudge: true,
  };
};

const decisionCover = (
  step: AuthoredStep,
  batch: VerdictBatch,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  head: SyncHead | undefined
): Cover => {
  const replay = decisionReplayOf(step, batch, grant, schema);

  if (!replay) {
    // Verdict-bearing compound withdrawal + proposal (when a withdrawn mark
    // stays stored with a verdict AND after adds new own pending marks).
    const compound = splitCompoundWithdrawalProposal(
      step,
      grant.actor,
      schema,
      grant.access
    );

    if (compound) {
      if (head !== undefined) {
        const replayed = replayCompoundAtHead(
          compound,
          head,
          grant.actor,
          schema,
          grant.access
        );

        if (!replayed) return { kind: 'stale' };

        return {
          change: replayed.change,
          claims: replayed.claims,
          kind: 'covered',
          ...(replayed.replayedIds.size > 0
            ? { replayedIds: replayed.replayedIds }
            : {}),
        };
      }

      const pCover = ordinaryCover(
        { after: step.after, before: compound.mid, change: compound.residualP },
        { access: 'suggest', actor: grant.actor, decide: false },
        schema,
        grant.access === 'edit'
      );

      if (pCover.kind !== 'covered') {
        return { kind: 'refused', why: { kind: 'unreplayed' } };
      }

      const replayedIds = collectIntroducedIdsOfSteps(
        getV4Steps(compound.decidedW.change) ?? []
      );
      const composed = pCover.change
        ? stripNoopRecordOps(
            compound.decidedW.change.compose(pCover.change, compound.mid),
            step.before
          )
        : undefined;

      return {
        ...(composed ? { change: composed } : {}),
        claims: pCover.claims,
        kind: 'covered',
        ...(replayedIds.size > 0 ? { replayedIds } : {}),
      };
    }

    return { kind: 'refused', why: { kind: 'unreplayed' } };
  }

  const covered = {
    claims: [],
    kind: 'covered' as const,
    ...(decidesStructure(replay)
      ? { matchesRebased: sameSettledStructure, structure: true as const }
      : {}),
  };

  if (head === undefined) return { ...covered, change: replay.decided.change };

  const decided = decideAtHead(replay, head.value, schema);

  if (!decided) return { kind: 'stale' };

  const boundGap: DocumentChange[] = [];
  let gapCursor = step.before;

  for (const entry of head.gap) {
    const bound = isUnboundV4DocumentChange(entry)
      ? bindV4DocumentChange(entry, gapCursor)
      : entry;

    boundGap.push(bound);
    gapCursor = bound.apply(gapCursor);
  }

  const change = keepingGapSpares(
    decided.change,
    step.before,
    boundGap,
    head.value
  );

  return {
    ...covered,
    change,
    judge: decisionJudgeView(
      step,
      replay.decided.built,
      head.value,
      change,
      decided.built
    ),
  };
};

type GridPart = Readonly<{
  above: ReadonlySet<string>;
  node: JsonNode;
  span: Span;
}>;

const gridPartsTakenWhole = (
  step: AuthoredStep,
  judge: Judge,
  schema: CompiledEditorSchema
): TakenGridParts => {
  const holdsParts = gridHoldersOf(schema);
  const removals = [...judge.writes.writes, ...judge.writes.moved].filter(
    (write): write is WriteOf<'removed'> => write.kind === 'removed'
  );
  const parts: GridPart[] = [];

  for (const write of removals) {
    if (
      write.carrier.node !== 'element' ||
      !write.whole ||
      !underNoForeignDeletion(write.under, judge)
    ) {
      continue;
    }

    const { at, root } = write.carrier;
    const index = rootOf(step.before, root);
    const entry = index.nodeStartingAt(at);

    if (!entry) continue;

    const node = index.node(entry.path);

    if (!holdsParts(node)) continue;
    parts.push({
      above: new Set(
        entry.path
          .slice(0, -1)
          .flatMap((_, depth) =>
            claimsOf(index.node(entry.path.slice(0, depth + 1)), judge.head)
          )
          .filter((claim) => claim.kind === 'insert' || claim.kind === 'delete')
          .map(claimKeyOf)
      ),
      node,
      span: { from: at, root, to: entry.to },
    });
  }

  const claimOutlives = ({ above, span }: GridPart) => {
    const claimed = new Set(
      removals
        .filter((write) => inSpan(write.carrier, span))
        .flatMap((write) => write.under.map(claimKeyOf))
        .filter((key) => !above.has(key))
    );
    const holdsClaimed = (under: readonly Claim[]) =>
      under.some((claim) => claimed.has(claimKeyOf(claim)));

    return (
      judge.writes.moved.some(
        (write) =>
          write.kind === 'removed' &&
          inSpan(write.carrier, span) &&
          holdsClaimed(write.under)
      ) ||
      judge.writes.writes.some(
        (write) => write.kind === 'born' && holdsClaimed(write.under)
      )
    );
  };
  const taken = parts.filter((part) => !claimOutlives(part));

  if (taken.length === 0) return NO_TAKEN_PARTS;

  const nodes = new Set(taken.map((part) => part.node));
  const kept = step.after.roots ?? {};

  return {
    roots: new Set(
      [
        ...rootsOwnedOnlyWithin(schema, step.before, (node) => nodes.has(node)),
      ].filter((root) => !Object.hasOwn(kept, root))
    ),
    spans: taken.map((part) => part.span),
  };
};

const validateResidualProposal = (
  mid: JsonEditorValue,
  after: JsonEditorValue,
  residualChange: DocumentChange,
  grant: SyncGrant,
  schema: CompiledEditorSchema
): AuthoredWrite | null => {
  const proposalStep: AuthoredStep = {
    after,
    before: mid,
    change: residualChange,
  };
  const writes = authoredWritesOf(proposalStep);
  const proposalGrant: SyncGrant = {
    access: 'suggest',
    actor: grant.actor,
    decide: false,
  };
  const judge = createJudge(
    proposalStep,
    proposalGrant,
    schema,
    writes,
    grant.access === 'edit'
  );

  return firstUncovered(writes, judge) ?? null;
};

const stripNoopRecordOps = (
  change: DocumentChange,
  base: JsonEditorValue
): DocumentChange => {
  const records = getInternalDocumentChangeRecords(change);

  if (records.size === 0) return change;

  const baseStore = getValueRecords(base);
  const filtered = new Map<string, Map<string, string | null>>();
  let droppedAny = false;

  for (const [set, entries] of records) {
    const kept = new Map<string, string | null>();

    for (const [id, next] of entries) {
      const current = getRecordText(baseStore, set, id) ?? null;

      if (next === current) {
        droppedAny = true;
      } else {
        kept.set(id, next);
      }
    }
    if (kept.size > 0) filtered.set(set, kept);
  }

  return droppedAny ? withDocumentChangeRecords(change, filtered) : change;
};

const textOfNode = (node: JsonNode): string =>
  typeof node.text === 'string'
    ? node.text
    : (node.children ?? []).map(textOfNode).join('');

const nonEmptyTextLeavesOf = (node: JsonNode): readonly JsonNode[] =>
  typeof node.text === 'string'
    ? node.text.length > 0
      ? [node]
      : []
    : (node.children ?? []).flatMap(nonEmptyTextLeavesOf);

const restingIncarnationsAt = (
  children: readonly JsonNode[],
  host: JsonNode | null,
  judge: Judge
): ReadonlySet<string> => {
  const resting = new Set<string>();
  const add = (mark: MarkBase) => {
    const inc = incarnationOf(mark);

    if (
      !isOwn(mark, judge) &&
      !isEditingChange(mark.change) &&
      !judge.head.hasVerdict(inc)
    ) {
      resting.add(inc);
    }
  };

  if (host) {
    for (const mark of readAuthoredMarks(host)) {
      if (mark.kind === 'format' && mark.key === 'type') add(mark);
    }
  }
  const scan = (level: readonly JsonNode[]) => {
    for (const child of level) {
      const marks = readAuthoredMarks(child);

      for (const mark of marks) {
        if (
          mark.kind === 'delete' ||
          mark.kind === 'join' ||
          mark.kind === 'unwrap'
        ) {
          add(mark);
        }
      }
      if (marks.some((mark) => mark.kind === 'unwrap') && child.children) {
        scan(child.children);
      }
    }
  };

  scan(children);

  return resting;
};

const completionFillsOf = (
  step: AuthoredStep,
  judge: Judge,
  schema: CompiledEditorSchema
): CompletionFills => {
  const bornWrites = judge.writes.writes.filter(
    (write): write is WriteOf<'born'> => write.kind === 'born'
  );
  const candidateCarriers = new Set<string>();
  const candidateInserts = new Set<string>();

  for (const write of bornWrites) {
    if (write.carrier.node !== 'element') continue;

    const foreignInserts = write.unheld.filter(
      (claim) => claim.kind === 'insert' && !isOwn(claim, judge)
    );

    if (foreignInserts.length === 0) continue;

    const afterIndex = rootOf(step.after, write.carrier.root);
    const entry = afterIndex.nodeStartingAt(write.carrier.at);

    if (!entry) continue;

    const node = afterIndex.node(entry.path);

    if (textOfNode(node).length > 0) continue;

    const parentPath = entry.path.slice(0, -1);
    const parentNode =
      parentPath.length === 0 ? null : afterIndex.node(parentPath);
    const parentType =
      parentNode && typeof parentNode.type === 'string'
        ? parentNode.type
        : null;
    const site = { path: parentPath, root: write.carrier.root };

    if (
      !isCompletionNodeEveryEditorBuilds(
        step.after,
        schema,
        site,
        node,
        parentType
      )
    ) {
      continue;
    }

    const siteChildren =
      parentNode?.children ??
      readDocumentRootChildren(step.after, write.carrier.root) ??
      [];
    const resting = restingIncarnationsAt(siteChildren, parentNode, judge);

    if (!foreignInserts.every((claim) => resting.has(incarnationOf(claim)))) {
      continue;
    }

    candidateCarriers.add(carrierKey(write.carrier));
    for (const desc of afterIndex.nodeRangesTouching(entry.from, entry.to)) {
      if (desc.from > entry.from && desc.to <= entry.to) {
        candidateCarriers.add(
          carrierKey({
            at: desc.from,
            node: desc.kind,
            root: write.carrier.root,
          })
        );
      }
    }
    for (const claim of foreignInserts) {
      candidateInserts.add(claimKeyOf(claim));
    }
  }

  if (candidateInserts.size === 0) return NO_COMPLETION_FILLS;

  for (const write of judge.writes.writes) {
    if (
      write.kind === 'born' &&
      !candidateCarriers.has(carrierKey(write.carrier))
    ) {
      for (const claim of write.unheld) {
        candidateInserts.delete(claimKeyOf(claim));
      }
    } else if (write.kind === 'claimed') {
      candidateInserts.delete(claimKeyOf(write.claim));
    }
  }

  return candidateInserts.size === 0
    ? NO_COMPLETION_FILLS
    : { carriers: candidateCarriers, inserts: candidateInserts };
};

const holdsCutStart = (
  node: JsonNode,
  author: string,
  incarnation: string,
  cut: string
): boolean =>
  readAuthoredMarks(node).some(
    (mark) =>
      mark.kind === 'split' &&
      mark.cut === cut &&
      mark.side === 'start' &&
      mark.author === author &&
      incarnationOf(mark) === incarnation
  ) ||
  (node.children ?? []).some((child) =>
    holdsCutStart(child, author, incarnation, cut)
  );

const shiftedCutEndsOf = (step: AuthoredStep, judge: Judge): ShiftedCutEnds => {
  const released = new Set<string>();
  const born = new Set<string>();
  const cutHalves = judge.cutHalves();

  for (const write of judge.writes.writes) {
    if (
      write.kind !== 'released' ||
      'value' in write ||
      write.carrier.node !== 'element' ||
      write.claim.kind !== 'split' ||
      write.claim.cut === undefined ||
      write.claim.side !== 'end'
    ) {
      continue;
    }

    const halfKey = halfKeyOf(write.claim);

    if (halfKey === null || !cutHalves.has(halfKey)) continue;

    const claimKey = claimKeyOf(write.claim);
    const releaseCount = judge.writes.writes.filter(
      (other) =>
        other.kind === 'released' &&
        !('value' in other) &&
        claimKeyOf(other.claim) === claimKey
    ).length;

    if (releaseCount !== 1) continue;

    const afterIndex = rootOf(step.after, write.carrier.root);
    const releasedEntry = afterIndex.nodeStartingAt(write.carrier.at);

    if (!releasedEntry) continue;

    const releasedType = afterIndex.node(releasedEntry.path).type;
    const match = judge.writes.writes.find(
      (other): other is WriteOf<'born'> =>
        other.kind === 'born' &&
        other.carrier.node === 'element' &&
        other.carrier.root === write.carrier.root &&
        other.under.some((claim) => claimKeyOf(claim) === claimKey)
    );

    if (!match) continue;

    const bornEntry = afterIndex.nodeStartingAt(match.carrier.at);

    if (
      !bornEntry ||
      bornEntry.from <= releasedEntry.from ||
      afterIndex.node(bornEntry.path).type !== releasedType
    ) {
      continue;
    }

    const blockPath = bornEntry.path.slice(0, -1);

    if (blockPath.length === 0) continue;

    const parentPath = blockPath.slice(0, -1);
    const siblings =
      parentPath.length === 0
        ? (readDocumentRootChildren(step.after, write.carrier.root) ?? [])
        : (afterIndex.node(parentPath).children ?? []);
    const nextBlock = siblings[(blockPath.at(-1) ?? -1) + 1];

    if (
      !nextBlock ||
      !holdsCutStart(
        nextBlock,
        write.claim.author,
        incarnationOf(write.claim),
        write.claim.cut
      )
    ) {
      continue;
    }

    released.add(`${carrierKey(write.carrier)}:${claimKey}`);
    born.add(`${carrierKey(match.carrier)}:${claimKey}`);
  }

  return released.size === 0 ? NO_SHIFTED_CUT_ENDS : { born, released };
};

const foreignCutEndsIn = (
  node: JsonNode,
  judge: Judge
): Array<
  Readonly<{
    author: string;
    cut: string;
    incarnation: string;
    type: unknown;
  }>
> => [
  ...readAuthoredMarks(node).flatMap((mark) =>
    mark.kind === 'split' &&
    mark.cut !== undefined &&
    mark.side === 'end' &&
    !isOwn(mark, judge)
      ? [
          {
            author: mark.author,
            cut: mark.cut,
            incarnation: incarnationOf(mark),
            type: node.type,
          },
        ]
      : []
  ),
  ...(node.children ?? []).flatMap((child) => foreignCutEndsIn(child, judge)),
];

const holdsElementOfType = (node: JsonNode, type: unknown): boolean =>
  (node.children ?? []).some(
    (child) => child.type === type || holdsElementOfType(child, type)
  );

const separatesForeignCutOf = (
  step: AuthoredStep,
  write: WriteOf<'born'>,
  judge: Judge
): boolean => {
  if (write.carrier.node !== 'element') return false;

  const afterIndex = rootOf(step.after, write.carrier.root);
  const entry = afterIndex.nodeStartingAt(write.carrier.at);

  if (!entry || entry.path.length === 0) return false;

  const parentPath = entry.path.slice(0, -1);
  const siblings =
    parentPath.length === 0
      ? (readDocumentRootChildren(step.after, write.carrier.root) ?? [])
      : (afterIndex.node(parentPath).children ?? []);
  const index = entry.path.at(-1) ?? -1;
  const prevBlock = siblings[index - 1];
  const nextBlock = siblings[index + 1];

  if (!prevBlock || !nextBlock) return false;

  const bornNode = afterIndex.node(entry.path);

  return foreignCutEndsIn(prevBlock, judge).some(
    ({ author, cut, incarnation, type }) =>
      holdsCutStart(nextBlock, author, incarnation, cut) &&
      holdsElementOfType(bornNode, type)
  );
};

const promotesChildDeletionOf = (
  step: AuthoredStep,
  write: WriteOf<'claimed'>,
  judge: Judge
) => {
  if (
    write.claim.kind !== 'delete' ||
    write.carrier.node !== 'element' ||
    write.was.some((claim) => claim.kind === 'insert')
  ) {
    return false;
  }

  const key = claimKeyOf(write.claim);

  if (
    judge.writes.writes.some(
      (other) => other.kind === 'minted' && claimKeyOf(other.claim) === key
    )
  ) {
    return false;
  }

  const afterIndex = rootOf(step.after, write.carrier.root);
  const entry = afterIndex.nodeStartingAt(write.carrier.at);

  if (!entry) return false;

  const afterNode = afterIndex.node(entry.path);
  const leaves = nonEmptyTextLeavesOf(afterNode);

  if (leaves.length === 0) return false;

  const afterFacts = factsOf(step.after);

  return leaves.every((leaf) =>
    claimsOf(leaf, afterFacts).some((claim) => claimKeyOf(claim) === key)
  );
};

const rekeyedJoinCopiesOf = (
  step: AuthoredStep,
  judge: Judge
): RekeyedJoinCopies => {
  const candidates = judge.writes.writes.filter(
    (write): write is WriteOf<'minted'> =>
      write.kind === 'minted' &&
      (write.claim.kind === 'join' || write.claim.kind === 'joined') &&
      write.claim.key !== undefined &&
      !isOwn(write.claim, judge)
  );

  if (candidates.length === 0) return NO_REKEYED_JOIN_COPIES;

  const struckOriginals = judge.writes.writes.flatMap((write) => {
    if (
      write.kind !== 'claimed' ||
      write.carrier.node !== 'element' ||
      write.claim.kind !== 'delete' ||
      !isOwnPending(write.claim, judge)
    ) {
      return [];
    }

    const afterIndex = rootOf(step.after, write.carrier.root);
    const entry = afterIndex.nodeStartingAt(write.carrier.at);

    if (!entry) return [];

    const node = afterIndex.node(entry.path);
    const joins = write.was.filter(
      (claim): claim is Extract<Claim, { kind: 'join' | 'joined' }> =>
        (claim.kind === 'join' || claim.kind === 'joined') &&
        claim.key !== undefined
    );

    return joins.map((orig) => ({
      moveInc: incarnationOf(write.claim),
      orig,
      text: textOfNode(node),
      type: node.type,
      used: false,
    }));
  });

  if (struckOriginals.length === 0) return NO_REKEYED_JOIN_COPIES;

  const carriers = new Set<string>();
  const claims = new Set<string>();

  for (const { claim } of candidates) {
    const key = claimKeyOf(claim);

    if (
      judge.writes.writes.some(
        (write) => write.kind === 'claimed' && claimKeyOf(write.claim) === key
      )
    ) {
      continue;
    }

    const bornMatches = judge.writes.writes.filter(
      (write): write is WriteOf<'born'> =>
        write.kind === 'born' &&
        write.unheld.some((each) => claimKeyOf(each) === key)
    );

    if (bornMatches.length === 0) continue;

    const matchedOriginals: typeof struckOriginals = [];
    let allValid = true;

    for (const born of bornMatches) {
      if (born.carrier.node !== 'element') {
        allValid = false;
        break;
      }

      const ownInsertIncs = new Set(
        born.under
          .filter((each) => each.kind === 'insert' && isOwnPending(each, judge))
          .map(incarnationOf)
      );

      if (ownInsertIncs.size === 0) {
        allValid = false;
        break;
      }

      const afterIndex = rootOf(step.after, born.carrier.root);
      const entry = afterIndex.nodeStartingAt(born.carrier.at);

      if (!entry) {
        allValid = false;
        break;
      }

      const node = afterIndex.node(entry.path);
      const text = textOfNode(node);
      const match = struckOriginals.find(
        (candidate) =>
          !candidate.used &&
          ownInsertIncs.has(candidate.moveInc) &&
          candidate.type === node.type &&
          candidate.text === text &&
          candidate.orig.kind === claim.kind &&
          candidate.orig.at === claim.at &&
          candidate.orig.author === claim.author &&
          candidate.orig.change === claim.change &&
          candidate.orig.inc === claim.inc &&
          candidate.orig.key !== claim.key
      );

      if (!match) {
        allValid = false;
        break;
      }
      matchedOriginals.push(match);
    }

    if (!allValid) continue;
    for (const match of matchedOriginals) match.used = true;
    for (const born of bornMatches) carriers.add(carrierKey(born.carrier));
    claims.add(key);
  }

  return claims.size === 0 ? NO_REKEYED_JOIN_COPIES : { carriers, claims };
};

const createJudge = (
  step: AuthoredStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  writes: AuthoredWrites,
  allowEditExternalRecords?: boolean
): Judge => {
  let completionFills: CompletionFills | undefined;
  let cutHalves: ReadonlySet<string> | undefined;
  let headCutHalves: ReadonlySet<string> | undefined;
  let rekeyedJoinCopies: RekeyedJoinCopies | undefined;
  let shiftedCutEnds: ShiftedCutEnds | undefined;
  let takenGridParts: TakenGridParts | undefined;
  let afterStore: RecordStore | undefined;
  const namedIdsBySet = new Map<string, ReadonlySet<string> | null>();
  const judge: Judge = {
    after: step.after,
    allowEditExternalRecords,
    completionFills: () => {
      completionFills ??= completionFillsOf(step, judge, schema);

      return completionFills;
    },
    spareEveryEditorBuilds: ({ site, spare }) =>
      isSpareEveryEditorBuilds(
        step.after,
        schema,
        site.kind === 'root' ? { path: [], root: site.root } : site,
        spare
      ),
    unreachedSpare: ({ site, spare }) =>
      isUnreachedSpare(
        step.after,
        schema,
        site.kind === 'root' ? { path: [], root: site.root } : site,
        spare.type
      ),
    cutHalves: () => {
      cutHalves ??= cutHalvesIn(step.after);

      return cutHalves;
    },
    grant,
    head: factsOf(step.before),
    headCutHalves: () => {
      headCutHalves ??= cutHalvesIn(step.before);

      return headCutHalves;
    },
    namedIdsInAfter: (set) => {
      const spec = schema.recordSets.get(set);

      if (!spec?.namedBy) return new Set();
      if (!namedIdsBySet.has(set)) {
        afterStore ??= getValueRecords(step.after);
        namedIdsBySet.set(set, collectNamedIdsInStore(spec, afterStore));
      }

      return namedIdsBySet.get(set) ?? null;
    },
    promotesChildDeletion: (write) =>
      promotesChildDeletionOf(step, write, judge),
    rekeyedJoinCopies: () => {
      rekeyedJoinCopies ??= rekeyedJoinCopiesOf(step, judge);

      return rekeyedJoinCopies;
    },
    schema,
    separatesForeignCut: (write) => separatesForeignCutOf(step, write, judge),
    shiftedCutEnds: () => {
      shiftedCutEnds ??= shiftedCutEndsOf(step, judge);

      return shiftedCutEnds;
    },
    takenGridParts: () => {
      takenGridParts ??= gridPartsTakenWhole(step, judge, schema);

      return takenGridParts;
    },
    writes,
  };

  return judge;
};

const ordinaryCover = (
  step: AuthoredStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  allowEditExternalRecords = false
): Cover => {
  const writes = authoredWritesOf(step);
  const claims = changeClaimsOf(writes.claims);
  const judge = createJudge(
    step,
    grant,
    schema,
    writes,
    allowEditExternalRecords
  );
  const uncovered = firstUncovered(writes, judge);

  if (!uncovered) {
    const recomputed: EventRecord[] = [];

    for (const write of writes.writes) {
      if (write.kind !== 'event' || write.op !== 'put') continue;

      const expectedLamport =
        1 +
        judge.head.maxLamportForVv(
          write.record.vv,
          write.record.scope,
          write.record.clock
        );

      if (write.record.lamport !== expectedLamport) {
        recomputed.push(
          eventRecordOf({
            ...write.record,
            lamport: expectedLamport,
          })
        );
      }
    }

    if (recomputed.length > 0) {
      return {
        change: withDocumentChangeRecords(
          step.change,
          composeRecordOps(
            getInternalDocumentChangeRecords(step.change),
            putEvents(recomputed)
          )
        ),
        claims,
        kind: 'covered',
      };
    }

    return { claims, kind: 'covered' };
  }

  const withdrawn = ownChangesRemovedBy(step, grant.actor);
  const decided =
    withdrawn.length > 0 && replaysWithdrawal(step, withdrawn, schema);

  if (decided) {
    return { claims, change: decided.change, kind: 'covered' };
  }

  const compound = splitCompoundWithdrawalProposal(
    step,
    grant.actor,
    schema,
    grant.access
  );

  if (compound) {
    const pCover = ordinaryCover(
      { after: step.after, before: compound.mid, change: compound.residualP },
      { access: 'suggest', actor: grant.actor, decide: false },
      schema,
      grant.access === 'edit'
    );

    if (pCover.kind === 'covered') {
      const replayedIds = collectIntroducedIdsOfSteps(
        getV4Steps(compound.decidedW.change) ?? []
      );
      const composed = pCover.change
        ? stripNoopRecordOps(
            compound.decidedW.change.compose(pCover.change, compound.mid),
            step.before
          )
        : undefined;

      return {
        ...(composed ? { change: composed } : {}),
        claims: pCover.claims,
        kind: 'covered',
        ...(replayedIds.size > 0 ? { replayedIds } : {}),
      };
    }
  }

  return { kind: 'refused', why: { kind: 'uncovered', write: uncovered } };
};

// The room covers an undo only as its own take-back of the entry that put
// these records, so the batch's bytes are compared, not judged write by write.
const takeBackCover = (step: AuthoredStep, { drops }: VerdictDrops): Cover => {
  const store = getValueRecords(step.before);
  const records = drops.flatMap((id) => {
    const json = getRecordText(store, VERDICTS, id);
    const record = json === undefined ? null : parseVerdict(id, json);

    return record ? [record] : [];
  });

  if (records.length < drops.length) {
    return { kind: 'refused', why: { kind: 'unreadable' } };
  }

  const rejected = records.every(({ verdict }) => verdict === 'reject')
    ? [...new Set(records.map(({ member }) => member.change))]
    : null;

  return {
    claims: changeClaimsOf(authoredWritesOf(step).claims),
    kind: 'takes-back',
    rejected,
    set: VERDICTS,
    verdicts: drops,
  };
};

export function grantCovers(
  step: AuthoredStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema
): Cover;
export function grantCovers(
  step: AuthoredStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  head: SyncHead | undefined
): Cover | SyncAtHead;
export function grantCovers(
  step: AuthoredStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  head?: SyncHead
): Cover | SyncAtHead {
  if (grant.access === 'read') {
    return { kind: 'refused', why: { kind: 'unreadable' } };
  }

  const boundStep: AuthoredStep = isUnboundV4DocumentChange(step.change)
    ? { ...step, change: bindV4DocumentChange(step.change, step.before) }
    : step;
  const batch = verdictBatchOf(boundStep.change);

  if (batch === null) {
    if (head === undefined) {
      return ordinaryCover(boundStep, grant, schema);
    }

    if (mayBeCompoundWithdrawalChange(boundStep.change)) {
      const pureWithdrawn = ownChangesRemovedBy(boundStep, grant.actor);

      if (
        pureWithdrawn.length === 0 ||
        replaysWithdrawal(boundStep, pureWithdrawn, schema) === null
      ) {
        const compound = splitCompoundWithdrawalProposal(
          boundStep,
          grant.actor,
          schema,
          grant.access
        );

        if (compound) {
          const replayed = replayCompoundAtHead(
            compound,
            head,
            grant.actor,
            schema,
            grant.access
          );

          if (!replayed) return { kind: 'stale' };

          return {
            change: replayed.change,
            claims: replayed.claims,
            kind: 'covered',
            ...(replayed.replayedIds.size > 0
              ? { replayedIds: replayed.replayedIds }
              : {}),
          };
        }
      }
    }

    return { kind: 'at-head' };
  }
  if (typeof batch === 'string') {
    return { kind: 'refused', why: { kind: batch } };
  }
  if ('drops' in batch) return takeBackCover(boundStep, batch);

  return decisionCover(boundStep, batch, grant, schema, head);
}
