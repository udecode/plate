import type { ElementNode } from '../core';
import type { DocumentMigrationTarget } from './document-migrations';
import type { CompiledMigrationProperty } from './migration-schema.internal';

export type NodeContext = Readonly<{
  ancestors: readonly string[];
  root: string | null;
}>;

export const createPropertyOwnership = (target: DocumentMigrationTarget) => {
  const currentProperty = (
    type: string,
    key: string,
    context: NodeContext,
    placement: 'element' | 'text'
  ): CompiledMigrationProperty | null =>
    target.schema.property({
      ancestors: context.ancestors,
      key,
      placement,
      root: context.root,
      type,
    });

  return {
    declares: (
      declared: ReadonlySet<string>,
      type: string,
      key: string,
      context: NodeContext
    ) => {
      const property = currentProperty(type, key, context, 'element');

      return property !== null && declared.has(property.id);
    },
    ownsProperty: (type: string, key: string, context: NodeContext) =>
      currentProperty(type, key, context, 'element') !== null,
    ownsTextProperty: (
      parentType: string,
      key: string,
      parentContext: NodeContext
    ) => currentProperty(parentType, key, parentContext, 'text') !== null,
    renameElementProperty: (
      element: ElementNode,
      from: string,
      to: string,
      location: string,
      context: NodeContext
    ): ElementNode => {
      if (
        !Object.hasOwn(element, from) ||
        currentProperty(element.type, from, context, 'element') !== null
      ) {
        return element;
      }
      if (Object.hasOwn(element, to)) {
        throw new Error(
          `Plate v53 migration collision at ${location}: properties "${from}" and "${to}" are both present.`
        );
      }

      const next: Record<string, unknown> = { ...element };
      const value = next[from];

      delete next[from];
      next[to] = value;

      return next as ElementNode;
    },
  };
};

export type PropertyOwnership = ReturnType<typeof createPropertyOwnership>;
