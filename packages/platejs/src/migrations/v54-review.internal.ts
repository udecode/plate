import {
  MAIN_ROOT_KEY,
  isElementNode,
  isTextNode,
  type Descendant,
  type DocumentValue,
  type EditorJsonValue,
  type ElementNode,
  type Selection,
  type TextNode,
} from '../core';
import type { AuthoredMark } from './authored.internal';
import type { DocumentMigrationTarget } from './document-migrations';
import { isTextSelection } from './envelope.internal';
import {
  V53_RETIRED_TEXT_MARKS,
  propertyOwnership,
  forEachDocumentRoot,
  getMigrationSchema,
  isRecord,
  mapDocumentRoots,
  builtinsFor,
  type NodeContext,
  type StageInput,
  withoutKeys,
} from './v54-context.internal';
import {
  normalizeListIndent,
  normalizeListStyle,
} from './v54-profile.internal';

type MigrationAuthoredMark =
  | AuthoredMark
  | Readonly<{
      at: number;
      author: string;
      before?: EditorJsonValue;
      change: string;
      id: string;
      key: string;
      kind: 'format';
      write:
        | Readonly<{ kind: 'remove' }>
        | Readonly<{ kind: 'set'; value: EditorJsonValue }>;
    }>;

type LegacySuggestionData = Readonly<{
  createdAt: number;
  id: string;
  isLineBreak?: boolean;
  newProperties?: Readonly<Record<string, EditorJsonValue>>;
  properties?: Readonly<Record<string, EditorJsonValue>>;
  type: 'insert' | 'remove' | 'update';
  userId: string;
}>;

const LEGACY_SUGGESTION_PREFIX = 'suggestion_';
const LEGACY_TRANSIENT_KEYS = new Set([
  'suggestionData',
  'suggestionTransient',
]);
const COMMON_DATA_KEYS = new Set(['createdAt', 'id', 'type', 'userId']);
const INSERT_REMOVE_DATA_KEYS = new Set([...COMMON_DATA_KEYS, 'isLineBreak']);
const UPDATE_DATA_KEYS = new Set([
  ...COMMON_DATA_KEYS,
  'newProperties',
  'properties',
]);

const isJsonValue = (value: unknown): value is EditorJsonValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (!isRecord(value)) return false;

  return Object.values(value).every(isJsonValue);
};

const isJsonRecord = (
  value: unknown
): value is Readonly<Record<string, EditorJsonValue>> =>
  isRecord(value) && Object.values(value).every(isJsonValue);

const jsonEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => jsonEqual(value, right[index]))
    );
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key])
    )
  );
};

const assertPropertySet = (value: unknown, location: string) => {
  if (value !== undefined && !isJsonRecord(value)) {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion at ${location}: property snapshots must be JSON objects.`
    );
  }
  if (
    value &&
    [
      'children',
      'suggestion',
      'suggestionData',
      'suggestionTransient',
      'text',
    ].some((key) => Object.hasOwn(value, key))
  ) {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion at ${location}: property snapshots contain reserved document fields.`
    );
  }
};

const parseSuggestionData = (
  value: unknown,
  location: string,
  keyedId?: string
): LegacySuggestionData => {
  if (!isRecord(value)) {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion at ${location}: metadata must be an object.`
    );
  }
  const { createdAt, id, type, userId } = value;

  if (typeof id !== 'string' || id.length === 0 || id !== (keyedId ?? id)) {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion at ${location}: identity does not match its property key.`
    );
  }
  if (
    !Number.isSafeInteger(createdAt) ||
    (createdAt as number) < 0 ||
    typeof userId !== 'string' ||
    userId.length === 0
  ) {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion "${id}" at ${location}: author or creation time is invalid.`
    );
  }
  if (type !== 'insert' && type !== 'remove' && type !== 'update') {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion "${id}" at ${location}: type is invalid.`
    );
  }
  const allowed =
    type === 'update' ? UPDATE_DATA_KEYS : INSERT_REMOVE_DATA_KEYS;
  const unsupported = Object.keys(value).find((key) => !allowed.has(key));

  if (unsupported) {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion "${id}" at ${location}: property "${unsupported}" has no native meaning.`
    );
  }
  if (type === 'update') {
    assertPropertySet(value.properties, `${location}.properties`);
    assertPropertySet(value.newProperties, `${location}.newProperties`);
    if (
      Object.keys(value.properties ?? {}).length === 0 &&
      Object.keys(value.newProperties ?? {}).length === 0
    ) {
      throw new Error(
        `Plate v54 migration cannot convert empty legacy update "${id}" at ${location}.`
      );
    }
  } else if (
    value.isLineBreak !== undefined &&
    typeof value.isLineBreak !== 'boolean'
  ) {
    throw new Error(
      `Plate v54 migration cannot convert legacy suggestion "${id}" at ${location}: isLineBreak must be a boolean.`
    );
  }

  return value as LegacySuggestionData;
};

const legacyKeys = (node: Descendant) =>
  Object.keys(node).filter((key) => key.startsWith(LEGACY_SUGGESTION_PREFIX));

const hasLegacyMetadata = (node: Descendant) =>
  Object.hasOwn(node, 'suggestion') ||
  Object.hasOwn(node, 'suggestionData') ||
  Object.hasOwn(node, 'suggestionTransient') ||
  legacyKeys(node).length > 0;

const stripLegacyMetadata = (node: Descendant): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(node).filter(
      ([key]) =>
        key !== 'suggestion' &&
        !LEGACY_TRANSIENT_KEYS.has(key) &&
        !key.startsWith(LEGACY_SUGGESTION_PREFIX)
    )
  );

const validateProposedProperties = (
  node: Descendant,
  data: LegacySuggestionData,
  location: string
) => {
  if (data.type !== 'update') return;
  const proposed = data.newProperties ?? {};
  const previous = data.properties ?? {};

  for (const key of new Set([
    ...Object.keys(previous),
    ...Object.keys(proposed),
  ])) {
    const hasExpected = Object.hasOwn(proposed, key);
    const hasActual = Object.hasOwn(node, key);

    if (
      hasExpected !== hasActual ||
      (hasExpected && !jsonEqual(Reflect.get(node, key), proposed[key]))
    ) {
      throw new Error(
        `Plate v54 migration cannot convert legacy update "${data.id}" at ${location}: current property "${key}" does not match newProperties.`
      );
    }
  }
};

const reviewMarks = (node: Descendant) =>
  (Reflect.get(node, 'authored') as
    | readonly MigrationAuthoredMark[]
    | undefined) ?? [];
const changesContent = (mark: MigrationAuthoredMark) => mark.kind !== 'format';
const covers = (mark: MigrationAuthoredMark) =>
  mark.kind === 'insert' || mark.kind === 'delete';
const markedText = (
  text: string,
  marks: readonly MigrationAuthoredMark[]
): TextNode => (marks.length > 0 ? { authored: marks, text } : { text });

/**
 * The merged text keeps none of the replaced nodes' properties, so it drops
 * their format suggestions with them.
 */
export const replacementText = (
  nodes: readonly Descendant[],
  text: string,
  location: string
): TextNode => {
  let shared: readonly MigrationAuthoredMark[] | undefined;
  const visit = (node: Descendant) => {
    const marks = reviewMarks(node).filter(changesContent);

    shared ??= marks;
    if (
      marks.length !== shared.length ||
      marks.some(
        (mark) => !covers(mark) || !shared?.some((own) => jsonEqual(own, mark))
      )
    ) {
      throw new Error(
        `Plate v54 migration cannot merge the texts at ${location} into one source text without losing their review marks.`
      );
    }
    if (isElementNode(node)) node.children.forEach(visit);
  };

  nodes.forEach(visit);

  return markedText(text, shared ?? []);
};

export const drawingText = (drawing: ElementNode, code: string): TextNode =>
  markedText(code, reviewMarks(drawing).filter(covers));

type PlateV54LegacySuggestionMigration = Readonly<{
  /** Pending changes the review document holds, one per legacy suggestion. */
  changes: number;
  /** The document with each legacy suggestion as review marks. */
  review: DocumentValue;
}>;

type MutableSuggestionRecord = {
  authorId: string;
  createdAt: number;
  firstLocation: string;
  id: string;
  kinds: Set<LegacySuggestionData['type']>;
};

const hasNativeAuthoredRecords = (doc: DocumentValue): boolean => {
  const docRecords = doc.records;

  if (!isRecord(docRecords)) return false;

  return Object.entries(docRecords).some(
    ([set, entries]) =>
      set.startsWith('authored-') &&
      isRecord(entries) &&
      Object.keys(entries).length > 0
  );
};

const markOf = (data: LegacySuggestionData): MigrationAuthoredMark => {
  const base = { at: data.createdAt, author: data.userId, change: data.id };

  if (data.type === 'insert') {
    return data.isLineBreak
      ? { ...base, kind: 'split' }
      : { ...base, kind: 'insert' };
  }

  return { ...base, kind: data.isLineBreak ? 'join' : 'delete' };
};

/** Decode the frozen Plate v53 Suggestion metadata into review marks. */
export const migrateSuggestions = (
  document: DocumentValue
): PlateV54LegacySuggestionMigration | null => {
  const annotations = new WeakMap<object, LegacySuggestionData>();
  const records = new Map<string, MutableSuggestionRecord>();

  let foundLegacyMetadata = false;
  let foundNativeAuthored = false;

  const record = (data: LegacySuggestionData, location: string) => {
    const current = records.get(data.id);

    if (!current) {
      records.set(data.id, {
        authorId: data.userId,
        createdAt: data.createdAt,
        firstLocation: location,
        id: data.id,
        kinds: new Set([data.type]),
      });

      return;
    }
    if (
      current.authorId !== data.userId ||
      current.createdAt !== data.createdAt
    ) {
      throw new Error(
        `Plate v54 migration cannot convert legacy suggestion "${data.id}": its author or creation time is inconsistent.`
      );
    }
    current.kinds.add(data.type);
    if (current.kinds.has('update') && current.kinds.size > 1) {
      throw new Error(
        `Plate v54 migration cannot convert legacy suggestion "${data.id}": updates cannot share an identity with inserted or removed content.`
      );
    }
  };

  const inspectNode = (node: Descendant, location: string): Set<string> => {
    const keys = legacyKeys(node);
    const marker = Reflect.get(node, 'suggestion');
    const locallyLegacy = hasLegacyMetadata(node);

    if (locallyLegacy) foundLegacyMetadata = true;
    if (
      Object.hasOwn(node, 'authored') &&
      Reflect.get(node, 'authored') !== undefined
    ) {
      foundNativeAuthored = true;
    }
    const data: LegacySuggestionData[] = [];

    if (isRecord(marker)) {
      if (keys.length > 0) {
        throw new Error(
          `Plate v54 migration cannot convert overlapping block and inline suggestions at ${location}.`
        );
      }
      data.push(parseSuggestionData(marker, `${location}.suggestion`));
    } else if (keys.length > 0) {
      if (marker !== true) {
        throw new Error(
          `Plate v54 migration cannot convert legacy suggestion data at ${location} without suggestion: true.`
        );
      }
      data.push(
        ...keys.map((key) =>
          parseSuggestionData(
            Reflect.get(node, key),
            `${location}.${key}`,
            key.slice(LEGACY_SUGGESTION_PREFIX.length)
          )
        )
      );
    } else if (marker === true) {
      throw new Error(
        `Plate v54 migration cannot convert legacy suggestion marker at ${location} without identity data.`
      );
    } else if (marker !== undefined && marker !== false && locallyLegacy) {
      throw new Error(
        `Plate v54 migration cannot convert legacy suggestion metadata at ${location}.`
      );
    }

    if (data.length > 1) {
      throw new Error(
        `Plate v54 migration cannot convert ambiguous overlapping suggestion identities at ${location}.`
      );
    }
    const own = data[0];

    if (own) {
      if (own.isLineBreak && !isElementNode(node)) {
        throw new Error(
          `Plate v54 migration cannot convert line-break suggestion "${own.id}" on non-element ${location}.`
        );
      }
      validateProposedProperties(node, own, location);
      annotations.set(node, own);
      record(own, location);
    }

    const descendants = new Set<string>();

    if (isElementNode(node)) {
      node.children.forEach((child, index) => {
        inspectNode(child, `${location}.children.${index}`).forEach((id) =>
          descendants.add(id)
        );
      });
    }
    if (own && [...descendants].some((id) => id !== own.id)) {
      throw new Error(
        `Plate v54 migration cannot convert overlapping suggestions at ${location}: "${own.id}" contains another suggestion identity.`
      );
    }
    if (own) descendants.add(own.id);

    return descendants;
  };

  const inspectChildren = (
    children: readonly Descendant[],
    location: string
  ) => {
    const subtreeIds = children.map((node, index) =>
      inspectNode(node, `${location}.${index}`)
    );

    children.forEach((node, index) => {
      const data = annotations.get(node);

      if (!data?.isLineBreak) return;
      const next = children[index + 1];

      if (!next || !isElementNode(next)) {
        throw new Error(
          `Plate v54 migration cannot convert line-break suggestion "${data.id}" at ${location}.${index}: the following sibling must be an element.`
        );
      }
      const nextIds = subtreeIds[index + 1];

      if (nextIds && [...nextIds].some((id) => id !== data.id)) {
        throw new Error(
          `Plate v54 migration cannot convert line-break suggestion "${data.id}" at ${location}.${index}: the following sibling belongs to another suggestion.`
        );
      }
    });
  };

  forEachDocumentRoot(document, (children, root) =>
    inspectChildren(children, root === MAIN_ROOT_KEY ? 'main' : `roots.${root}`)
  );

  if (!foundLegacyMetadata) return null;
  if (
    records.size > 0 &&
    (document.meta?.authored !== undefined ||
      foundNativeAuthored ||
      hasNativeAuthoredRecords(document))
  ) {
    throw new Error(
      'Plate v54 migration cannot combine legacy suggestions with existing native authored metadata.'
    );
  }

  const reviewNode = (
    node: Descendant,
    inherited: readonly MigrationAuthoredMark[]
  ): Record<string, unknown> => {
    const data = annotations.get(node);
    const result = stripLegacyMetadata(node);
    const marks = [...inherited];
    let carried = inherited;

    if (data && !data.isLineBreak && data.type !== 'update') {
      const mark = markOf(data);

      if (!marks.some((own) => own.change === mark.change)) marks.push(mark);
      carried = marks;
    }
    if (data?.type === 'update') {
      const before = data.properties ?? {};
      const after = data.newProperties ?? {};
      const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

      for (const key of [...keys].sort()) {
        const value = after[key];

        marks.push({
          at: data.createdAt,
          author: data.userId,
          ...(Object.hasOwn(before, key) ? { before: before[key] } : {}),
          change: data.id,
          id: `${data.id}:${key}`,
          key,
          kind: 'format',
          write:
            value === undefined || value === null
              ? { kind: 'remove' }
              : { kind: 'set', value },
        });
      }
    }
    if (isElementNode(node)) {
      result.children = reviewChildren(node.children, carried);
    }

    return marks.length > 0 ? { ...result, authored: marks } : result;
  };

  const reviewChildren = (
    children: readonly Descendant[],
    inherited: readonly MigrationAuthoredMark[] = []
  ) => {
    const reviewed = children.map((node) => reviewNode(node, inherited));

    children.forEach((node, index) => {
      const data = annotations.get(node);
      const next = reviewed[index + 1];

      if (!data?.isLineBreak || !next) return;
      next.authored = [
        ...((next.authored as MigrationAuthoredMark[] | undefined) ?? []),
        markOf(data),
      ];
    });

    return reviewed as unknown as Descendant[];
  };

  return Object.freeze({
    changes: records.size,
    review: mapDocumentRoots(document, (children) => reviewChildren(children)),
  });
};

const undeclaredRetiredMarks = (target: DocumentMigrationTarget): string[] => {
  const compiled = getMigrationSchema(target);

  if (!compiled) return [...V53_RETIRED_TEXT_MARKS];

  return [...V53_RETIRED_TEXT_MARKS].filter(
    (key) => !compiled.declaresText(key)
  );
};
const changedByLegacyUpdate = (
  properties: Readonly<Record<string, unknown>>,
  key: string
) =>
  Object.entries(properties).some(
    ([name, data]) =>
      (name === 'suggestion' || name.startsWith(LEGACY_SUGGESTION_PREFIX)) &&
      isRecord(data) &&
      [data.properties, data.newProperties].some(
        (changed) => isRecord(changed) && Object.hasOwn(changed, key)
      )
  );

const V53_NODE_LISTS = ['caption', 'children'] as const;

export const migrateRetiredMarks = ({
  document,
  target,
}: StageInput): DocumentValue => {
  const retired = undeclaredRetiredMarks(target);

  if (retired.length === 0) return document;
  const { ownsProperty } = propertyOwnership(target);
  const migrateList = <T extends readonly unknown[]>(
    list: T,
    context: NodeContext
  ): T => {
    const next = list.map((node) => migrateNode(node, context));

    return next.every((node, index) => node === list[index])
      ? list
      : (next as unknown as T);
  };
  const migrateNode = (node: unknown, context: NodeContext): unknown => {
    if (isTextNode(node)) {
      return withoutKeys(
        node,
        retired.filter((key) => !changedByLegacyUpdate(node, key))
      );
    }
    if (typeof node !== 'object' || node === null) return node;
    const record = node as Readonly<Record<string, unknown>>;
    const type = String(record.type);
    const childContext = {
      ancestors: [type, ...context.ancestors],
      root: context.root,
    };
    const changed = V53_NODE_LISTS.flatMap((key) => {
      const list = record[key];

      if (
        !Array.isArray(list) ||
        (key === 'caption' && ownsProperty(type, key, context))
      ) {
        return [];
      }
      const migrated = migrateList(list, childContext);

      return migrated === list ? [] : [[key, migrated] as const];
    });

    return changed.length > 0
      ? { ...record, ...Object.fromEntries(changed) }
      : record;
  };
  return mapDocumentRoots(document, (rootChildren, root) =>
    migrateList(rootChildren, {
      ancestors: [],
      root: root === MAIN_ROOT_KEY ? null : root,
    })
  );
};

export const retainedSelectionMarks = (
  target: DocumentMigrationTarget,
  selection: Exclude<Selection, null>
) =>
  isTextSelection(selection) && selection.marks !== undefined
    ? withoutKeys(selection.marks, undeclaredRetiredMarks(target))
    : undefined;

const LIST_TYPES = new Set<unknown>(['bulleted', 'numbered', 'task']);
const LIST_FORMAT_KEYS = new Set(['indent', 'listStyle', 'listType']);

type FormatMark = Readonly<{
  at?: number;
  author: string;
  before?: unknown;
  change?: string;
  id?: string;
  key: string;
  kind: 'format';
  write?: unknown;
}>;

type ListItemView = Readonly<{
  indent: number;
  isList: boolean;
  listStyle: unknown;
  listType: unknown;
  node: ElementNode;
}>;

const authoredMarksOf = (element: ElementNode): readonly AuthoredMark[] =>
  Array.isArray(element.authored)
    ? (element.authored as readonly AuthoredMark[])
    : [];

const isPendingInsertedBlock = (element: ElementNode): boolean =>
  authoredMarksOf(element).some((mark) => mark.kind === 'insert');

const isPendingDeletedBlock = (element: ElementNode): boolean =>
  authoredMarksOf(element).some((mark) => mark.kind === 'delete');

const listFormatMarkOf = (element: ElementNode): FormatMark | undefined =>
  authoredMarksOf(element).find(
    (mark): mark is FormatMark & AuthoredMark =>
      mark.kind === 'format' &&
      typeof mark.key === 'string' &&
      LIST_FORMAT_KEYS.has(mark.key)
  );

const formatMarkForKey = (
  element: ElementNode,
  key: string
): FormatMark | undefined =>
  authoredMarksOf(element).find(
    (mark): mark is FormatMark & AuthoredMark =>
      mark.kind === 'format' && mark.key === key
  );

const baselinePropOf = (element: ElementNode, key: string): unknown => {
  const mark = formatMarkForKey(element, key);

  if (!mark) return Reflect.get(element, key);

  return Object.hasOwn(mark, 'before') ? mark.before : undefined;
};

const listRelevantMarkOf = (element: ElementNode): AuthoredMark | undefined =>
  listFormatMarkOf(element) ??
  authoredMarksOf(element).find(
    (mark) => mark.kind === 'insert' || mark.kind === 'delete'
  );

const listIdOf = (element: ElementNode) =>
  typeof element.listId === 'string' ? element.listId : undefined;

const collectListIds = (
  nodes: readonly Descendant[],
  used: Set<string>
): void => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const held = listIdOf(node);

    if (held) used.add(held);
    collectListIds(node.children, used);
  }
};

/**
 * Assign deterministic `listId` values to v53 list runs when the target schema
 * declares `listId` via `BaseListPlugin`.
 */
export const assignListIdentity = (
  target: DocumentMigrationTarget,
  document: DocumentValue
): DocumentValue => {
  const { declared, elementType } = builtinsFor(target);

  if (declared.list.size === 0) return document;

  const { declares } = propertyOwnership(target);
  const headingType = elementType('heading');
  const usedIds = new Set<string>();

  forEachDocumentRoot(document, (rootChildren) => {
    collectListIds(rootChildren, usedIds);
  });

  let nextCounter = 0;
  const allocateListId = () => {
    while (usedIds.has(`list.${nextCounter}`)) {
      nextCounter += 1;
    }
    const id = `list.${nextCounter}`;

    usedIds.add(id);
    nextCounter += 1;

    return id;
  };

  let nextFormatMarkIndex = 0;

  const sameRun = (previous: ListItemView, item: ListItemView) =>
    previous.listType === item.listType &&
    normalizeListStyle(previous.listType, previous.listStyle) ===
      normalizeListStyle(item.listType, item.listStyle) &&
    (previous.node.type === headingType) === (item.node.type === headingType);

  const collectRuns = (items: readonly ListItemView[]): ElementNode[][] => {
    const runs: ListItemView[][] = [];
    const runByIndent = new Map<number, ListItemView[]>();

    for (const item of items) {
      for (const runIndent of runByIndent.keys()) {
        if (runIndent > item.indent) runByIndent.delete(runIndent);
      }

      if (!item.isList) {
        runByIndent.delete(item.indent);
        continue;
      }

      let run = runByIndent.get(item.indent);
      const previous = run?.at(-1);

      if (!run || !previous || !sameRun(previous, item)) {
        run = [];
        runs.push(run);
        runByIndent.set(item.indent, run);
      }
      run.push(item);
    }

    return runs.map((run) => run.map((item) => item.node));
  };

  const visitChildren = (
    children: readonly Descendant[],
    context: NodeContext
  ): readonly Descendant[] => {
    const elements = children.filter((node): node is ElementNode =>
      isElementNode(node)
    );
    const baselineViews: ListItemView[] = [];
    const proposedViews: ListItemView[] = [];

    for (const node of elements) {
      const ownsListId = declares(declared.list, node.type, 'listId', context);

      if (!isPendingInsertedBlock(node)) {
        const listType = baselinePropOf(node, 'listType');

        baselineViews.push({
          indent: normalizeListIndent(baselinePropOf(node, 'indent')),
          isList: ownsListId && LIST_TYPES.has(listType),
          listStyle: baselinePropOf(node, 'listStyle'),
          listType,
          node,
        });
      }

      if (!isPendingDeletedBlock(node)) {
        proposedViews.push({
          indent: normalizeListIndent(node.indent),
          isList: ownsListId && LIST_TYPES.has(node.listType),
          listStyle: node.listStyle,
          listType: node.listType,
          node,
        });
      }
    }

    const baselineRuns = collectRuns(baselineViews);
    const proposedRuns = collectRuns(proposedViews);

    const baselineIds = new Map<ElementNode, string>();

    for (const run of baselineRuns) {
      let id = run.map(listIdOf).find(Boolean) ?? allocateListId();

      for (const item of run) {
        const held = listIdOf(item);

        if (held) id = held;
        baselineIds.set(item, id);
      }
    }

    const proposedIds = new Map<ElementNode, string>();
    const claimedBaselineIds = new Set<string>();

    for (const run of proposedRuns) {
      const explicitId = run.map(listIdOf).find(Boolean);
      const reusableBaselineId = run
        .map((item) => baselineIds.get(item))
        .find(
          (id): id is string => id !== undefined && !claimedBaselineIds.has(id)
        );
      let id = explicitId ?? reusableBaselineId ?? allocateListId();

      claimedBaselineIds.add(id);

      for (const item of run) {
        const held = listIdOf(item);

        if (held) {
          id = held;
          claimedBaselineIds.add(held);
        }
        proposedIds.set(item, id);
      }
    }

    const findOwningSuggestionMark = (
      elementIndex: number
    ): AuthoredMark | undefined => {
      const own = listFormatMarkOf(elements[elementIndex]);

      if (own) return own;

      for (let i = elementIndex - 1; i >= 0; i -= 1) {
        const mark = listRelevantMarkOf(elements[i]);

        if (mark) return mark;
      }
      for (let i = elementIndex + 1; i < elements.length; i += 1) {
        const mark = listRelevantMarkOf(elements[i]);

        if (mark) return mark;
      }

      return undefined;
    };

    const elementIndexByNode = new Map<ElementNode, number>(
      elements.map((node, index) => [node, index])
    );

    let changed = false;
    const next = children.map((node) => {
      if (!isElementNode(node)) return node;

      const nested = visitChildren(node.children, {
        ancestors: [node.type, ...context.ancestors],
        root: context.root,
      });

      const held = listIdOf(node);
      const inserted = isPendingInsertedBlock(node);
      const deleted = isPendingDeletedBlock(node);
      const bId = baselineIds.get(node);
      const pId = proposedIds.get(node);

      let nextListId: string | undefined = held;
      let listIdMark: Record<string, unknown> | undefined;

      if (inserted) {
        nextListId = held ?? pId;
      } else if (deleted) {
        nextListId = held ?? bId;
      } else if (bId === pId) {
        nextListId = held ?? pId;
      } else {
        nextListId = pId;
        const elementIndex = elementIndexByNode.get(node) ?? -1;
        const sourceMark =
          elementIndex >= 0
            ? findOwningSuggestionMark(elementIndex)
            : undefined;

        if (sourceMark) {
          const markId = `${sourceMark.change}:listId:${nextFormatMarkIndex}`;

          nextFormatMarkIndex += 1;
          listIdMark = {
            at: sourceMark.at,
            author: sourceMark.author,
            ...(bId === undefined ? {} : { before: bId }),
            change: sourceMark.change,
            id: markId,
            key: 'listId',
            kind: 'format',
            write:
              pId === undefined
                ? { kind: 'remove' }
                : { kind: 'set', value: pId },
          };
        }
      }

      const listIdChanged = nextListId !== held;

      if (!listIdChanged && !listIdMark && nested === node.children) {
        return node;
      }

      changed = true;
      const { listId: _droppedListId, ...rest } = node;

      return {
        ...rest,
        ...(nextListId === undefined ? {} : { listId: nextListId }),
        ...(listIdMark
          ? { authored: [...authoredMarksOf(node), listIdMark] }
          : {}),
        children: nested,
      };
    });

    return changed ? next : children;
  };

  return mapDocumentRoots(document, (rootChildren, root) =>
    visitChildren(rootChildren, {
      ancestors: [],
      root: root === MAIN_ROOT_KEY ? null : root,
    })
  );
};
