import type { AnyEditor } from '../interfaces/editor';
import type { EditorSchemaUnknownPolicy } from '../interfaces/schema';
import { gridSchemaSpecOf } from './change/v4/grid';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './change/v4/types';
import { getCompiledEditorSchema } from './plugin-registry';
import {
  canonicalCompiledRecordSet,
  isNonPlainRecordSet,
} from './record-schema';
import type {
  CompiledEditorSchema,
  CompiledSchemaProperty,
} from './schema-compiler';
import { canonicalJson } from './schema-compiler/canonical';
import { readSchemaIdentity } from './schema-compiler/fingerprint';
import { canonicalDescriptor } from './schema-compiler/properties';
import type { CompiledSchemaContentProgram } from './schema-compiler/types';
import { sha256HexSync } from './sha256';

/** Raised whenever either end changes how it rebases or judges a batch. */
export const SYNC_RULES = 12;

/** Prefix marking contract-projected v4 sync wire fingerprints. */
export const SYNC_WIRE_PREFIX = 'v4:';

/** Prefix marking contract-projected v4 LocalOplog compatibility fingerprints. */
const LOCAL_OPLOG_WIRE_PREFIX = 'v4-oplog:';

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const canonicalPropertyKey = (key: CompiledSchemaProperty['key']): unknown =>
  typeof key === 'string' ? key : canonicalJson(key);

const projectGridContract = (compiled: CompiledEditorSchema) => {
  const spec = gridSchemaSpecOf(compiled);

  if (!spec) return null;

  return {
    cells: [...spec.cells.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([type, cell]) => [
        type,
        {
          columnSpanKey: cell.columnSpanKey,
          rowSpanKey: cell.rowSpanKey,
        },
      ]),
    grids: [...spec.grids.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([type, grid]) => [
        type,
        {
          columnSizesKey: grid.columnSizesKey,
          defaultRowTemplate: canonicalJson(grid.defaultRowTemplate),
        },
      ]),
    rows: [...spec.rows.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([type, row]) => [
        type,
        {
          defaultCellTemplate: canonicalJson(row.defaultCellTemplate),
        },
      ]),
  };
};

const projectSetValuedContract = (compiled: CompiledEditorSchema) =>
  [...compiled.properties.byId.values()]
    .filter((property) => property.merge === 'set')
    .map((property) =>
      canonicalJson({
        descriptor: canonicalDescriptor(property.descriptor),
        key: canonicalPropertyKey(property.key),
        placement: property.placement,
        target: property.target,
      })
    )
    .sort((left, right) =>
      compareStrings(JSON.stringify(left), JSON.stringify(right))
    );

const projectEmptyTextKeptContract = (compiled: CompiledEditorSchema) =>
  [...compiled.properties.byId.values()]
    .filter((property) => {
      if (property.placement !== 'text') return false;
      const { descriptor } = property;

      return (
        property.role === 'metadata' ||
        descriptor.required ||
        descriptor.generate !== undefined ||
        Object.hasOwn(descriptor, 'default')
      );
    })
    .map((property) => {
      const { descriptor } = property;

      return canonicalJson({
        ...(Object.hasOwn(descriptor, 'default')
          ? { default: descriptor.default }
          : {}),
        descriptor: canonicalDescriptor(descriptor),
        generated: descriptor.generate !== undefined,
        key: canonicalPropertyKey(property.key),
        required: Boolean(descriptor.required),
        role: property.role,
        target: property.target,
      });
    })
    .sort((left, right) =>
      compareStrings(JSON.stringify(left), JSON.stringify(right))
    );

const projectLifecycleContract = (compiled: CompiledEditorSchema) =>
  [...compiled.properties.byId.values()]
    .filter((property) => {
      const { descriptor, lifecycle } = property;

      return (
        lifecycle.unique === true ||
        descriptor.required ||
        descriptor.generate !== undefined ||
        (Object.hasOwn(descriptor, 'default') && !descriptor.omitDefault) ||
        lifecycle.split === 'drop' ||
        lifecycle.copy === 'drop'
      );
    })
    .map((property) => {
      const { descriptor, lifecycle } = property;
      const materializedDefault =
        Object.hasOwn(descriptor, 'default') && !descriptor.omitDefault;

      return canonicalJson({
        copy: lifecycle.copy,
        ...(materializedDefault ? { default: descriptor.default } : {}),
        descriptor: canonicalDescriptor(descriptor),
        generated: descriptor.generate !== undefined,
        key: canonicalPropertyKey(property.key),
        omitDefault: Boolean(descriptor.omitDefault),
        placement: property.placement,
        required: Boolean(descriptor.required),
        split: lifecycle.split,
        target: property.target,
        unique: Boolean(lifecycle.unique),
      });
    })
    .sort((left, right) =>
      compareStrings(JSON.stringify(left), JSON.stringify(right))
    );

const projectContentProgramForWire = (
  program: CompiledSchemaContentProgram
): unknown => ({
  ...(program.allowsUnknownElements
    ? {}
    : {
        allowedElementTypes: [...program.allowedElementTypes].sort(
          compareStrings
        ),
      }),
  allowsText: program.allowsText,
  allowsUnknownElements: program.allowsUnknownElements,
  max: program.max,
  min: program.min,
  ...(program.prefix !== undefined ? { prefix: program.prefix } : {}),
  ...(program.remainder !== undefined
    ? { remainder: projectContentProgramForWire(program.remainder) }
    : {}),
});

const projectContentRootsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.elements.byType.entries()]
    .filter(([, element]) => element.contentRoots.size > 0)
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([type, element]) => [
      type,
      [...element.contentRoots.entries()]
        .sort(([left], [right]) => compareStrings(left, right))
        .map(([slot, root]) => [
          slot,
          canonicalJson({
            content: projectContentProgramForWire(root.content),
            ownership: root.ownership,
            ...(root.structure !== undefined
              ? { structure: root.structure }
              : {}),
          }),
        ]),
    ]);

const projectContentMarksDisabledContract = (compiled: CompiledEditorSchema) =>
  [...compiled.elements.byType.entries()]
    .filter(([, element]) => !element.behavior.contentMarks)
    .map(([type]) => type)
    .sort(compareStrings);

const projectClosedElementsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.elements.byType.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .flatMap(([type, element]) => {
      if (
        element.behavior.void ||
        element.content === null ||
        element.content.allowsUnknownElements
      ) {
        return [];
      }

      return [
        [
          type,
          canonicalJson(projectContentProgramForWire(element.content)),
        ] as const,
      ];
    });

const projectNamedRootsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.roots.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([name, root]) => [
      name,
      canonicalJson(projectContentProgramForWire(root.content)),
    ]);

const projectNonPlainRecordsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.recordSets.entries()]
    .filter(
      ([name, spec]) =>
        spec.scope !== 'session' && isNonPlainRecordSet(name, spec)
    )
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([name, spec]) => [
      name,
      canonicalJson(canonicalCompiledRecordSet(spec)),
    ]);

const projectAuthoredContract = (compiled: CompiledEditorSchema) => {
  const authoredSets = [...compiled.recordSets.keys()]
    .filter((name) => name.startsWith('authored-'))
    .sort(compareStrings);
  const authoredProps = [...compiled.properties.byId.values()]
    .flatMap((property) => {
      const { key } = property;

      if (
        typeof key === 'string' &&
        (key === 'authored' || key.startsWith('authored-'))
      ) {
        return [`${property.placement}:${key}`];
      }

      return [];
    })
    .sort(compareStrings);

  return {
    properties: authoredProps,
    recordSets: authoredSets,
  };
};

export type SyncWireContract =
  | Readonly<{
      fullFingerprint: string;
      protocol: 4;
      rules: number;
      unknown: 'preserve' | 'reject';
    }>
  | Readonly<{
      authored: ReturnType<typeof projectAuthoredContract>;
      closedElements: ReturnType<typeof projectClosedElementsContract>;
      contentMarksDisabled: ReturnType<
        typeof projectContentMarksDisabledContract
      >;
      contentRoots: ReturnType<typeof projectContentRootsContract>;
      emptyTextKept: ReturnType<typeof projectEmptyTextKeptContract>;
      grid: ReturnType<typeof projectGridContract>;
      lifecycle: ReturnType<typeof projectLifecycleContract>;
      lineage: Readonly<{ id: string; version: number }> | null;
      primaryRoot: ReturnType<typeof canonicalJson>;
      protocol: 4;
      records: ReturnType<typeof projectNonPlainRecordsContract>;
      roots: ReturnType<typeof projectNamedRootsContract>;
      rules: number;
      setValued: ReturnType<typeof projectSetValuedContract>;
      unknown: 'preserve-remote';
    }>;

/**
 * Computes the exact full-schema SHA-256 wire fingerprint (used by `worker/`
 * transport parity, strict `unknown: 'reject'` / legacy `'preserve'` peers, and
 * `LocalOplog` legacy compatibility).
 *
 * @internal
 */
const stripAllowsUnknownElements = (
  program: CompiledSchemaContentProgram
): CompiledSchemaContentProgram => ({
  ...program,
  allowsUnknownElements: false,
  ...(program.remainder !== undefined
    ? { remainder: stripAllowsUnknownElements(program.remainder) }
    : {}),
});

const readOverriddenSchemaIdentity = (
  compiled: CompiledEditorSchema,
  overrideUnknown: EditorSchemaUnknownPolicy
) => {
  if (overrideUnknown !== 'reject') {
    return readSchemaIdentity({
      ...compiled,
      identityMeta: { ...compiled.identityMeta },
      unknown: overrideUnknown,
    });
  }

  return readSchemaIdentity({
    ...compiled,
    elements: {
      ...compiled.elements,
      byType: new Map(
        [...compiled.elements.byType.entries()].map(([type, el]) => [
          type,
          {
            ...el,
            content: el.content ? stripAllowsUnknownElements(el.content) : null,
            contentRoots: new Map(
              [...el.contentRoots.entries()].map(([slot, root]) => [
                slot,
                {
                  ...root,
                  content: stripAllowsUnknownElements(root.content),
                },
              ])
            ),
          },
        ])
      ),
    },
    identityMeta: { ...compiled.identityMeta },
    primaryRoot: {
      ...compiled.primaryRoot,
      content: stripAllowsUnknownElements(compiled.primaryRoot.content),
    },
    roots: new Map(
      [...compiled.roots.entries()].map(([name, root]) => [
        name,
        {
          ...root,
          content: stripAllowsUnknownElements(root.content),
        },
      ])
    ),
    unknown: 'reject',
  });
};

export const computeFullSchemaWireFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES,
  options?: Readonly<{ overrideUnknown?: EditorSchemaUnknownPolicy }>
): string => {
  const compiled = getCompiledEditorSchema(editor);
  const documentRecordSets = [...compiled.recordSets.entries()]
    .filter(([, spec]) => spec.scope !== 'session')
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([name, spec]) => [name, canonicalCompiledRecordSet(spec)] as const);
  const identity =
    options?.overrideUnknown !== undefined &&
    options.overrideUnknown !== compiled.unknown
      ? readOverriddenSchemaIdentity(compiled, options.overrideUnknown)
      : editor.read.schema.identity();

  return sha256HexSync(
    JSON.stringify({
      identity: canonicalJson(identity),
      recordContracts: Object.fromEntries(documentRecordSets),
      records: [
        ...new Set([
          ...documentRecordSets.map(([name]) => name),
          V4_RECORD_META_SET,
          V4_REGISTER_SET,
        ]),
      ].sort(),
      rules,
    })
  );
};

/**
 * Projects an editor's compiled schema onto its canonical live-sync wire
 * compatibility contract (`SYNC_PROTOCOL = 4`).
 *
 * @internal
 */
export const computeSyncWireContract = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): SyncWireContract => {
  const compiled = getCompiledEditorSchema(editor);

  if (compiled.unknown !== 'preserve-remote') {
    return Object.freeze({
      fullFingerprint: computeFullSchemaWireFingerprint(editor, rules),
      protocol: 4 as const,
      rules,
      unknown: compiled.unknown,
    });
  }

  const identity = editor.read.schema.identity();

  return Object.freeze({
    authored: projectAuthoredContract(compiled),
    closedElements: projectClosedElementsContract(compiled),
    contentMarksDisabled: projectContentMarksDisabledContract(compiled),
    contentRoots: projectContentRootsContract(compiled),
    emptyTextKept: projectEmptyTextKeptContract(compiled),
    grid: projectGridContract(compiled),
    lifecycle: projectLifecycleContract(compiled),
    lineage:
      identity.kind === 'named'
        ? { id: identity.id, version: identity.version }
        : null,
    primaryRoot: canonicalJson(
      projectContentProgramForWire(compiled.primaryRoot.content)
    ),
    protocol: 4 as const,
    records: projectNonPlainRecordsContract(compiled),
    roots: projectNamedRootsContract(compiled),
    rules,
    setValued: projectSetValuedContract(compiled),
    unknown: 'preserve-remote' as const,
  });
};

/**
 * Computes the canonical `"v4:<sha256>"` live-sync wire compatibility
 * fingerprint projected from `computeSyncWireContract`.
 *
 * @internal
 */
export const computeSyncWireFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): string =>
  `${SYNC_WIRE_PREFIX}${sha256HexSync(
    JSON.stringify(canonicalJson(computeSyncWireContract(editor, rules)))
  )}`;

/**
 * Computes the CRDT-aware compatibility fingerprint for `LocalOplog`.
 *
 * Strict `unknown: 'reject'` schemas keep the exact full-schema fingerprint.
 * Preserve schemas project onto the same CRDT/record/grid/set-valued contract
 * (capturing every mutable, OR-Set, PN-Counter, ACL, and retained record set)
 * under the distinct `'v4-oplog:'` prefix so additive optional blocks and
 * properties interoperate across offline peers while record-CRDT changes fail
 * closed.
 *
 * @internal
 */
export const computeLocalOplogSchemaFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): string => {
  const compiled = getCompiledEditorSchema(editor);

  if (compiled.unknown === 'reject') {
    return computeFullSchemaWireFingerprint(editor, rules);
  }

  return `${LOCAL_OPLOG_WIRE_PREFIX}${sha256HexSync(
    JSON.stringify(canonicalJson(computeSyncWireContract(editor, rules)))
  )}`;
};
