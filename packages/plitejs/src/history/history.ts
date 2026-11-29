import {
  DocumentChange,
  type Editor,
  type EditorEffect,
  type EditorSchemaIdentity,
  RangeApi,
  type Selection,
  SelectionApi,
  type SnapshotInput,
  type Value,
} from '..';
import { MAIN_ROOT_KEY } from '../core/public-root';
import { isDocumentRootKey } from '../internal/root-location';
import { isObject } from '../utils/is-object';
import {
  decodeHistoryValue,
  encodeHistoryValue,
  isHistorySchemaIdentity,
} from './history-codec';
import { readHistory } from './history-first-write';

export interface Batch<_V extends Value = Value> {
  /** Canonical change to apply when this batch is consumed. */
  readonly change: DocumentChange;
  /** Effects to emit when this batch is consumed. */
  readonly effects: readonly EditorEffect[];
  /** Selection after the original batch was applied. */
  readonly selectionAfter: Selection;
  /** Additional named root owning `selectionAfter`; omit for the primary root. */
  readonly selectionAfterRoot?: string;
  /** Selection before the original batch was applied. */
  readonly selectionBefore: Selection;
  /** Additional named root owning `selectionBefore`; omit for the primary root. */
  readonly selectionBeforeRoot?: string;
}

/** Undo and redo stacks of inverse document changes. */
export interface History<V extends Value = Value> {
  /** Monotonic revision of the published history value. */
  readonly revision: number;
  readonly redos: ReadonlyArray<Batch<V>>;
  /** Schema identity that owns every persisted change in this history. */
  readonly schema: EditorSchemaIdentity;
  readonly undos: ReadonlyArray<Batch<V>>;
}

export type HistoryJSON = Readonly<{
  redos: readonly unknown[];
  schema: EditorSchemaIdentity;
  undos: readonly unknown[];
  /** 8 for every history this build saves (carrying v4 DocumentChangeJson). */
  version: 8;
}>;

const hasFunctions = (
  value: Record<PropertyKey, unknown>,
  keys: readonly PropertyKey[]
) => keys.every((key) => typeof value[key] === 'function');

const isSelection = (value: unknown): value is Selection =>
  value === null ||
  (SelectionApi.isSelection(value) &&
    (SelectionApi.isNode(value)
      ? value.root !== MAIN_ROOT_KEY
      : RangeApi.isRange(value) &&
        value.anchor.root !== MAIN_ROOT_KEY &&
        value.focus.root !== MAIN_ROOT_KEY));

const isAdditionalRoot = (value: unknown) =>
  value === undefined ||
  (typeof value === 'string' &&
    isDocumentRootKey(value) &&
    value !== MAIN_ROOT_KEY);

const isEffect = (value: unknown): value is EditorEffect =>
  isObject(value) &&
  Object.hasOwn(value, 'value') &&
  isObject(value.type) &&
  typeof value.type.key === 'string' &&
  hasFunctions(value.type, ['invert', 'map']);

const isBatch = (value: unknown): value is Batch =>
  isObject(value) &&
  DocumentChange.isDocumentChange(value.change) &&
  Array.isArray(value.effects) &&
  value.effects.every(isEffect) &&
  isSelection(value.selectionAfter) &&
  isSelection(value.selectionBefore) &&
  isAdditionalRoot(value.selectionAfterRoot) &&
  isAdditionalRoot(value.selectionBeforeRoot);

export const History = {
  /** Check whether a value is an in-memory history object. */
  isHistory(value: unknown): value is History {
    return (
      isObject(value) &&
      Number.isSafeInteger(value.revision) &&
      (value.revision as number) >= 0 &&
      Array.isArray(value.redos) &&
      value.redos.every(isBatch) &&
      isHistorySchemaIdentity(value.schema) &&
      Array.isArray(value.undos) &&
      value.undos.every(isBatch)
    );
  },
  /** Decode and validate history against an editor (or replacement document `options.value`) without installing it. */
  fromJSON<V extends Value>(
    editor: Editor<V>,
    json: unknown,
    options?: Readonly<{ value?: SnapshotInput<V> }>
  ): History<V> {
    return decodeHistoryValue(
      editor,
      json,
      options?.value === undefined ? {} : { value: options.value }
    );
  },
  /** Encode the editor's current history as validated versioned JSON. */
  toJSON<V extends Value>(editor: Editor<V>): HistoryJSON {
    return encodeHistoryValue(editor, readHistory(editor));
  },
};
