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

/** Prefix marking contract-projected v4+ sync wire fingerprints. */
export const SYNC_WIRE_PREFIX = 'v4:';

/** Prefix marking contract-projected LocalOplog compatibility fingerprints. */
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
      .map(
        ([type, cell]) =>
          [
            type,
            {
              columnSpanKey: cell.columnSpanKey,
              rowSpanKey: cell.rowSpanKey,
            },
          ] as const
      ),
    grids: [...spec.grids.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(
        ([type, grid]) =>
          [
            type,
            {
              columnSizesKey: grid.columnSizesKey,
              defaultRowTemplate: canonicalJson(grid.defaultRowTemplate),
            },
          ] as const
      ),
    rows: [...spec.rows.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(
        ([type, row]) =>
          [
            type,
            {
              defaultCellTemplate: canonicalJson(row.defaultCellTemplate),
            },
          ] as const
      ),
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

const projectExclusiveMarksContract = (compiled: CompiledEditorSchema) =>
  [...compiled.properties.byId.values()]
    .filter((property) => property.exclusiveGroupIds.length > 0)
    .map((property) =>
      canonicalJson({
        exclusiveGroupIds: [...property.exclusiveGroupIds].sort(compareStrings),
        key: canonicalPropertyKey(property.key),
        placement: property.placement,
        target: property.target,
      })
    )
    .sort((left, right) =>
      compareStrings(JSON.stringify(left), JSON.stringify(right))
    );

export type WireContentProgram = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  max: number | null;
  min: number;
  prefix?: unknown;
  remainder?: WireContentProgram;
}>;

const projectFullContentProgramForWire = (
  program: CompiledSchemaContentProgram
): WireContentProgram => ({
  allowedElementTypes: [...program.allowedElementTypes].sort(compareStrings),
  allowsText: program.allowsText,
  allowsUnknownElements: program.allowsUnknownElements,
  max: program.max,
  min: program.min,
  ...(program.prefix !== undefined
    ? { prefix: canonicalJson(program.prefix) }
    : {}),
  ...(program.remainder !== undefined
    ? { remainder: projectFullContentProgramForWire(program.remainder) }
    : {}),
});

const projectOplogContentProgram = (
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
    ? { remainder: projectOplogContentProgram(program.remainder) }
    : {}),
});

type WireElementEntry = readonly [
  string,
  Readonly<{
    content: WireContentProgram | null;
    contentMarks: boolean;
    inline: boolean;
    void: boolean;
  }>,
];

const projectElementsContract = (
  compiled: CompiledEditorSchema
): readonly WireElementEntry[] =>
  [...compiled.elements.byType.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([type, element]) =>
        [
          type,
          {
            content: element.content
              ? projectFullContentProgramForWire(element.content)
              : null,
            contentMarks: element.behavior.contentMarks,
            inline: element.behavior.inline,
            void: element.behavior.void,
          },
        ] as const
    );

const projectElementGroupsContract = (
  compiled: CompiledEditorSchema
): ReadonlyArray<readonly [string, readonly string[]]> =>
  [...compiled.elements.groups.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([group, members]) => [group, [...members].sort(compareStrings)] as const
    );

type WireContentRootSlotEntry = readonly [
  string,
  Readonly<{
    content: WireContentProgram;
    ownership: string;
    structure?: unknown;
  }>,
];

const projectContentRootsContract = (
  compiled: CompiledEditorSchema
): ReadonlyArray<readonly [string, readonly WireContentRootSlotEntry[]]> =>
  [...compiled.elements.byType.entries()]
    .filter(([, element]) => element.contentRoots.size > 0)
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([type, element]) =>
        [
          type,
          [...element.contentRoots.entries()]
            .sort(([left], [right]) => compareStrings(left, right))
            .map(
              ([slot, root]) =>
                [
                  slot,
                  {
                    content: projectFullContentProgramForWire(root.content),
                    ownership: root.ownership,
                    ...(root.structure !== undefined && root.structure !== null
                      ? { structure: canonicalJson(root.structure) }
                      : {}),
                  },
                ] as const
            ),
        ] as const
    );

const projectOplogContentRootsContract = (compiled: CompiledEditorSchema) =>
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
            content: projectOplogContentProgram(root.content),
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
          canonicalJson(projectOplogContentProgram(element.content)),
        ] as const,
      ];
    });

const projectNamedRootsContract = (
  compiled: CompiledEditorSchema
): ReadonlyArray<readonly [string, WireContentProgram]> =>
  [...compiled.roots.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([name, root]) =>
        [name, projectFullContentProgramForWire(root.content)] as const
    );

const projectOplogNamedRootsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.roots.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([name, root]) => [
      name,
      canonicalJson(projectOplogContentProgram(root.content)),
    ]);

const projectDeclaredRecordSetsContract = (
  compiled: CompiledEditorSchema
): ReadonlyArray<readonly [string, 'document' | 'session']> =>
  [...compiled.recordSets.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([name, spec]) =>
        [name, spec.scope === 'session' ? 'session' : 'document'] as const
    );

const projectNonPlainRecordsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.recordSets.entries()]
    .filter(
      ([name, spec]) =>
        spec.scope !== 'session' && isNonPlainRecordSet(name, spec)
    )
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([name, spec]) =>
        [name, canonicalJson(canonicalCompiledRecordSet(spec))] as const
    );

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

const projectPropertiesContract = (compiled: CompiledEditorSchema) =>
  [...compiled.properties.byId.values()]
    .filter((prop) => {
      const keyName = typeof prop.key === 'string' ? prop.key : prop.key.prefix;

      return keyName !== 'authored' && !keyName.startsWith('authored-');
    })
    .sort((left, right) => compareStrings(left.id, right.id))
    .map((prop) => ({
      descriptor: canonicalDescriptor(prop.descriptor),
      id: prop.id,
      key: prop.key,
      placement: prop.placement,
      required: prop.descriptor.required,
      target: prop.target ?? null,
    }));

const projectPlainRecordFieldsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.recordSets.entries()]
    .filter(
      ([name, spec]) =>
        name !== V4_RECORD_META_SET &&
        name !== V4_REGISTER_SET &&
        !name.startsWith('authored-') &&
        spec.scope !== 'session' &&
        !isNonPlainRecordSet(name, spec)
    )
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([name, spec]) =>
        [
          name,
          [...(spec.fields?.entries() ?? [])]
            .sort(([left], [right]) => compareStrings(left, right))
            .map(
              ([fieldName, field]) =>
                [
                  fieldName,
                  {
                    descriptor: canonicalDescriptor(field.descriptor),
                    required: field.descriptor.required,
                  },
                ] as const
            ),
        ] as const
    );

export type StrictSyncWireContract = Readonly<{
  fullFingerprint: string;
  protocol: 5;
  rules: number;
  unknown: EditorSchemaUnknownPolicy;
}>;

export type PreserveSyncWireContract = Readonly<{
  authored: ReturnType<typeof projectAuthoredContract>;
  contentRoots: ReturnType<typeof projectContentRootsContract>;
  declaredRecordSets: ReturnType<typeof projectDeclaredRecordSetsContract>;
  elementGroups: ReturnType<typeof projectElementGroupsContract>;
  elements: ReturnType<typeof projectElementsContract>;
  emptyTextKept: ReturnType<typeof projectEmptyTextKeptContract>;
  exclusiveMarks: ReturnType<typeof projectExclusiveMarksContract>;
  grid: ReturnType<typeof projectGridContract>;
  lifecycle: ReturnType<typeof projectLifecycleContract>;
  lineage: Readonly<{ id: string; version: number }> | null;
  plainRecordFields: ReturnType<typeof projectPlainRecordFieldsContract>;
  primaryRoot: WireContentProgram;
  properties: ReturnType<typeof projectPropertiesContract>;
  protocol: 5;
  records: ReturnType<typeof projectNonPlainRecordsContract>;
  roots: ReturnType<typeof projectNamedRootsContract>;
  rules: number;
  setValued: ReturnType<typeof projectSetValuedContract>;
  unknown: 'preserve';
}>;

export type SyncWireContract =
  | PreserveSyncWireContract
  | StrictSyncWireContract;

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

/**
 * Computes the exact full-schema SHA-256 wire fingerprint (used by `worker/`
 * transport parity, strict `unknown: 'reject'` / open-local derived peers, and
 * `LocalOplog` legacy compatibility).
 *
 * @internal
 */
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
 * compatibility contract (`SYNC_PROTOCOL = 5`).
 *
 * @internal
 */
export const computeSyncWireContract = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): SyncWireContract => {
  const compiled = getCompiledEditorSchema(editor);

  if (!compiled.closedLocalWrites) {
    return Object.freeze({
      fullFingerprint: computeFullSchemaWireFingerprint(editor, rules),
      protocol: 5 as const,
      rules,
      unknown: compiled.unknown,
    });
  }

  const identity = editor.read.schema.identity();

  return Object.freeze({
    authored: projectAuthoredContract(compiled),
    contentRoots: projectContentRootsContract(compiled),
    declaredRecordSets: projectDeclaredRecordSetsContract(compiled),
    elementGroups: projectElementGroupsContract(compiled),
    elements: projectElementsContract(compiled),
    emptyTextKept: projectEmptyTextKeptContract(compiled),
    exclusiveMarks: projectExclusiveMarksContract(compiled),
    grid: projectGridContract(compiled),
    lifecycle: projectLifecycleContract(compiled),
    lineage:
      identity.kind === 'named'
        ? { id: identity.id, version: identity.version }
        : null,
    plainRecordFields: projectPlainRecordFieldsContract(compiled),
    primaryRoot: projectFullContentProgramForWire(compiled.primaryRoot.content),
    properties: projectPropertiesContract(compiled),
    protocol: 5 as const,
    records: projectNonPlainRecordsContract(compiled),
    roots: projectNamedRootsContract(compiled),
    rules,
    setValued: projectSetValuedContract(compiled),
    unknown: 'preserve' as const,
  });
};

/**
 * Computes the canonical `"v4:<sha256>"` wire fingerprint from an already
 * constructed `SyncWireContract`.
 *
 * @internal
 */
export const computeSyncWireFingerprintFromContract = (
  contract: SyncWireContract
): string =>
  `${SYNC_WIRE_PREFIX}${sha256HexSync(JSON.stringify(canonicalJson(contract)))}`;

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
  computeSyncWireFingerprintFromContract(
    computeSyncWireContract(editor, rules)
  );

const buildLocalOplogContract = (
  editor: AnyEditor,
  rules: number,
  unknownLiteral: 'preserve' | 'preserve-remote'
) => {
  const compiled = getCompiledEditorSchema(editor);
  const identity = editor.read.schema.identity();

  return {
    authored: projectAuthoredContract(compiled),
    closedElements: projectClosedElementsContract(compiled),
    contentMarksDisabled: projectContentMarksDisabledContract(compiled),
    contentRoots: projectOplogContentRootsContract(compiled),
    emptyTextKept: projectEmptyTextKeptContract(compiled),
    grid: projectGridContract(compiled),
    lifecycle: projectLifecycleContract(compiled),
    lineage:
      identity.kind === 'named'
        ? { id: identity.id, version: identity.version }
        : null,
    primaryRoot: canonicalJson(
      projectOplogContentProgram(compiled.primaryRoot.content)
    ),
    protocol: 4 as const,
    records: projectNonPlainRecordsContract(compiled),
    roots: projectOplogNamedRootsContract(compiled),
    rules,
    setValued: projectSetValuedContract(compiled),
    unknown: unknownLiteral,
  };
};

/**
 * Computes the CRDT-aware compatibility fingerprint for `LocalOplog`.
 *
 * Kept intentionally independent from live capability-subset negotiation so
 * adding optional blocks or properties never breaks offline `LocalOplog`
 * archive interoperability.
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
  if (!compiled.closedLocalWrites) {
    return `${LOCAL_OPLOG_WIRE_PREFIX}${sha256HexSync(
      JSON.stringify(
        canonicalJson({
          fullFingerprint: computeFullSchemaWireFingerprint(editor, rules),
          protocol: 4 as const,
          rules,
          unknown: 'preserve' as const,
        })
      )
    )}`;
  }

  return `${LOCAL_OPLOG_WIRE_PREFIX}${sha256HexSync(
    JSON.stringify(
      canonicalJson(buildLocalOplogContract(editor, rules, 'preserve'))
    )
  )}`;
};

/**
 * Computes the pre-cutover `v4:` live-sync fingerprint (`protocol: 4`,
 * `unknown: 'preserve-remote'` or strict `protocol: 4` full-schema) so rooms
 * persisted before the v5 capability-subset cutover promote cleanly in place.
 *
 * @internal
 */
export const computeLegacyV4WireFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): string => {
  const compiled = getCompiledEditorSchema(editor);

  if (!compiled.closedLocalWrites) {
    return `${SYNC_WIRE_PREFIX}${sha256HexSync(
      JSON.stringify(
        canonicalJson({
          fullFingerprint: computeFullSchemaWireFingerprint(editor, rules),
          protocol: 4 as const,
          rules,
          unknown: compiled.unknown,
        })
      )
    )}`;
  }

  return `${SYNC_WIRE_PREFIX}${sha256HexSync(
    JSON.stringify(
      canonicalJson(buildLocalOplogContract(editor, rules, 'preserve-remote'))
    )
  )}`;
};

/**
 * Returns all valid pre-v5 `v4:` wire fingerprints that can safely promote
 * in place into the current live schema on room wake (including pre-v5
 * strict `'reject'` rooms when a named schema flipped to `'preserve'`).
 *
 * @internal
 */
export const computeLegacyV4WireFingerprints = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): readonly string[] => {
  const primary = computeLegacyV4WireFingerprint(editor, rules);
  const compiled = getCompiledEditorSchema(editor);

  if (!compiled.closedLocalWrites) return [primary];

  const legacyStrict = `${SYNC_WIRE_PREFIX}${sha256HexSync(
    JSON.stringify(
      canonicalJson({
        fullFingerprint: computeFullSchemaWireFingerprint(editor, rules, {
          overrideUnknown: 'reject',
        }),
        protocol: 4 as const,
        rules,
        unknown: 'reject' as const,
      })
    )
  )}`;

  return legacyStrict === primary ? [primary] : [primary, legacyStrict];
};

/**
 * Computes the pre-cutover `v4-oplog:` fingerprint (`unknown: 'preserve-remote'`)
 * so offline archives created before the 2-policy cutover import cleanly.
 *
 * @internal
 */
export const computeLegacyPreserveRemoteOplogSchemaFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): string | null => {
  const compiled = getCompiledEditorSchema(editor);

  if (!compiled.closedLocalWrites) return null;

  return `${LOCAL_OPLOG_WIRE_PREFIX}${sha256HexSync(
    JSON.stringify(
      canonicalJson(buildLocalOplogContract(editor, rules, 'preserve-remote'))
    )
  )}`;
};
