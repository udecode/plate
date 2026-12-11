import type { AnyEditor } from '../interfaces/editor';
import type {
  EditorSchemaUnknownPolicy,
  PropertyValueDescriptor,
  SchemaTarget,
} from '../interfaces/schema';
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
import type {
  CompiledSchemaContentProgram,
  StructuralPropertyValueDescriptor,
} from './schema-compiler/types';
import { sha256HexSync } from './sha256';
import { buildLocalOplogContract } from './sync-wire-oplog';

/** Raised whenever either end changes how it rebases or judges a batch. */
export const SYNC_RULES = 12;

/** Prefix marking contract-projected v4+ sync wire fingerprints. */
export const SYNC_WIRE_PREFIX = 'v4:';

/** Prefix marking contract-projected LocalOplog compatibility fingerprints. */
const LOCAL_OPLOG_WIRE_PREFIX = 'v4-oplog:';

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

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

export type WirePropertyDescriptor = Readonly<Record<string, unknown>>;

export type WireContentProgram = Readonly<{
  allowedElementTypes: number;
  allowsText?: true;
  allowsUnknownElements?: true;
  max?: number;
  min?: number;
  prefix?: unknown;
  remainder?: WireContentProgram;
}>;

type WireElementSpec = Readonly<{
  content?: WireContentProgram;
  contentMarks?: false;
  inline?: true;
  void?: true;
}>;

export type WirePropertyFlags = Readonly<{
  copy?: 'drop';
  exclusiveGroupIds?: readonly string[];
  merge?: 'set';
  role?: 'metadata';
  split?: 'drop';
  unique?: true;
}>;

export type WirePropertyEntry =
  | readonly [
      id: string,
      placement: 'element' | 'text',
      key: CompiledSchemaProperty['key'],
      descriptor: number,
      target: number | null,
    ]
  | readonly [
      id: string,
      placement: 'element' | 'text',
      key: CompiledSchemaProperty['key'],
      descriptor: number,
      target: number | null,
      flags: WirePropertyFlags,
    ];

const compactWireDescriptor = (
  descriptor: PropertyValueDescriptor | StructuralPropertyValueDescriptor
): WirePropertyDescriptor => {
  const generated =
    ('generated' in descriptor && Boolean(descriptor.generated)) ||
    ('generate' in descriptor && descriptor.generate !== undefined);

  return {
    ...(Object.hasOwn(descriptor, 'default')
      ? { default: canonicalJson(descriptor.default) }
      : {}),
    ...(descriptor.kind === 'set'
      ? {
          item: compactWireDescriptor(
            (
              descriptor as PropertyValueDescriptor & {
                item: PropertyValueDescriptor;
              }
            ).item
          ),
        }
      : {}),
    ...(descriptor.kind === 'enum'
      ? {
          values: (
            descriptor as PropertyValueDescriptor & {
              values: readonly string[];
            }
          ).values,
        }
      : {}),
    kind: descriptor.kind,
    ...(generated ? { generated: true } : {}),
    ...(descriptor.omitDefault ? { omitDefault: true } : {}),
    ...(descriptor.required ? { required: true } : {}),
    ...(descriptor.validationVersion
      ? { validationVersion: descriptor.validationVersion }
      : {}),
  };
};

type WireCanonicalPool<T> = Readonly<{
  indexOf: (value: T) => number;
  values: readonly T[];
}>;

export const buildCanonicalPool = <T>(
  rawValues: readonly T[]
): WireCanonicalPool<T> => {
  const byKey = new Map<string, T>();

  for (const value of rawValues) {
    const canonical = canonicalJson(value);
    const key = JSON.stringify(canonical);

    if (!byKey.has(key)) byKey.set(key, canonical);
  }

  const sortedEntries = [...byKey.entries()].sort(([left], [right]) =>
    compareStrings(left, right)
  );
  const indexByKey = new Map<string, number>();
  const values: T[] = [];

  for (const [key, entry] of sortedEntries) {
    indexByKey.set(key, values.length);
    values.push(entry);
  }

  return {
    indexOf: (value) => {
      const key = JSON.stringify(canonicalJson(value));
      const index = indexByKey.get(key);

      if (index === undefined) {
        throw new Error('Wire contract pool missing collected entry.');
      }

      return index;
    },
    values,
  };
};

const collectContentProgramTypeSets = (
  program: CompiledSchemaContentProgram,
  into: Array<readonly string[]>
) => {
  into.push([...program.allowedElementTypes].sort(compareStrings));
  if (program.remainder !== undefined) {
    collectContentProgramTypeSets(program.remainder, into);
  }
};

const projectFullContentProgramForWire = (
  program: CompiledSchemaContentProgram,
  typeSets: WireCanonicalPool<readonly string[]>
): WireContentProgram => ({
  allowedElementTypes: typeSets.indexOf(
    [...program.allowedElementTypes].sort(compareStrings)
  ),
  ...(program.allowsText ? { allowsText: true as const } : {}),
  ...(program.allowsUnknownElements
    ? { allowsUnknownElements: true as const }
    : {}),
  ...(program.max !== null ? { max: program.max } : {}),
  ...(program.min !== 0 ? { min: program.min } : {}),
  ...(program.prefix !== undefined
    ? { prefix: canonicalJson(program.prefix) }
    : {}),
  ...(program.remainder !== undefined
    ? {
        remainder: projectFullContentProgramForWire(
          program.remainder,
          typeSets
        ),
      }
    : {}),
});

type WireElementEntry = readonly [string, WireElementSpec];

const projectElementsContract = (
  compiled: CompiledEditorSchema,
  typeSets: WireCanonicalPool<readonly string[]>
): readonly WireElementEntry[] =>
  [...compiled.elements.byType.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([type, element]) =>
        [
          type,
          {
            ...(element.content
              ? {
                  content: projectFullContentProgramForWire(
                    element.content,
                    typeSets
                  ),
                }
              : {}),
            ...(element.behavior.contentMarks
              ? {}
              : { contentMarks: false as const }),
            ...(element.behavior.inline ? { inline: true as const } : {}),
            ...(element.behavior.void ? { void: true as const } : {}),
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
  compiled: CompiledEditorSchema,
  typeSets: WireCanonicalPool<readonly string[]>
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
                    content: projectFullContentProgramForWire(
                      root.content,
                      typeSets
                    ),
                    ownership: root.ownership,
                    ...(root.structure !== undefined && root.structure !== null
                      ? { structure: canonicalJson(root.structure) }
                      : {}),
                  },
                ] as const
            ),
        ] as const
    );

const projectNamedRootsContract = (
  compiled: CompiledEditorSchema,
  typeSets: WireCanonicalPool<readonly string[]>
): ReadonlyArray<readonly [string, WireContentProgram]> =>
  [...compiled.roots.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(
      ([name, root]) =>
        [
          name,
          projectFullContentProgramForWire(root.content, typeSets),
        ] as const
    );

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

const projectPropertiesContract = (
  compiled: CompiledEditorSchema,
  descriptors: WireCanonicalPool<WirePropertyDescriptor>,
  targets: WireCanonicalPool<SchemaTarget>
): readonly WirePropertyEntry[] =>
  [...compiled.properties.byId.values()]
    .sort((left, right) => compareStrings(left.id, right.id))
    .map((prop) => {
      const descIdx = descriptors.indexOf(
        compactWireDescriptor(prop.descriptor)
      );
      const targetIdx =
        prop.target === null || prop.target === undefined
          ? null
          : targets.indexOf(prop.target);
      const flags: {
        copy?: 'drop';
        exclusiveGroupIds?: readonly string[];
        merge?: 'set';
        role?: 'metadata';
        split?: 'drop';
        unique?: true;
      } = {};
      let hasFlags = false;

      if (prop.lifecycle.copy === 'drop') {
        flags.copy = 'drop';
        hasFlags = true;
      }
      if (prop.exclusiveGroupIds.length > 0) {
        flags.exclusiveGroupIds = [...prop.exclusiveGroupIds].sort(
          compareStrings
        );
        hasFlags = true;
      }
      if (prop.merge === 'set') {
        flags.merge = 'set';
        hasFlags = true;
      }
      if (prop.placement === 'text' && prop.role === 'metadata') {
        flags.role = 'metadata';
        hasFlags = true;
      }
      if (prop.lifecycle.split === 'drop') {
        flags.split = 'drop';
        hasFlags = true;
      }
      if (prop.lifecycle.unique === true) {
        flags.unique = true;
        hasFlags = true;
      }

      return hasFlags
        ? ([
            prop.id,
            prop.placement,
            prop.key,
            descIdx,
            targetIdx,
            flags,
          ] as const)
        : ([prop.id, prop.placement, prop.key, descIdx, targetIdx] as const);
    });

const projectPlainRecordFieldsContract = (
  compiled: CompiledEditorSchema,
  descriptors: WireCanonicalPool<WirePropertyDescriptor>
): ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, number]>]> =>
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
                  descriptors.indexOf(compactWireDescriptor(field.descriptor)),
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
  descriptors: readonly WirePropertyDescriptor[];
  elementGroups: ReturnType<typeof projectElementGroupsContract>;
  elements: ReturnType<typeof projectElementsContract>;
  grid: ReturnType<typeof projectGridContract>;
  lineage: Readonly<{ id: string; version: number }> | null;
  plainRecordFields: ReturnType<typeof projectPlainRecordFieldsContract>;
  primaryRoot: WireContentProgram;
  properties: readonly WirePropertyEntry[];
  protocol: 5;
  records: ReturnType<typeof projectNonPlainRecordsContract>;
  roots: ReturnType<typeof projectNamedRootsContract>;
  rules: number;
  targets: readonly SchemaTarget[];
  typeSets: ReadonlyArray<readonly string[]>;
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
  const rawTypeSets: Array<readonly string[]> = [];

  collectContentProgramTypeSets(compiled.primaryRoot.content, rawTypeSets);
  for (const element of compiled.elements.byType.values()) {
    if (element.content) {
      collectContentProgramTypeSets(element.content, rawTypeSets);
    }
    for (const root of element.contentRoots.values()) {
      collectContentProgramTypeSets(root.content, rawTypeSets);
    }
  }
  for (const root of compiled.roots.values()) {
    collectContentProgramTypeSets(root.content, rawTypeSets);
  }

  const rawDescriptors: WirePropertyDescriptor[] = [];
  const rawTargets: SchemaTarget[] = [];

  for (const prop of compiled.properties.byId.values()) {
    rawDescriptors.push(compactWireDescriptor(prop.descriptor));
    if (prop.target !== null && prop.target !== undefined) {
      rawTargets.push(prop.target);
    }
  }
  for (const [name, spec] of compiled.recordSets.entries()) {
    if (
      name !== V4_RECORD_META_SET &&
      name !== V4_REGISTER_SET &&
      !name.startsWith('authored-') &&
      spec.scope !== 'session' &&
      !isNonPlainRecordSet(name, spec)
    ) {
      for (const field of spec.fields?.values() ?? []) {
        rawDescriptors.push(compactWireDescriptor(field.descriptor));
      }
    }
  }

  const typeSets = buildCanonicalPool(rawTypeSets);
  const descriptors = buildCanonicalPool(rawDescriptors);
  const targets = buildCanonicalPool(rawTargets);

  return Object.freeze({
    authored: projectAuthoredContract(compiled),
    contentRoots: projectContentRootsContract(compiled, typeSets),
    declaredRecordSets: projectDeclaredRecordSetsContract(compiled),
    descriptors: descriptors.values,
    elementGroups: projectElementGroupsContract(compiled),
    elements: projectElementsContract(compiled, typeSets),
    grid: projectGridContract(compiled),
    lineage:
      identity.kind === 'named'
        ? { id: identity.id, version: identity.version }
        : null,
    plainRecordFields: projectPlainRecordFieldsContract(compiled, descriptors),
    primaryRoot: projectFullContentProgramForWire(
      compiled.primaryRoot.content,
      typeSets
    ),
    properties: projectPropertiesContract(compiled, descriptors, targets),
    protocol: 5 as const,
    records: projectNonPlainRecordsContract(compiled),
    roots: projectNamedRootsContract(compiled, typeSets),
    rules,
    targets: targets.values,
    typeSets: typeSets.values,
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

const buildEditorLocalOplogContract = (
  editor: AnyEditor,
  rules: number,
  unknownLiteral: 'preserve' | 'preserve-remote'
) => {
  const compiled = getCompiledEditorSchema(editor);

  return buildLocalOplogContract(
    compiled,
    editor.read.schema.identity(),
    rules,
    unknownLiteral,
    {
      authored: projectAuthoredContract(compiled),
      grid: projectGridContract(compiled),
      records: projectNonPlainRecordsContract(compiled),
    }
  );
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
      canonicalJson(buildEditorLocalOplogContract(editor, rules, 'preserve'))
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
      canonicalJson(
        buildEditorLocalOplogContract(editor, rules, 'preserve-remote')
      )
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
      canonicalJson(
        buildEditorLocalOplogContract(editor, rules, 'preserve-remote')
      )
    )
  )}`;
};
