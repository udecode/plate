import type { NodeKey } from '../../interfaces/editor';
import { getDefined } from '../../internal/get-defined';
import {
  freezeInternal as freeze,
  freezeInternalCopy,
  freezeInternalPathList,
  freezeInternalRecordList,
} from '../freeze-collections';
import { isCoreProfilingActive, profileCoreDuration } from '../profiling';
import * as storedIds from '../stored-element-id';
import { assertEditorJsonValue } from '../value-codec';
import { type ChildRun, normalizeChildRuns } from './child-runs';
import { decodeNodes, DocumentIndex } from './document-index';
import { enclosureApplied } from './enclosure';
import {
  cloneFrozen,
  cloneJson,
  deepFreeze,
  isRecord,
  jsonEqual,
  type JsonRecord,
} from './json';
import * as containment from './schema-containment';
import {
  claimPreparedNodeSlice,
  closeToken,
  commonPrefixLength,
  commonSuffixLength,
  DOCUMENT_SLICE_PREPARED_NODES,
  getDocumentSliceNodeKeys,
  PreparedTokenSlice,
  isElementNode,
  isTextNode,
  type JsonNode,
  type JsonTextNode,
  type JsonToken,
  type JsonTokenData,
  nodeProps,
  openToken,
  pathKey,
  PROPERTY_SECTION_LENGTH,
  tokensEqual,
} from './tokens';
import {
  assertNodePropertyKey,
  clonePropertyModification,
  normalizeSetValues,
  type PropertyDeltaJson,
  type PropertyModification,
  type PropertyModificationJson,
  transformPathAfterRemove,
  unsafeNodePropertyKeys,
} from './transform';

/**
 * Concrete placement used to resolve schema-owned property laws.
 *
 * @internal
 */
export type DocumentPropertyContext = Readonly<{
  /** Element ancestors beyond the text parent, or including the element parent. */
  ancestors: readonly string[];
  parent: string | null;
  path: readonly number[];
  placement: 'element' | 'text';
  /** `null` addresses the implicit primary root. */
  root: string | null;
  /** Element type, or the parent type for text properties. */
  type: string;
}>;

/**
 * Resolve one property merge law at its concrete document location.
 *
 * @internal
 */
export type DocumentSetPropertyResolver = (
  node: JsonNode,
  key: string,
  context: DocumentPropertyContext
) => boolean;

type BetweenOptions = Readonly<{
  emptySetsAsValues?: boolean;
  isSetValued?: DocumentSetPropertyResolver;
  offset?: number;
  preserveElementIds?: boolean;
  root?: string | null;
}>;

export type RootChangeSection = {
  from: number;
  insert?: PreparedTokenSlice;
  /** Modify the properties of the node whose open token starts at `from`. */
  properties?: NodePropertyDelta;
  to?: number;
};

/**
 * An explicit node-property patch. `set` and `unset` replace scalar values;
 * `add` and `remove` treat array values as deterministic JSON sets.
 */
export type NodePropertyDelta = Readonly<{
  add?: Readonly<Record<string, readonly unknown[]>>;
  remove?: Readonly<Record<string, readonly unknown[]>>;
  set?: Readonly<JsonRecord>;
  unset?: readonly string[];
}>;

export type TrackMode = 'after' | 'around' | 'before';
export type RootChangeJson = ReadonlyArray<{
  length: number;
  properties?: PropertyDeltaJson;
  replacement?: readonly JsonTokenData[];
}>;

const normalizePropertyDelta = (
  delta: NodePropertyDelta
): readonly PropertyModification[] => {
  assertEditorJsonValue(delta, 'Node property delta');

  if (!isRecord(delta)) throw new Error('Invalid node property delta.');

  const modifications: PropertyModification[] = [];
  const keyKinds = new Map<string, 'scalar' | 'set'>();
  const reserve = (key: string, kind: 'scalar' | 'set') => {
    assertNodePropertyKey(key);
    const existing = keyKinds.get(key);
    if (existing && (existing === 'scalar' || kind === 'scalar')) {
      throw new Error(`Node property delta repeats key ${key}.`);
    }
    keyKinds.set(key, kind);
  };

  if (delta.unset !== undefined) {
    if (!Array.isArray(delta.unset)) {
      throw new Error('Invalid node property delta.');
    }
    for (const key of [...delta.unset].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0
    )) {
      reserve(key, 'scalar');
      modifications.push(Object.freeze({ key, type: 'unset' }));
    }
  }

  if (delta.set !== undefined) {
    if (!isRecord(delta.set)) throw new Error('Invalid node property delta.');
    for (const key of Object.keys(delta.set).sort()) {
      reserve(key, 'scalar');
      modifications.push(
        clonePropertyModification({ key, type: 'set', value: delta.set[key] })
      );
    }
  }

  for (const type of ['remove', 'add'] as const) {
    const entries = delta[type];

    if (entries === undefined) continue;
    if (!isRecord(entries)) throw new Error('Invalid node property delta.');

    for (const key of Object.keys(entries).sort()) {
      const values = entries[key];

      reserve(key, 'set');
      if (!Array.isArray(values)) {
        throw new Error('Invalid node property delta.');
      }

      const normalized = normalizeSetValues(values);

      if (normalized.length > 0) {
        modifications.push(Object.freeze({ key, type, values: normalized }));
      }
    }
  }

  return Object.freeze(modifications);
};

export const applyPropertyModifications = (
  props: Readonly<JsonRecord>,
  modifications: readonly PropertyModification[]
) => {
  const next = { ...props };

  for (const modification of modifications) {
    const { key } = modification;

    if (modification.type === 'set') {
      next[key] = cloneFrozen(modification.value);
      continue;
    }
    if (modification.type === 'unset') {
      delete next[key];
      continue;
    }

    const current = Object.hasOwn(next, key) ? next[key] : undefined;

    if (current !== undefined && !Array.isArray(current)) {
      throw new Error(`Set-valued node property ${key} is not an array.`);
    }

    const currentValues = normalizeSetValues(
      (current as readonly unknown[] | undefined) ?? []
    );
    const values =
      modification.type === 'add'
        ? normalizeSetValues([...currentValues, ...modification.values])
        : normalizeSetValues(
            currentValues.filter(
              (value) =>
                !modification.values.some((item) => jsonEqual(item, value))
            )
          );

    if (values.length === 0) delete next[key];
    else next[key] = values;
  }

  return cloneFrozen(next);
};

export const semanticPropertyModifications = (
  before: Readonly<JsonRecord>,
  after: Readonly<JsonRecord>,
  isSetValued: (key: string) => boolean
) => {
  const modifications: PropertyModification[] = [];

  for (const key of [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ]
    .filter((innerKey) => !unsafeNodePropertyKeys.has(innerKey))
    .sort()) {
    if (!isSetValued(key)) {
      if (!Object.hasOwn(after, key)) {
        modifications.push(Object.freeze({ key, type: 'unset' }));
      } else if (
        !Object.hasOwn(before, key) ||
        !jsonEqual(before[key], after[key])
      ) {
        modifications.push(
          clonePropertyModification({ key, type: 'set', value: after[key] })
        );
      }
      continue;
    }

    const beforeValue = Object.hasOwn(before, key) ? before[key] : undefined;
    const afterValue = Object.hasOwn(after, key) ? after[key] : undefined;

    if (
      (beforeValue !== undefined && !Array.isArray(beforeValue)) ||
      (afterValue !== undefined && !Array.isArray(afterValue))
    ) {
      throw new Error(`Set-valued node property ${key} is not an array.`);
    }

    const previous = normalizeSetValues(
      (beforeValue as readonly unknown[] | undefined) ?? []
    );
    const next = normalizeSetValues(
      (afterValue as readonly unknown[] | undefined) ?? []
    );
    const removed = previous.filter(
      (value) => !next.some((item) => jsonEqual(item, value))
    );
    const added = next.filter(
      (value) => !previous.some((item) => jsonEqual(item, value))
    );

    if (removed.length > 0) {
      modifications.push(
        Object.freeze({ key, type: 'remove', values: removed })
      );
    }
    if (added.length > 0) {
      modifications.push(Object.freeze({ key, type: 'add', values: added }));
    }
  }

  return Object.freeze(modifications);
};

const isEmptyList = (value: unknown) =>
  Array.isArray(value) && value.length === 0;

const betweenPropertyModifications = (
  before: Readonly<JsonRecord>,
  after: Readonly<JsonRecord>,
  isSetValued: (key: string) => boolean,
  emptySetsAsValues = false
) =>
  semanticPropertyModifications(
    before,
    after,
    (key) =>
      isSetValued(key) &&
      !(
        emptySetsAsValues &&
        (isEmptyList(before[key]) || isEmptyList(after[key]))
      )
  );

const invertPropertyModifications = (
  props: Readonly<JsonRecord>,
  modifications: readonly PropertyModification[]
) => {
  let current = cloneFrozen(props);
  const inverse: PropertyModification[] = [];

  for (const modification of modifications) {
    const { key } = modification;
    let inverted: PropertyModification | null;

    if (modification.type === 'set' || modification.type === 'unset') {
      inverted = Object.hasOwn(current, key)
        ? clonePropertyModification({ key, type: 'set', value: current[key] })
        : modification.type === 'set'
          ? Object.freeze({ key, type: 'unset' })
          : null;
    } else {
      const currentValue = Object.hasOwn(current, key)
        ? current[key]
        : undefined;

      if (currentValue !== undefined && !Array.isArray(currentValue)) {
        throw new Error(`Set-valued node property ${key} is not an array.`);
      }
      const currentValues = normalizeSetValues(
        (currentValue as readonly unknown[] | undefined) ?? []
      );
      const affected =
        modification.type === 'add'
          ? modification.values.filter(
              (value) => !currentValues.some((item) => jsonEqual(item, value))
            )
          : currentValues.filter((value) =>
              modification.values.some((item) => jsonEqual(item, value))
            );

      inverted =
        affected.length === 0
          ? null
          : Object.freeze({
              key,
              type: modification.type === 'add' ? 'remove' : 'add',
              values: normalizeSetValues(affected),
            });
    }

    current = applyPropertyModifications(current, [modification]);
    if (inverted) inverse.unshift(inverted);
  }

  return Object.freeze(inverse);
};

const propertyModificationToJSON = (
  modification: PropertyModification
): PropertyModificationJson =>
  modification.type === 'set'
    ? {
        key: modification.key,
        type: modification.type,
        value: cloneJson(modification.value),
      }
    : modification.type === 'unset'
      ? { key: modification.key, type: modification.type }
      : {
          key: modification.key,
          type: modification.type,
          values: cloneJson(modification.values),
        };

const propertyModificationFromJSON = (value: unknown): PropertyModification => {
  if (!isRecord(value)) throw new Error('Invalid property delta JSON.');

  const { key, type } = value;

  assertNodePropertyKey(key);

  if (type === 'unset') {
    return Object.freeze({ key, type });
  }
  if (type === 'set' && Object.hasOwn(value, 'value')) {
    return clonePropertyModification({ key, type, value: value.value });
  }
  if ((type === 'add' || type === 'remove') && Array.isArray(value.values)) {
    const values = normalizeSetValues(value.values);

    if (values.length === 0) throw new Error('Invalid property delta JSON.');

    return Object.freeze({ key, type, values });
  }

  throw new Error('Invalid property delta JSON.');
};

const propertyModificationsFromJSON = (value: unknown) => {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !Array.isArray(value.operations)
  ) {
    throw new Error('Invalid property delta JSON.');
  }

  return Object.freeze(value.operations.map(propertyModificationFromJSON));
};

export const propertyDeltaFromModifications = (
  modifications: readonly PropertyModification[]
): NodePropertyDelta => {
  const add: Record<string, readonly unknown[]> = {};
  const remove: Record<string, readonly unknown[]> = {};
  const set: JsonRecord = {};
  const unset: string[] = [];

  for (const modification of modifications) {
    if (modification.type === 'set') {
      set[modification.key] = modification.value;
    } else if (modification.type === 'unset') {
      unset.push(modification.key);
    } else {
      (modification.type === 'add' ? add : remove)[modification.key] =
        modification.values;
    }
  }

  const delta: Record<string, unknown> = {};

  if (Object.keys(add).length > 0) delta.add = Object.freeze(add);
  if (Object.keys(remove).length > 0) delta.remove = Object.freeze(remove);
  if (Object.keys(set).length > 0) delta.set = Object.freeze(set);
  if (unset.length > 0) delta.unset = Object.freeze(unset);

  return Object.freeze(delta);
};

const applyPropertyModificationsToSlice = (
  slice: PreparedTokenSlice,
  modifications: readonly PropertyModification[]
) => {
  let changed = false;
  const tokens = slice.tokens.map((token): JsonToken => {
    if (token.kind !== 'open') return token;

    changed = true;

    return openToken(
      token.nodeKind,
      applyPropertyModifications(token.props, modifications)
    );
  });

  if (!changed) {
    throw new Error('Node property delta does not target an open node token.');
  }

  return PreparedTokenSlice.fromTokens(tokens);
};

export type SectionData =
  | PreparedTokenSlice
  | null
  | readonly PropertyModification[];
export type Replacement = {
  from: number;
  insert: PreparedTokenSlice;
  to: number;
};
export type PropertyChange = {
  from: number;
  modifications: readonly PropertyModification[];
  to: number;
};

type ChangeSetApplyFallbackReason =
  | 'ambiguous-replacement-position'
  | 'invalid-property-target'
  | 'mixed-properties-and-replacements'
  | 'overlapping-replacement-range'
  | 'unresolved-local-replacement';

export type MutableChangeSetApplyWork = {
  ancestorPaths: number[][];
  fallbackReason: ChangeSetApplyFallbackReason | null;
  localizedReplacements: number;
};

const CHANGE_SET_APPLY_STATS = new WeakMap<
  RootChange,
  Readonly<{
    ancestorPaths: ReadonlyArray<readonly number[]>;
    changedRanges: ReadonlyArray<
      Readonly<{
        fromAfter: number;
        fromBefore: number;
        toAfter: number;
        toBefore: number;
      }>
    >;
    fallbackReason: ChangeSetApplyFallbackReason | null;
    localizedReplacements: number;
    propertyChanges: number;
    replacements: number;
    usedTokenFallback: boolean;
  }>
>();

/**
 * Inspect the most recent apply strategy for one immutable change.
 *
 * @internal
 */
export const getRootChangeApplyStats = (change: RootChange) =>
  CHANGE_SET_APPLY_STATS.get(change) ?? null;

export class SectionIterator {
  private readonly data: readonly SectionData[];
  private readonly sections: readonly number[];

  index = 0;
  inserted = -3;
  length = 0;
  offset = 0;

  constructor(sections: readonly number[], data: readonly SectionData[]) {
    this.data = data;
    this.sections = sections;
    this.next();
  }

  get done() {
    return this.inserted === -3;
  }

  get keep() {
    return this.inserted === -1 || this.inserted === PROPERTY_SECTION_LENGTH;
  }

  get outputLength() {
    return this.keep ? this.length : this.inserted;
  }

  /** The current section's index in the change's data. */
  get pair() {
    return (this.index - 2) >> 1;
  }

  get slice() {
    return (this.data[this.pair] ??
      PreparedTokenSlice.empty) as PreparedTokenSlice;
  }

  get modifications() {
    return this.inserted === PROPERTY_SECTION_LENGTH
      ? (this.data[this.pair] as readonly PropertyModification[])
      : null;
  }

  forward(length: number) {
    if (length === this.length) {
      this.next();
    } else {
      this.length -= length;
      this.offset += length;
    }
  }

  forwardOutput(length: number) {
    if (this.keep) {
      this.forward(length);
    } else if (length === this.inserted) {
      this.next();
    } else {
      this.inserted -= length;
      this.offset += length;
    }
  }

  next() {
    if (this.index < this.sections.length) {
      this.length = getDefined(this.sections[this.index]);
      this.inserted = getDefined(this.sections[this.index + 1]);
      this.index += 2;
    } else {
      this.length = 0;
      this.inserted = -3;
    }

    this.offset = 0;
  }

  slicePart(length?: number) {
    return this.slice.slice(
      this.offset,
      length === undefined ? undefined : this.offset + length
    );
  }
}

const flushJoins = (data: SectionData[], joins: PreparedTokenSlice[]) => {
  if (joins.length === 0) return;

  const slices = [
    (data.at(-1) ?? PreparedTokenSlice.empty) as PreparedTokenSlice,
    ...joins,
  ];
  const filled = slices.filter((slice) => slice.length > 0);

  data[data.length - 1] =
    filled.length > 1
      ? PreparedTokenSlice.concat(filled)
      : (filled[0] ?? PreparedTokenSlice.empty);
  joins.length = 0;
};

export const addSection = (
  sections: number[],
  data: SectionData[],
  length: number,
  inserted: number,
  value: SectionData,
  forceJoin = false,
  joins?: PreparedTokenSlice[]
) => {
  if (length === 0 && inserted <= 0) return;

  const last = sections.length - 2;

  if (
    last >= 0 &&
    (inserted === -1 || inserted === 0) &&
    sections[last + 1] === inserted
  ) {
    sections[last] += length;
    return;
  }

  if (
    inserted >= 0 &&
    (forceJoin || (last >= 0 && length === 0 && sections[last] === 0))
  ) {
    sections[last] += length;
    sections[last + 1] += inserted;
    const slice = (value ?? PreparedTokenSlice.empty) as PreparedTokenSlice;

    if (joins) joins.push(slice);
    else {
      data[data.length - 1] = (
        (data.at(-1) ?? PreparedTokenSlice.empty) as PreparedTokenSlice
      ).concat(slice);
    }
    return;
  }
  if (joins) flushJoins(data, joins);

  sections.push(length, inserted);
  data.push(value);
};

const composeSections = (
  sectionsA: readonly number[],
  dataA: readonly SectionData[],
  sectionsB: readonly number[],
  dataB: readonly SectionData[]
) => {
  const sections: number[] = [];
  const data: SectionData[] = [];
  const joins: PreparedTokenSlice[] = [];
  const add = (
    length: number,
    inserted: number,
    value: SectionData,
    forceJoin: boolean
  ) => addSection(sections, data, length, inserted, value, forceJoin, joins);
  const a = new SectionIterator(sectionsA, dataA);
  const b = new SectionIterator(sectionsB, dataB);
  let open = false;

  for (;;) {
    if (a.done && b.done) {
      flushJoins(data, joins);

      return { data, sections };
    }

    if (a.inserted === 0) {
      add(a.length, 0, a.slice, open);
      a.next();
      continue;
    }

    if (b.length === 0 && !b.done) {
      add(0, b.inserted, b.slice, open);
      b.next();
      continue;
    }

    if (a.done || b.done) {
      throw new Error('Cannot compose mismatched change-set lengths.');
    }

    const length = Math.min(a.outputLength, b.length);
    const sectionLength = sections.length;

    if (a.keep && b.keep) {
      const modifications = Object.freeze([
        ...(a.modifications ?? []),
        ...(b.modifications ?? []),
      ]);

      add(
        length,
        modifications.length > 0 ? PROPERTY_SECTION_LENGTH : -1,
        modifications.length > 0 ? modifications : null,
        open
      );
    } else if (a.keep) {
      add(
        length,
        b.offset > 0 ? 0 : b.inserted,
        b.offset > 0 ? PreparedTokenSlice.empty : b.slice,
        open
      );
    } else if (b.keep) {
      const slice = a.slicePart(length);

      add(
        a.offset > 0 ? 0 : a.length,
        length,
        b.modifications
          ? applyPropertyModificationsToSlice(slice, b.modifications)
          : slice,
        open
      );
    } else {
      add(
        a.offset > 0 ? 0 : a.length,
        b.offset > 0 ? 0 : b.inserted,
        b.offset > 0 ? PreparedTokenSlice.empty : b.slice,
        open
      );
    }

    open =
      (a.inserted > length || (!b.keep && b.length > length)) &&
      (open || sections.length > sectionLength);
    a.forwardOutput(length);
    b.forward(length);
  }
};

const ancestorType = (type: unknown) =>
  typeof type === 'string' ? type : 'element';

export const getDocumentPropertyContext = (
  document: DocumentIndex,
  path: readonly number[],
  root: string | null,
  offset = 0
): DocumentPropertyContext => {
  const node = document.node(path);
  const ancestorTypes: string[] = [];

  for (let depth = path.length - 1; depth > 0; depth--) {
    const ancestor = document.node(path.slice(0, depth));

    if (!isTextNode(ancestor)) {
      ancestorTypes.push(ancestorType(ancestor.type));
    }
  }

  const placement = isTextNode(node) ? 'text' : 'element';
  const parent = ancestorTypes[0] ?? null;
  return freeze({
    ancestors: placement === 'text' ? ancestorTypes.slice(1) : ancestorTypes,
    parent,
    path:
      offset === 0 || path.length === 0
        ? freezeInternalCopy(path)
        : freeze([getDefined(path[0]) + offset, ...path.slice(1)]),
    placement,
    root,
    type: placement === 'text' ? (parent ?? 'text') : ancestorType(node.type),
  });
};

/** @internal */
export const invertiblePropertyNode = (
  document: DocumentIndex,
  position: number,
  length: number
) => (length === 1 ? document.nodeStartingAt(position) : undefined);

/** @internal */
export const collapseElementPropertyWrites = (
  change: RootChange,
  document: DocumentIndex,
  isSetValued: DocumentSetPropertyResolver,
  root: string | null,
  text = false
) => {
  const sections: number[] = [];
  const data: SectionData[] = [];
  let applied: DocumentIndex | undefined;
  let position = 0;
  let appliedPosition = 0;
  let collapsed = false;
  const appliedAt = (at: number) => {
    applied ??= change.apply(document);
    const { path } = getDefined(applied.nodeStartingAt(at));

    return [
      applied.node(path),
      getDocumentPropertyContext(applied, path, root),
    ] as const;
  };

  for (let at = 0; at < change.sections.length; at += 2) {
    const length = getDefined(change.sections[at]);
    const inserted = getDefined(change.sections[at + 1]);
    const value = change.data[at / 2] ?? null;
    const entry =
      inserted === PROPERTY_SECTION_LENGTH
        ? document.nodeStartingAt(position)
        : undefined;

    if (entry?.kind === 'element' || (text && entry?.kind === 'text')) {
      const node = document.node(entry.path);
      const modifications = value as readonly PropertyModification[];
      const keys = new Set(modifications.map(({ key }) => key));
      const written = Object.fromEntries(
        Object.entries(nodeProps(node)).filter(([key]) => keys.has(key))
      );
      const context = getDocumentPropertyContext(document, entry.path, root);
      const start = appliedPosition;
      let after: ReturnType<typeof appliedAt> | undefined;
      const kept = semanticPropertyModifications(
        written,
        applyPropertyModifications(written, modifications),
        (key) => {
          if (!isSetValued(node, key, context)) return false;

          after ??= appliedAt(start);

          return isSetValued(after[0], key, after[1]);
        }
      );

      addSection(
        sections,
        data,
        length,
        kept.length > 0 ? PROPERTY_SECTION_LENGTH : -1,
        kept.length > 0 ? kept : null
      );
      collapsed = true;
    } else {
      addSection(sections, data, length, inserted, value);
    }
    position += length;
    appliedPosition += inserted < 0 ? length : inserted;
  }

  return collapsed ? RootChange.fromSections(sections, data) : change;
};

const TREE_DIFF_MATRIX_LIMIT = 4096;
const TREE_DIFF_TEXT_BOUNDARY = 128;

type NodeTextBoundary = Readonly<{
  length: number;
  prefix: string;
  suffix: string;
}>;

const commonTextPrefixLength = (left: string, right: string) => {
  const limit = Math.min(left.length, right.length);
  let length = 0;

  while (length < limit && left[length] === right[length]) length += 1;

  return length;
};

const commonTextSuffixLength = (
  left: string,
  right: string,
  limit = Math.min(left.length, right.length)
) => {
  let length = 0;

  while (length < limit && left.at(-length - 1) === right.at(-length - 1)) {
    length += 1;
  }

  return length;
};

/**
 * Build a structural diff when unchanged siblings shift or one source node has
 * a uniquely stronger continuation later in its sibling list. Flat diffs can
 * otherwise retain an opening token on one inserted sibling and that node's
 * content/closing token on another, splitting one node key in two.
 */
const createStructurallyAlignedChanges = (
  before: DocumentIndex,
  after: DocumentIndex,
  options: BetweenOptions
) => {
  const changes: RootChangeSection[] = [];
  const boundaries = new WeakMap<JsonNode, NodeTextBoundary>();
  const properties = new WeakMap<JsonNode, Readonly<JsonRecord>>();
  let flatDiffRekeys = false;

  const getProperties = (node: JsonNode) => {
    let result = properties.get(node);

    if (!result) {
      result = nodeProps(node);
      properties.set(node, result);
    }

    return result;
  };
  const getBoundary = (node: JsonNode): NodeTextBoundary => {
    const cached = boundaries.get(node);

    if (cached) return cached;

    if (isTextNode(node)) {
      const result = Object.freeze({
        length: node.text.length,
        prefix: node.text.slice(0, TREE_DIFF_TEXT_BOUNDARY),
        suffix: node.text.slice(-TREE_DIFF_TEXT_BOUNDARY),
      });

      boundaries.set(node, result);

      return result;
    }

    let length = 0;
    let prefix = '';
    let suffix = '';

    for (const child of node.children) {
      const childBoundary = getBoundary(child);

      length += childBoundary.length;
      if (prefix.length < TREE_DIFF_TEXT_BOUNDARY) {
        prefix += childBoundary.prefix.slice(
          0,
          TREE_DIFF_TEXT_BOUNDARY - prefix.length
        );
      }
    }
    for (let index = node.children.length - 1; index >= 0; index--) {
      const childBoundary = getBoundary(node.children[index]);

      suffix = `${childBoundary.suffix.slice(
        Math.max(
          0,
          childBoundary.suffix.length -
            (TREE_DIFF_TEXT_BOUNDARY - suffix.length)
        )
      )}${suffix}`;
      if (suffix.length >= TREE_DIFF_TEXT_BOUNDARY) break;
    }

    const result = Object.freeze({ length, prefix, suffix });

    boundaries.set(node, result);

    return result;
  };
  const boundaryOverlap = (
    sourceText: ReturnType<typeof getBoundary>,
    targetText: ReturnType<typeof getBoundary>
  ) => {
    const prefix = commonTextPrefixLength(sourceText.prefix, targetText.prefix);

    return (
      prefix +
      commonTextSuffixLength(
        sourceText.suffix,
        targetText.suffix,
        Math.max(0, Math.min(sourceText.length, targetText.length) - prefix)
      )
    );
  };
  const continuityScore = (source: JsonNode, target: JsonNode) => {
    if (isTextNode(source) !== isTextNode(target)) return 0;
    if (Object.is(source, target)) return 2_000_000_000;
    if (jsonEqual(source, target)) return 1_000_000_000;

    const sourceProperties = getProperties(source);
    const targetProperties = getProperties(target);
    if (
      options.preserveElementIds &&
      isElementNode(source) &&
      isElementNode(target) &&
      sourceProperties.id !== targetProperties.id
    ) {
      return 0;
    }
    const propertiesEqual = jsonEqual(sourceProperties, targetProperties);
    const sourceType = sourceProperties.type;
    const targetType = targetProperties.type;

    if (
      !propertiesEqual &&
      (sourceType === undefined || sourceType !== targetType)
    ) {
      return 0;
    }

    const overlap = boundaryOverlap(getBoundary(source), getBoundary(target));

    if (overlap === 0) {
      return propertiesEqual &&
        storedIds.storedElementIdOf(source) !== undefined
        ? 1
        : 0;
    }

    return (propertiesEqual ? 1024 : 512) + overlap * 16;
  };
  const isCompleteTextContinuation = (source: JsonNode, target: JsonNode) => {
    const sourceText = getBoundary(source);

    return (
      sourceText.length > 0 &&
      sourceText.length <= TREE_DIFF_TEXT_BOUNDARY &&
      boundaryOverlap(sourceText, getBoundary(target)) === sourceText.length
    );
  };
  const addPropertyChanges = (
    source: JsonNode,
    target: JsonNode,
    path: readonly number[]
  ) => {
    const sourceProperties = getProperties(source);
    const targetProperties = getProperties(target);

    if (jsonEqual(sourceProperties, targetProperties)) return;

    const context = getDocumentPropertyContext(
      before,
      path,
      options.root ?? null,
      options.offset
    );
    const modifications = betweenPropertyModifications(
      sourceProperties,
      targetProperties,
      (key) => options.isSetValued?.(source, key, context) ?? false,
      options.emptySetsAsValues
    );

    if (modifications.length > 0) {
      changes.push({
        from: before.nodeRange(path).from,
        properties: propertyDeltaFromModifications(modifications),
      });
    }
  };
  const diffNode = (
    source: JsonNode,
    target: JsonNode,
    path: readonly number[]
  ) => {
    if (jsonEqual(source, target)) return true;
    if (isTextNode(source) !== isTextNode(target)) return false;
    if (
      options.preserveElementIds &&
      isElementNode(source) &&
      isElementNode(target) &&
      getProperties(source).id !== getProperties(target).id
    ) {
      flatDiffRekeys = true;
      return false;
    }

    addPropertyChanges(source, target, path);

    if (isTextNode(source) && isTextNode(target)) {
      const range = before.nodeRange(path);
      const prefix = commonTextPrefixLength(source.text, target.text);
      const suffix = commonTextSuffixLength(
        source.text,
        target.text,
        Math.min(source.text.length, target.text.length) - prefix
      );

      if (prefix !== source.text.length || prefix !== target.text.length) {
        changes.push({
          from: range.from + 1 + prefix,
          insert: PreparedTokenSlice.text(
            target.text.slice(prefix, target.text.length - suffix)
          ),
          to: range.to - 1 - suffix,
        });
      }

      return true;
    }
    if (!isElementNode(source) || !isElementNode(target)) return false;

    flatDiffRekeys ||=
      getProperties(source).type === getProperties(target).type &&
      !jsonEqual(getProperties(source), getProperties(target));

    return diffChildren(source.children, target.children, path);
  };
  const equalRunLength = (
    left: readonly JsonNode[],
    right: readonly JsonNode[],
    limit: number,
    fromEnd = false,
    equal: (left: unknown, right: unknown) => boolean = jsonEqual
  ) => {
    const at = (offset: number) => (fromEnd ? -1 - offset : offset);
    let length = 0;

    while (length < limit && equal(left.at(at(length)), right.at(at(length)))) {
      length += 1;
    }

    return length;
  };

  const diffChildren = (
    source: readonly JsonNode[],
    target: readonly JsonNode[],
    parentPath: readonly number[]
  ): boolean => {
    const shorter = Math.min(source.length, target.length);
    const prefix = equalRunLength(source, target, shorter);
    const suffix = equalRunLength(source, target, shorter - prefix, true);

    const sourceEnd = source.length - suffix;
    const targetEnd = target.length - suffix;
    const sourceCount = sourceEnd - prefix;
    const targetCount = targetEnd - prefix;

    if (
      suffix > 0 &&
      sourceCount !== targetCount &&
      (sourceCount === 0 || targetCount === 0)
    ) {
      flatDiffRekeys = true;
    }

    if (sourceCount > 0 && targetCount > 0 && sourceCount !== targetCount) {
      const sourceRun = source.slice(prefix, sourceEnd);
      const targetRun = target.slice(prefix, targetEnd);

      if (
        sourceRun.every(isTextNode) &&
        targetRun.every(isTextNode) &&
        sourceRun.map((node) => node.text).join('') ===
          targetRun.map((node) => node.text).join('')
      ) {
        // Retain the characters: replacing the run would remap interior
        // selections. A source leaf boundary stays where a target leaf starts
        // and merges away elsewhere, and a target leaf that starts inside a
        // source leaf splits it.
        const startsOf = (run: readonly JsonTextNode[]) => {
          let offset = 0;

          return run.map((node) => {
            const at = offset;

            offset += node.text.length;
            return at;
          });
        };
        const sourceStarts = startsOf(sourceRun);
        const targetStarts = startsOf(targetRun);
        let next = 1;
        const splitAt = (targetIndex: number) => {
          const offset = getDefined(targetStarts[targetIndex]);
          const index = sourceStarts.findLastIndex((at) => at <= offset);

          changes.push({
            from: before.positionAt({
              path: [...parentPath, prefix + index],
              offset: offset - getDefined(sourceStarts[index]),
            }),
            insert: PreparedTokenSlice.fromTokens([
              closeToken('text'),
              openToken(
                'text',
                getProperties(getDefined(targetRun[targetIndex]))
              ),
            ]),
          });
        };

        addPropertyChanges(sourceRun[0], targetRun[0], [...parentPath, prefix]);
        for (let index = 1; index < sourceRun.length; index++) {
          const at = getDefined(sourceStarts[index]);

          for (
            ;
            next < targetCount && getDefined(targetStarts[next]) < at;
            next += 1
          ) {
            splitAt(next);
          }
          if (next < targetCount && targetStarts[next] === at) {
            addPropertyChanges(
              getDefined(sourceRun[index]),
              getDefined(targetRun[next]),
              [...parentPath, prefix + index]
            );
            next += 1;
          } else {
            const boundary = before.childPosition(parentPath, prefix + index);

            changes.push({ from: boundary - 1, to: boundary + 1 });
          }
        }
        for (; next < targetCount; next += 1) splitAt(next);

        flatDiffRekeys = true;
        return true;
      }
    }

    if (sourceCount * targetCount > TREE_DIFF_MATRIX_LIMIT) return false;

    const scores = Array.from({ length: sourceCount }, (_value, sourceIndex) =>
      Array.from({ length: targetCount }, (_targetValue, targetIndex) =>
        continuityScore(
          source[prefix + sourceIndex],
          target[prefix + targetIndex]
        )
      )
    );
    const matrix = Array.from(
      { length: sourceCount + 1 },
      () => new Float64Array(targetCount + 1)
    );

    for (let sourceIndex = sourceCount - 1; sourceIndex >= 0; sourceIndex--) {
      for (let targetIndex = targetCount - 1; targetIndex >= 0; targetIndex--) {
        const score = scores[sourceIndex][targetIndex];
        const matched =
          score > 0
            ? score + matrix[sourceIndex + 1][targetIndex + 1]
            : Number.NEGATIVE_INFINITY;

        matrix[sourceIndex][targetIndex] = Math.max(
          matched,
          matrix[sourceIndex + 1][targetIndex],
          matrix[sourceIndex][targetIndex + 1]
        );
      }
    }

    const matches: Array<readonly [number, number]> = [];
    let sourceIndex = 0;
    let targetIndex = 0;

    while (sourceIndex < sourceCount && targetIndex < targetCount) {
      const score = scores[sourceIndex][targetIndex];
      const matched =
        score > 0
          ? score + matrix[sourceIndex + 1][targetIndex + 1]
          : Number.NEGATIVE_INFINITY;
      const skipSource = matrix[sourceIndex + 1][targetIndex];
      const skipTarget = matrix[sourceIndex][targetIndex + 1];

      if (matched >= skipSource && matched >= skipTarget) {
        matches.push(
          Object.freeze([prefix + sourceIndex, prefix + targetIndex] as const)
        );
        sourceIndex += 1;
        targetIndex += 1;
      } else if (skipTarget >= skipSource) {
        targetIndex += 1;
      } else {
        sourceIndex += 1;
      }
    }

    let sourceCursor = prefix;
    let targetCursor = prefix;
    const addGap = (sourceTo: number, targetTo: number) => {
      if (sourceCursor === sourceTo && targetCursor === targetTo) return true;
      if (sourceTo === sourceCursor + 1 && targetTo === targetCursor + 1) {
        const left = source[sourceCursor];
        const right = target[targetCursor];

        if (
          isTextNode(left) === isTextNode(right) &&
          jsonEqual(getProperties(left), getProperties(right))
        ) {
          return diffNode(left, right, [...parentPath, sourceCursor]);
        }
      }

      changes.push({
        from: before.childPosition(parentPath, sourceCursor),
        insert: PreparedTokenSlice.fromNodes(
          target.slice(targetCursor, targetTo)
        ),
        to: before.childPosition(parentPath, sourceTo),
      });

      return true;
    };

    for (const [matchedSource, matchedTarget] of matches) {
      if (!addGap(matchedSource, matchedTarget)) return false;

      const row = scores[matchedSource - prefix];
      const score = row[matchedTarget - prefix];
      const best = Math.max(...row);
      const column = scores.map(
        (candidateRow) => candidateRow[matchedTarget - prefix]
      );
      const columnBest = Math.max(...column);

      if (
        matchedSource !== matchedTarget &&
        isCompleteTextContinuation(
          source[matchedSource],
          target[matchedTarget]
        ) &&
        score === best &&
        row.filter((candidate) => candidate === best).length === 1 &&
        score === columnBest &&
        column.filter((candidate) => candidate === columnBest).length === 1
      ) {
        flatDiffRekeys = true;
      }

      if (
        !diffNode(source[matchedSource], target[matchedTarget], [
          ...parentPath,
          matchedSource,
        ])
      ) {
        return false;
      }

      sourceCursor = matchedSource + 1;
      targetCursor = matchedTarget + 1;
    }

    return addGap(sourceEnd, targetEnd);
  };

  return diffChildren(before.value, after.value, []) && flatDiffRekeys
    ? changes
    : null;
};

type SectionEnds = Readonly<{
  /** Where each section starts and ends in the input and in the output. */
  endA: Float64Array;
  endB: Float64Array;
  startA: Float64Array;
  startB: Float64Array;
}>;

const SECTION_ENDS = new WeakMap<RootChange, SectionEnds>();

/**
 * The sections from `before` to `after` that keep every letter and element
 * token, rewriting only the leaf tokens between them; null when the two hold
 * other letters or element tokens.
 */
const alignLetters = (
  before: PreparedTokenSlice,
  after: PreparedTokenSlice
): Readonly<{ data: SectionData[]; sections: number[] }> | null => {
  const left = before.tokens;
  const right = after.tokens;
  const sections: number[] = [];
  const data: SectionData[] = [];
  let leftToken = 0;
  let rightToken = 0;
  let leftLetter = 0;
  let rightLetter = 0;
  let rightPosition = 0;

  for (;;) {
    const leftGap = leftToken;
    const rightGap = rightToken;
    const gapFrom = rightPosition;

    while (leftToken < left.length && isLeafToken(left[leftToken])) {
      leftToken += 1;
    }
    while (rightToken < right.length && isLeafToken(right[rightToken])) {
      rightToken += 1;
      rightPosition += 1;
    }

    const leftLength = leftToken - leftGap;
    const rightLength = rightToken - rightGap;

    if (
      leftLength === rightLength &&
      left
        .slice(leftGap, leftToken)
        .every((token, at) => tokensEqual(token, right[rightGap + at]))
    ) {
      addSection(sections, data, leftLength, -1, null);
    } else {
      addSection(
        sections,
        data,
        leftLength,
        rightLength,
        after.slice(gapFrom, rightPosition)
      );
    }
    if (leftToken === left.length || rightToken === right.length) {
      return leftToken === left.length && rightToken === right.length
        ? { data, sections }
        : null;
    }

    const leftAnchor = left[leftToken];
    const rightAnchor = right[rightToken];

    if (leftAnchor.kind === 'text' && rightAnchor.kind === 'text') {
      const length = Math.min(
        leftAnchor.text.length - leftLetter,
        rightAnchor.text.length - rightLetter
      );

      if (
        leftAnchor.text.slice(leftLetter, leftLetter + length) !==
        rightAnchor.text.slice(rightLetter, rightLetter + length)
      ) {
        return null;
      }
      addSection(sections, data, length, -1, null);
      leftLetter += length;
      rightLetter += length;
      rightPosition += length;
      if (leftLetter === leftAnchor.text.length) {
        leftToken += 1;
        leftLetter = 0;
      }
      if (rightLetter === rightAnchor.text.length) {
        rightToken += 1;
        rightLetter = 0;
      }
    } else if (
      leftLetter === 0 &&
      rightLetter === 0 &&
      tokensEqual(leftAnchor, rightAnchor)
    ) {
      addSection(sections, data, 1, -1, null);
      leftToken += 1;
      rightToken += 1;
      rightPosition += 1;
    } else return null;
  }
};

/** An open or close of a text leaf, which holds no letter of its own. */
const isLeafToken = (token: JsonToken) =>
  token.kind !== 'text' && token.nodeKind === 'text';

const sectionEndsOf = (change: RootChange): SectionEnds => {
  let ends = SECTION_ENDS.get(change);

  if (!ends) {
    const count = change.sections.length / 2;
    const startA = new Float64Array(count);
    const startB = new Float64Array(count);
    const endA = new Float64Array(count);
    const endB = new Float64Array(count);
    let a = 0;
    let b = 0;

    for (let section = 0; section < count; section++) {
      const length = change.sections[section * 2];
      const inserted = change.sections[section * 2 + 1];

      startA[section] = a;
      startB[section] = b;
      a += length;
      b += inserted < 0 ? length : inserted;
      endA[section] = a;
      endB[section] = b;
    }
    ends = { endA, endB, startA, startB };
    SECTION_ENDS.set(change, ends);
  }

  return ends;
};

/** The first section whose end, in `ends`, is past `position` (or at it). */
const firstSectionEnding = (
  ends: Float64Array,
  position: number,
  inclusive: boolean
) => {
  let low = 0;
  let high = ends.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if (inclusive ? ends[middle] < position : ends[middle] <= position) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low;
};

/**
 * Whether a section that replaces content covers `position`, read in the
 * change's input (`before`) or output (`after`) coordinates.
 *
 * @internal
 */
export const isRootChangePositionReplaced = (
  change: RootChange,
  position: number,
  side: 'after' | 'before'
) => {
  const ends = sectionEndsOf(change);
  // Ranges are disjoint, so the first section ending past the position is the
  // only one that can hold it; an empty section holds nothing.
  const section = firstSectionEnding(
    side === 'before' ? ends.endA : ends.endB,
    position,
    false
  );

  if (section >= ends.endA.length) return false;

  const start = side === 'before' ? ends.startA[section] : ends.startB[section];

  return change.sections[section * 2 + 1] >= 0 && start <= position;
};

type ChangedRanges = Readonly<{ fromA: Float64Array; toA: Float64Array }>;

const CHANGED_RANGES = new WeakMap<RootChange, ChangedRanges>();

/**
 * Whether one of the change's changed ranges, as `iterChangedRanges` merges
 * them, covers `from` to `to` in its input.
 *
 * @internal
 */
export const isRootChangeRangeReplaced = (
  change: RootChange,
  from: number,
  to: number
) => {
  let ranges = CHANGED_RANGES.get(change);

  if (!ranges) {
    const starts: number[] = [];
    const ends: number[] = [];

    change.iterChangedRanges((fromA, toA) => {
      starts.push(fromA);
      ends.push(toA);
    });
    ranges = {
      fromA: Float64Array.from(starts),
      toA: Float64Array.from(ends),
    };
    CHANGED_RANGES.set(change, ranges);
  }

  // Ranges are sorted and disjoint, so the last one starting at or before
  // `from` reaches furthest.
  const after = firstSectionEnding(ranges.fromA, from, false);

  return after > 0 && ranges.toA[after - 1] >= to;
};

export type KeptRun = Readonly<{ at: number; from: number; to: number }>;

/**
 * The input token runs the change keeps for output tokens `from` to `to`, in
 * order: each run is the same tokens in the input, starting at `at`, so the
 * output tokens a replacement wrote have no run. Walks only the sections that
 * reach the range.
 *
 * @internal
 */
export const keptRunsOf = (
  change: RootChange,
  from: number,
  to: number
): readonly KeptRun[] => {
  const ends = sectionEndsOf(change);
  const runs: KeptRun[] = [];

  for (
    let section = firstSectionEnding(ends.endB, from, false);
    section < ends.endB.length && ends.startB[section] < to;
    section++
  ) {
    if (change.sections[section * 2 + 1] >= 0) continue;

    const start = Math.max(from, ends.startB[section]);
    const end = Math.min(to, ends.endB[section]);

    if (start < end) {
      runs.push({
        at: ends.startA[section] + start - ends.startB[section],
        from: start,
        to: end,
      });
    }
  }

  return runs;
};

const sortJoiningInsertions = (replacements: readonly Replacement[]) => {
  const sorted: Replacement[] = [];

  for (const replacement of [...replacements].sort(
    (left, right) => left.from - right.from
  )) {
    const previous = sorted.at(-1);

    if (
      previous &&
      previous.from === previous.to &&
      previous.to === replacement.from
    ) {
      sorted[sorted.length - 1] = {
        from: previous.from,
        insert: previous.insert.concat(replacement.insert),
        to: replacement.to,
      };
    } else {
      sorted.push(replacement);
    }
  }

  return sorted;
};

/**
 * Map an output position back to the input, as `change.invert(before).mapPos`
 * would, without copying the content the change replaced.
 *
 * @internal
 */
export const mapRootChangePositionBackward = (
  change: RootChange,
  position: number,
  assoc: -1 | 1 = -1,
  track?: TrackMode
): number | null => {
  const ends = sectionEndsOf(change);
  const first = firstSectionEnding(ends.endB, position, true);
  let positionB =
    first < ends.startB.length ? ends.startB[first] : change.newLength;
  let positionA =
    first < ends.startA.length ? ends.startA[first] : change.length;

  for (let index = first * 2; index < change.sections.length;) {
    const length = change.sections[index];
    const inserted = change.sections[index + 1];

    index += 2;
    if (inserted < 0) {
      const endB = positionB + length;

      if (endB > position) return positionA + position - positionB;
      positionA += length;
      positionB = endB;
      continue;
    }

    const endB = positionB + inserted;

    if (
      track &&
      endB >= position &&
      ((track === 'around' && positionB < position && endB > position) ||
        (track === 'before' && positionB < position) ||
        (track === 'after' && endB > position))
    ) {
      return null;
    }
    if (endB > position || (endB === position && assoc < 0 && inserted === 0)) {
      return position === positionB || assoc < 0
        ? positionA
        : positionA + length;
    }
    positionA += length;
    positionB = endB;
  }

  if (position > positionB) {
    throw new RangeError(
      `Position ${position} exceeds RootChange output length ${positionB}.`
    );
  }

  return positionA;
};

const childStart = (document: DocumentIndex, child: number) =>
  child < document.size ? document.nodeRange([child]).from : document.length;

export class RootChange {
  readonly data: readonly SectionData[];
  readonly length: number;
  readonly newLength: number;
  readonly sections: readonly number[];

  private constructor(
    sections: readonly number[],
    data: readonly SectionData[]
  ) {
    let length = 0;
    let newLength = 0;

    for (let i = 0; i < sections.length; i += 2) {
      length += sections[i];
      newLength += sections[i + 1] < 0 ? sections[i] : sections[i + 1];
    }

    this.sections = Object.freeze(sections);
    this.data = Object.freeze(data);
    this.length = length;
    this.newLength = newLength;
    Object.freeze(this);
  }

  static create(
    document: DocumentIndex,
    changes: RootChangeSection | readonly RootChangeSection[]
  ) {
    const input = Array.isArray(changes) ? changes : [changes];
    const ordered = input
      .map((change, index) => ({ ...change, index }))
      .sort(
        (left, right) => left.from - right.from || left.index - right.index
      );
    const sections: number[] = [];
    const data: SectionData[] = [];
    let position = 0;

    for (const change of ordered) {
      const to =
        change.to ??
        (change.properties === undefined ? change.from : change.from + 1);

      if (
        !Number.isInteger(change.from) ||
        !Number.isInteger(to) ||
        change.from < position ||
        to < change.from ||
        to > document.length
      ) {
        throw new RangeError(
          `Invalid or overlapping change range ${change.from}-${to}.`
        );
      }
      if (change.insert && change.properties) {
        throw new Error(
          'A document change section cannot replace content and modify properties.'
        );
      }

      if (change.from > position) {
        addSection(sections, data, change.from - position, -1, null);
      }

      if (change.properties) {
        const entry = document.nodeStartingAt(change.from);

        if (!entry || to !== change.from + 1) {
          throw new Error(
            'Node property delta must target one open node token.'
          );
        }

        const modifications = normalizePropertyDelta(change.properties);

        addSection(
          sections,
          data,
          1,
          modifications.length > 0 ? PROPERTY_SECTION_LENGTH : -1,
          modifications.length > 0 ? modifications : null
        );
        position = to;
        continue;
      }

      const insert = change.insert ?? PreparedTokenSlice.empty;

      addSection(sections, data, to - change.from, insert.length, insert);
      position = to;
    }

    if (position < document.length) {
      addSection(sections, data, document.length - position, -1, null);
    }

    return new RootChange(sections, data);
  }

  static betweenChangedBlocks(
    before: DocumentIndex,
    after: DocumentIndex,
    options: BetweenOptions = {}
  ) {
    const ranges = before.changedChildren(after);
    const first = ranges[0];
    const last = ranges.at(-1);

    if (!first || !last) return RootChange.empty(before.length);
    if (first[0] === 0 && last[1] === before.size && last[3] === after.size) {
      return RootChange.betweenWhole(before, after, options);
    }

    return RootChange.betweenWhole(
      DocumentIndex.fromIndexedNodes(before.nodes.slice(first[0], last[1])),
      DocumentIndex.fromIndexedNodes(after.nodes.slice(first[2], last[3])),
      { ...options, offset: first[0] }
    ).embed(before.length, childStart(before, first[0]));
  }

  static betweenWhole(
    before: DocumentIndex,
    after: DocumentIndex,
    options: BetweenOptions = {}
  ) {
    if (jsonEqual(before.value, after.value)) {
      return RootChange.empty(before.length);
    }

    const beforeTokens = before.tokens;
    const afterTokens = after.tokens;
    const propertyOnly =
      beforeTokens.length === afterTokens.length &&
      beforeTokens.tokens.length === afterTokens.tokens.length &&
      beforeTokens.tokens.every((token, index) => {
        const next = afterTokens.tokens[index];

        if (!next || token.kind !== next.kind) return false;
        if (token.kind === 'text' && next.kind === 'text') {
          return token.text === next.text;
        }
        if (token.kind === 'open' && next.kind === 'open') {
          return (
            token.nodeKind === next.nodeKind &&
            (!options.preserveElementIds ||
              token.nodeKind !== 'element' ||
              token.props.id === next.props.id)
          );
        }

        return (
          token.kind === 'close' &&
          next.kind === 'close' &&
          token.nodeKind === next.nodeKind
        );
      });

    if (propertyOnly) {
      const changes = beforeTokens.tokens.flatMap((token, index) => {
        const next = afterTokens.tokens[index];

        if (
          token.kind !== 'open' ||
          next.kind !== 'open' ||
          jsonEqual(token.props, next.props)
        ) {
          return [];
        }

        const entry = before.nodeStartingAt(beforeTokens.offsets[index]);

        if (!entry) {
          throw new Error('Cannot resolve changed node properties.');
        }

        const node = before.node(entry.path);
        const context = getDocumentPropertyContext(
          before,
          entry.path,
          options.root ?? null,
          options.offset
        );
        const modifications = betweenPropertyModifications(
          token.props,
          next.props,
          (key) => options.isSetValued?.(node, key, context) ?? false,
          options.emptySetsAsValues
        );

        return modifications.length === 0
          ? []
          : [
              {
                from: beforeTokens.offsets[index],
                properties: propertyDeltaFromModifications(modifications),
                to: beforeTokens.offsets[index] + 1,
              } satisfies RootChangeSection,
            ];
      });

      return RootChange.create(before, changes);
    }

    const aligned = createStructurallyAlignedChanges(before, after, options);

    if (aligned) return RootChange.create(before, aligned);
    const from = commonPrefixLength(beforeTokens.tokens, afterTokens.tokens);
    const suffix = commonSuffixLength(
      before.tokens.tokens,
      after.tokens.tokens,
      Math.min(before.length, after.length) - from
    );

    if (options.preserveElementIds && suffix > 0) {
      const openElementIdsAt = (
        tokens: readonly JsonToken[],
        pos: number
      ): unknown[] => {
        const stack: unknown[] = [];
        let offset = 0;

        for (const t of tokens) {
          if (offset >= pos) break;
          if (t.kind === 'open' && t.nodeKind === 'element') {
            stack.push(t.props.id);
          } else if (t.kind === 'close' && t.nodeKind === 'element') {
            stack.pop();
          }
          offset += t.kind === 'text' ? t.text.length : 1;
        }

        return stack;
      };
      const beforeOpen = openElementIdsAt(
        beforeTokens.tokens,
        before.length - suffix
      );
      const afterOpen = openElementIdsAt(
        afterTokens.tokens,
        after.length - suffix
      );
      const rekeysSuffixElement =
        beforeOpen.length !== afterOpen.length ||
        beforeOpen.some((id, idx) => id !== afterOpen[idx]);

      if (rekeysSuffixElement) {
        const beforeNodes = before.value;
        const afterNodes = after.value;
        const shorter = Math.min(beforeNodes.length, afterNodes.length);
        let prefix = 0;

        while (
          prefix < shorter &&
          jsonEqual(beforeNodes[prefix], afterNodes[prefix])
        ) {
          prefix += 1;
        }
        let nodeSuffix = 0;

        while (
          nodeSuffix < shorter - prefix &&
          jsonEqual(
            beforeNodes[beforeNodes.length - 1 - nodeSuffix],
            afterNodes[afterNodes.length - 1 - nodeSuffix]
          )
        ) {
          nodeSuffix += 1;
        }

        return replaceChildrenChange(
          before,
          [],
          prefix,
          beforeNodes.length - prefix - nodeSuffix,
          afterNodes.slice(prefix, afterNodes.length - nodeSuffix)
        );
      }
    }

    return RootChange.create(before, {
      from,
      insert: after.slice(from, after.length - suffix),
      to: before.length - suffix,
    });
  }

  /**
   * The change from `before` to `after` that keeps every letter and element
   * token and rewrites only the text-leaf tokens around them, so a change of
   * marks or leaf splits keeps what each letter is; null when the two hold
   * other letters or element tokens, or the same in another order.
   */
  static aligned(before: DocumentIndex, after: DocumentIndex) {
    const ranges = before.changedChildren(after);
    const first = ranges[0];
    const last = ranges.at(-1);

    if (!first || !last) return RootChange.empty(before.length);

    const from = childStart(before, first[0]);
    const to = childStart(before, last[1]);
    const window = alignLetters(
      before.slice(from, to),
      after.slice(childStart(after, first[2]), childStart(after, last[3]))
    );

    if (!window) return null;

    const sections: number[] = [];
    const data: SectionData[] = [];

    addSection(sections, data, from, -1, null);
    for (let index = 0; index < window.sections.length; index += 2) {
      addSection(
        sections,
        data,
        window.sections[index],
        window.sections[index + 1],
        window.data[index >> 1]
      );
    }
    addSection(sections, data, before.length - to, -1, null);

    return new RootChange(sections, data);
  }

  static empty(length: number) {
    return length === 0
      ? new RootChange([], [])
      : new RootChange([length, -1], [null]);
  }

  /**
   * Lift this change from a token window into its parent document.
   *
   * @internal
   */
  embed(length: number, offset: number) {
    if (
      !Number.isSafeInteger(length) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset + this.length > length
    ) {
      throw new RangeError('Cannot embed a change outside its document.');
    }

    const sections: number[] = [];
    const data: SectionData[] = [];

    addSection(sections, data, offset, -1, null);

    for (
      let index = 0, dataIndex = 0;
      index < this.sections.length;
      dataIndex++
    ) {
      const innerLength = this.sections[index];
      const inserted = this.sections[index + 1];

      index += 2;
      addSection(sections, data, innerLength, inserted, this.data[dataIndex]);
    }

    addSection(sections, data, length - offset - this.length, -1, null);

    return new RootChange(sections, data);
  }

  /**
   * This change's part inside `from` to `to` of its document, as a change to
   * that window, the inverse of `embed`. Null when a section that changes
   * content does not lie inside the window; an insertion at either end lies
   * inside.
   *
   * @internal
   */
  within(from: number, to: number): RootChange | null {
    const sections: number[] = [];
    const data: SectionData[] = [];
    let at = 0;

    for (
      let index = 0, dataIndex = 0;
      index < this.sections.length;
      index += 2, dataIndex++
    ) {
      const length = this.sections[index];
      const inserted = this.sections[index + 1];
      const end = at + length;

      if (inserted === -1) {
        addSection(
          sections,
          data,
          Math.max(0, Math.min(end, to) - Math.max(at, from)),
          -1,
          null
        );
      } else if (at < from || end > to) {
        return null;
      } else {
        addSection(sections, data, length, inserted, this.data[dataIndex]);
      }
      at = end;
    }

    return new RootChange(sections, data);
  }

  static fromJSON(json: RootChangeJson) {
    assertEditorJsonValue(json, 'RootChange JSON');

    if (!Array.isArray(json)) throw new Error('Invalid RootChange JSON.');

    const sections: number[] = [];
    const data: SectionData[] = [];
    const joins: PreparedTokenSlice[] = [];

    for (const section of json) {
      if (
        !isRecord(section) ||
        typeof section.length !== 'number' ||
        !Number.isSafeInteger(section.length) ||
        section.length < 0
      ) {
        throw new Error('Invalid RootChange JSON.');
      }

      if (
        section.replacement !== undefined &&
        section.properties !== undefined
      ) {
        throw new Error('Invalid RootChange JSON.');
      }

      if (section.properties !== undefined) {
        if (section.length !== 1) throw new Error('Invalid RootChange JSON.');

        const modifications = propertyModificationsFromJSON(section.properties);

        if (modifications.length === 0) {
          throw new Error('Invalid property delta JSON.');
        }

        addSection(
          sections,
          data,
          1,
          PROPERTY_SECTION_LENGTH,
          modifications,
          false,
          joins
        );
      } else if (section.replacement === undefined) {
        addSection(sections, data, section.length, -1, null, false, joins);
      } else {
        if (!Array.isArray(section.replacement)) {
          throw new Error('Invalid RootChange JSON.');
        }

        const replacement = PreparedTokenSlice.fromJSON(
          section.replacement as readonly JsonTokenData[]
        );

        addSection(
          sections,
          data,
          section.length,
          replacement.length,
          replacement,
          false,
          joins
        );
      }
    }
    flushJoins(data, joins);

    return new RootChange(sections, data);
  }

  static fromSections(
    sections: readonly number[],
    data: readonly SectionData[]
  ) {
    return new RootChange(
      [...sections],
      data.map((value, at) =>
        sections[at * 2 + 1] === PROPERTY_SECTION_LENGTH
          ? deepFreeze(value)
          : value
      )
    );
  }

  get empty() {
    return (
      this.sections.length === 0 ||
      (this.sections.length === 2 && this.sections[1] === -1)
    );
  }

  sameAs(other: RootChange) {
    return (
      this === other ||
      (this.sections.length === other.sections.length &&
        this.sections.every(
          (value, index) => value === other.sections[index]
        ) &&
        this.data.every((data, index) => {
          const theirs = other.data[index];

          if (data instanceof PreparedTokenSlice) {
            return (
              theirs instanceof PreparedTokenSlice &&
              data.tokens.length === theirs.tokens.length &&
              data.tokens.every((token, at) =>
                tokensEqual(token, theirs.tokens[at])
              )
            );
          }

          return jsonEqual(data, theirs);
        }))
    );
  }

  isNoopOn(document: DocumentIndex) {
    let position = 0;

    for (let index = 0; index < this.sections.length;) {
      if (this.sections[index + 1] === -1) {
        position += this.sections[index];
        index += 2;
        continue;
      }

      const from = position;
      const first = index;
      let insertedLength = 0;

      while (index < this.sections.length && this.sections[index + 1] !== -1) {
        if (this.sections[index + 1] === PROPERTY_SECTION_LENGTH) return false;

        position += this.sections[index];
        insertedLength += this.sections[index + 1];
        index += 2;
      }

      if (insertedLength !== position - from) return false;

      const replacement = PreparedTokenSlice.concat(
        this.data
          .slice(first >> 1, index >> 1)
          .map(
            (slice) =>
              (slice as PreparedTokenSlice | null) ?? PreparedTokenSlice.empty
          )
      );

      if (
        !jsonEqual(
          replacement.toJSON(),
          document.slice(from, position).toJSON()
        )
      ) {
        return false;
      }
    }

    return true;
  }

  pureDeletionOn(document: DocumentIndex): readonly [number, number] | null {
    const replacements = this.replacements();
    const last = replacements.at(-1);

    if (
      !last ||
      this.propertyChanges().length > 0 ||
      replacements.some(
        (replacement, index) =>
          index > 0 && replacement.from !== replacements[index - 1].to
      )
    ) {
      return null;
    }

    const { from } = replacements[0];
    const { to } = last;
    const written = PreparedTokenSlice.concat(
      replacements.map((replacement) => replacement.insert)
    );

    if (written.length >= to - from) return null;

    const removed = document.slice(from, to);

    const writesBack = (removedAt: number, writtenAt: number) =>
      jsonEqual(
        removed.slice(removedAt, removedAt + 1).toJSON(),
        written.slice(writtenAt, writtenAt + 1).toJSON()
      );
    let head = 0;

    while (head < written.length && writesBack(head, head)) head += 1;

    let tail = 0;

    while (
      head + tail < written.length &&
      writesBack(removed.length - 1 - tail, written.length - 1 - tail)
    ) {
      tail += 1;
    }

    return head + tail === written.length ? [from + head, to - tail] : null;
  }

  alignOpens(
    document: DocumentIndex,
    aligns: (
      before: Readonly<JsonRecord>,
      after: Readonly<JsonRecord>
    ) => boolean
  ): RootChange {
    const sections: number[] = [];
    const data: SectionData[] = [];
    let position = 0;
    let aligned = false;

    for (let index = 0; index < this.sections.length; index += 2) {
      const length = this.sections[index];
      const inserted = this.sections[index + 1];
      const value = this.data[index / 2];

      if (inserted > 0 && length > 0 && value instanceof PreparedTokenSlice) {
        const removed = document.slice(position, position + length).tokens;
        const { kept, keptTail } = containment.matchAlignedWrappers(
          removed,
          value.tokens,
          aligns
        );

        if (kept.length > 0) {
          aligned = true;
          for (const [beforeProps, afterProps] of kept) {
            const modifications = semanticPropertyModifications(
              beforeProps,
              afterProps,
              () => false
            );
            addSection(
              sections,
              data,
              1,
              modifications.length > 0 ? PROPERTY_SECTION_LENGTH : -1,
              modifications.length > 0 ? modifications : null
            );
          }
          const rest = value.slice(kept.length, value.length - keptTail);
          const remainingRemoved = length - kept.length - keptTail;
          if (remainingRemoved > 0 || rest.length > 0) {
            addSection(sections, data, remainingRemoved, rest.length, rest);
          }
          if (keptTail > 0) addSection(sections, data, keptTail, -1, null);
          position += length;
          continue;
        }
      }

      addSection(sections, data, length, inserted, value);
      position += length;
    }

    return aligned ? new RootChange(sections, data) : this;
  }

  private applyIndexed(
    document: DocumentIndex,
    replacements: readonly Replacement[],
    propertyChanges: readonly PropertyChange[],
    work: MutableChangeSetApplyWork
  ) {
    if (propertyChanges.length > 0) {
      if (replacements.length > 0) {
        work.fallbackReason = 'mixed-properties-and-replacements';

        return null;
      }

      const updates: Array<{
        path: readonly number[];
        props: JsonRecord;
      }> = [];

      for (const propertyChange of propertyChanges) {
        const entry = document.nodeStartingAt(propertyChange.from);

        if (!entry || propertyChange.to !== propertyChange.from + 1) {
          work.fallbackReason = 'invalid-property-target';

          return null;
        }

        const node = document.node(entry.path);

        updates.push({
          path: entry.path,
          props: applyPropertyModifications(
            nodeProps(node),
            propertyChange.modifications
          ),
        });
        work.ancestorPaths.push([...entry.path]);
      }

      return document.withNodeUpdates(updates);
    }

    const enclosed = enclosureApplied(document, replacements);

    if (enclosed) {
      work.ancestorPaths.push([...enclosed.parent]);
      work.localizedReplacements = 2;

      return enclosed.after;
    }

    if (replacements.length === 2) {
      const deletion = replacements.find(
        (replacement) =>
          replacement.from < replacement.to && replacement.insert.length === 0
      );
      const insertion = replacements.find(
        (replacement) =>
          replacement.from === replacement.to && replacement.insert.length > 0
      );

      if (deletion && insertion) {
        const source = document.nodeStartingAt(deletion.from);
        const target = document.childBoundaryAt(insertion.from);

        if (source?.to === deletion.to && target) {
          try {
            const inserted = decodeNodes(insertion.insert).nodes;
            const sourceNode = document.node(source.path);

            if (inserted.length === 1 && jsonEqual(inserted[0], sourceNode)) {
              const sourceParent = source.path.slice(0, -1);
              const sourceIndex = getDefined(source.path.at(-1));
              const sameParent =
                pathKey(sourceParent) === pathKey(target.parentPath);
              const targetIndex =
                sameParent && sourceIndex < target.index
                  ? target.index - 1
                  : target.index;

              work.ancestorPaths.push(
                [...sourceParent],
                [...target.parentPath]
              );
              work.localizedReplacements = 2;

              return document.withMovedNode(source.path, [
                ...target.parentPath,
                targetIndex,
              ]);
            }
          } catch {
            // Fall through to canonical token application.
          }
        }
      }
    }

    const replacementsByPosition = sortJoiningInsertions(replacements);

    for (let index = 1; index < replacementsByPosition.length; index++) {
      const previous = replacementsByPosition[index - 1];
      const replacement = replacementsByPosition[index];

      if (previous.from === replacement.from) {
        work.fallbackReason = 'ambiguous-replacement-position';

        return null;
      }
      if (previous.to > replacement.from) {
        work.fallbackReason = 'overlapping-replacement-range';

        return null;
      }
    }

    if (replacementsByPosition.length > 1) {
      const updates = new Map<
        string,
        { path: readonly number[]; text: string }
      >();
      const paths: number[][] = [];

      for (const replacement of replacementsByPosition.toReversed()) {
        const entry = document.textAt(replacement.from);

        if (
          !entry ||
          entry.contentFrom > replacement.from ||
          replacement.to > entry.contentTo ||
          !replacement.insert.tokens.every((token) => token.kind === 'text')
        ) {
          break;
        }

        const node = document.node(entry.path);

        if (!isTextNode(node)) break;
        const key = pathKey(entry.path);
        const previous = updates.get(key)?.text ?? node.text;
        const inserted = replacement.insert.tokens
          .map((token) => (token.kind === 'text' ? token.text : ''))
          .join('');

        updates.set(key, {
          path: entry.path,
          text:
            previous.slice(0, replacement.from - entry.contentFrom) +
            inserted +
            previous.slice(replacement.to - entry.contentFrom),
        });
        paths.push([...entry.path]);
      }

      if (paths.length === replacementsByPosition.length) {
        for (const path of paths) work.ancestorPaths.push(path);
        work.localizedReplacements += paths.length;
        return document.withNodeUpdates([...updates.values()]);
      }
    }

    let current = document;
    const recordLocality = (path: readonly number[], replacementCount = 1) => {
      work.ancestorPaths.push([...path]);
      work.localizedReplacements += replacementCount;

      return true;
    };
    const ancestorContains = (
      ancestor: Readonly<{ from: number; to: number }>,
      { from, to }: Replacement
    ) =>
      ancestor.from <= from &&
      to <= ancestor.to &&
      (from !== to || (ancestor.from < from && from < ancestor.to));

    const unapplied = [...replacementsByPosition];

    while (unapplied.length > 0) {
      const replacement = getDefined(unapplied.pop());
      const preparedNodes = DOCUMENT_SLICE_PREPARED_NODES.get(
        replacement.insert
      );
      const fromBoundary = current.childBoundaryAt(replacement.from);
      const toBoundary = current.childBoundaryAt(replacement.to);

      if (
        preparedNodes &&
        fromBoundary &&
        toBoundary &&
        pathKey(fromBoundary.parentPath) === pathKey(toBoundary.parentPath) &&
        claimPreparedNodeSlice(preparedNodes.nodes)
      ) {
        if (!recordLocality(fromBoundary.parentPath)) return null;
        const applyPreparedSplice = () =>
          current.withPreparedSplicedNodes(
            fromBoundary.parentPath,
            fromBoundary.index,
            toBoundary.index - fromBoundary.index,
            preparedNodes
          );

        current = isCoreProfilingActive()
          ? profileCoreDuration('change-set-local-splice', applyPreparedSplice)
          : applyPreparedSplice();
        continue;
      }

      const text = replacement.insert.tokens.every(
        (token) => token.kind === 'text'
      )
        ? replacement.insert.tokens
            .map((token) => (token.kind === 'text' ? token.text : ''))
            .join('')
        : null;
      const textEntry = current.textAt(replacement.from);

      if (
        text !== null &&
        textEntry &&
        textEntry.contentFrom <= replacement.from &&
        replacement.to <= textEntry.contentTo
      ) {
        if (!recordLocality(textEntry.path)) return null;
        current = current.withText(
          textEntry.path,
          replacement.from - textEntry.contentFrom,
          replacement.to - textEntry.contentFrom,
          text
        );
        continue;
      }

      const insertedTokens = replacement.insert.tokens;
      const nodeEntry = current.nodeStartingAt(replacement.from);

      if (
        replacement.to === replacement.from + 1 &&
        insertedTokens.length === 1 &&
        insertedTokens[0]?.kind === 'open' &&
        nodeEntry?.kind === insertedTokens[0].nodeKind
      ) {
        if (!recordLocality(nodeEntry.path)) return null;
        current = current.withExactNodeProperties(
          nodeEntry.path,
          insertedTokens[0].props
        );
        continue;
      }

      const decodeLocalNodes = (
        slice: PreparedTokenSlice,
        options?: { reuseUnpreparedSources?: boolean }
      ) =>
        isCoreProfilingActive()
          ? profileCoreDuration(
              'change-set-local-decode',
              () => decodeNodes(slice, [], options).nodes
            )
          : decodeNodes(slice, [], options).nodes;
      let insertedNodes: readonly JsonNode[] | null = null;

      try {
        insertedNodes = decodeLocalNodes(replacement.insert, {
          reuseUnpreparedSources: false,
        });
      } catch {
        // An open structural fragment may only decode with its local ancestor.
      }

      if (
        fromBoundary &&
        toBoundary &&
        insertedNodes &&
        pathKey(fromBoundary.parentPath) === pathKey(toBoundary.parentPath)
      ) {
        if (!recordLocality(fromBoundary.parentPath)) return null;
        current = current.withDecodedSplicedNodes(
          fromBoundary.parentPath,
          fromBoundary.index,
          toBoundary.index - fromBoundary.index,
          insertedNodes
        );
        continue;
      }

      if (insertedNodes && nodeEntry?.to === replacement.to) {
        const index = getDefined(nodeEntry.path.at(-1));
        const parentPath = nodeEntry.path.slice(0, -1);

        if (!recordLocality(parentPath)) return null;
        current = current.withDecodedSplicedNodes(
          parentPath,
          index,
          1,
          insertedNodes
        );
        continue;
      }

      if (
        insertedNodes &&
        replacement.from === replacement.to &&
        insertedNodes.length > 0
      ) {
        const boundary = current.childBoundaryAt(replacement.from);

        if (boundary) {
          if (!recordLocality(boundary.parentPath)) return null;
          current = current.withDecodedSplicedNodes(
            boundary.parentPath,
            boundary.index,
            0,
            insertedNodes
          );
          continue;
        }
      }

      const fromContext = current.openContextAt(replacement.from);
      const toPaths = new Set(
        current
          .openContextAt(replacement.to)
          .map((entry) => pathKey(entry.path))
      );
      const ancestors = [...fromContext]
        .reverse()
        .filter(
          (entry) =>
            toPaths.has(pathKey(entry.path)) &&
            ancestorContains(entry, replacement)
        );

      let localized = false;

      for (const ancestor of ancestors) {
        let first = unapplied.length;

        while (first > 0 && ancestorContains(ancestor, unapplied[first - 1])) {
          first -= 1;
        }
        const batch = [...unapplied.slice(first), replacement];

        try {
          const ancestorSlice = current.nodeSlice(ancestor.path);
          const pieces: PreparedTokenSlice[] = [];
          let position = 0;

          for (const { from, insert, to } of batch) {
            pieces.push(
              ancestorSlice.slice(position, from - ancestor.from),
              insert
            );
            position = to - ancestor.from;
          }
          pieces.push(ancestorSlice.slice(position));
          const nodes = decodeLocalNodes(PreparedTokenSlice.concat(pieces));
          const index = getDefined(ancestor.path.at(-1));

          if (!recordLocality(ancestor.path, batch.length)) return null;
          current = current.withDecodedSplicedNodes(
            ancestor.path.slice(0, -1),
            index,
            1,
            nodes
          );
          unapplied.length = first;
          localized = true;
          break;
        } catch {
          // Open slices may need a wider shared ancestor to become balanced.
        }
      }

      if (localized) continue;

      let firstTopLevelIndex = Number.POSITIVE_INFINITY;
      let lastTopLevelIndex = Number.NEGATIVE_INFINITY;
      for (const { path } of current.nodeRangesTouching(
        replacement.from,
        replacement.to
      )) {
        if (path.length === 1) {
          firstTopLevelIndex = Math.min(firstTopLevelIndex, path[0]);
          lastTopLevelIndex = Math.max(lastTopLevelIndex, path[0]);
        }
      }

      if (firstTopLevelIndex <= lastTopLevelIndex) {
        const firstRange = current.nodeRange([firstTopLevelIndex]);
        const lastRange = current.nodeRange([lastTopLevelIndex]);

        if (
          firstRange.from <= replacement.from &&
          replacement.to <= lastRange.to
        ) {
          try {
            const nodes = decodeLocalNodes(
              PreparedTokenSlice.concat([
                current.slice(firstRange.from, replacement.from),
                replacement.insert,
                current.slice(replacement.to, lastRange.to),
              ])
            );

            if (!recordLocality([])) return null;
            current = current.withDecodedSplicedNodes(
              [],
              firstTopLevelIndex,
              lastTopLevelIndex - firstTopLevelIndex + 1,
              nodes
            );
            continue;
          } catch {
            // The replacement needs the complete document token context.
          }
        }
      }

      work.fallbackReason = 'unresolved-local-replacement';

      return null;
    }

    return current;
  }

  private replacements() {
    const replacements: Replacement[] = [];
    let position = 0;

    for (let index = 0, dataIndex = 0; index < this.sections.length;) {
      const length = this.sections[index];
      const inserted = this.sections[index + 1];
      const data = this.data[dataIndex];

      index += 2;
      dataIndex += 1;

      if (inserted >= 0) {
        replacements.push({
          from: position,
          insert: (data ?? PreparedTokenSlice.empty) as PreparedTokenSlice,
          to: position + length,
        });
      }

      position += length;
    }

    return replacements;
  }

  propertyChanges() {
    const changes: PropertyChange[] = [];
    let position = 0;

    for (let index = 0, dataIndex = 0; index < this.sections.length;) {
      const length = this.sections[index];
      const inserted = this.sections[index + 1];
      const data = this.data[dataIndex];

      index += 2;
      dataIndex += 1;

      if (inserted === PROPERTY_SECTION_LENGTH) {
        changes.push({
          from: position,
          modifications: data as readonly PropertyModification[],
          to: position + length,
        });
      }

      position += length;
    }

    return changes;
  }

  exactMove(document: DocumentIndex) {
    return this.propertyChanges().length === 0
      ? this.movedNode(document)
      : null;
  }

  movedNode(document: DocumentIndex): Readonly<{
    path: readonly number[];
    targetPath: readonly number[];
  }> | null {
    const replacements = this.replacements();

    if (replacements.length !== 2) return null;

    const deletion = replacements.find(
      (replacement) =>
        replacement.from < replacement.to && replacement.insert.length === 0
    );
    const insertion = replacements.find(
      (replacement) =>
        replacement.from === replacement.to && replacement.insert.length > 0
    );

    if (!deletion || !insertion) return null;

    const source = document.nodeStartingAt(deletion.from);
    const target = document.childBoundaryAt(insertion.from);

    if (!source || source.to !== deletion.to || !target) return null;

    try {
      const inserted = decodeNodes(insertion.insert).nodes;
      const sourceNode = document.node(source.path);

      if (inserted.length !== 1 || !jsonEqual(inserted[0], sourceNode)) {
        return null;
      }

      const sourceParent = source.path.slice(0, -1);
      const sourceIndex = getDefined(source.path.at(-1));
      const sameParent = pathKey(sourceParent) === pathKey(target.parentPath);
      const targetIndex =
        sameParent && sourceIndex < target.index
          ? target.index - 1
          : target.index;
      const targetParent = transformPathAfterRemove(
        target.parentPath,
        source.path
      );

      if (!targetParent) return null;

      return Object.freeze({
        path: Object.freeze([...source.path]),
        targetPath: Object.freeze([...targetParent, targetIndex]),
      });
    } catch {
      return null;
    }
  }

  apply(document: DocumentIndex) {
    return this.applyInternal(document);
  }

  private applyInternal(document: DocumentIndex) {
    if (document.length !== this.length) {
      throw new Error(
        `Cannot apply change length ${this.length} to document length ${document.length}.`
      );
    }

    if (this.empty) return document;

    const replacements = this.replacements();
    const propertyChanges = this.propertyChanges();
    const changedRanges: Array<{
      fromAfter: number;
      fromBefore: number;
      toAfter: number;
      toBefore: number;
    }> = [];
    const work: MutableChangeSetApplyWork = {
      ancestorPaths: [],
      fallbackReason: null,
      localizedReplacements: 0,
    };

    this.iterChangedRanges((fromBefore, toBefore, fromAfter, toAfter) => {
      changedRanges.push({ fromAfter, fromBefore, toAfter, toBefore });
    });

    const recordStats = (usedTokenFallback: boolean) => {
      CHANGE_SET_APPLY_STATS.set(
        this,
        freeze({
          ancestorPaths: freezeInternalPathList(work.ancestorPaths),
          changedRanges: freezeInternalRecordList(changedRanges),
          fallbackReason: work.fallbackReason,
          localizedReplacements: work.localizedReplacements,
          propertyChanges: propertyChanges.length,
          replacements: replacements.length,
          usedTokenFallback,
        })
      );
    };
    const indexed =
      propertyChanges.length === 0 || replacements.length === 0
        ? this.applyIndexed(document, replacements, propertyChanges, work)
        : (() => {
            const withProperties = this.applyIndexed(
              document,
              [],
              propertyChanges,
              work
            );

            return withProperties
              ? this.applyIndexed(withProperties, replacements, [], work)
              : null;
          })();

    if (indexed) {
      recordStats(false);

      return indexed;
    }

    const runFallback = () => {
      const outputTokens: JsonToken[] = [];
      let position = 0;

      for (let index = 0, dataIndex = 0; index < this.sections.length;) {
        const length = this.sections[index];
        const inserted = this.sections[index + 1];
        const value = this.data[dataIndex];

        index += 2;
        dataIndex += 1;

        const source = document.slice(position, position + length);
        const slice =
          inserted === -1
            ? source
            : inserted === PROPERTY_SECTION_LENGTH
              ? applyPropertyModificationsToSlice(
                  source,
                  value as readonly PropertyModification[]
                )
              : ((value ?? PreparedTokenSlice.empty) as PreparedTokenSlice);

        for (const token of slice.tokens) outputTokens.push(token);
        position += length;
      }

      if (position !== document.length) {
        throw new Error('RootChange does not cover the source document.');
      }

      recordStats(true);

      return DocumentIndex.fromChangedTokens(
        PreparedTokenSlice.fromTokens(outputTokens),
        changedRanges.map(({ fromAfter, toAfter }) => [fromAfter, toAfter])
      );
    };

    if (!isCoreProfilingActive()) return runFallback();
    profileCoreDuration(
      `change-set-apply-token-fallback:${work.fallbackReason ?? 'unknown'}`,
      () => undefined
    );

    return profileCoreDuration('change-set-apply-token-fallback', runFallback);
  }

  compose(other: RootChange) {
    if (this.newLength !== other.length) {
      throw new Error('Cannot compose mismatched change-set lengths.');
    }

    const { data, sections } = composeSections(
      this.sections,
      this.data,
      other.sections,
      other.data
    );

    return new RootChange(sections, data);
  }

  invert(document: DocumentIndex) {
    if (document.length !== this.length) {
      throw new Error('Cannot invert against a mismatched document.');
    }

    const sections: number[] = [];
    const data: SectionData[] = [];
    let position = 0;

    for (let index = 0; index < this.sections.length; index += 2) {
      let length = this.sections[index];
      const inserted = this.sections[index + 1];

      if (inserted === -1) {
        addSection(sections, data, length, -1, null);
      } else if (inserted === PROPERTY_SECTION_LENGTH) {
        const entry = invertiblePropertyNode(document, position, length);

        if (!entry) {
          throw new Error('Cannot invert an invalid node property delta.');
        }

        addSection(
          sections,
          data,
          1,
          PROPERTY_SECTION_LENGTH,
          invertPropertyModifications(
            nodeProps(document.node(entry.path)),
            this.data[index >> 1] as readonly PropertyModification[]
          )
        );
      } else if (inserted === 0) {
        while (this.sections[index + 3] === 0) {
          index += 2;
          length += this.sections[index];
        }
        addSection(
          sections,
          data,
          0,
          length,
          document.slice(position, position + length)
        );
      } else {
        const original =
          length === 0
            ? PreparedTokenSlice.empty
            : document.slice(position, position + length);

        addSection(sections, data, inserted, length, original);
      }

      position += length;
    }

    return new RootChange(sections, data);
  }

  /**
   * Collect runtime `NodeKey`s attached to inserted open element and text
   * tokens, keyed by element `id`.
   *
   * @internal
   */
  collectInsertedNodeKeys(
    elementKeys: Map<string, NodeKey>,
    textKeysByParent: Map<string, NodeKey[]>
  ) {
    for (const [, slice] of this.insertedSlices()) {
      const sliceKeys = getDocumentSliceNodeKeys(slice);

      if (sliceKeys.size === 0) continue;

      const stack: Array<string | null> = [];

      slice.tokens.forEach((token, tokenIndex) => {
        if (token.kind === 'open') {
          const entryKey = sliceKeys.get(slice.offsets[tokenIndex]);

          if (token.nodeKind === 'element') {
            const id =
              typeof token.props.id === 'string' && token.props.id.length > 0
                ? token.props.id
                : null;

            if (id && entryKey && !elementKeys.has(id)) {
              elementKeys.set(id, entryKey);
            }
            stack.push(id);
          } else {
            const parentId = stack.at(-1) ?? null;

            if (parentId && entryKey) {
              let list = textKeysByParent.get(parentId);

              if (!list) {
                list = [];
                textKeysByParent.set(parentId, list);
              }
              list.push(entryKey);
            }
            stack.push(null);
          }
        } else if (token.kind === 'close') {
          stack.pop();
        }
      });
    }
  }

  /**
   * Attach runtime `NodeKey`s to inserted open tokens matching `elementKeys`
   * (by element `id`) and `textKeysByParent` (by parent element `id` + text
   * child index).
   *
   * @internal
   */
  applyNodeKeysById(
    elementKeys: ReadonlyMap<string, NodeKey>,
    textKeysByParent: ReadonlyMap<string, readonly NodeKey[]>
  ): RootChange {
    if (elementKeys.size === 0 && textKeysByParent.size === 0) return this;

    let changed = false;
    const data = [...this.data];

    for (
      let index = 0, dataIndex = 0;
      index < this.sections.length;
      index += 2, dataIndex += 1
    ) {
      const inserted = this.sections[index + 1];
      const value = data[dataIndex];

      if (!(inserted > 0 && value instanceof PreparedTokenSlice)) continue;

      const existing = getDocumentSliceNodeKeys(value);
      const keys = new Map<number, NodeKey>(existing);
      let added = false;
      const stack: Array<Readonly<{ id: string | null; textIndex: number }>> =
        [];

      value.tokens.forEach((token, tokenIndex) => {
        if (token.kind === 'open') {
          const offset = value.offsets[tokenIndex];

          if (token.nodeKind === 'element') {
            const id =
              typeof token.props.id === 'string' && token.props.id.length > 0
                ? token.props.id
                : null;

            if (id && !keys.has(offset)) {
              const key = elementKeys.get(id);

              if (key) {
                keys.set(offset, key);
                added = true;
              }
            }
            stack.push({ id, textIndex: 0 });
          } else {
            const top = stack.at(-1);

            if (top?.id && !keys.has(offset)) {
              const key = textKeysByParent.get(top.id)?.[top.textIndex];

              if (key) {
                keys.set(offset, key);
                added = true;
              }
            }
            if (top) {
              stack[stack.length - 1] = {
                id: top.id,
                textIndex: top.textIndex + 1,
              };
            }
            stack.push({ id: null, textIndex: 0 });
          }
        } else if (token.kind === 'close') {
          stack.pop();
        }
      });

      if (added) {
        data[dataIndex] = value.withNodeKeys(keys);
        changed = true;
      }
    }

    return changed ? new RootChange(this.sections, data) : this;
  }

  /**
   * Bind existing runtime identities to node openings inserted by this change.
   *
   * @internal
   */
  withInsertedNodeKeys(
    after: DocumentIndex,
    nodeKeyAt: (path: readonly number[]) => NodeKey | null
  ) {
    if (after.length !== this.newLength) {
      throw new Error('Cannot bind node keys against a mismatched document.');
    }
    const data = [...this.data];
    let changed = false;
    let outputPosition = 0;

    for (
      let sectionIndex = 0, dataIndex = 0;
      sectionIndex < this.sections.length;
      dataIndex++
    ) {
      const length = this.sections[sectionIndex];
      const inserted = this.sections[sectionIndex + 1];

      sectionIndex += 2;
      const outputLength = inserted < 0 ? length : inserted;
      const value = data[dataIndex];

      if (
        inserted > 0 &&
        value instanceof PreparedTokenSlice &&
        value.length === inserted
      ) {
        const from = after.childBoundaryAt(outputPosition);
        const to = after.childBoundaryAt(outputPosition + inserted);

        if (
          from &&
          to &&
          pathKey(from.parentPath) === pathKey(to.parentPath) &&
          from.index < to.index
        ) {
          const nodes =
            from.parentPath.length === 0
              ? after.nodes.slice(from.index, to.index)
              : (() => {
                  const parent = after.node(from.parentPath);

                  return isElementNode(parent)
                    ? parent.children.slice(from.index, to.index)
                    : [];
                })();
          const prepared = PreparedTokenSlice.fromPreparedNodes(nodes, (path) =>
            nodeKeyAt([
              ...from.parentPath,
              from.index + path[0],
              ...path.slice(1),
            ])
          );

          if (prepared.length === inserted) {
            data[dataIndex] = prepared;
            changed = true;
          }
        } else if (value.tokens.some((token) => token.kind === 'open')) {
          const keys = new Map<number, NodeKey>();

          value.tokens.forEach((token, index) => {
            if (token.kind !== 'open') return;

            const offset = value.offsets[index];
            const node = after.nodeStartingAt(outputPosition + offset);
            const key = node && nodeKeyAt(node.path);

            if (key) keys.set(offset, key);
          });
          data[dataIndex] = value.withNodeKeys(keys);
          changed = true;
        }
      }

      outputPosition += outputLength;
    }

    return changed ? new RootChange(this.sections, data) : this;
  }

  *insertedSlices(): Generator<
    readonly [fromB: number, slice: PreparedTokenSlice]
  > {
    for (
      let index = 0, position = 0;
      index < this.sections.length;
      index += 2
    ) {
      const length = this.sections[index];
      const inserted = this.sections[index + 1];
      const slice = this.data[index / 2];

      if (inserted > 0 && slice instanceof PreparedTokenSlice) {
        yield [position, slice];
      }
      position += inserted < 0 ? length : inserted;
    }
  }

  iterChangedRanges(
    visit: (fromA: number, toA: number, fromB: number, toB: number) => void
  ) {
    let positionA = 0;
    let positionB = 0;

    for (let index = 0; index < this.sections.length;) {
      let length = this.sections[index];
      let inserted = this.sections[index + 1];

      index += 2;

      if (inserted === -1) {
        positionA += length;
        positionB += length;
        continue;
      }

      if (inserted === PROPERTY_SECTION_LENGTH) inserted = length;

      while (index < this.sections.length && this.sections[index + 1] !== -1) {
        length += this.sections[index];
        const added = this.sections[index + 1];

        index += 2;

        inserted +=
          added === PROPERTY_SECTION_LENGTH ? this.sections[index - 2] : added;
      }

      visit(positionA, positionA + length, positionB, positionB + inserted);
      positionA += length;
      positionB += inserted;
    }
  }

  mapPos(
    position: number,
    assoc: -1 | 1 = -1,
    track?: TrackMode
  ): number | null {
    // No section ending before the position can answer it, so the walk
    // starts at the first one that ends at or past it.
    const ends = sectionEndsOf(this);
    const first = firstSectionEnding(ends.endA, position, true);
    let positionA =
      first < ends.startA.length ? ends.startA[first] : this.length;
    let positionB =
      first < ends.startB.length ? ends.startB[first] : this.newLength;

    for (let index = first * 2; index < this.sections.length;) {
      const length = this.sections[index];
      const inserted = this.sections[index + 1];

      index += 2;
      const endA = positionA + length;

      if (inserted < 0) {
        if (endA > position) return positionB + position - positionA;
        positionB += length;
      } else {
        if (
          track &&
          endA >= position &&
          ((track === 'around' && positionA < position && endA > position) ||
            (track === 'before' && positionA < position) ||
            (track === 'after' && endA > position))
        ) {
          return null;
        }

        if (
          endA > position ||
          (endA === position && assoc < 0 && length === 0)
        ) {
          return position === positionA || assoc < 0
            ? positionB
            : positionB + inserted;
        }

        positionB += inserted;
      }

      positionA = endA;
    }

    if (position > positionA) {
      throw new RangeError(
        `Position ${position} exceeds RootChange length ${positionA}.`
      );
    }

    return positionB;
  }

  toJSON(): RootChangeJson {
    return this.data.map((value, index) => {
      const length = this.sections[index * 2];
      const inserted = this.sections[index * 2 + 1];

      if (inserted === -1) return { length };
      if (inserted === PROPERTY_SECTION_LENGTH) {
        return {
          length,
          properties: {
            operations: (value as readonly PropertyModification[]).map(
              propertyModificationToJSON
            ),
            version: 1,
          },
        };
      }

      return {
        length,
        replacement: (value as PreparedTokenSlice | null)?.toJSON() ?? [],
      };
    });
  }
}

const changeText = (
  document: DocumentIndex,
  path: readonly number[],
  from: number,
  to: number,
  text: string
) => {
  const start = document.positionAt({ offset: from, path });
  const end = document.positionAt({ offset: to, path });

  return RootChange.create(document, {
    from: start,
    insert: PreparedTokenSlice.text(text),
    to: end,
  });
};

export const insertTextChange = (
  document: DocumentIndex,
  path: readonly number[],
  offset: number,
  text: string
) => changeText(document, path, offset, offset, text);

export const removeTextChange = (
  document: DocumentIndex,
  path: readonly number[],
  offset: number,
  text: string
) => changeText(document, path, offset, offset + text.length, '');

export const insertNodeChange = (
  document: DocumentIndex,
  path: readonly number[],
  node: JsonNode
) => {
  const index = path.at(-1);

  if (index === undefined) throw new Error('Cannot insert the document root.');

  return RootChange.create(document, {
    from: document.childPosition(path.slice(0, -1), index),
    insert: PreparedTokenSlice.fromNodes([node]),
  });
};

export const removeNodeChange = (
  document: DocumentIndex,
  path: readonly number[]
) => RootChange.create(document, document.nodeRange(path));

/**
 * Build a path-targeted property section for transform adapters.
 *
 * @internal
 */
export const updateNodePropertiesChange = (
  document: DocumentIndex,
  path: readonly number[],
  properties: NodePropertyDelta
) => {
  const range = document.nodeRange(path);

  return RootChange.create(document, {
    from: range.from,
    properties,
    to: range.from + 1,
  });
};

export const moveNodeChange = (
  document: DocumentIndex,
  path: readonly number[],
  newPath: readonly number[]
) => {
  if (pathKey(path) === pathKey(newPath)) {
    return RootChange.empty(document.length);
  }

  const range = document.nodeRange(path);
  const sourceParent = path.slice(0, -1);
  const targetParent = newPath.slice(0, -1);
  const sourceIndex = path.at(-1);
  const targetIndex = newPath.at(-1);

  if (sourceIndex === undefined || targetIndex === undefined) {
    throw new Error('Cannot move the document root.');
  }

  const targetCount =
    targetParent.length === 0
      ? document.size
      : document.treeEntry(targetParent).children?.size;

  if (targetCount === undefined) {
    throw new Error(`Node at [${targetParent}] is not an element.`);
  }
  const originTargetIndex =
    pathKey(sourceParent) === pathKey(targetParent) && sourceIndex < targetIndex
      ? Math.min(targetIndex + 1, targetCount)
      : targetIndex;
  const target = document.childPosition(targetParent, originTargetIndex);

  if (range.from <= target && target <= range.to) {
    throw new Error('Cannot move a node inside itself.');
  }

  return RootChange.create(document, [
    { from: range.from, to: range.to },
    { from: target, insert: document.nodeSlice(path) },
  ]);
};

export const replaceChildrenChange = (
  document: DocumentIndex,
  path: readonly number[],
  index: number,
  removeCount: number,
  newChildren: readonly JsonNode[]
) =>
  replaceChildRunsChange(document, [
    { children: newChildren, index, path, removeCount },
  ]);

export const replaceChildRunsChange = (
  document: DocumentIndex,
  runs: ReadonlyArray<ChildRun & Readonly<{ slice?: PreparedTokenSlice }>>,
  alreadyNormalized = false
) => {
  const list = alreadyNormalized ? runs : normalizeChildRuns(document, runs);

  if (list.length === 0) return RootChange.empty(document.length);

  return RootChange.create(
    document,
    list.map(({ children, index, path, removeCount, slice }) => {
      const from = document.childPosition(path, index);

      return {
        from,
        insert: slice ?? PreparedTokenSlice.fromNodes(children),
        to: removeCount
          ? document.childPosition(path, index + removeCount)
          : from,
      };
    })
  );
};

export type { ChildRun };

/**
 * Build one canonical child reconciliation without applying it.
 *
 * @internal
 */
export const reconcileChildrenStep = (
  document: DocumentIndex,
  path: readonly number[],
  index: number,
  removeCount: number,
  newChildren: readonly JsonNode[]
) => {
  const currentChildren =
    path.length === 0
      ? document.nodes
      : (() => {
          const parent = document.node(path);

          if (!isElementNode(parent)) {
            throw new Error(`Node at [${path}] is not an element.`);
          }

          return parent.children;
        })();
  const removed = currentChildren.slice(index, index + removeCount);

  if (
    removed.length === newChildren.length &&
    removed.every((node, childIndex) =>
      jsonEqual(node, newChildren[childIndex])
    )
  ) {
    return Object.freeze({
      after: document,
      change: RootChange.empty(document.length),
    });
  }

  const after = document.withSplicedNodes(
    path,
    index,
    removed.length,
    newChildren
  );

  if (removed.length === 0 || newChildren.length === 0) {
    return Object.freeze({
      after,
      change: RootChange.create(document, {
        from: document.childPosition(path, index),
        insert: PreparedTokenSlice.fromNodes(newChildren),
        to: document.childPosition(path, index + removed.length),
      }),
    });
  }

  const beforeWindow = DocumentIndex.fromValue(removed);
  const afterWindow = DocumentIndex.fromValue(newChildren);
  const localChange = RootChange.betweenWhole(beforeWindow, afterWindow);
  const offset = document.childPosition(path, index);

  return Object.freeze({
    after,
    change: localChange.embed(document.length, offset),
  });
};

export const mergeNodeChange = (
  document: DocumentIndex,
  path: readonly number[]
) => {
  const index = path.at(-1);

  if (index === undefined || index === 0) {
    throw new Error(`Cannot merge node at [${path}].`);
  }

  const previousPath = [...path.slice(0, -1), index - 1];
  const previous = document.node(previousPath);
  const node = document.node(path);

  if (
    !(
      (isTextNode(previous) && isTextNode(node)) ||
      (isElementNode(previous) && isElementNode(node))
    )
  ) {
    throw new Error(`Cannot merge nodes of different kinds at [${path}].`);
  }

  const boundary = document.nodeRange(path).from;

  // A merge removes only the previous close token and current open token.
  // Encoding that primitive directly preserves the join position for points
  // on either side; a generic tree diff loses that semantic boundary.
  return RootChange.create(document, {
    from: boundary - 1,
    to: boundary + 1,
  });
};
