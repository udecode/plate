import type {
  EditorSchemaElementStructure,
  EditorSchemaIdentity,
  EditorSchemaUnknownPolicy,
  PropertyValueDescriptor,
  SchemaContentRootOwnership,
  SchemaContentRootStructure,
  SchemaPropertyKey,
  SchemaTarget,
} from '../../interfaces/schema';
import {
  canonicalContentProgram,
  canonicalSchemaElementBehavior,
  canonicalSlicePolicy,
  declaredContractBehavior,
  hashSchemaIdentityString,
  stableStringify,
} from './canonical';
import { canonicalDescriptor } from './properties';
import { canonicalTarget } from './targets';
import {
  type CompiledEditorSchema,
  type CompiledSchemaContentProgram,
  type CompiledSchemaProperty,
  type CompiledSchemaPropertyMergeStrategy,
  type EditorSchemaContractContentProgram,
  type EditorSchemaContractElementBehavior,
  sortedStrings,
  type StructuralPropertyValueDescriptor,
} from './types';

type SchemaFingerprintElementInput = Readonly<{
  behavior: EditorSchemaContractElementBehavior;
  content:
    | CompiledSchemaContentProgram
    | EditorSchemaContractContentProgram
    | null;
  contentRoots: ReadonlyArray<
    readonly [
      string,
      Readonly<{
        content:
          | CompiledSchemaContentProgram
          | EditorSchemaContractContentProgram;
        ownership: SchemaContentRootOwnership;
        structure?: SchemaContentRootStructure | null;
      }>,
    ]
  >;
  construction: Readonly<{
    materializedPropertyIds: Iterable<string>;
    propertyIds: Iterable<string>;
  }>;
  groups: Iterable<string>;
  slice: Readonly<{
    endMatter?: boolean;
    plainText?: boolean;
    preserveContext: boolean;
    replaceWhenCovered: boolean;
  }>;
  structure?: EditorSchemaElementStructure;
  type: string;
}>;

type SchemaFingerprintPropertyInput = Readonly<{
  descriptor: PropertyValueDescriptor | StructuralPropertyValueDescriptor;
  exclusiveGroupIds: Iterable<string>;
  id: string;
  key: SchemaPropertyKey;
  lifecycle: CompiledSchemaProperty['lifecycle'];
  merge: CompiledSchemaPropertyMergeStrategy;
  placement: 'element' | 'text';
  references?: Readonly<{ key: string }>;
  role: 'content' | 'metadata';
  target: SchemaTarget | null;
}>;

export type SchemaFingerprintInput = Readonly<{
  elements: readonly SchemaFingerprintElementInput[];
  groups: ReadonlyArray<readonly [string, Iterable<string>]>;
  primaryRootContent:
    | CompiledSchemaContentProgram
    | EditorSchemaContractContentProgram;
  properties: readonly SchemaFingerprintPropertyInput[];
  roots: ReadonlyArray<
    Readonly<{
      content:
        | CompiledSchemaContentProgram
        | EditorSchemaContractContentProgram;
      name: string | null;
    }>
  >;
  storageRevision?: 1 | 2 | 3 | 4;
  unknown: EditorSchemaUnknownPolicy;
}>;

export const computeSchemaFingerprint = (
  input: SchemaFingerprintInput
): string => {
  const includeContentRootStructure = (input.storageRevision ?? 0) >= 4;
  const canonicalModel = {
    elements: [...input.elements]
      .sort((left, right) => left.type.localeCompare(right.type))
      .map((element) => ({
        behavior: canonicalSchemaElementBehavior(element.behavior),
        content: element.content
          ? canonicalContentProgram(element.content)
          : null,
        contentRoots: [...element.contentRoots]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([slot, root]) => ({
            content: canonicalContentProgram(root.content),
            ownership: root.ownership,
            slot,
            ...(includeContentRootStructure && root.structure
              ? { structure: root.structure }
              : {}),
          })),
        construction: {
          materializedPropertyIds: sortedStrings(
            element.construction.materializedPropertyIds
          ),
          propertyIds: sortedStrings(element.construction.propertyIds),
        },
        groups: sortedStrings(element.groups),
        slice: canonicalSlicePolicy(element.slice),
        ...(element.structure ? { structure: element.structure } : {}),
        type: element.type,
      })),
    groups: [...input.groups]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([group, members]) => ({
        group,
        members: sortedStrings(members),
      })),
    properties: [...input.properties]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((property) => ({
        descriptor: canonicalDescriptor(property.descriptor),
        exclusiveGroupIds: sortedStrings(property.exclusiveGroupIds),
        id: property.id,
        key:
          typeof property.key === 'string'
            ? { exact: property.key }
            : { prefix: property.key.prefix },
        lifecycle: property.lifecycle,
        merge: property.merge,
        placement: property.placement,
        ...(property.references
          ? { references: { key: property.references.key } }
          : {}),
        role: property.role,
        target: canonicalTarget(property.target),
      })),
    root: canonicalContentProgram(input.primaryRootContent),
    roots: [...input.roots]
      .sort((left, right) => (left.name ?? '').localeCompare(right.name ?? ''))
      .map((root) => ({
        ...canonicalContentProgram(root.content),
        name: root.name,
      })),
    ...(input.storageRevision === undefined
      ? {}
      : { storageRevision: input.storageRevision }),
    unknown: input.unknown,
  };

  return `fnv1a64:${hashSchemaIdentityString(stableStringify(canonicalModel))}`;
};

const SCHEMA_IDENTITIES_BY_META = new WeakMap<object, EditorSchemaIdentity>();

export const readSchemaIdentity = (
  schema: Pick<
    CompiledEditorSchema,
    'elements' | 'identityMeta' | 'primaryRoot' | 'roots' | 'unknown'
  > &
    Readonly<{
      properties: Readonly<{
        byId: ReadonlyMap<string, SchemaFingerprintPropertyInput>;
      }>;
    }>
): EditorSchemaIdentity => {
  const { identityMeta } = schema;
  const cached = SCHEMA_IDENTITIES_BY_META.get(identityMeta);

  if (cached) return cached;

  const fingerprint = computeSchemaFingerprint({
    elements: [...schema.elements.byType].map(([type, el]) => ({
      behavior: declaredContractBehavior(el.behavior),
      content: el.content,
      contentRoots: [...el.contentRoots],
      construction: el.construction,
      groups: el.groups,
      slice: el.slice,
      ...(el.structure ? { structure: el.structure } : {}),
      type,
    })),
    groups: [...schema.elements.groups],
    primaryRootContent: schema.primaryRoot.content,
    properties: [...schema.properties.byId.values()],
    roots: [...schema.roots.values()],
    storageRevision: 4,
    unknown: schema.unknown,
  });
  const identity: EditorSchemaIdentity =
    identityMeta.kind === 'derived'
      ? Object.freeze({ fingerprint, kind: 'derived' as const })
      : Object.freeze({
          fingerprint,
          id: identityMeta.id,
          kind: 'named' as const,
          version: identityMeta.version,
        });

  SCHEMA_IDENTITIES_BY_META.set(identityMeta, identity);

  return identity;
};
