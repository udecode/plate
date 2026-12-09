import {
  defineRecordSet,
  type Editor,
  type EditorJsonValue,
  property,
} from '../index';
import type {
  ClauseBindingBase,
  ClauseBindingRecord,
  TemplateValueKind,
} from './types';

const VALID_VALUE_KINDS = new Set<string>([
  'array',
  'boolean',
  'date',
  'json',
  'number',
  'string',
]);

const isValidValueKind = (value: unknown): value is TemplateValueKind =>
  typeof value === 'string' && VALID_VALUE_KINDS.has(value);

const isValidClauseStatus = (
  value: unknown
): value is 'linked' | 'overridden' =>
  value === 'linked' || value === 'overridden';

const isValidClauseBase = (value: unknown): value is EditorJsonValue => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;

  if (typeof rec.version !== 'string' || rec.version.length === 0) return false;
  if (typeof rec.digest !== 'string' || rec.digest.length === 0) return false;
  if (rec.inlineBlocks !== undefined && !Array.isArray(rec.inlineBlocks)) {
    return false;
  }

  return true;
};

const isStringArray = (value: unknown): value is EditorJsonValue =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/**
 * `#1` CRDT record set storing typed document-scoped template variables.
 * Each record ID is the variable's dotted path (for example `client.name`).
 */
export const TEMPLATE_VARIABLE_RECORD_SET = defineRecordSet(
  'template.variable',
  {
    fields: {
      fallback: property.string(),
      format: property.string(),
      key: property.string({ required: true }),
      kind: property.string({
        validate: isValidValueKind,
        validationVersion: 1,
      }),
      readOnly: property.boolean(),
      updatedAt: property.string(),
      value: property.json({ required: true }),
    },
    mutable: true,
    scope: 'document',
  }
);

/**
 * `#1` CRDT record set mapping materialized repeat-instance block IDs to their
 * `(slotId, itemKey, parentInstanceId, initialDigest)` provenance without
 * adding custom properties to arbitrary user block schemas.
 */
export const TEMPLATE_REPEAT_INSTANCE_RECORD_SET = defineRecordSet(
  'template.repeatInstance',
  {
    fields: {
      initialDigest: property.string({ required: true }),
      itemKey: property.string({ required: true }),
      parentInstanceId: property.string(),
      slotId: property.string({ required: true }),
    },
    mutable: true,
    scope: 'document',
  }
);

/**
 * `#1` CRDT record set storing compact clause-library bindings and copy-on-override
 * provenance. `base` is stored as one atomic JSON field so concurrent CRDT merges
 * cannot pair one peer's `v1` blocks with another peer's `v2` digest.
 */
export const TEMPLATE_CLAUSE_BINDING_RECORD_SET = defineRecordSet(
  'template.clauseBinding',
  {
    fields: {
      base: property.json({
        required: true,
        validate: isValidClauseBase,
        validationVersion: 1,
      }),
      blockIds: property.json({
        required: true,
        validate: isStringArray,
        validationVersion: 1,
      }),
      clauseId: property.string({ required: true }),
      idSeed: property.string({ required: true }),
      overriddenAt: property.string(),
      overriddenBy: property.string(),
      rootKey: property.string({ required: true }),
      slotId: property.string({ required: true }),
      sourceDocId: property.string(),
      status: property.string({
        required: true,
        validate: isValidClauseStatus,
        validationVersion: 1,
      }),
    },
    mutable: true,
    scope: 'document',
  }
);

/** Convenience schema `records` map registering all three template `#1` record sets on an editor plugin. */
export const TEMPLATE_RECORD_SETS = Object.freeze({
  [TEMPLATE_CLAUSE_BINDING_RECORD_SET.name]:
    TEMPLATE_CLAUSE_BINDING_RECORD_SET.spec,
  [TEMPLATE_REPEAT_INSTANCE_RECORD_SET.name]:
    TEMPLATE_REPEAT_INSTANCE_RECORD_SET.spec,
  [TEMPLATE_VARIABLE_RECORD_SET.name]: TEMPLATE_VARIABLE_RECORD_SET.spec,
});

/** Stored shape of a materialized repeat instance record. */
export type TemplateRepeatInstanceRecord = Readonly<{
  blockId: string;
  initialDigest: string;
  itemKey: string;
  parentInstanceId?: string;
  slotId: string;
}>;

/** Check whether an editor schema has declared a given template record set. */
export const hasTemplateRecordSet = (
  editor: Editor,
  recordSetName: string
): boolean => {
  try {
    editor.read.records.ids(recordSetName);

    return true;
  } catch {
    return false;
  }
};

/** Read all `#1` document variable records into a flat key -> value map. */
export const readEditorTemplateVariables = (
  editor: Editor
): Record<string, unknown> => {
  const out: Record<string, unknown> = Object.create(null);

  if (!hasTemplateRecordSet(editor, TEMPLATE_VARIABLE_RECORD_SET.name)) {
    return out;
  }

  for (const [id, record] of editor.read.records.entries(
    TEMPLATE_VARIABLE_RECORD_SET
  )) {
    const key =
      typeof record.key === 'string' && record.key.length > 0 ? record.key : id;

    out[key] = record.value;
  }

  return out;
};

/** Read all `#1` repeat instance records keyed by materialized block ID. */
export const readEditorRepeatInstances = (
  editor: Editor
): Map<string, TemplateRepeatInstanceRecord> => {
  const out = new Map<string, TemplateRepeatInstanceRecord>();

  if (!hasTemplateRecordSet(editor, TEMPLATE_REPEAT_INSTANCE_RECORD_SET.name)) {
    return out;
  }

  for (const [blockId, record] of editor.read.records.entries(
    TEMPLATE_REPEAT_INSTANCE_RECORD_SET
  )) {
    out.set(
      blockId,
      Object.freeze({
        blockId,
        initialDigest: record.initialDigest,
        itemKey: record.itemKey,
        ...(record.parentInstanceId !== undefined
          ? { parentInstanceId: record.parentInstanceId }
          : {}),
        slotId: record.slotId,
      })
    );
  }

  return out;
};

/** Read one `#1` clause binding record by `slotId`. */
export const readEditorClauseBinding = (
  editor: Editor,
  slotId: string
): ClauseBindingRecord | undefined => {
  if (!hasTemplateRecordSet(editor, TEMPLATE_CLAUSE_BINDING_RECORD_SET.name)) {
    return undefined;
  }

  const record = editor.read.records.get(
    TEMPLATE_CLAUSE_BINDING_RECORD_SET,
    slotId
  );

  if (!record) return undefined;

  return Object.freeze({
    base: record.base as ClauseBindingBase,
    blockIds: [...(record.blockIds as readonly string[])],
    clauseId: record.clauseId,
    idSeed: record.idSeed,
    ...(record.overriddenAt !== undefined
      ? { overriddenAt: record.overriddenAt }
      : {}),
    ...(record.overriddenBy !== undefined
      ? { overriddenBy: record.overriddenBy }
      : {}),
    rootKey: record.rootKey,
    slotId: record.slotId,
    ...(record.sourceDocId !== undefined
      ? { sourceDocId: record.sourceDocId }
      : {}),
    status: record.status as 'linked' | 'overridden',
  });
};

/** Build a `#1` variable record payload for insertion into `records[TEMPLATE_VARIABLE_RECORD_SET.name]`. */
export const buildVariableRecordPayload = (
  key: string,
  value: EditorJsonValue,
  options?: Readonly<{
    fallback?: string;
    format?: string;
    kind?: TemplateValueKind;
    readOnly?: boolean;
    updatedAt?: string;
  }>
): {
  fallback?: string;
  format?: string;
  key: string;
  kind?: TemplateValueKind;
  readOnly?: boolean;
  updatedAt?: string;
  value: EditorJsonValue;
} => ({
  key,
  value,
  ...(options?.kind !== undefined ? { kind: options.kind } : {}),
  ...(options?.format !== undefined ? { format: options.format } : {}),
  ...(options?.fallback !== undefined ? { fallback: options.fallback } : {}),
  ...(options?.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
  ...(options?.updatedAt !== undefined ? { updatedAt: options.updatedAt } : {}),
});
