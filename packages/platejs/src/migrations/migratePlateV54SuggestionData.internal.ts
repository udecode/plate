import {
  type Descendant,
  type EditorJsonValue,
  type ElementNode,
  type TextNode,
  isElementNode,
} from '../core';
import type { AuthoredMark } from './documentMigrationAuthored.internal';
import { isRecord } from './migratePlateV54Stage.internal';

export type MigrationAuthoredMark =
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

export type LegacySuggestionData = Readonly<{
  createdAt: number;
  id: string;
  isLineBreak?: boolean;
  newProperties?: Readonly<Record<string, EditorJsonValue>>;
  properties?: Readonly<Record<string, EditorJsonValue>>;
  type: 'insert' | 'remove' | 'update';
  userId: string;
}>;

export const LEGACY_SUGGESTION_PREFIX = 'suggestion_';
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

export const parseSuggestionData = (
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

export const legacyKeys = (node: Descendant) =>
  Object.keys(node).filter((key) => key.startsWith(LEGACY_SUGGESTION_PREFIX));

export const hasLegacyMetadata = (node: Descendant) =>
  Object.hasOwn(node, 'suggestion') ||
  Object.hasOwn(node, 'suggestionData') ||
  Object.hasOwn(node, 'suggestionTransient') ||
  legacyKeys(node).length > 0;

export const stripLegacyMetadata = (
  node: Descendant
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(node).filter(
      ([key]) =>
        key !== 'suggestion' &&
        !LEGACY_TRANSIENT_KEYS.has(key) &&
        !key.startsWith(LEGACY_SUGGESTION_PREFIX)
    )
  );

export const validateProposedProperties = (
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
export const migratePlateV54ReplacementText = (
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

export const migratePlateV54DrawingCodeText = (
  drawing: ElementNode,
  code: string
): TextNode => markedText(code, reviewMarks(drawing).filter(covers));
