import {
  createInternalDocumentChange,
  type DocumentChange,
  getInternalDocumentRootChange,
  valueRootIndex,
  documentChangeBetween,
} from '../../core/change/document-change';
import type { DocumentIndex } from '../../core/change/document-index';
import type { JsonRecord } from '../../core/change/json';
import {
  RootChange,
  type RootChangeSection,
} from '../../core/change/root-change';
import type { JsonEditorValue, JsonNode } from '../../core/change/tokens';
import { canonicalJsonKey } from '../../core/change/transform';
import type { ConstructionSlot } from '../../core/content-completion';
import {
  createDetachedEditorSchema,
  getRepresentationEditorFromApi,
  type InternalEditorSchemaApi,
} from '../../core/editor-schema';
import {
  canonicalRecordJson,
  deriveValue,
  getRecordEntries,
  getValueRecords,
  NO_RECORD_OPS,
  type RecordOps,
} from '../../core/record-store';
import { completeChildrenAt } from '../../core/representation';
import {
  type CompiledEditorSchema,
  type CompiledSchemaContentProgram,
  type CompiledSchemaProperty,
  isSupportedGeneratedElementProperty,
  matchesCompiledSchemaTarget,
  toCompiledTargetContext,
} from '../../core/schema-compiler';
import { EditorSchemaValidationError } from '../../core/schema-validation';
import { gridHoldersOf } from '../../core/survival';
import {
  documentRootsOf,
  rootChildrenOf,
  visitElements,
} from '../../core/unique-values';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { Element } from '../../interfaces/element';
import type { Path } from '../../interfaces/path';
import { getDefined } from '../../internal/get-defined';
import {
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../../internal/root-location';
import { createDependencies } from '../facts/dependencies';
import {
  type ContextLookup,
  factsOf,
  holdsBase,
  outcomeOf,
  type ReviewFacts,
  standingClaimsOf,
  undecided,
} from '../facts/facts';
import {
  parseReserve,
  type ReserveRecord,
  RESERVES,
  reserveIdOf,
} from '../facts/records';
import {
  AUTHORED_MARKS_KEY,
  type AuthoredMark,
  type AuthoredMember,
  isAuthoredSetValued,
  type MarkBase,
  type ReserveMember,
  readAuthoredMarks,
  readMembers,
  withMembers,
} from './marks';
import {
  type BuildReach,
  buildClaimsOf,
  decidedMarkRemoves,
  type JoinBlock,
  placementLinksIn,
} from './resolve';
import { type Spare, slotKeyOf, spareFits, sparesIn } from './spares';

/**
 * Where a write's document keeps its roots, and the top-level blocks of each
 * that hold a review member, so a site reads only the blocks a claim can sit
 * on.
 */
export type SpareBlocks = Readonly<{
  indexes: ReadonlyMap<string, DocumentIndex>;
  marked: (root: string) => Iterable<Node>;
}>;

/** A container: the element at `path` of `root`, or the root itself at `[]`. */
export type SpareSite = Readonly<{ path: Path; root: string }>;

export type WrittenSpare = Pick<ReserveMember, 'node' | 'slot'> &
  Readonly<{ type: string | null }>;

/**
 * A fill the recorder defers at a container's maximum: the command frame's
 * own element, which becomes the spare of the slot it fills.
 */
export type DeferredFill = SpareSite &
  Readonly<{
    node: Element;
    slot: ConstructionSlot;
    /** The container's type, or null for a root. */
    type: string | null;
    /**
     * The fill's own writer, or null when the write landed, so the spare
     * belongs to a claim still pending at the site, and there is none
     * without one.
     */
    writer: MarkBase | null;
  }>;

export type SpareWrites = Readonly<{
  /** The spares each container takes, and the unbuilt ones a fill replaces. */
  containers: ReadonlyArray<
    SpareSite &
      Readonly<{
        added: readonly ReserveMember[];
        replaced: readonly ReserveMember[];
      }>
  >;
  /** The root spares to store, and the ones a fill replaces. */
  records: RecordOps;
}>;

export const NO_SPARE_WRITES: SpareWrites = Object.freeze({
  containers: Object.freeze([]),
  records: NO_RECORD_OPS,
});

type Node = JsonRecord & { children?: readonly Node[]; text?: string };

/**
 * Per compiled schema, whether completing an empty element of a type, or a
 * content program, builds an element holding a generated value a write can
 * store, read from the schema alone. Null when no element property
 * generates such a value, so a schema without one does no work.
 */
const GENERATING = new WeakMap<
  CompiledEditorSchema,
  Readonly<{
    builds: (content: CompiledSchemaContentProgram) => boolean;
    generates: (type: string) => boolean;
  }> | null
>();

const SPARE_PROPERTIES = new WeakMap<
  CompiledEditorSchema,
  ReadonlySet<CompiledSchemaProperty>
>();

/**
 * The generated element properties whose values `schema`'s spares hold, so a
 * resolution masks their generators alone.
 */
export const sparePropertiesOf = (schema: CompiledEditorSchema) => {
  let properties = SPARE_PROPERTIES.get(schema);

  if (!properties) {
    const found = new Set(
      [...schema.properties.byId.values()].filter(
        (property) =>
          isSupportedGeneratedElementProperty(property) &&
          !property.descriptor.omitDefault
      )
    );

    if (schema.reservedElementId) found.add(schema.reservedElementId);
    properties = found;
    SPARE_PROPERTIES.set(schema, properties);
  }

  return properties;
};

const generatingOf = (schema: CompiledEditorSchema) => {
  const cached = GENERATING.get(schema);

  if (cached !== undefined) return cached;

  const generated = [...sparePropertiesOf(schema)];

  if (generated.length === 0) {
    GENERATING.set(schema, null);

    return null;
  }

  const types = new Map<string, boolean>();
  const programs = new WeakMap<CompiledSchemaContentProgram, boolean>();
  const generates = (type: string): boolean => {
    const known = types.get(type);

    if (known !== undefined) return known;
    // A type its own completion reaches builds nothing more.
    types.set(type, false);

    const element = schema.elements.byType.get(type);
    const own =
      !!element &&
      (schema.reservedElementId !== null ||
        generated.some(
          (property) =>
            element.construction.materializedPropertyIds.has(property.id) &&
            matchesCompiledSchemaTarget(
              schema,
              property.target,
              toCompiledTargetContext(type, {})
            )
        ));
    const result = own || (!!element?.content && builds(element.content));

    types.set(type, result);

    return result;
  };
  const builds = (content: CompiledSchemaContentProgram): boolean => {
    const known = programs.get(content);

    if (known !== undefined) return known;

    const prefix = content.prefix ?? [];
    const plan = (content.remainder ?? content).defaultPlan;
    const result =
      prefix.some((slot) => generates(slot.type)) ||
      (content.min > prefix.length &&
        plan?.kind === 'element' &&
        generates(plan.type));

    programs.set(content, result);

    return result;
  };
  const facts = { builds, generates };

  GENERATING.set(schema, facts);

  return facts;
};

export const completionBuilds = (
  schema: CompiledEditorSchema,
  content: CompiledSchemaContentProgram | null
) => !!content && !!generatingOf(schema)?.builds(content);

/** Whether a write under `schema` can store a spare, so the recorder looks for sites. */
export const storesSpares = (schema: CompiledEditorSchema) =>
  generatingOf(schema) !== null;

const nodeAt = (children: readonly Node[], path: Path) => {
  const ancestors: Node[] = [];
  let level = children;
  let node: Node | null = null;

  for (const index of path) {
    node = level[index] ?? null;
    if (!node) return null;
    ancestors.unshift(node);
    level = node.children ?? [];
  }

  return { ancestors, children: level, node, unlistedStanding: 0 };
};

const rootChildren = (value: JsonEditorValue, root: string) =>
  (readDocumentRootChildren(value, root) ?? null) as readonly Node[] | null;

// A site as `blocks` keeps it: a root's level is the blocks that hold a
// review member, since no other block holds a claim.
const siteIn = (blocks: SpareBlocks, { path, root }: SpareSite) => {
  const index = blocks.indexes.get(root);

  if (!index) return null;
  if (path.length === 0) {
    const children = [...blocks.marked(root)];

    return {
      ancestors: [],
      children,
      node: null,
      unlistedStanding: index.size - children.length,
    };
  }

  const [head, ...rest] = path as [number, ...number[]];
  const top = index.child(head);

  if (!top) return null;
  if (rest.length === 0) {
    return {
      ancestors: [top],
      children: top.children ?? [],
      node: top,
      unlistedStanding: 0,
    };
  }

  const found = nodeAt(top.children ?? [], rest);

  return found && { ...found, ancestors: [...found.ancestors, top] };
};

const firstOf = (marks: readonly AuthoredMark[]): MarkBase | null => {
  const [first] = marks.toSorted(
    (left, right) =>
      left.at - right.at ||
      left.change.localeCompare(right.change) ||
      (left.inc ?? '').localeCompare(right.inc ?? '')
  );

  if (!first) return null;

  const { at, author, change, inc } = first;

  return inc === undefined
    ? { at, author, change }
    : { at, author, change, inc };
};

const rootSparesOf = (value: JsonEditorValue, root: string) =>
  [...getRecordEntries(getValueRecords(value), RESERVES)].flatMap(
    ([id, json]) => {
      const record = JSON.parse(json) as ReserveRecord;

      return record.root === root ? [{ id, record }] : [];
    }
  );

const validWhereStored = (
  schema: InternalEditorSchemaApi,
  node: Element,
  site: readonly Element[],
  root: string
) => {
  try {
    schema.validateChildrenAt([node], root, site);

    return true;
  } catch (error) {
    if (error instanceof EditorSchemaValidationError) return false;
    throw error;
  }
};

/** Each type a type tag can give its element: what it writes or restores. */
const typesOfTag = (mark: AuthoredMark) => {
  if (mark.kind !== 'format' || mark.key !== 'type') return [];

  const writes = [
    mark.write,
    ...(mark.base ? [mark.base] : []),
    ...(mark.over ?? []).flatMap((step) => step.map(({ write }) => write)),
  ];

  return [
    ...(typeof mark.before === 'string' ? [mark.before] : []),
    ...writes.flatMap((write) =>
      write.kind === 'set' && typeof write.value === 'string'
        ? [write.value]
        : []
    ),
  ];
};

export const buildClaimsIn = <N extends Readonly<{ children?: readonly N[] }>>(
  facts: ReviewFacts,
  lookup: ContextLookup,
  eachBlock: (root: string, visit: (node: N) => void) => void,
  gridHolder?: (node: N) => boolean
) => {
  const claimsOf = (node: N) => standingClaimsOf(node, facts, lookup);
  const isPending = (mark: AuthoredMark) => undecided(facts, mark);
  const sources = new Map<
    string,
    (link: string, node: N) => JoinBlock<N> | null
  >();
  const joinOf = (root: string) => (link: string, child: N) => {
    let sourceOf = sources.get(root);

    if (!sourceOf) {
      sourceOf = placementLinksIn<N>(
        (visit) => eachBlock(root, visit),
        (node) => [
          ...claimsOf(node).filter(({ kind }) => kind !== 'joined'),
          ...readAuthoredMarks(node).filter(({ kind }) => kind === 'joined'),
        ],
        () => true
      );
      sources.set(root, sourceOf);
    }

    const join = sourceOf(link, child)?.mark;

    return join && isPending(join) ? join : null;
  };

  return (
    container: N | null,
    children: readonly N[],
    root: string,
    reach?: BuildReach<N>
  ) =>
    buildClaimsOf(
      container,
      children,
      claimsOf,
      isPending,
      joinOf(root),
      reach,
      gridHolder,
      (mark) => {
        const decision = outcomeOf(facts, mark);

        return decidedMarkRemoves(
          mark,
          decision === 'pending' ? 'keep' : decision
        );
      }
    );
};

/**
 * The spares a write stores in `sites`, the containers it touched, or every
 * container with a pending claim at a load. A container whose pending claims
 * can remove one of its children or change its type, as `changesBuild`
 * says, takes one spare per slot for each type it can take, its stored type
 * and each type its type tags write or restore, whose completion builds an
 * element with a generated value: the element completing an empty container
 * of that type at that site builds there, generated values included. A type
 * and slot that already hold a spare that fits, as `spareFits` reads it, and
 * that is valid where it is stored take none; otherwise the new spare
 * replaces the slot's unbuilt ones, such as one a schema change left behind
 * or one a validator now rejects. Each of `fills` replaces its slot's
 * unbuilt spares with the command frame's element. Given `blocks`, a site
 * reads its document through them.
 */
export const sparesFor = (
  document: EditorDocumentValue,
  schema: CompiledEditorSchema,
  sites: Iterable<SpareSite>,
  fills: readonly DeferredFill[] = [],
  blocks: SpareBlocks | null = null,
  author: string | null = null
): SpareWrites => {
  const generating = generatingOf(schema);

  if (!generating) return NO_SPARE_WRITES;

  const value = document as JsonEditorValue;
  const facts = factsOf(value);
  const gridHolder = gridHoldersOf(schema);
  const buildClaims = buildClaimsIn<Node>(
    facts,
    createDependencies(facts),
    (root, visit) => {
      if (blocks) {
        if (blocks.indexes.has(root)) {
          for (const node of blocks.marked(root)) visit(node);
        }
      } else {
        rootChildren(value, root)?.forEach(visit);
      }
    },
    gridHolder
  );
  let detached: ReturnType<typeof createDetachedEditorSchema> | null = null;
  const api = () => (detached ??= createDetachedEditorSchema(schema, document));
  const containers: Array<
    SpareSite & { added: ReserveMember[]; replaced: ReserveMember[] }
  > = [];
  const records = new Map<string, string | null>();
  const keyOf = (site: SpareSite) => `${site.root}\u0000${site.path.join(',')}`;
  const fillsAt = Map.groupBy(fills, keyOf);
  const seen = new Set<string>();

  for (const site of [...sites, ...fills]) {
    const siteKey = keyOf(site);

    if (seen.has(siteKey)) continue;
    seen.add(siteKey);

    const children = blocks ? null : rootChildren(value, site.root);
    const found = blocks
      ? siteIn(blocks, site)
      : children && nodeAt(children, site.path);

    if (!found) continue;

    const { ancestors, children: level, node: container } = found;
    if (container && gridHolder(container)) continue;
    const filling = fillsAt.get(siteKey) ?? [];
    const stored = container ? sparesIn(container) : [];
    const rootStored = container ? [] : rootSparesOf(value, site.root);

    if (
      filling.length === 0 &&
      stored.length === 0 &&
      rootStored.length === 0 &&
      (!container || buildClaims(container, [], site.root).length === 0)
    ) {
      const type = container ? String(container.type) : null;
      const content =
        type === null
          ? api().getRootContent(site.root, document)
          : (schema.elements.byType.get(type)?.content ?? null);

      if (!content || !generating.builds(content)) continue;
      if (
        !content.prefix?.length &&
        noVerdictReaches(
          buildClaims,
          found,
          site.root,
          content.min > 0 ? [{ slot: { min: content.min - 1 } }] : []
        )
      ) {
        continue;
      }
    }

    const claims = buildClaims(container, level, site.root);
    const writer = firstOf(claims);

    if (!writer && filling.length === 0) {
      const siteNodes = container ? [container, ...level] : level;
      const takenBackByWriter = (
        spare: MarkBase & Readonly<{ built?: true }>
      ) =>
        !spare.built &&
        spare.author === author &&
        !holdsBase(siteNodes, spare, facts);
      const dropped = stored.filter(takenBackByWriter);

      if (dropped.length > 0) {
        containers.push({ ...site, added: [], replaced: dropped });
      }
      for (const { id, record } of rootStored) {
        if (takenBackByWriter(record)) records.set(id, null);
      }
      continue;
    }
    const siteOf = (type: string | null) =>
      container
        ? ([
            { ...withMembers(container, []), children: [], type },
            ...ancestors.slice(1),
          ] as unknown as Element[])
        : [];
    const unbuiltAt = (
      type: string | null,
      slot: ConstructionSlot,
      nodeType: string
    ) => {
      const keeps = (spare: Spare) =>
        spareFits(spare, nodeType) &&
        validWhereStored(api(), spare.node, siteOf(type), site.root);

      return container
        ? stored.flatMap((spare) =>
            !spare.built &&
            spare.type === type &&
            slotKeyOf(spare.slot) === slotKeyOf(slot)
              ? [{ fits: keeps(spare), spare }]
              : []
          )
        : rootStored.flatMap(({ id, record }) =>
            !record.built && slotKeyOf(record.slot) === slotKeyOf(slot)
              ? [
                  {
                    fits: keeps({ ...record, type: null }),
                    id,
                  },
                ]
              : []
          );
    };
    const types = container
      ? [...new Set([String(container.type), ...claims.flatMap(typesOfTag)])]
      : [null];
    const added: ReserveMember[] = [];
    const replaced: ReserveMember[] = [];
    const store = (
      by: MarkBase,
      type: string | null,
      slot: ConstructionSlot,
      node: Element
    ) => {
      if (container) {
        added.push({
          ...by,
          kind: 'reserve',
          node,
          slot,
          type: getDefined(type),
        });
        return;
      }

      const record: ReserveRecord = { ...by, node, root: site.root, slot };

      records.set(reserveIdOf(record), canonicalRecordJson(record));
    };

    const filled = (type: string | null, slot: ConstructionSlot) =>
      filling.some(
        (fill) =>
          (fill.writer ?? writer) &&
          fill.type === type &&
          slotKeyOf(fill.slot) === slotKeyOf(slot)
      );

    for (const fill of filling) {
      const by = fill.writer ?? writer;

      if (!by) continue;
      if (container) {
        replaced.push(
          ...stored.filter(
            (spare) =>
              !spare.built &&
              spare.type === fill.type &&
              slotKeyOf(spare.slot) === slotKeyOf(fill.slot)
          )
        );
      } else {
        for (const { id, record } of rootStored) {
          if (
            !record.built &&
            slotKeyOf(record.slot) === slotKeyOf(fill.slot)
          ) {
            records.set(id, null);
          }
        }
      }
      store(by, fill.type, fill.slot, fill.node);
    }

    for (const type of writer ? types : []) {
      const content =
        type === null
          ? api().getRootContent(site.root, document)
          : (schema.elements.byType.get(type)?.content ?? null);

      if (!content || !generating.builds(content)) continue;

      const completion = completeChildrenAt(
        getRepresentationEditorFromApi(api()),
        siteOf(type),
        [],
        site.root
      );

      if (
        noVerdictReaches(
          buildClaims,
          found,
          site.root,
          completion.built,
          content.min
        )
      ) {
        continue;
      }

      for (const { node, slot } of completion.built) {
        if (!generating.generates(String(node.type)) || filled(type, slot)) {
          continue;
        }

        const unbuilt = unbuiltAt(type, slot, String(node.type));

        if (unbuilt.some(({ fits }) => fits)) continue;
        for (const stale of unbuilt) {
          if ('spare' in stale) replaced.push(stale.spare);
          else records.set(stale.id, null);
        }
        store(getDefined(writer), type, slot, node);
      }
    }

    if (added.length > 0 || replaced.length > 0) {
      containers.push({ ...site, added, replaced });
    }
  }

  return containers.length === 0 && records.size === 0
    ? NO_SPARE_WRITES
    : {
        containers,
        records:
          records.size === 0 ? NO_RECORD_OPS : new Map([[RESERVES, records]]),
      };
};

const withoutValuesOf = (keys: ReadonlySet<string>, node: Node): Node =>
  typeof node.text === 'string'
    ? node
    : {
        ...Object.fromEntries(
          Object.entries(node).filter(([key]) => !keys.has(key))
        ),
        children: (node.children ?? []).map((child) =>
          withoutValuesOf(keys, child)
        ),
      };

export const isSpareEveryEditorBuilds = (
  document: JsonEditorValue,
  schema: CompiledEditorSchema,
  site: SpareSite,
  { node, slot, type }: WrittenSpare
) => {
  const keys = new Set(
    [...sparePropertiesOf(schema)].flatMap(({ key }) =>
      typeof key === 'string' ? [key] : []
    )
  );
  const want = canonicalJsonKey(withoutValuesOf(keys, node));

  return (
    emptyCompletionAt(document, schema, site, type)?.built.some(
      (built) =>
        slotKeyOf(built.slot) === slotKeyOf(slot) &&
        canonicalJsonKey(withoutValuesOf(keys, built.node)) === want
    ) ?? false
  );
};

const withoutMarksAndValuesOf = (
  keys: ReadonlySet<string>,
  node: Node
): Node =>
  typeof node.text === 'string'
    ? Object.fromEntries(
        Object.entries(node).filter(
          ([key]) => key !== AUTHORED_MARKS_KEY && !keys.has(key)
        )
      )
    : {
        ...Object.fromEntries(
          Object.entries(node).filter(
            ([key]) => key !== AUTHORED_MARKS_KEY && !keys.has(key)
          )
        ),
        children: (node.children ?? []).map((child) =>
          withoutMarksAndValuesOf(keys, child)
        ),
      };

export const isCompletionNodeEveryEditorBuilds = (
  document: JsonEditorValue,
  schema: CompiledEditorSchema,
  site: SpareSite,
  node: JsonNode,
  type: string | null
) => {
  const keys = new Set([
    'id',
    ...[...sparePropertiesOf(schema)].flatMap(({ key }) =>
      typeof key === 'string' ? [key] : []
    ),
  ]);
  const want = canonicalJsonKey(withoutMarksAndValuesOf(keys, node));

  return (
    emptyCompletionAt(document, schema, site, type)?.built.some(
      (built) =>
        canonicalJsonKey(withoutMarksAndValuesOf(keys, built.node)) === want
    ) ?? false
  );
};

export const isUnreachedSpare = (
  document: JsonEditorValue,
  schema: CompiledEditorSchema,
  site: SpareSite,
  type: string | null
) => {
  const completion = emptyCompletionAt(document, schema, site, type);

  if (!completion) return true;
  if (completion.found.node && gridHoldersOf(schema)(completion.found.node)) {
    return true;
  }

  const facts = factsOf(document);
  const buildClaims = buildClaimsIn<Node>(
    facts,
    createDependencies(facts),
    (root, visit) => rootChildren(document, root)?.forEach(visit),
    gridHoldersOf(schema)
  );

  return noVerdictReaches(
    buildClaims,
    completion.found,
    site.root,
    completion.built,
    completion.min
  );
};

const noVerdictReaches = (
  buildClaims: ReturnType<typeof buildClaimsIn<Node>>,
  found: Readonly<{
    children: readonly Node[];
    node: Node | null;
    unlistedStanding: number;
  }>,
  root: string,
  built: ReadonlyArray<Readonly<{ slot: ConstructionSlot }>>,
  min = 0
) => {
  const slots: ConstructionSlot[] = built.map(({ slot }) => slot);

  if (min > 0 && slots.some((slot) => 'min' in slot)) {
    slots.push({ min: min - 1 });
  }

  return (
    buildClaims(found.node, found.children, root, {
      slots,
      unlistedStanding: found.unlistedStanding,
    }).length === 0
  );
};

const emptyCompletionAt = (
  document: JsonEditorValue,
  schema: CompiledEditorSchema,
  { path, root }: SpareSite,
  type: string | null
) => {
  const children = rootChildren(document, root);
  const found = children && nodeAt(children, path);

  if (!found || (found.node === null) !== (type === null)) return null;

  const site = found.node
    ? ([
        { ...withMembers(found.node, []), children: [], type },
        ...found.ancestors.slice(1),
      ] as unknown as Element[])
    : [];
  const api = createDetachedEditorSchema(
    schema,
    document as EditorDocumentValue
  );
  const content =
    type === null
      ? api.getRootContent(root, document as EditorDocumentValue)
      : api.getElementContent(type);

  return {
    built: completeChildrenAt(
      getRepresentationEditorFromApi(api),
      site,
      [],
      root
    ).built,
    found,
    min: content?.min ?? 0,
  };
};

/**
 * Every container a pending claim sits in or on, for a load to visit, found
 * as they are read so a schema that stores no spare walks nothing.
 *
 * @yields {SpareSite} Each such container's site.
 */
export function* claimSitesOf(
  document: EditorDocumentValue,
  schema?: CompiledEditorSchema
): Generator<SpareSite> {
  const value = document as JsonEditorValue;
  const facts = factsOf(value);
  const dependencies = createDependencies(facts);
  const gridHolder = schema ? gridHoldersOf(schema) : () => false;
  const claims = (node: Node) =>
    standingClaimsOf(node, facts, dependencies).length > 0;
  function* visit(
    nodes: readonly Node[],
    path: Path,
    root: string,
    container: Node | null
  ): Generator<SpareSite, boolean> {
    let gridChildClaimed = false;

    for (const [index, child] of nodes.entries()) {
      if (child.children && typeof child.text !== 'string') {
        const subClaimed = yield* visit(
          child.children,
          [...path, index],
          root,
          child
        );

        if (subClaimed && gridHolder(child)) gridChildClaimed = true;
      }
    }

    const active =
      (container !== null && claims(container)) ||
      nodes.some(claims) ||
      gridChildClaimed;

    if (active) yield { path, root };

    return active;
  }

  yield* visit(value.children, [], 'main', null);
  for (const [root, children] of Object.entries(value.roots ?? {})) {
    yield* visit(children, [], root, null);
  }
}

/**
 * `document` holding only the review storage `schema` reads, as a load
 * leaves it. Under a schema that stores no spares, no spare member or record
 * is left; otherwise no record is left for a root the document does not
 * hold. An `as` value whose key no spare holds leaves, and its element keeps
 * the value it stores: whether it could write the shown one depends on
 * decisions a load cannot make.
 */
export const withReadableStorage = <V extends EditorDocumentValue>(
  document: V,
  schema: CompiledEditorSchema
): V => {
  const keys = new Set(
    [...sparePropertiesOf(schema)].flatMap(({ key }) =>
      typeof key === 'string' ? [key] : []
    )
  );
  const stores = keys.size > 0;
  const value = document as JsonEditorValue;
  const visit = (node: Node): Node => {
    const members = readMembers(node);
    const kept = members.flatMap((member): AuthoredMember[] => {
      if (member.kind === 'reserve') return stores ? [member] : [];
      if (member.kind !== 'as') return [member];

      const values = Object.entries(member.values);
      const shown = values.filter(([key]) => keys.has(key));

      return shown.length === 0
        ? []
        : shown.length === values.length
          ? [member]
          : [{ ...member, values: Object.fromEntries(shown) }];
    });
    const children = node.children?.map(visit);
    const changed =
      kept.length !== members.length || kept.some((m, i) => m !== members[i]);

    if (
      !changed &&
      (!children || children.every((child, i) => child === node.children?.[i]))
    ) {
      return node;
    }

    const next = changed ? withMembers(node, kept) : node;

    return children ? { ...next, children } : next;
  };
  const main = (value.children as readonly Node[]).map(visit);
  const named = Object.entries(value.roots ?? {}).map(
    ([key, children]) =>
      [key, (children as readonly Node[]).map(visit)] as const
  );
  const dropped = [...getRecordEntries(getValueRecords(value), RESERVES)]
    .filter(([, json]) => {
      const { root } = JSON.parse(json) as ReserveRecord;

      return (
        !stores || (root !== 'main' && !Object.hasOwn(value.roots ?? {}, root))
      );
    })
    .map(([id]) => [id, null] as const);
  const same = (next: readonly Node[], before: readonly unknown[]) =>
    next.every((node, index) => node === before[index]);

  if (
    dropped.length === 0 &&
    same(main, value.children) &&
    named.every(([key, children]) =>
      same(children, getDefined(readNamedRootChildren(value.roots, key)))
    )
  ) {
    return document;
  }

  return deriveValue(
    document,
    {
      children: main,
      ...(value.roots ? { roots: Object.fromEntries(named) } : {}),
    } as unknown as Partial<V>,
    dropped.length === 0
      ? NO_RECORD_OPS
      : new Map([[RESERVES, new Map(dropped)]])
  );
};

export const withSpareWrites = <V extends EditorDocumentValue>(
  document: V,
  writes: SpareWrites
): V => {
  if (writes === NO_SPARE_WRITES) return document;

  const value = document as JsonEditorValue;

  const roots = new Map<string, readonly Node[]>();
  const update = (
    nodes: readonly Node[],
    path: Path,
    edit: (node: Node) => Node
  ): Node[] => {
    const [index, ...rest] = path;
    const next = [...nodes];
    const node = getDefined(next[getDefined(index)]);

    next[getDefined(index)] =
      rest.length === 0
        ? edit(node)
        : { ...node, children: update(node.children ?? [], rest, edit) };

    return next;
  };

  for (const { added, path, replaced, root } of writes.containers) {
    const children = roots.get(root) ?? getDefined(rootChildren(value, root));

    roots.set(
      root,
      update(children, path, (node) =>
        withMembers(node, [
          ...readMembers(node).filter(
            (member) => member.kind !== 'reserve' || !replaced.includes(member)
          ),
          ...added,
        ])
      )
    );
  }

  const main = roots.get('main');
  const named = [...roots].filter(([root]) => root !== 'main');

  return deriveValue(
    document,
    {
      ...(main ? { children: main } : {}),
      ...(named.length > 0
        ? {
            roots: {
              ...value.roots,
              ...Object.fromEntries(named),
            },
          }
        : {}),
    } as Partial<V>,
    writes.records
  );
};

function* removedElementHostsOf(
  rootChange: RootChange,
  was: DocumentIndex,
  index: DocumentIndex,
  fromA: number,
  toA: number
): Generator<Path> {
  for (const entry of was.nodeRangesTouching(fromA, toA)) {
    const close = entry.to - 1;

    if (
      entry.kind !== 'element' ||
      (!(fromA <= entry.from && entry.from < toA) &&
        !(fromA <= close && close < toA))
    ) {
      continue;
    }

    const parent = entry.path.slice(0, -1);

    if (parent.length === 0) {
      yield parent;
      continue;
    }

    const start = rootChange.mapPos(was.nodeRange(parent).from, -1);
    const host = start === null ? null : index.nodeStartingAt(start);

    if (host?.from === start && host.kind === 'element') yield host.path;
  }
}

export const spareLinesOf = (
  document: EditorDocumentValue,
  schema: CompiledEditorSchema
) => {
  if (!storesSpares(schema)) return null;

  const sites: Array<SpareSite & { members: readonly ReserveMember[] }> = [];
  const sharedIds = new Set<string>();

  for (const root of documentRootsOf(document)) {
    visitElements(rootChildrenOf(document, root), (node, path) => {
      const members = sparesIn(node);

      if (members.length > 0) sites.push({ members, path, root });
      if (
        typeof node.id === 'string' &&
        readAuthoredMarks(node).some((mark) => mark.kind === 'insert')
      ) {
        sharedIds.add(node.id);
      }
    });
  }

  const records = [
    ...getRecordEntries(getValueRecords(document), RESERVES),
  ].flatMap(([id, json]) => {
    const record = parseReserve(id, json);

    return record ? [{ id, record }] : [];
  });
  const spares = [
    ...sites.flatMap(({ members }) => members),
    ...records.map(({ record }) => record),
  ];

  if (spares.length === 0) return null;

  return {
    lines: spares.map(({ built, node }) => ({
      built: built === true,
      node: node as unknown as JsonNode,
    })),
    sharedIds,
    write: (nodes: readonly JsonNode[]) => {
      const next = nodes.values();
      const nodeOf = () => getDefined(next.next().value) as unknown as Element;
      const containers = sites.flatMap(({ members, path, root }) => {
        const filled = members.flatMap((member) => {
          const node = nodeOf();

          return node === member.node ? [] : [{ member, node }];
        });

        return filled.length === 0
          ? []
          : [
              {
                added: filled.map(({ member, node }) => ({ ...member, node })),
                path,
                replaced: filled.map(({ member }) => member),
                root,
              },
            ];
      });
      const ops = new Map<string, string | null>();

      for (const { id, record } of records) {
        const node = nodeOf();

        if (node === record.node) continue;
        const filled = { ...record, node };

        ops.set(id, null);
        ops.set(reserveIdOf(filled), canonicalRecordJson(filled));
      }

      const value = withSpareWrites(document, {
        containers,
        records: ops.size === 0 ? NO_RECORD_OPS : new Map([[RESERVES, ops]]),
      });

      return {
        change: documentChangeBetween(document, value, {
          isSetValued: isAuthoredSetValued,
        }),
        containers: containers.map(({ path, root }) => ({ path, root })),
        value,
      };
    },
  };
};

/**
 * The containers a recorded `change` touched, read in `indexes`, the
 * document after it: each element whose own tokens it wrote, the element or
 * root holding each node it wrote, and the innermost one where it removed
 * content.
 *
 * @yields {SpareSite} Each such container's site, once.
 */
export function* changedSitesOf(
  change: DocumentChange,
  indexes: ReadonlyMap<string, DocumentIndex>,
  before: JsonEditorValue,
  schema?: CompiledEditorSchema
): Generator<SpareSite> {
  const gridHolder = schema ? gridHoldersOf(schema) : () => false;

  for (const [root, index] of indexes) {
    const rootChange = getInternalDocumentRootChange(change, root);

    if (!rootChange || rootChange.empty) continue;

    const paths = new Map<string, Path>();
    const add = (path: Path) => {
      let current = path;

      while (true) {
        const key = current.join(',');

        if (paths.has(key)) return;
        paths.set(key, current);
        if (current.length === 0 || !gridHolder(index.node(current))) return;
        current = current.slice(0, -1);
      }
    };
    let was: DocumentIndex | undefined;

    rootChange.iterChangedRanges((fromA, toA, from, to) => {
      if (fromA < toA) {
        was ??= valueRootIndex(before, root);
        for (const path of removedElementHostsOf(
          rootChange,
          was,
          index,
          fromA,
          toA
        )) {
          add(path);
        }
      }

      let hasEnclosing = false;

      for (const entry of index.nodeRangesTouching(from, to)) {
        const close = entry.to - 1;

        if (
          !(from <= entry.from && entry.from < to) &&
          !(from <= close && close < to)
        ) {
          continue;
        }
        if (entry.from === from) hasEnclosing = true;
        add(entry.path.slice(0, -1));
        if (entry.kind === 'element') add(entry.path);
      }
      if (!hasEnclosing) {
        const open = index
          .openContextAt(from)
          .filter(
            (entry) =>
              entry.kind === 'element' &&
              entry.contentFrom <= from &&
              from <= entry.contentTo
          );

        add(open.at(-1)?.path ?? []);
      }
    });
    for (const path of paths.values()) yield { path, root };
  }
}

/**
 * The change that stores `writes`' container spares in the documents
 * `indexes` hold, and those indexes after it. Root spares are records, which
 * the caller stores with its own.
 */
export const spareWritesChange = (
  writes: SpareWrites,
  indexes: ReadonlyMap<string, DocumentIndex>
) => {
  const changes = new Map<string, RootChange>();
  const edited = new Map(indexes);

  for (const [root, containers] of Map.groupBy(
    writes.containers,
    (write) => write.root
  )) {
    const index = getDefined(indexes.get(root));
    const sections: RootChangeSection[] = [];
    let next = index;

    for (const { added, path, replaced } of containers) {
      const {
        children: _children,
        text: _text,
        ...props
      } = index.node(path) as Node;
      const gone = new Set(replaced.map(canonicalRecordJson));

      sections.push({
        from: index.nodeRange(path).from,
        properties: {
          ...(added.length > 0 ? { add: { [AUTHORED_MARKS_KEY]: added } } : {}),
          ...(replaced.length > 0
            ? { remove: { [AUTHORED_MARKS_KEY]: replaced } }
            : {}),
        },
      });
      next = next.withExactNodeProperties(
        path,
        withMembers(props, [
          ...readMembers(props).filter(
            (member) => !gone.has(canonicalRecordJson(member))
          ),
          ...added,
        ])
      );
    }
    changes.set(root, RootChange.create(index, sections));
    edited.set(root, next);
  }

  return {
    change: createInternalDocumentChange(changes),
    indexes: edited,
  };
};
