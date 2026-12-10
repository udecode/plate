import type { EditorSchemaIdentity } from '../interfaces/schema';
import type {
  CompiledEditorSchema,
  CompiledSchemaProperty,
} from './schema-compiler';
import { canonicalJson } from './schema-compiler/canonical';
import { canonicalDescriptor } from './schema-compiler/properties';
import type { CompiledSchemaContentProgram } from './schema-compiler/types';

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const canonicalPropertyKey = (key: CompiledSchemaProperty['key']): unknown =>
  typeof key === 'string' ? key : canonicalJson(key);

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

const projectOplogNamedRootsContract = (compiled: CompiledEditorSchema) =>
  [...compiled.roots.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([name, root]) => [
      name,
      canonicalJson(projectOplogContentProgram(root.content)),
    ]);

export const buildLocalOplogContract = (
  compiled: CompiledEditorSchema,
  identity: EditorSchemaIdentity,
  rules: number,
  unknownLiteral: 'preserve' | 'preserve-remote',
  shared: Readonly<{
    authored: unknown;
    grid: unknown;
    records: unknown;
  }>
) => ({
  authored: shared.authored,
  closedElements: projectClosedElementsContract(compiled),
  contentMarksDisabled: projectContentMarksDisabledContract(compiled),
  contentRoots: projectOplogContentRootsContract(compiled),
  emptyTextKept: projectEmptyTextKeptContract(compiled),
  grid: shared.grid,
  lifecycle: projectLifecycleContract(compiled),
  lineage:
    identity.kind === 'named'
      ? { id: identity.id, version: identity.version }
      : null,
  primaryRoot: canonicalJson(
    projectOplogContentProgram(compiled.primaryRoot.content)
  ),
  protocol: 4 as const,
  records: shared.records,
  roots: projectOplogNamedRootsContract(compiled),
  rules,
  setValued: projectSetValuedContract(compiled),
  unknown: unknownLiteral,
});
