import type { EditorDocumentValue, Value } from '../../../facade';
import { readFields } from './applyFieldValues';
import type { FieldCondition, FieldKind } from './BaseFieldPlugin';
import { sameFieldCondition } from './fieldRules.internal';

/**
 * Structural metadata for one field in a saved document, used to verify that
 * prose or translation edits keep field identity and contract intact.
 */
export type FieldManifestEntry = Readonly<{
  condition?: FieldCondition;
  fieldId: string;
  kind: FieldKind;
  label: string;
  name?: string;
  optionValues?: readonly string[];
  required?: boolean;
  role: string;
}>;

/**
 * One structural mismatch found by `assertPreservedFieldIds` between a
 * document before and after an edit.
 */
export type FieldPreservationViolation =
  | Readonly<{
      code: 'added-field';
      fieldId: string;
      kind: FieldKind;
      label: string;
      role: string;
    }>
  | Readonly<{
      after: FieldCondition | undefined;
      before: FieldCondition | undefined;
      code: 'condition-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: FieldKind;
      before: FieldKind;
      code: 'kind-changed';
      fieldId: string;
    }>
  | Readonly<{
      code: 'missing-field';
      fieldId: string;
      kind: FieldKind;
      label: string;
      role: string;
    }>
  | Readonly<{
      after: string | undefined;
      before: string | undefined;
      code: 'name-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: readonly string[];
      before: readonly string[];
      code: 'option-values-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: boolean;
      before: boolean;
      code: 'required-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: string;
      before: string;
      code: 'role-changed';
      fieldId: string;
    }>;

const sameOptionValues = (
  left: readonly string[],
  right: readonly string[]
): boolean => {
  if (left.length !== right.length) return false;

  const rightSet = new Set(right);

  return left.every((value) => rightSet.has(value));
};

/**
 * Extract each well-formed field's structural manifest entry from a saved
 * document or `Value` in document order, keeping the first occurrence of each
 * `fieldId`. `options.type` names the field element's type when renamed with
 * `schema.override`.
 */
export function extractFieldManifest(
  document: EditorDocumentValue | Value,
  options?: Readonly<{ type?: string }>
): readonly FieldManifestEntry[] {
  const fields = readFields(document, options);
  const seen = new Set<string>();
  const entries: FieldManifestEntry[] = [];

  for (const { fieldId, node } of fields) {
    if (seen.has(fieldId)) continue;
    seen.add(fieldId);

    entries.push({
      ...(node.condition === undefined ? {} : { condition: node.condition }),
      fieldId,
      kind: node.kind,
      label: node.label,
      ...(node.name === undefined ? {} : { name: node.name }),
      ...(node.options === undefined
        ? {}
        : { optionValues: node.options.map((option) => option.value) }),
      ...(node.required === undefined ? {} : { required: node.required }),
      role: node.role,
    });
  }

  return entries;
}

/**
 * Check that every field present in `before` (except any listed in
 * `options.allowRemovedFieldIds`) still exists in `after` with the same
 * `fieldId`, `kind`, `role`, `required` flag, `name`, option `value`s and
 * equivalent `condition`. Field `label` and option `label` rewrites are
 * allowed. Set `options.allowAdded: false` to also reject newly added fields.
 */
export function assertPreservedFieldIds(
  before: EditorDocumentValue | Value,
  after: EditorDocumentValue | Value,
  options?: Readonly<{
    allowAdded?: boolean;
    allowRemovedFieldIds?: readonly string[];
    type?: string;
  }>
):
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; violations: readonly FieldPreservationViolation[] }> {
  const typeOption =
    options?.type === undefined ? undefined : { type: options.type };
  const beforeEntries = extractFieldManifest(before, typeOption);
  const afterEntries = extractFieldManifest(after, typeOption);
  const allowAdded = options?.allowAdded ?? true;
  const allowRemoved = new Set(options?.allowRemovedFieldIds);
  const beforeById = new Map(
    beforeEntries.map((entry) => [entry.fieldId, entry])
  );
  const afterById = new Map(
    afterEntries.map((entry) => [entry.fieldId, entry])
  );
  const violations: FieldPreservationViolation[] = [];

  for (const beforeEntry of beforeEntries) {
    const { fieldId } = beforeEntry;
    const afterEntry = afterById.get(fieldId);

    if (!afterEntry) {
      if (!allowRemoved.has(fieldId)) {
        violations.push({
          code: 'missing-field',
          fieldId,
          kind: beforeEntry.kind,
          label: beforeEntry.label,
          role: beforeEntry.role,
        });
      }
      continue;
    }

    if (beforeEntry.kind !== afterEntry.kind) {
      violations.push({
        after: afterEntry.kind,
        before: beforeEntry.kind,
        code: 'kind-changed',
        fieldId,
      });
    }
    if (beforeEntry.role !== afterEntry.role) {
      violations.push({
        after: afterEntry.role,
        before: beforeEntry.role,
        code: 'role-changed',
        fieldId,
      });
    }

    const beforeRequired = Boolean(beforeEntry.required);
    const afterRequired = Boolean(afterEntry.required);

    if (beforeRequired !== afterRequired) {
      violations.push({
        after: afterRequired,
        before: beforeRequired,
        code: 'required-changed',
        fieldId,
      });
    }
    if (beforeEntry.name !== afterEntry.name) {
      violations.push({
        after: afterEntry.name,
        before: beforeEntry.name,
        code: 'name-changed',
        fieldId,
      });
    }

    const beforeOptions = beforeEntry.optionValues ?? [];
    const afterOptions = afterEntry.optionValues ?? [];

    if (!sameOptionValues(beforeOptions, afterOptions)) {
      violations.push({
        after: afterOptions,
        before: beforeOptions,
        code: 'option-values-changed',
        fieldId,
      });
    }
    if (!sameFieldCondition(beforeEntry.condition, afterEntry.condition)) {
      violations.push({
        after: afterEntry.condition,
        before: beforeEntry.condition,
        code: 'condition-changed',
        fieldId,
      });
    }
  }

  if (!allowAdded) {
    for (const afterEntry of afterEntries) {
      if (!beforeById.has(afterEntry.fieldId)) {
        violations.push({
          code: 'added-field',
          fieldId: afterEntry.fieldId,
          kind: afterEntry.kind,
          label: afterEntry.label,
          role: afterEntry.role,
        });
      }
    }
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}
