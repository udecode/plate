import {
  type Descendant,
  type DocumentValue,
  MAIN_ROOT_KEY,
  isElementNode,
} from '../core';
import {
  forEachDocumentRoot,
  isRecord,
  mapDocumentRoots,
} from './migratePlateV54Stage.internal';
import {
  hasLegacyMetadata,
  LEGACY_SUGGESTION_PREFIX,
  type LegacySuggestionData,
  legacyKeys,
  type MigrationAuthoredMark,
  parseSuggestionData,
  stripLegacyMetadata,
  validateProposedProperties,
} from './migratePlateV54SuggestionData.internal';

export type PlateV54LegacySuggestionMigration = Readonly<{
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
export const migratePlateV54Suggestions = (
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
