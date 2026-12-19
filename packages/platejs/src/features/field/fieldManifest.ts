import type { Descendant, DocumentValue } from '../../core';
import { readFields } from './applyFieldValues';
import { sameFieldCondition } from './fieldRules.internal';
import type {
  FieldManifestEntry,
  FieldPreservationViolation,
} from './fieldTypes';

const sameOptionValues = (
  left: readonly string[],
  right: readonly string[]
): boolean => {
  if (left.length !== right.length) return false;

  const rightSet = new Set(right);

  return left.every((value) => rightSet.has(value));
};

/** Extracts a deduplicated manifest of all fields declared in a document. */
export function extractFieldManifest(
  document: DocumentValue | readonly Descendant[],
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

/** Verifies that existing field IDs and schemas are preserved across document edits. */
export function assertPreservedFieldIds(
  before: DocumentValue | readonly Descendant[],
  after: DocumentValue | readonly Descendant[],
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
