import {
  bindV4DocumentChange,
  type DocumentChange,
  getInternalDocumentChangeRecords,
  isUnboundV4DocumentChange,
  withDocumentChangeRecords,
} from '../../core/change/document-change';
import type { JsonEditorValue, JsonNode } from '../../core/change/tokens';
import { rootsOwnedOnlyWithin } from '../../core/element-owned-root-index';
import {
  getRecordText,
  getRecordEntries,
  getValueRecords,
} from '../../core/record-store';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import { gridHoldersOf } from '../../core/survival';
import type { SyncDecision } from '../../sync/client/decision';
import type {
  ChangeClaim,
  SyncAtHead,
  SyncGrant,
  SyncHead,
  SyncJudgeView,
  SyncTakeBack,
} from '../../sync/server/grant';
import {
  type DecisionRequest,
  type DecisionSite,
  storedDecisionSiteOf,
} from '../decision';
import { rootOf } from '../ledger/roots';
import { type FormatTag, keyTips, sameValue } from '../tree/layers';
import { isClaim, type MarkBase } from '../tree/marks';
import { isSpareEveryEditorBuilds, isUnreachedSpare } from '../tree/reserves';
import { editingChangeOf, isEditingChange } from './editing';
import { claimsOf, factsOf, type ReviewFacts } from './facts';
import { incarnationOf, parseVerdict, VERDICTS } from './records';
import {
  claimBasesIn,
  contentMembersOf,
  decideAtHead,
  decideForReplay,
  decidesStructure,
  decideWithdrawal,
  decisionJudgeView,
  keepingGapSpares,
  ownChangesRemovedBy,
  ownIncarnationsRemovedBy,
  replayAt,
  replaysWithdrawal,
  sameSettledStructure,
  type VerdictBatch,
  verdictBatchOf,
  type VerdictDrops,
} from './replay';
import {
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

type Judge = Readonly<{
  spareEveryEditorBuilds: (write: WriteOf<'reserve'>) => boolean;
  cutHalves: () => ReadonlySet<string>;
  grant: SyncGrant;
  head: ReviewFacts;
  headCutHalves: () => ReadonlySet<string>;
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

const RULES: { [K in OrdinaryKind]: Rule<K> } = {
  born: {
    editing: ({ unheld }, judge) =>
      unheld.every((claim) => isOwn(claim, judge)),
    own: (write, judge) =>
      underOwnStructure(write, judge) &&
      write.unheld.every((claim) => isOwn(claim, judge)),
  },
  claimed: {
    editing: ({ claim, was }, judge) =>
      isOwn(claim, judge) && underNoForeignDeletion(was, judge),
    own: ({ claim, was }, judge) =>
      isOwnPending(claim, judge) &&
      (claim.kind !== 'insert' || underOwnInsertion(was, judge)),
  },
  end: { editing: endPlaced, own: endPlaced },
  context: {
    editing: NEVER,
    own: (write, judge) =>
      write.op === 'put' &&
      (write.carried ||
        (write.minted && isOwn(write.record.member, judge)) ||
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
      isOwn(claim, judge) &&
      claim.change === editingChangeOf(judge.grant.actor),
    own: ({ claim }, judge) => isOwnPending(claim, judge),
  },
  released: {
    editing: NEVER,
    own: (write, judge) =>
      'value' in write
        ? isEditingChange(write.claim.change) &&
          isOwn(write.claim, judge) &&
          sameValue(write.claim.before, write.value.after)
        : isOwn(write.claim, judge) &&
          (WITHDRAWAL_KEEPS.has(write.claim.kind) ||
            joinsOtherHalfOfCut(write, judge)),
  },
  removed: {
    editing: (write, judge) =>
      otherCutsCanRejoin(write, judge) &&
      (underNoForeignDeletion(write.under, judge) ||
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
    own: ({ keys, under }, judge) =>
      keys.every((key) => endsAtOwnTopWrite(key, under, judge)),
  },
};

const isCovered = <K extends OrdinaryKind>(
  kind: K,
  write: WriteOf<K>,
  judge: Judge
) => {
  const rule = RULES[kind];

  return (
    rule.own(write, judge) ||
    (judge.grant.access === 'edit' && rule.editing(write, judge))
  );
};

const putBaseOf = (write: AuthoredWrite) => {
  if (write.kind === 'minted') return write.claim;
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

/** What `step` decides, or null when it puts no verdict the tab can replay. */
export const syncDecisionOf = (
  step: AuthoredStep,
  actor: string,
  schema: CompiledEditorSchema
): SyncDecision | null => {
  const batch = verdictBatchOf(step.change);

  if (batch === null || typeof batch === 'string' || 'drops' in batch) {
    return null;
  }

  const replay = decisionReplayOf(
    step,
    batch,
    { access: 'edit', actor, decide: true },
    schema
  );

  return (
    replay && {
      atHead: (head) => decideAtHead(replay, head, schema)?.change ?? null,
      decidesStructure: decidesStructure(replay),
      matchesRebased: sameSettledStructure,
    }
  );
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
    const site = storedDecisionSiteOf(schema, step.before);
    const withdrawsOnlyOwn = [...batch.actions].every(([change, verdict]) => {
      const list = site.book.occurrences(change);

      return (
        verdict === 'reject' &&
        list.length > 0 &&
        list.every(({ mark }) => mark.author === grant.actor)
      );
    });

    if (withdrawsOnlyOwn) {
      const decided = decideForReplay(
        step.before,
        {
          actions: new Map([
            ...batch.actions,
            ...ownIncarnationsRemovedBy(step, grant.actor).map(
              (change) => [change, 'reject'] as const
            ),
          ]),
          token: () => batch.token,
          withdraws: true,
        },
        site,
        schema
      );

      if (decided) {
        const mid = decided.value;
        const residualChange = stripNoopRecordOps(
          decided.change.invert(step.before).compose(step.change, mid),
          mid
        );

        if (
          !residualChange.empty &&
          validateResidualProposal(
            mid,
            step.after,
            residualChange,
            grant,
            schema
          ) === null
        ) {
          if (head !== undefined) return { kind: 'stale' };

          return {
            claims: changeClaimsOf(authoredWritesOf(step).claims),
            kind: 'covered',
          };
        }
      }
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
  let cutHalves: ReadonlySet<string> | undefined;
  let headCutHalves: ReadonlySet<string> | undefined;
  let takenGridParts: TakenGridParts | undefined;
  const proposalGrant: SyncGrant = {
    access: 'suggest',
    actor: grant.actor,
    decide: false,
  };
  const judge: Judge = {
    spareEveryEditorBuilds: ({ site, spare }) =>
      isSpareEveryEditorBuilds(
        after,
        schema,
        site.kind === 'root' ? { path: [], root: site.root } : site,
        spare
      ),
    unreachedSpare: ({ site, spare }) =>
      isUnreachedSpare(
        after,
        schema,
        site.kind === 'root' ? { path: [], root: site.root } : site,
        spare.type
      ),
    cutHalves: () => {
      cutHalves ??= cutHalvesIn(after);

      return cutHalves;
    },
    grant: proposalGrant,
    head: factsOf(mid),
    headCutHalves: () => {
      headCutHalves ??= cutHalvesIn(mid);

      return headCutHalves;
    },
    takenGridParts: () => {
      takenGridParts ??= gridPartsTakenWhole(proposalStep, judge, schema);

      return takenGridParts;
    },
    writes,
  };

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

const isCompoundWithdrawalProposal = (
  step: AuthoredStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema
): boolean => {
  const removed = ownIncarnationsRemovedBy(step, grant.actor);

  if (removed.length === 0) return false;

  const decided = decideWithdrawal(step.before, removed, schema);

  if (!decided) return false;

  const mid = decided.value;
  const residualChange = stripNoopRecordOps(
    decided.change.invert(step.before).compose(step.change, mid),
    mid
  );

  return (
    !residualChange.empty &&
    validateResidualProposal(mid, step.after, residualChange, grant, schema) ===
      null
  );
};

const ordinaryCover = (
  step: AuthoredStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema
): Cover => {
  const writes = authoredWritesOf(step);
  const claims = changeClaimsOf(writes.claims);
  let cutHalves: ReadonlySet<string> | undefined;
  let headCutHalves: ReadonlySet<string> | undefined;
  let takenGridParts: TakenGridParts | undefined;
  const judge: Judge = {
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
    takenGridParts: () => {
      takenGridParts ??= gridPartsTakenWhole(step, judge, schema);

      return takenGridParts;
    },
    writes,
  };
  const uncovered = firstUncovered(writes, judge);

  if (!uncovered) return { claims, kind: 'covered' };

  const withdrawn = ownChangesRemovedBy(step, grant.actor);
  const decided =
    withdrawn.length > 0 && replaysWithdrawal(step, withdrawn, schema);

  if (decided) {
    return { claims, change: decided.change, kind: 'covered' };
  }
  if (isCompoundWithdrawalProposal(step, grant, schema)) {
    return { claims, kind: 'covered' };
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
  const boundStep: AuthoredStep = isUnboundV4DocumentChange(step.change)
    ? { ...step, change: bindV4DocumentChange(step.change, step.before) }
    : step;
  const batch = verdictBatchOf(boundStep.change);

  if (batch === null) {
    if (head === undefined) {
      return ordinaryCover(boundStep, grant, schema);
    }

    const pureWithdrawn = ownChangesRemovedBy(boundStep, grant.actor);

    if (
      (pureWithdrawn.length === 0 ||
        replaysWithdrawal(boundStep, pureWithdrawn, schema) === null) &&
      isCompoundWithdrawalProposal(boundStep, grant, schema)
    ) {
      return { kind: 'stale' };
    }

    return { kind: 'at-head' };
  }
  if (typeof batch === 'string') {
    return { kind: 'refused', why: { kind: batch } };
  }
  if ('drops' in batch) return takeBackCover(boundStep, batch);

  return decisionCover(boundStep, batch, grant, schema, head);
}
