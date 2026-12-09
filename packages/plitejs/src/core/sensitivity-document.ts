import type { EditorDocumentValue } from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import type { Descendant } from '../interfaces/node';
import type { SchemaRecordField, SchemaRecordSet } from '../interfaces/schema';
import { TextApi } from '../interfaces/text';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type DocumentSensitivitySummary,
  type ReadDocumentSensitivityOptions,
  type SchemaSensitivitySource,
  type SensitivityLabel,
  type SensitivityLattice,
} from './sensitivity';

/**
 * Safely extract a sensitivity label, failing closed to `lattice.top` when a
 * present label property is malformed or unknown to `lattice`.
 */
export const readExplicitSensitivityLabelFailClosed = (
  target: unknown,
  lattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE,
  labelProperty = DEFAULT_SENSITIVITY_PROPERTY
): SensitivityLabel | undefined => {
  if (typeof target !== 'object' || target === null) return undefined;
  const raw = (target as Readonly<Record<string, unknown>>)[labelProperty];

  if (raw === undefined || raw === null) return undefined;
  try {
    if (typeof raw === 'string') {
      return lattice.normalize({ level: raw });
    }

    return lattice.normalize(raw);
  } catch {
    return lattice.top;
  }
};

/**
 * Compute the effective sensitivity of a node subtree by joining its own label
 * with every descendant element and text leaf mark (failing closed on malformed labels).
 */
export const computeNodeSubtreeSensitivity = (
  node: Descendant,
  lattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE,
  labelProperty = DEFAULT_SENSITIVITY_PROPERTY
): SensitivityLabel => {
  let acc =
    readExplicitSensitivityLabelFailClosed(node, lattice, labelProperty) ??
    lattice.bottom;

  if (ElementApi.isElement(node)) {
    for (const child of node.children) {
      acc = lattice.join(
        acc,
        computeNodeSubtreeSensitivity(child, lattice, labelProperty)
      );
    }
  }

  return acc;
};

/**
 * Compute the structural (non-text-leaf) sensitivity of an element subtree.
 * Used by `createSensitivityLens` so a block whose own label and nested child
 * elements are within clearance can stay visible while higher-sensitivity text
 * leaf marks are masked via `text.mask`.
 */
export const computeElementStructuralSensitivity = (
  element: Element,
  lattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE,
  labelProperty = DEFAULT_SENSITIVITY_PROPERTY
): SensitivityLabel => {
  let acc =
    readExplicitSensitivityLabelFailClosed(element, lattice, labelProperty) ??
    lattice.bottom;

  for (const child of element.children) {
    if (ElementApi.isElement(child)) {
      acc = lattice.join(
        acc,
        computeNodeSubtreeSensitivity(child, lattice, labelProperty)
      );
    }
  }

  return acc;
};

/** Extract static field sensitivity ACLs from either a source `EditorSchema` or compiled schema view. */
export const readSchemaRecordFieldSensitivities = (
  schema: SchemaSensitivitySource | null | undefined,
  setName: string,
  lattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE
): ReadonlyMap<string, SensitivityLabel> => {
  const result = new Map<string, SensitivityLabel>();

  if (!schema) return result;

  if ('recordSets' in schema && schema.recordSets instanceof Map) {
    const compiled = schema.recordSets.get(setName);

    if (!compiled) return result;
    const absorb = (
      fields:
        | ReadonlyMap<
            string,
            Readonly<{ acl?: Readonly<{ sensitivity?: SensitivityLabel }> }>
          >
        | undefined
    ) => {
      if (!fields) return;
      for (const [fieldKey, fieldDef] of fields) {
        if (!fieldDef.acl?.sensitivity) continue;
        const next = lattice.normalize(fieldDef.acl.sensitivity);
        const prev = result.get(fieldKey);

        result.set(fieldKey, prev ? lattice.join(prev, next) : next);
      }
    };

    absorb(compiled.fields);
    if (compiled.mixins) {
      for (const mixinFields of compiled.mixins.values()) absorb(mixinFields);
    }

    return result;
  }

  const sourceRecords = 'records' in schema ? schema.records : undefined;

  if (!sourceRecords) return result;

  const findSourceSet = (): SchemaRecordSet | undefined => {
    if (Array.isArray(sourceRecords)) {
      for (const entry of sourceRecords) {
        if (
          entry &&
          typeof entry === 'object' &&
          'name' in entry &&
          entry.name === setName
        ) {
          return entry.spec;
        }
      }

      return undefined;
    }

    return (sourceRecords as Readonly<Record<string, SchemaRecordSet>>)[
      setName
    ];
  };

  const setSpec = findSourceSet();

  if (!setSpec) return result;

  const absorbRecord = (
    fields: Readonly<Record<string, SchemaRecordField>> | undefined
  ) => {
    if (!fields) return;
    for (const [fieldKey, rawField] of Object.entries(fields)) {
      if (
        typeof rawField === 'object' &&
        rawField !== null &&
        'acl' in rawField &&
        rawField.acl?.sensitivity
      ) {
        const next = lattice.normalize(rawField.acl.sensitivity);
        const prev = result.get(fieldKey);

        result.set(fieldKey, prev ? lattice.join(prev, next) : next);
      }
    }
  };

  absorbRecord(setSpec.fields);
  if (setSpec.mixins) {
    for (const mixinFields of Object.values(setSpec.mixins)) {
      absorbRecord(mixinFields);
    }
  }

  return result;
};

/** Compute effective sensitivity of one `#1` record (joining row label + populated fields' schema ACL floors). */
export const computeRecordSensitivity = (
  record: Readonly<Record<string, unknown>>,
  fieldFloors: ReadonlyMap<string, SensitivityLabel>,
  lattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE,
  labelProperty = DEFAULT_SENSITIVITY_PROPERTY
): SensitivityLabel => {
  let acc =
    readExplicitSensitivityLabelFailClosed(record, lattice, labelProperty) ??
    lattice.bottom;

  for (const [fieldKey, fieldValue] of Object.entries(record)) {
    if (fieldValue === undefined) continue;
    const floor = fieldFloors.get(fieldKey);

    if (floor) acc = lattice.join(acc, floor);
  }

  return acc;
};

/**
 * Compute monotonic effective sensitivity across all roots, blocks, text marks,
 * and `#1` records in a document.
 */
export const readDocumentSensitivity = (
  document: Pick<EditorDocumentValue, 'children' | 'records' | 'roots'> &
    Readonly<{ meta?: Readonly<Record<string, unknown>> }>,
  options: ReadDocumentSensitivityOptions = {}
): DocumentSensitivitySummary => {
  const lattice = options.lattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const labelProperty = options.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const byBlockId = new Map<string, SensitivityLabel>();
  const byRecord = new Map<string, Map<string, SensitivityLabel>>();

  let maxLabel =
    readExplicitSensitivityLabelFailClosed(
      document.meta,
      lattice,
      labelProperty
    ) ?? lattice.bottom;

  const visitTree = (
    nodes: readonly Descendant[],
    inherited: SensitivityLabel
  ): void => {
    for (const node of nodes) {
      if (TextApi.isText(node)) {
        const leafLabel = lattice.join(
          inherited,
          readExplicitSensitivityLabelFailClosed(
            node,
            lattice,
            labelProperty
          ) ?? lattice.bottom
        );

        maxLabel = lattice.join(maxLabel, leafLabel);
        continue;
      }

      if (ElementApi.isElement(node)) {
        const ownLabel = lattice.join(
          inherited,
          readExplicitSensitivityLabelFailClosed(
            node,
            lattice,
            labelProperty
          ) ?? lattice.bottom
        );
        const subtreeLabel = lattice.join(
          ownLabel,
          computeNodeSubtreeSensitivity(node, lattice, labelProperty)
        );

        maxLabel = lattice.join(maxLabel, subtreeLabel);
        const { id } = node as Readonly<{ id?: unknown }>;

        if (typeof id === 'string' && id.length > 0) {
          const prev = byBlockId.get(id);

          byBlockId.set(
            id,
            prev ? lattice.join(prev, subtreeLabel) : subtreeLabel
          );
        }
        visitTree(node.children, ownLabel);
      }
    }
  };

  visitTree(document.children, maxLabel);

  if (document.roots) {
    for (const rootChildren of Object.values(document.roots)) {
      visitTree(rootChildren, lattice.bottom);
    }
  }

  if (document.records) {
    for (const [setName, recordsById] of Object.entries(document.records)) {
      const fieldFloors = readSchemaRecordFieldSensitivities(
        options.schema,
        setName,
        lattice
      );
      const setMap = new Map<string, SensitivityLabel>();

      for (const [recordId, record] of Object.entries(recordsById)) {
        if (!record || typeof record !== 'object') continue;
        const label = computeRecordSensitivity(
          record,
          fieldFloors,
          lattice,
          labelProperty
        );

        setMap.set(recordId, label);
        maxLabel = lattice.join(maxLabel, label);
      }
      if (setMap.size > 0) {
        byRecord.set(setName, setMap);
      }
    }
  }

  return Object.freeze({
    byBlockId,
    byRecord,
    maxLabel,
  });
};
