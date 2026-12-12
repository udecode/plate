import {
  createInternalDocumentChange,
  type DocumentChange,
} from '../../core/change/document-change';
import {
  DocumentIndex,
  type NodeList,
  rootNodesOf,
} from '../../core/change/document-index';
import { jsonEqual } from '../../core/change/json';
import {
  applyPropertyModifications,
  propertyDeltaFromModifications,
  RootChange,
  type RootChangeSection,
  semanticPropertyModifications,
} from '../../core/change/root-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonNode,
  PreparedTokenSlice,
  PROPERTY_SECTION_LENGTH,
  tokensEqual,
} from '../../core/change/tokens';
import type { PropertyModification } from '../../core/change/transform';
import type { ConstructionSlot } from '../../core/content-completion';
import {
  elementSplitOutput,
  isLeftOutDefault,
} from '../../core/default-storage';
import {
  canonicalizeCompiledTextProperties,
  readEmptyText,
  withPropertyDraws,
} from '../../core/editor-schema';
import {
  composeRecordOps,
  deriveValue,
  NO_RECORD_OPS,
  type RecordOps,
} from '../../core/record-store';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import { storedElementIdOf } from '../../core/stored-element-id';
import {
  gridHoldersOf,
  gridPartsOf,
  leftWithNoGridPart,
  survivalUnder,
} from '../../core/survival';
import type { Path } from '../../interfaces/path';
import { getDefined } from '../../internal/get-defined';
import { rootOf } from '../ledger/roots';
import { countLedgerWork } from '../ledger/work';
import { heldNode, heldProps, textContextAt } from '../tree/holds';
import {
  decideKey,
  type FormatTag,
  type KeyReading,
  keyTips,
  type LayerValue,
  tipsWrittenValue,
  valueAfterLeaving,
} from '../tree/layers';
import {
  type AuthoredMember,
  deletionOf,
  followsOf,
  heldOf,
  isAuthoredSetValued,
  isClaim,
  isKeyedSplit,
  isPlaceChange,
  isStructureChange,
  readAuthoredMarks,
  readMembers,
  dissolveClaimsOf,
  withMembers,
} from '../tree/marks';
import { buildClaimsIn } from '../tree/reserves';
import {
  type AuthoredResolveSchema,
  decidedJoinLeavesInPlace,
  isMovedStanding,
  isTextBlock,
  markInsertsNode,
  markRemovesNode,
  placementLinksIn,
  slotDecidingInsertions,
  startOccupants,
  slotFate,
} from '../tree/resolve';
import {
  putRootSpares,
  type Spare,
  sparesIn,
  slotKeyOf,
  takeSpare,
  withBuiltSpares,
} from '../tree/spares';
import { createDependencies, type Dependencies } from './dependencies';
import { isEditingChange } from './editing';
import {
  claimsOf,
  isJoinAside,
  isAccepted,
  outcomeOf,
  type ReviewFacts,
  standingClaimsOf,
} from './facts';
import {
  changeOfLink,
  incarnationOf,
  type LandedRecord,
  landedOf,
  putContexts,
  putLanded,
  RESERVES,
  splitLinkOf,
} from './records';

type Node = Readonly<Record<string, unknown>> & {
  children?: readonly Node[];
  text?: string;
};

const isText = (node: Node) => typeof node.text === 'string';

export type SettleScope = 'document' | ReadonlyMap<string, ReadonlySet<number>>;

type RootEdits = Readonly<{
  change: () => RootChange | null;
  donate: (path: Path, read: Node, built: Node) => void;
  drop: (path: Path) => void;
  props: (path: Path, was: Node, now: Node) => void;
  refill: (path: Path) => void;
}>;

type Pass = Readonly<{
  /** Writes what a node's insertions rest on once some of them are accepted. */
  dependencies: Dependencies;
  donateReservedId: boolean;
  edits: Map<string, RootEdits>;
  facts: ReviewFacts;
  gone: WeakSet<Node>;
  indexOf: (root: string) => DocumentIndex;
  landed: Map<string, LandedRecord>;
  liveLinkByRootWalk: (node: Node, root: string, link: string) => boolean;
  liveSplitByRootWalk: (root: string, link: string) => boolean;
  loading: boolean;
  reopenedRejections: Set<string>;
  reserveWrites: Map<string, string | null>;
  resolveSchema: () => AuthoredResolveSchema;
  returnsHeld: boolean;
  schema: CompiledEditorSchema;
  stillBuilds: (
    container: Node | null,
    children: readonly Node[],
    root: string,
    slots: readonly ConstructionSlot[],
    type: string | null
  ) => boolean;
}>;

type Site = Readonly<{
  outer: Site | null;
  parent: Node | null;
  parentPath: Path;
  root: string;
}>;

type Level = Readonly<{ nodes: readonly Node[]; readIndex: readonly number[] }>;

type Replacements = Readonly<{
  into: ReadonlyMap<number, readonly Node[]>;
  taken: ReadonlySet<string>;
}>;

type LeftLevel = Readonly<{
  nodes: NodeList<Node> | readonly Node[];
  taken: ReadonlySet<string>;
  waits: boolean;
}>;

const NOTHING_TAKEN: ReadonlySet<string> = new Set();

const propsOf = ({ children: _children, text: _text, ...props }: Node) => props;

const propertySection = (
  index: () => DocumentIndex,
  path: Path,
  was: Node,
  now: Node
): RootChangeSection | null => {
  const modifications = semanticPropertyModifications(
    propsOf(was),
    propsOf(now),
    (key) => isAuthoredSetValued(null, key)
  );

  if (modifications.length === 0) return null;

  const { from } = index().nodeRange(path);

  return {
    from,
    properties: propertyDeltaFromModifications(modifications),
    to: from + 1,
  };
};

const donation = (
  index: DocumentIndex,
  path: Path,
  read: Node,
  built: Node
): RootChangeSection[] => {
  const props = propertySection(() => index, path, read, built);
  const content = {
    from: index.childPosition(path, 0),
    insert: PreparedTokenSlice.fromNodes(
      (built.children ?? []) as readonly JsonNode[]
    ),
    to: index.childPosition(path, read.children?.length ?? 0),
  };

  return props ? [props, content] : [content];
};

const createRootEdits = (indexOf: () => DocumentIndex): RootEdits => {
  let index: DocumentIndex | undefined;
  let sections: RootChangeSection[] = [];
  const read = () => (index ??= indexOf());
  const supersede = (
    from: number,
    to: number,
    added: readonly RootChangeSection[]
  ) => {
    sections = sections.filter(
      (section) => section.from < from || section.from >= to
    );
    sections.push(...added);
  };

  return {
    change: () =>
      sections.length === 0 ? null : RootChange.create(read(), sections),
    donate: (path, was, built) => {
      const { from, to } = read().nodeRange(path);

      supersede(from, to, donation(read(), path, was, built));
    },
    drop: (path) => {
      const { from, to } = read().nodeRange(path);

      supersede(from, to, [{ from, to }]);
    },
    props: (path, was, now) => {
      const section = propertySection(read, path, was, now);

      if (section) sections.push(section);
    },
    refill: (path) => {
      const from = read().childPosition(path, 0);
      const to = read().childPosition(
        path,
        read().node(path).children?.length ?? 0
      );

      supersede(from, to, [
        { from, insert: PreparedTokenSlice.fromNodes([{ text: '' }]), to },
      ]);
    },
  };
};

const editsOf = (pass: Pass, root: string) => {
  let edits = pass.edits.get(root);

  if (!edits) {
    edits = createRootEdits(() => pass.indexOf(root));
    pass.edits.set(root, edits);
  }

  return edits;
};

const typeOf = (node: Node | null) =>
  typeof node?.type === 'string' ? node.type : null;

const placed = (node: Node, pass: Pass, site: Site) => {
  const outerTypes: string[] = [];

  for (let at = site.outer; at?.parent; at = at.outer) {
    const type = typeOf(at.parent);

    if (type) outerTypes.push(type);
  }

  const place = {
    outerTypes,
    parentType: typeOf(site.parent),
    root: site.root,
  };
  const held = heldProps(pass.schema, node, { ...place, text: isText(node) });

  return isText(held)
    ? canonicalizeCompiledTextProperties(
        pass.schema,
        held,
        textContextAt(place)
      )
    : held;
};

export const keyReadingOf = (
  facts: ReviewFacts,
  schema: CompiledEditorSchema
): KeyReading => ({
  accepted: (member) => isAccepted(facts, member),
  landed: facts.landed,
  outcome: (tag) => (outcomeOf(facts, tag) === 'reject' ? 'reject' : 'keep'),
  output: elementSplitOutput(schema),
});

const settleFormats = (
  node: Node,
  tags: readonly FormatTag[],
  { facts, landed, loading, schema }: Pass
) => {
  const reading = keyReadingOf(facts, schema);
  const dropped = new Set<FormatTag>();
  const props: Record<string, unknown> = {};

  for (const key of new Set(tags.map((tag) => tag.key))) {
    const onKey = tags.filter((tag) => tag.key === key);

    if (
      onKey.every(
        (tag) => !reading.accepted(tag) && reading.outcome(tag) === 'keep'
      )
    ) {
      const value =
        node[key] === undefined ? tipsWrittenValue(onKey) : undefined;

      if (value === undefined) continue;
      const present = new Set(onKey.map((tag) => tag.id));
      const strippedByOlderEditor =
        loading &&
        keyTips(onKey).length === 1 &&
        isLeftOutDefault(schema, node, key, value);
      const overNamesLostWrite = onKey.some((tag) =>
        tag.over?.some((step) => step.some(({ id }) => !present.has(id)))
      );

      if (strippedByOlderEditor || overNamesLostWrite) props[key] = value;
      continue;
    }

    const decision = decideKey(onKey, reading, node[key] as LayerValue);

    if (decision.waits.length > 0) continue;
    for (const tag of decision.landed) {
      if (!facts.landed(tag.id)) landed.set(tag.id, landedOf(tag));
    }
    for (const tag of onKey) {
      if (!decision.kept.includes(tag)) dropped.add(tag);
    }
    if (decision.value.kind === 'set') props[key] = decision.value.value;
  }

  return { dropped, props };
};

const settleNode = (node: Node, pass: Pass, site: Site): Node | null => {
  countLedgerWork('settledNodes');

  const members = readMembers(node);

  if (members.length === 0) return node;

  const { facts } = pass;
  const { dropped, props } = settleFormats(
    node,
    readAuthoredMarks(node).filter(
      (mark): mark is FormatTag => mark.kind === 'format'
    ),
    pass
  );
  const written: Record<string, unknown> = { ...node };
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) delete written[key];
    else written[key] = value;
  }
  const wrote = Object.keys(props).length > 0;
  const next = wrote ? placed(written, pass, site) : written;
  const rewritten =
    wrote &&
    [...Object.keys(props), ...Object.keys(written)].some(
      (key) => !jsonEqual(next[key], node[key])
    );

  if (!facts.hasVerdicts) {
    if (dropped.size === 0) return rewritten ? next : node;

    return withMembers(
      next,
      members.filter(
        (member) => member.kind !== 'format' || !dropped.has(member)
      )
    );
  }
  let changed = dropped.size > 0 || rewritten;
  const kept: AuthoredMember[] = [];
  const editingJoinLanded = (link: string) =>
    isEditingChange(changeOfLink(link)) &&
    !pass.liveLinkByRootWalk(node, site.root, link);
  const claims = claimsOf(node, facts);
  if (
    isText(node) &&
    claims.some(
      (mark) =>
        markInsertsNode(node, mark) &&
        mark.move !== undefined &&
        outcomeOf(facts, mark) === 'reject'
    )
  ) {
    return null;
  }
  const hasAcceptedInsert = claims.some(
    (mark) => mark.kind === 'insert' && outcomeOf(facts, mark) === 'accept'
  );
  const follows = (member: AuthoredMember) =>
    member.kind === 'insert' &&
    member.follows !== undefined &&
    (isEditingChange(member.change)
      ? !editingJoinLanded(member.follows)
      : hasAcceptedInsert &&
        pass.liveLinkByRootWalk(node, site.root, member.follows));
  // An accepted insertion leaves the node, whether it is a claim or a member
  // of the context the node rests on. A rejected insertion whose content was
  // moved in Editing also leaves the node while keeping the moved content.
  const inserts = claims.filter(
    (mark) => mark.kind === 'insert' && !follows(mark)
  );
  const pendingInserts = inserts.filter((mark) => {
    const out = outcomeOf(facts, mark);

    return (
      out !== 'accept' && !(out === 'reject' && isMovedStanding(node, mark))
    );
  });
  const insertsSettled = pendingInserts.length < inserts.length;

  for (const member of members) {
    if (member.kind === 'format' && dropped.has(member)) continue;
    if (follows(member) || member.kind === 'reserve' || member.kind === 'as') {
      kept.push(member);
      continue;
    }
    if (member.kind === 'moved') {
      if (facts.hasVerdict(member.of)) {
        changed = true;
      } else {
        kept.push(member);
      }
      continue;
    }
    if (member.kind === 'in' || member.kind === 'insert') {
      if (!insertsSettled) kept.push(member);
      continue;
    }
    if (member.kind === 'held' && !pass.returnsHeld) {
      kept.push(member);
      continue;
    }
    if (member.kind === 'end') {
      const incarnation = incarnationOf(member);
      const stands =
        !isEditingChange(member.change) &&
        (!facts.hasVerdict(incarnation) ||
          (!facts.hasVerdict(incarnation, 'accept') &&
            pass.liveSplitByRootWalk(site.root, splitLinkOf(member))));

      if (stands) {
        kept.push(member);
      } else {
        changed = true;
      }
      continue;
    }

    const claim = member.kind === 'held' ? deletionOf(member) : member;
    const outcome = outcomeOf(facts, claim);

    if (isJoinAside(facts, claim)) {
      kept.push(claim);
      continue;
    }

    if (claim.kind === 'delete') {
      if (outcome === 'accept' && isText(node)) return null;
      if (outcome === 'reject') {
        if (claim.move !== undefined) {
          changed = true;
          continue;
        }
        kept.push(member.kind === 'held' ? member : heldOf(claim));
        if (member.kind !== 'held') changed = true;
        continue;
      }
      if (facts.hasVerdict(incarnationOf(claim), 'reject')) {
        pass.reopenedRejections.add(incarnationOf(claim));
      }
      if (member.kind === 'held') changed = true;
      kept.push(claim);
      continue;
    }
    if (
      decidedJoinLeavesInPlace(
        claim,
        () => outcome === 'reject',
        () => outcome === 'accept'
      )
    ) {
      changed = true;
      continue;
    }

    const link = followsOf(claim);

    if (
      outcome === 'accept' &&
      link !== undefined &&
      (isEditingChange(claim.change)
        ? editingJoinLanded(link)
        : !pass.liveLinkByRootWalk(node, site.root, link))
    ) {
      changed = true;
      continue;
    }
    kept.push(claim);
  }

  if (!changed && !insertsSettled) return node;

  return insertsSettled
    ? pass.dependencies.props(withMembers(next, kept), [
        ...kept.filter(isClaim),
        ...pendingInserts,
      ])
    : withMembers(next, kept);
};

const deletionAccepted = (node: Node, pass: Pass) =>
  readAuthoredMarks(node).some((mark) => {
    const outcome = outcomeOf(pass.facts, mark);

    return (
      (mark.kind === 'delete' ||
        (mark.kind === 'insert' && mark.move !== undefined)) &&
      markRemovesNode(node, mark, outcome === 'pending' ? 'keep' : outcome)
    );
  });

const keptForPendingJoin = (
  element: Node,
  next: Node | undefined,
  pass: Pass
) => {
  if (!next || !isTextBlock(element) || !isTextBlock(next)) return false;
  const deleting = readAuthoredMarks(element).filter(
    (mark) =>
      mark.kind === 'delete' &&
      !isEditingChange(mark.change) &&
      outcomeOf(pass.facts, mark) === 'accept'
  );

  return (
    deleting.length > 0 &&
    !readAuthoredMarks(element).some((mark) => followsOf(mark) !== undefined) &&
    !deletionAccepted(next, pass) &&
    readAuthoredMarks(next).some(
      (mark) =>
        mark.kind === 'join' &&
        !isEditingChange(mark.change) &&
        outcomeOf(pass.facts, mark) === 'pending' &&
        deleting.every((deletion) => deletion.author !== mark.author)
    )
  );
};

const goesWhenSettled = (
  element: Node,
  children: readonly Node[],
  pass: Pass
) => {
  const gridPart = gridPartsOf(pass.schema);

  return (
    (deletionAccepted(element, pass) &&
      children.every(
        (child) => pass.gone.has(child) || (isText(child) && child.text === '')
      )) ||
    leftWithNoGridPart(
      gridHoldersOf(pass.schema),
      element,
      children,
      (child) => pass.gone.has(child) && gridPart(child)
    )
  );
};

const dropDeletionWhenContentStays = (
  element: Node,
  children: readonly Node[],
  pass: Pass
) => {
  const members = readMembers(element);
  const live = members.filter(
    (member) =>
      member.kind !== 'delete' || outcomeOf(pass.facts, member) !== 'accept'
  );

  if (live.length === members.length) return element;

  const { liveContent } = survivalUnder<Node>(
    (node) =>
      pass.gone.has(node) ||
      pendingOn(
        node,
        pass.facts,
        (mark) => mark.kind === 'insert' || mark.kind === 'delete'
      ),
    gridPartsOf(pass.schema)
  );

  return children.some(liveContent) ? withMembers(element, live) : element;
};

const chainOf = (site: Site) => {
  const chain: Node[] = [];

  for (let at: Site | null = site; at?.parent; at = at.outer) {
    chain.push(at.parent);
  }

  return chain;
};

const pendingOn = (
  node: Node,
  facts: ReviewFacts,
  test: (mark: ReturnType<typeof claimsOf>[number]) => boolean
) =>
  claimsOf(node, facts).some(
    (mark) => outcomeOf(facts, mark) === 'pending' && test(mark)
  );

const acceptsIn = (nodes: readonly Node[], facts: ReviewFacts): boolean =>
  nodes.some(
    (node) =>
      readAuthoredMarks(node).some(
        (mark) => outcomeOf(facts, mark) === 'accept'
      ) || acceptsIn(node.children ?? [], facts)
  );

const buildWaits = (
  chain: readonly Node[],
  left: readonly Node[],
  removed: readonly Node[],
  facts: ReviewFacts
) => {
  const accepts = acceptsIn(removed, facts);
  const own = (mark: ReturnType<typeof claimsOf>[number]) =>
    !accepts || isEditingChange(mark.change);

  return (
    chain.some((node, at) =>
      pendingOn(
        node,
        facts,
        (mark) =>
          own(mark) &&
          (mark.kind === 'insert' ||
            isStructureChange(mark) ||
            (at === 0 && (isPlaceChange(mark) || mark.kind === 'delete')))
      )
    ) ||
    left.some((node) =>
      pendingOn(node, facts, (mark) => own(mark) && isStructureChange(mark))
    )
  );
};

const donationRetracts = (read: Node, built: Node, site: Site, pass: Pass) => {
  if (isText(read) || isText(built)) return false;

  const base = DocumentIndex.fromValue([read as JsonNode]);
  const change = RootChange.create(base, donation(base, [0], read, built));
  const outer = chainOf(site);
  const modified = new Map<number, readonly PropertyModification[]>();
  let from = 0;

  for (let i = 0; i < change.sections.length; i += 2) {
    const length = change.sections[i];

    if (change.sections[i + 1] === PROPERTY_SECTION_LENGTH) {
      modified.set(from, change.data[i / 2] as readonly PropertyModification[]);
    }
    from += length;
  }

  const propsAt = (path: Path) => {
    const { children: _children, ...props } = base.node(path);
    const mods = modified.get(base.nodeRange(path).from);

    return mods ? applyPropertyModifications(props, mods) : props;
  };
  const storesText = (insert: PreparedTokenSlice, position: number) => {
    if (!insert.tokens.some((token) => token.kind === 'open')) return true;

    const last = base.openContextAt(position).at(-1);
    const parent = !last
      ? []
      : last.kind === 'element' && last.from < position && position < last.to
        ? last.path
        : last.path.slice(0, -1);

    if (parent.length === 0) return false;

    const node = base.node(parent);

    if (isElementNode(node) && node.children.some(isTextNode)) return true;

    const empty = readEmptyText(
      pass.schema,
      [
        ...parent.map((_, depth) =>
          propsAt(parent.slice(0, parent.length - depth))
        ),
        ...outer,
      ],
      site.root
    );
    const expected = empty && PreparedTokenSlice.fromNodes([empty as JsonNode]);

    return (
      !!expected &&
      expected.tokens.length === insert.tokens.length &&
      expected.tokens.every((token, at) =>
        tokensEqual(token, insert.tokens[at])
      )
    );
  };

  from = 0;
  for (let i = 0; i < change.sections.length; i += 2) {
    const length = change.sections[i];
    const inserted = change.sections[i + 1];

    if (inserted !== -1 && base.size === 0) return false;
    if (inserted >= 0) {
      const insert =
        (change.data[i / 2] as PreparedTokenSlice | null) ??
        PreparedTokenSlice.empty;

      if (
        insert.tokens.some((token) =>
          token.kind === 'text'
            ? token.text.length > 0
            : token.nodeKind !== 'text'
        ) ||
        !storesText(insert, from)
      ) {
        return false;
      }

      let depth = 0;

      for (const token of length > 0
        ? base.slice(from, from + length).tokens
        : []) {
        if (token.kind !== 'text' && token.nodeKind === 'element') {
          if (token.kind === 'open') depth += 1;
          else if ((depth -= 1) < 0) return false;
        }
      }
      if (depth > 0) return false;
    }
    from += length;
  }

  return true;
};

const DONATED_ELEMENT_ID = '\u0000settle:donated-id';

const donateReservedIds = (
  donor: Node | undefined,
  built: Node
): Node | null => {
  if (isText(built)) return built;
  const donorElement = donor && !isText(donor) ? donor : undefined;
  let id = storedElementIdOf(built as JsonNode);

  if (id === DONATED_ELEMENT_ID) {
    id = donorElement ? storedElementIdOf(donorElement as JsonNode) : undefined;
    if (id === undefined) return null;
  }

  let childrenChanged = false;
  const donorChildren = donorElement?.children;
  const children: Node[] = [];

  for (const [index, child] of (built.children ?? []).entries()) {
    const donated = donateReservedIds(donorChildren?.[index], child);

    if (!donated) return null;
    if (donated !== child) childrenChanged = true;
    children.push(donated);
  }

  if (id === storedElementIdOf(built as JsonNode) && !childrenChanged) {
    return built;
  }

  return {
    ...built,
    ...(id !== undefined ? { id } : {}),
    ...(childrenChanged ? { children } : {}),
  };
};

const replacementsOf = (
  size: number,
  removed: readonly number[],
  childAt: (at: number) => Node,
  readAt: (at: number) => Node,
  site: Site,
  pass: Pass
): Replacements | null => {
  const chain = chainOf(site);
  const schema = pass.resolveSchema();
  const content = schema.content(typeOf(chain[0] ?? null), site.root);

  if (
    content &&
    getDefined(removed[0]) >= content.prefix &&
    size - removed.length >= content.min
  ) {
    return {
      into: new Map(removed.map((at) => [at, []])),
      taken: NOTHING_TAKEN,
    };
  }

  const { complete } = schema;

  if (!complete) return null;

  const gone = new Set(removed);
  const level = Array.from({ length: size }, (_, at) => childAt(at));
  const left = level.filter((_, at) => !gone.has(at));
  const origins = new Map(level.map((node, at) => [node, readAt(at)]));
  const origin = (node: unknown) => origins.get(node as Node) ?? (node as Node);
  const inserted = (node: unknown) =>
    standingClaimsOf(origin(node), pass.facts, pass.facts).some(
      (mark) => mark.kind === 'insert'
    );
  const start = startOccupants(level.map(origin), inserted);
  const [parentType = null, ...outer] = chain.map(typeOf);
  const spares: readonly Spare[] = !schema.storesSpares
    ? []
    : chain[0]
      ? sparesIn(chain[0])
      : pass.facts
          .reserves(site.root)
          .map((record) => ({ ...record, type: null }));
  const completeHere = (nodes: readonly Node[]) => {
    const used = new Set<string>();
    const takenAt = new Map<string, string>();
    const runComplete = () =>
      complete(
        nodes as readonly JsonNode[],
        chain,
        site.root,
        (slot, candidate) => slotFate(start, slot, origin(candidate), inserted),
        undefined,
        spares.length === 0
          ? undefined
          : (nodeType, slot) => {
              const spare = takeSpare(spares, parentType, nodeType, slot, used);

              if (!spare) return null;
              takenAt.set(slotKeyOf(slot), spare.key);

              return heldNode(schema.ownership, spare.node, {
                outerTypes: outer.flatMap((type) => type ?? []),
                parentType,
                root: site.root,
              });
            }
      );
    const reserved = pass.donateReservedId
      ? pass.schema.reservedElementId
      : null;
    const completion = reserved
      ? withPropertyDraws(
          reserved.descriptor,
          () => DONATED_ELEMENT_ID,
          runComplete
        )
      : runComplete();
    const taken: ReadonlySet<string> = new Set(
      completion.built.flatMap(({ slot }) => {
        const key = takenAt.get(slotKeyOf(slot));

        return key ? [key] : [];
      })
    );
    const takenNodes = new Set<unknown>(
      completion.built.flatMap(({ node, slot }) =>
        takenAt.has(slotKeyOf(slot)) ? [node] : []
      )
    );

    return { ...completion, taken, takenNodes };
  };
  const completion = completeHere(left);
  const slots = content?.prefix ?? 0;

  if (
    (completion.built.length > 0 &&
      buildWaits(
        chain,
        left,
        removed.map((at) => readAt(at)),
        pass.facts
      )) ||
    (slots > 0 &&
      slotDecidingInsertions(
        left as readonly JsonNode[],
        completion,
        completeHere,
        slots,
        (node) => start.includes(origin(node)),
        inserted
      ).some((node) =>
        pendingOn(origin(node), pass.facts, (mark) => mark.kind === 'insert')
      ))
  ) {
    return null;
  }

  const enclosing = chain.flatMap((node, index) => {
    const pending = standingClaimsOf(node, pass.facts, pass.facts).filter(
      (mark) => outcomeOf(pass.facts, mark) === 'pending'
    );

    return [
      ...pending.filter(
        (mark) => mark.kind === 'insert' || mark.kind === 'delete'
      ),
      ...(index === 0 ? dissolveClaimsOf(pending) : []),
    ];
  });
  const builtNodes = new Set<unknown>(completion.built.map(({ node }) => node));
  const takenNodes = new Set<unknown>();
  const children = (completion.children as readonly Node[]).map((node) => {
    const wrapped =
      enclosing.length > 0 && builtNodes.has(node)
        ? (pass.dependencies.throughout(node as JsonNode, enclosing) as Node)
        : node;

    if (completion.takenNodes.has(node)) takenNodes.add(wrapped);

    return wrapped;
  });
  const into = new Map<number, Node[]>(removed.map((at) => [at, []]));
  let gap: number[] = [];
  let filled = 0;
  let next = 0;
  const place = (node: Node | undefined) => {
    const at = gap[filled];

    if (!node || at === undefined) return false;
    getDefined(into.get(at)).push(node);
    filled += 1;
    next += 1;

    return true;
  };

  for (const [at, node] of level.entries()) {
    if (gone.has(at)) {
      gap.push(at);
      continue;
    }
    while (children[next] !== node) {
      if (!place(children[next])) return null;
    }
    next += 1;
    gap = [];
    filled = 0;
  }
  while (next < children.length) {
    if (!place(children[next])) return null;
  }

  if (pass.donateReservedId && pass.schema.reservedElementId) {
    for (const [at, list] of into) {
      const built = list[0];

      if (!built || takenNodes.has(built)) continue;
      const donated = donateReservedIds(readAt(at), built);

      if (!donated) return null;
      list[0] = donated;
    }
  }

  return [...into].every(
    ([at, [built]]) => !built || donationRetracts(readAt(at), built, site, pass)
  )
    ? { into, taken: completion.taken }
    : null;
};

const withSettledSpares = (
  stored: Node,
  container: Node,
  taken: ReadonlySet<string>,
  pass: Pass,
  root: string
) => {
  const members = readMembers(container);

  if (!members.some((member) => member.kind === 'reserve')) return container;
  if (
    !pass.stillBuilds(
      stored,
      stored.children ?? [],
      root,
      sparesIn(stored).map(({ slot }) => slot),
      typeof container.type === 'string' ? container.type : null
    )
  ) {
    return withMembers(
      container,
      members.filter((member) => member.kind !== 'reserve')
    );
  }

  return taken.size > 0
    ? withMembers(container, withBuiltSpares(members, taken))
    : container;
};

const settleRootSpares = (
  pass: Pass,
  root: string,
  stored: () => readonly Node[],
  taken: ReadonlySet<string>
) => {
  const records = pass.facts.reserves(root);

  if (records.length > 0) {
    putRootSpares(
      records,
      pass.stillBuilds(
        null,
        stored(),
        root,
        records.map(({ slot }) => slot),
        null
      ),
      taken,
      pass.reserveWrites
    );
  }
};

const leaveLevel = (
  level: Level,
  stored: NodeList<Node>,
  site: Site,
  pass: Pass
): LeftLevel => {
  const { nodes, readIndex } = level;
  const removed = nodes.flatMap((node, at) =>
    pass.gone.has(node) ? [at] : []
  );

  if (removed.length === 0) {
    return { nodes, taken: NOTHING_TAKEN, waits: false };
  }

  const readAt = (at: number) =>
    getDefined(stored.at(getDefined(readIndex[at])));
  const replacements = replacementsOf(
    nodes.length,
    removed,
    (at) => getDefined(nodes[at]),
    readAt,
    site,
    pass
  );

  if (replacements === null) {
    return {
      nodes:
        nodes.length === stored.length &&
        nodes.every((node, at) => node === stored.at(at))
          ? stored
          : nodes,
      taken: NOTHING_TAKEN,
      waits: true,
    };
  }

  const { into, taken } = replacements;
  const edits = editsOf(pass, site.root);

  for (const [at, [built]] of into) {
    const path = [...site.parentPath, getDefined(readIndex[at])];

    if (built) edits.donate(path, readAt(at), built);
    else edits.drop(path);
  }

  return {
    nodes: nodes.flatMap((node, at) => into.get(at) ?? [node]),
    taken,
    waits: false,
  };
};

const settleChild = (
  node: Node,
  at: number,
  pass: Pass,
  site: Site,
  inline: boolean,
  next: Node | undefined
): Node | null => {
  const path = [...site.parentPath, at];

  if (gridPartsOf(pass.schema)(node) && deletionAccepted(node, pass)) {
    pass.gone.add(node);

    return node;
  }

  const edits = editsOf(pass, site.root);
  const settled = settleNode(node, pass, site);

  if (!settled) {
    edits.drop(path);

    return null;
  }
  if (!settled.children) {
    if (settled !== node) edits.props(path, node, settled);

    return settled;
  }

  const inner: Site = {
    outer: site,
    parent: settled,
    parentPath: path,
    root: site.root,
  };
  const level = settleNodes(
    settled.children,
    pass,
    inner,
    settled.children.some(isText)
  );

  const held = keptForPendingJoin(settled, next, pass);

  if (
    !held &&
    goesWhenSettled(settled, level?.nodes ?? settled.children, pass)
  ) {
    if (inline) {
      edits.drop(path);

      return null;
    }
    if (settled !== node) edits.props(path, node, settled);

    const shell = level ? { ...settled, children: level.nodes } : settled;

    pass.gone.add(shell);

    return shell;
  }

  const kept = held
    ? withMembers(
        settled,
        readMembers(settled).filter(
          (member) =>
            member.kind !== 'delete' ||
            outcomeOf(pass.facts, member) !== 'accept'
        )
      )
    : dropDeletionWhenContentStays(
        settled,
        level?.nodes ?? settled.children,
        pass
      );

  const left = level ? leaveLevel(level, settled.children, inner, pass) : null;
  const settles = left ? !left.waits : kept !== node;
  const marked = settles
    ? withSettledSpares(
        node,
        kept,
        left?.taken ?? NOTHING_TAKEN,
        pass,
        site.root
      )
    : kept;

  if (marked !== node) edits.props(path, node, marked);

  return !left || left.nodes === settled.children
    ? marked
    : { ...marked, children: left.nodes as readonly Node[] };
};

const settleChanges = (node: Node, settled: Node | null, pass: Pass) =>
  settled !== node || (settled !== null && pass.gone.has(settled));

const settleNodes = (
  nodes: NodeList<Node>,
  pass: Pass,
  site: Site,
  inline = false
): Level | null => {
  let changed = false;
  let firstText = -1;
  const readIndex: number[] = [];
  const next: Node[] = [];

  nodes.forEach((node, at) => {
    if (firstText === -1 && isText(node)) firstText = at;

    const settled = settleChild(node, at, pass, site, inline, nodes.at(at + 1));

    if (settleChanges(node, settled, pass)) changed = true;
    if (!settled) return;
    readIndex.push(at);
    next.push(settled);
  });

  if (!changed) return null;
  if (next.length === 0 && firstText !== -1) {
    editsOf(pass, site.root).refill(site.parentPath);

    return { nodes: [{ text: '' }], readIndex: [firstText] };
  }

  return { nodes: next, readIndex };
};

const settleBlocks = (
  index: DocumentIndex,
  pass: Pass,
  blocks: ReadonlySet<number>,
  root: string
) => {
  const site: Site = { outer: null, parent: null, parentPath: [], root };
  const settled = new Map<number, Node>();

  for (const at of [...blocks].sort((left, right) => left - right)) {
    const block = index.child(at) as Node | undefined;

    if (block) {
      settled.set(
        at,
        getDefined(
          settleChild(
            block,
            at,
            pass,
            site,
            false,
            index.child(at + 1) as Node | undefined
          )
        )
      );
    }
  }

  const removed = [...settled].flatMap(([at, node]) =>
    pass.gone.has(node) ? [at] : []
  );
  const readAt = (at: number) => index.child(at) as Node;
  const replacements =
    removed.length === 0
      ? null
      : replacementsOf(
          index.size,
          removed,
          (at) => settled.get(at) ?? readAt(at),
          readAt,
          site,
          pass
        );

  for (const [at, [built]] of replacements?.into ?? []) {
    if (built) editsOf(pass, root).donate([at], readAt(at), built);
    else editsOf(pass, root).drop([at]);
  }
  const changed = [...settled].some(([at, node]) =>
    settleChanges(readAt(at), node, pass)
  );

  if (changed && (removed.length === 0 || replacements)) {
    settleRootSpares(
      pass,
      root,
      () => (index.nodes as NodeList<Node>).slice(),
      replacements?.taken ?? NOTHING_TAKEN
    );
  }
};

const settleRoot = (nodes: NodeList<Node>, pass: Pass, root: string) => {
  const site: Site = { outer: null, parent: null, parentPath: [], root };
  const level = settleNodes(nodes, pass, site);

  const left = level && leaveLevel(level, nodes, site, pass);

  if (left && !left.waits) {
    settleRootSpares(pass, root, () => nodes.slice(), left.taken);
  }
};

const liveLinksIn = (nodes: NodeList<Node>, facts: ReviewFacts) => {
  const sourceOf = placementLinksIn<Node>(
    (visit) => nodes.forEach((node) => visit(node)),
    readAuthoredMarks,
    (mark) =>
      outcomeOf(facts, mark) === 'pending' || isEditingChange(mark.change)
  );

  return (node: Node, link: string) => sourceOf(link, node) !== null;
};

const liveSplitsIn = (nodes: NodeList<Node>): ReadonlySet<string> => {
  const splits = new Set<string>();
  const visit = (node: Node) => {
    if (isText(node)) return;
    for (const mark of readAuthoredMarks(node)) {
      if (isKeyedSplit(mark)) splits.add(splitLinkOf(mark));
    }
    node.children?.forEach(visit);
  };

  nodes.forEach(visit);

  return splits;
};

const formatTagsOf = (node: Node) =>
  readAuthoredMarks(node).filter(
    (mark): mark is FormatTag => mark.kind === 'format'
  );

const sameValue = (left: unknown, right: unknown) =>
  left === undefined || left === null
    ? right === undefined || right === null
    : jsonEqual(left, right);

export const repairKeys = (
  before: Node,
  after: Node,
  reading: KeyReading
): Node => {
  const was = formatTagsOf(before);
  const now = formatTagsOf(after);
  let next: Record<string, unknown> | null = null;

  for (const key of new Set(was.map((tag) => tag.key))) {
    const wasOnKey = was.filter((tag) => tag.key === key);
    const nowOnKey = now.filter((tag) => tag.key === key);
    const wasIds = new Set(wasOnKey.map(({ id }) => id));
    const nowIds = new Set(nowOnKey.map(({ id }) => id));
    const left = new Set(wasOnKey.filter(({ id }) => !nowIds.has(id)));

    if (
      left.size === 0 ||
      nowOnKey.some(({ id }) => !wasIds.has(id)) ||
      sameValue(before[key], after[key])
    ) {
      continue;
    }

    const decided = valueAfterLeaving(
      wasOnKey,
      left,
      reading,
      before[key] as LayerValue
    );

    if (!decided) continue;

    const value = decided.kind === 'set' ? decided.value : before[key];

    if (sameValue(value, after[key])) continue;
    next ??= { ...after };
    if (value === undefined || value === null) delete next[key];
    else next[key] = value;
  }

  return next ?? after;
};

/**
 * Returning a held deletion asks which changes still insert, which `facts`
 * answers by walking the whole document unless an index backs it, so a block
 * scope returns held deletions only with `returnsHeld`.
 */
export type SettleOptions = Readonly<{
  donateReservedId?: boolean;
  returnsHeld?: boolean;
  restoreMissingFormats?: boolean;
  resolveSchema: () => AuthoredResolveSchema;
  schema: CompiledEditorSchema;
}>;

export const settleValue = <V extends JsonEditorValue>(
  value: V,
  facts: ReviewFacts,
  scope: SettleScope,
  {
    donateReservedId = false,
    returnsHeld = scope === 'document',
    restoreMissingFormats = scope === 'document',
    resolveSchema,
    schema,
  }: SettleOptions
): Readonly<{
  change: DocumentChange | null;
  reopenedRejections: ReadonlySet<string>;
  value: V | null;
}> => {
  let resolve: AuthoredResolveSchema | undefined;
  const dependencies = createDependencies(facts);
  const liveLinks = new Map<string, ReturnType<typeof liveLinksIn>>();
  const liveSplits = new Map<string, ReadonlySet<string>>();
  const buildClaims = buildClaimsIn<Node>(
    facts,
    dependencies,
    (root, visit) =>
      (rootOf(value, root).nodes as NodeList<Node>).forEach((node) =>
        visit(node)
      ),
    gridHoldersOf(schema)
  );
  const pass: Pass = {
    dependencies,
    donateReservedId,
    edits: new Map(),
    facts,
    gone: new WeakSet(),
    indexOf: (root) => rootOf(value, root),
    landed: new Map(),
    liveLinkByRootWalk: (node, root, link) => {
      let live = liveLinks.get(root);

      if (!live) {
        live = liveLinksIn(rootOf(value, root).nodes, facts);
        liveLinks.set(root, live);
      }

      return live(node, link);
    },
    liveSplitByRootWalk: (root, link) => {
      let live = liveSplits.get(root);

      if (!live) {
        live = liveSplitsIn(rootOf(value, root).nodes);
        liveSplits.set(root, live);
      }

      return live.has(link);
    },
    loading: scope === 'document',
    reopenedRejections: new Set(),
    reserveWrites: new Map(),
    resolveSchema: () => (resolve ??= resolveSchema()),
    returnsHeld,
    schema,
    stillBuilds: (container, children, root, slots, type) =>
      buildClaims(container, children, root, {
        kept: (child) => !pass.gone.has(child),
        min:
          type !== null
            ? schema.elements.byType.get(type)?.content?.min
            : pass.resolveSchema().content(null, root)?.min,
        slots,
      }).length > 0,
  };

  if (!facts.hasVerdicts && !restoreMissingFormats) {
    return {
      change: null,
      reopenedRejections: pass.reopenedRejections,
      value: null,
    };
  }

  if (scope === 'document') {
    settleRoot(rootNodesOf(value, 'children'), pass, 'main');
    for (const [root, nodes] of Object.entries(value.roots ?? {})) {
      settleRoot(nodes, pass, root);
    }
  } else {
    for (const [root, blocks] of scope) {
      settleBlocks(rootOf(value, root), pass, blocks, root);
    }
  }

  const changes = new Map(
    [...pass.edits].flatMap(([root, edits]) => {
      const change = edits.change();

      return change ? [[root, change] as const] : [];
    })
  );
  const change =
    changes.size === 0 ? null : createInternalDocumentChange(changes);
  const minted = pass.dependencies.minted();
  const reserves: RecordOps =
    pass.reserveWrites.size === 0
      ? NO_RECORD_OPS
      : new Map([[RESERVES, pass.reserveWrites]]);

  return {
    change,
    reopenedRejections: pass.reopenedRejections,
    value:
      !change && minted.length === 0 && pass.reserveWrites.size === 0
        ? null
        : deriveValue(
            change ? change.apply(value) : value,
            {},
            composeRecordOps(
              composeRecordOps(
                putContexts(minted),
                putLanded(pass.landed.values())
              ),
              reserves
            )
          ),
  };
};
