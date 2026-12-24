import { getOwn, isSafeObjectKey } from '../clone';
import { isNumber, isString } from '../plugin-utils';
import { type Reader, readStateOf } from '../reader';
import type { CompiledSchema, SchemaIdentity } from '../schema';
import { normalizeMappedRoot } from '../step-mapping';
import type { RecordCollectionRef } from '../tx-types';
import { EMPTY_META, resolveCollectionKey } from '../tx-utils';
import { isElementNode, type Path } from '../types';
import { nodeGet } from './nodes';

/** Returns the compiled schema active on `reader`. */
export function schemaGet(reader: Reader): CompiledSchema {
  return readStateOf(reader).schema;
}

/** Returns true when `childType` is permitted inside `parentType` by `reader`'s schema. */
export function schemaCanInsert(
  reader: Reader,
  parentType: string,
  childType: string
): boolean {
  return readStateOf(reader).schema.canInsert(parentType, childType);
}

/** Returns true when `nodes` can be placed at the target parent/path under `reader`'s schema. */
export function schemaCanPlace(
  reader: Reader,
  nodes: unknown,
  options?: Record<string, unknown>
): boolean {
  const state = readStateOf(reader);
  const raw = state.schema;
  if (
    options &&
    options.parentType === undefined &&
    options.parent === undefined &&
    Array.isArray(options.at) &&
    options.at.length >= 2 &&
    options.at.every(isNumber)
  ) {
    const root = normalizeMappedRoot(
      isString(options.root)
        ? options.root
        : (state.root ??
            (state.selection as { readonly root?: string } | null)?.root)
    );
    const parent = nodeGet(reader, (options.at as Path).slice(0, -1), root);
    if (isElementNode(parent)) {
      return raw.canPlace(nodes, {
        ...options,
        parent,
        parentType: parent.type,
      });
    }
  }
  return raw.canPlace(nodes, options);
}

/** Returns true when `type` is an inline element in `reader`'s schema. */
export function schemaIsInline(reader: Reader, type: string): boolean {
  return readStateOf(reader).schema.isInline(type);
}

/** Returns true when `type` is a void element in `reader`'s schema. */
export function schemaIsVoid(reader: Reader, type: string): boolean {
  return readStateOf(reader).schema.isVoid(type);
}

/** Returns the element schema definition for `type`, if registered. */
export function schemaElement(reader: Reader, type: string) {
  return readStateOf(reader).schema.element(type);
}

/** Returns the schema lineage identity for `reader`. */
export function schemaIdentity(reader: Reader): SchemaIdentity {
  return readStateOf(reader).schema.identity();
}

/** Reads a record or record collection from `reader`'s visible document. */
export function recordGet(
  reader: Reader,
  collection: RecordCollectionRef,
  id?: string
): any {
  const state = readStateOf(reader);
  if (state.destroyed) return undefined;
  const key = resolveCollectionKey(collection);
  if (!isSafeObjectKey(key)) return undefined;
  const col = getOwn(state.doc.records, key);
  return id === undefined ? col : getOwn(col, id);
}

/** Reads all visible document records from `reader`. */
export const recordsGet = (reader: Reader) =>
  readStateOf(reader).destroyed ? {} : (readStateOf(reader).doc.records ?? {});

/** Lists `[id, record]` entries from a visible record collection in `reader`. */
export const recordEntries = (
  reader: Reader,
  collection: RecordCollectionRef
): ReadonlyArray<readonly [string, any]> => {
  const col = recordGet(reader, collection);
  return col && typeof col === 'object' && !Array.isArray(col)
    ? Object.entries(col)
    : [];
};

/** Lists all record values from a visible record collection in `reader`. */
export const recordList = (
  reader: Reader,
  collection: RecordCollectionRef
): readonly any[] => {
  const col = recordGet(reader, collection);
  return col && typeof col === 'object' && !Array.isArray(col)
    ? Object.values(col)
    : [];
};

/** Reads visible document metadata from `reader`. */
export const metaGet = (reader: Reader): Readonly<Record<string, unknown>> => {
  const state = readStateOf(reader);
  return state.destroyed ? EMPTY_META : (state.doc.meta ?? EMPTY_META);
};

/** Reads a typed `StateField` value from `reader`. */
export function fieldGet<T>(
  reader: Reader,
  field: { readonly initial: () => T }
): T {
  const state = readStateOf(reader);
  return state.destroyed
    ? field.initial()
    : state.getField
      ? state.getField(field)
      : field.initial();
}
