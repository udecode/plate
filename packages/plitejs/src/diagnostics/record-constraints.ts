import { getCompiledEditorSchema } from '../core/plugin-registry';
import type {
  Editor,
  EditorJsonObject,
  RecordConstraintViolation,
  RecordConstraintViolationFilter,
} from '../index';
import type {
  DiagnosticAction,
  DiagnosticActionApplyContext,
  DiagnosticAnalyzer,
  DiagnosticInput,
  DiagnosticSeverity,
  DocumentAnalyzerContext,
} from './types';

/** Configuration options for `createRecordConstraintsAnalyzer`. */
export type RecordConstraintsAnalyzerOptions = Readonly<{
  filter?: RecordConstraintViolationFilter;
  id?: string;
  owner?: string;
  severity?:
    | DiagnosticSeverity
    | Readonly<
        Partial<Record<RecordConstraintViolation['kind'], DiagnosticSeverity>>
      >;
  source?: string;
}>;

const readStringField = (
  data: EditorJsonObject | undefined,
  key: string
): string | null => {
  const value = data?.[key];

  return typeof value === 'string' ? value : null;
};

const applyClearBrokenReference = ({
  diagnostic,
  tx,
}: DiagnosticActionApplyContext): boolean => {
  const recordSet = readStringField(diagnostic.data, 'recordSet');
  const recordId = readStringField(diagnostic.data, 'recordId');
  const field = readStringField(diagnostic.data, 'field');
  const constraint = readStringField(diagnostic.data, 'constraint');
  const missingTargetId = readStringField(diagnostic.data, 'missingTargetId');
  const targetRecordSet = readStringField(diagnostic.data, 'targetRecordSet');

  if (
    !recordSet ||
    !recordId ||
    !field ||
    !constraint ||
    !missingTargetId ||
    !targetRecordSet
  ) {
    return false;
  }

  // Re-verify inside the active transaction that the exact FK violation still holds.
  const currentViolations = tx.records.violations({
    constraint,
    kind: 'foreign-key',
    recordId,
    recordSet,
  });
  const stillBroken = currentViolations.some(
    (v) =>
      v.kind === 'foreign-key' &&
      v.field === field &&
      v.missingTargetId === missingTargetId &&
      v.targetRecordSet === targetRecordSet
  );

  if (!stillBroken) return false;

  const record = tx.records.get(recordSet, recordId);

  if (!record || !Object.hasOwn(record, field)) return false;

  const value = record[field];

  if (Array.isArray(value)) {
    if (!value.includes(missingTargetId)) return false;
    tx.records.patch(recordSet, recordId, {
      remove: { [field]: [missingTargetId] },
    });

    return true;
  }

  if (value === missingTargetId) {
    tx.records.patch(recordSet, recordId, { unset: [field] });

    return true;
  }

  return false;
};

const applyDropViolatingRecord = ({
  diagnostic,
  tx,
}: DiagnosticActionApplyContext): boolean => {
  const recordSet = readStringField(diagnostic.data, 'recordSet');
  const recordId = readStringField(diagnostic.data, 'recordId');
  const field = readStringField(diagnostic.data, 'field');
  const constraint = readStringField(diagnostic.data, 'constraint');
  const missingTargetId = readStringField(diagnostic.data, 'missingTargetId');
  const targetRecordSet = readStringField(diagnostic.data, 'targetRecordSet');

  if (
    !recordSet ||
    !recordId ||
    !field ||
    !constraint ||
    !missingTargetId ||
    !targetRecordSet
  ) {
    return false;
  }

  const stillBroken = tx.records
    .violations({
      constraint,
      kind: 'foreign-key',
      recordId,
      recordSet,
    })
    .some(
      (v) =>
        v.kind === 'foreign-key' &&
        v.field === field &&
        v.missingTargetId === missingTargetId &&
        v.targetRecordSet === targetRecordSet
    );

  if (!stillBroken || !tx.records.has(recordSet, recordId)) return false;

  tx.records.drop(recordSet, recordId);

  return true;
};

const applyDropDuplicateRecord = ({
  diagnostic,
  tx,
}: DiagnosticActionApplyContext): boolean => {
  const recordSet = readStringField(diagnostic.data, 'recordSet');
  const recordId = readStringField(diagnostic.data, 'recordId');
  const constraint = readStringField(diagnostic.data, 'constraint');
  const tupleKey = readStringField(diagnostic.data, 'tupleKey');

  if (!recordSet || !recordId || !constraint || !tupleKey) {
    return false;
  }

  const stillColliding = tx.records
    .violations({
      constraint,
      kind: 'unique',
      recordId,
      recordSet,
    })
    .some(
      (v) =>
        v.kind === 'unique' &&
        v.tupleKey === tupleKey &&
        v.recordIds.length >= 2 &&
        v.recordIds.includes(recordId)
    );

  if (!stillColliding || !tx.records.has(recordSet, recordId)) return false;

  tx.records.drop(recordSet, recordId);

  return true;
};

const canClearReferenceField = (
  editor: Editor,
  recordSet: string,
  recordId: string,
  field: string
): boolean => {
  const compiled = getCompiledEditorSchema(editor);
  const spec = compiled?.recordSets.get(recordSet);

  if (!spec?.mutable) return false;

  const fk = spec.constraints?.foreignKeys.find(
    (entry) => entry.field === field
  );

  if (fk?.fieldKind === 'set') return true;

  const baseDesc = spec.fields?.get(field)?.descriptor;

  if (baseDesc?.kind === 'set') return true;
  if (baseDesc?.required) return false;

  if (spec.mixins) {
    for (const mixinFields of spec.mixins.values()) {
      const desc = mixinFields.get(field)?.descriptor;

      if (desc?.kind === 'set') return true;
      if (desc?.required) return false;
    }
  }

  const current = editor.read.records.get(recordSet, recordId);

  if (!current || !Object.hasOwn(current, field)) return false;

  return true;
};

const severityForKind = (
  option: RecordConstraintsAnalyzerOptions['severity'],
  kind: RecordConstraintViolation['kind']
): DiagnosticSeverity => {
  if (option === undefined) return 'error';
  if (typeof option === 'string') return option;

  return option[kind] ?? 'error';
};

const violationsSnapshotKey = (
  violations: readonly RecordConstraintViolation[]
): string =>
  violations
    .map((v) => {
      switch (v.kind) {
        case 'foreign-key': {
          return `fk\u0001${v.recordSet}\u0001${v.recordId}\u0001${v.constraint}\u0001${v.field}\u0001${v.targetRecordSet}\u0001${v.missingTargetId}`;
        }
        case 'unique': {
          return `u\u0001${v.recordSet}\u0001${v.constraint}\u0001${v.tupleKey}\u0001${v.recordIds.join(',')}`;
        }
        case 'check': {
          return `c\u0001${v.recordSet}\u0001${v.recordId}\u0001${v.constraint}\u0001${v.message}`;
        }
        default: {
          return '';
        }
      }
    })
    .join('\u0002');

type CachedAnalyzerResult = Readonly<{
  inputs: readonly DiagnosticInput[];
  violationsKey: string;
}>;

/**
 * Create a document-scoped `DiagnosticAnalyzer` that surfaces relational
 * record constraint violations (`foreignKeys`, `unique`, `checks`) as
 * `kind: 'record'` diagnostics with verified transactional quick-fixes.
 */
export const createRecordConstraintsAnalyzer = (
  options?: RecordConstraintsAnalyzerOptions
): DiagnosticAnalyzer => {
  const owner = options?.owner ?? 'record-constraints';
  const id = options?.id ?? 'record-constraints';
  const source = options?.source ?? 'record-constraints';
  const cacheByEditor = new WeakMap<
    Editor,
    Map<string, CachedAnalyzerResult>
  >();

  return Object.freeze({
    check: (context: DocumentAnalyzerContext) => {
      const { changed, docId, editor } = context;
      let byDoc = cacheByEditor.get(editor);

      if (!byDoc) {
        byDoc = new Map();
        cacheByEditor.set(editor, byDoc);
      }

      const cached = byDoc.get(docId);

      // Non-record commits reuse the exact cached diagnostic array so text/node
      // edits never wipe record constraint diagnostics or churn store IDs.
      if (
        cached &&
        changed !== undefined &&
        !changed.hasAny('records') &&
        !changed.has('replace')
      ) {
        return cached.inputs;
      }

      const violations = editor.read.records.violations(options?.filter);
      const nextKey = violationsSnapshotKey(violations);

      if (cached && cached.violationsKey === nextKey) {
        return cached.inputs;
      }

      const inputs: DiagnosticInput[] = [];

      for (const violation of violations) {
        switch (violation.kind) {
          case 'foreign-key': {
            const actions: DiagnosticAction[] = [];

            if (
              canClearReferenceField(
                editor,
                violation.recordSet,
                violation.recordId,
                violation.field
              )
            ) {
              actions.push(
                Object.freeze({
                  edit: Object.freeze({
                    apply: applyClearBrokenReference,
                    kind: 'custom' as const,
                  }),
                  id: 'clear-reference',
                  isPreferred: true,
                  kind: 'quickfix' as const,
                  title: `Clear broken reference in "${violation.field}"`,
                })
              );
            }

            actions.push(
              Object.freeze({
                edit: Object.freeze({
                  apply: applyDropViolatingRecord,
                  kind: 'custom' as const,
                }),
                id: 'drop-record',
                isPreferred: false,
                kind: 'quickfix' as const,
                title: `Drop record "${violation.recordId}"`,
              })
            );

            inputs.push(
              Object.freeze({
                actions: Object.freeze(actions),
                code: 'record-constraint/foreign-key',
                data: Object.freeze({
                  constraint: violation.constraint,
                  field: violation.field,
                  kind: 'foreign-key',
                  missingTargetId: violation.missingTargetId,
                  recordId: violation.recordId,
                  recordSet: violation.recordSet,
                  targetRecordSet: violation.targetRecordSet,
                }),
                message: violation.message,
                severity: severityForKind(options?.severity, 'foreign-key'),
                source,
                target: Object.freeze({
                  field: violation.field,
                  kind: 'record' as const,
                  recordId: violation.recordId,
                  recordSet: violation.recordSet,
                }),
              })
            );
            break;
          }

          case 'unique': {
            const singleField =
              violation.fields.length === 1 ? violation.fields[0] : undefined;

            for (const recordId of violation.recordIds) {
              inputs.push(
                Object.freeze({
                  actions: Object.freeze([
                    Object.freeze({
                      edit: Object.freeze({
                        apply: applyDropDuplicateRecord,
                        kind: 'custom' as const,
                      }),
                      id: 'drop-duplicate',
                      isPreferred: false,
                      kind: 'quickfix' as const,
                      title: `Drop duplicate record "${recordId}"`,
                    }),
                  ]),
                  code: 'record-constraint/unique',
                  data: Object.freeze({
                    constraint: violation.constraint,
                    fields: Object.freeze([...violation.fields]),
                    kind: 'unique',
                    recordId,
                    recordIds: Object.freeze([...violation.recordIds]),
                    recordSet: violation.recordSet,
                    tupleKey: violation.tupleKey,
                  }),
                  message: violation.message,
                  severity: severityForKind(options?.severity, 'unique'),
                  source,
                  target: Object.freeze({
                    ...(singleField !== undefined
                      ? { field: singleField }
                      : {}),
                    kind: 'record' as const,
                    recordId,
                    recordSet: violation.recordSet,
                  }),
                })
              );
            }
            break;
          }

          case 'check': {
            const singleField =
              violation.fields?.length === 1 ? violation.fields[0] : undefined;

            inputs.push(
              Object.freeze({
                actions: Object.freeze([]),
                code: 'record-constraint/check',
                data: Object.freeze({
                  constraint: violation.constraint,
                  ...(violation.fields
                    ? { fields: Object.freeze([...violation.fields]) }
                    : {}),
                  kind: 'check',
                  recordId: violation.recordId,
                  recordSet: violation.recordSet,
                }),
                message: violation.message,
                severity: severityForKind(options?.severity, 'check'),
                source,
                target: Object.freeze({
                  ...(singleField !== undefined ? { field: singleField } : {}),
                  kind: 'record' as const,
                  recordId: violation.recordId,
                  recordSet: violation.recordSet,
                }),
              })
            );
            break;
          }
        }
      }

      const frozen = Object.freeze(inputs);

      byDoc.set(
        docId,
        Object.freeze({ inputs: frozen, violationsKey: nextKey })
      );

      return frozen;
    },
    id,
    owner,
    scope: 'document' as const,
  });
};
