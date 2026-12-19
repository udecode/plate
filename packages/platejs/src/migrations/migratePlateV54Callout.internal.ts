import {
  type Descendant,
  type ElementNode,
  type Path,
  PathApi,
  TextApi,
} from '../core';
import type { DocumentMigrationTarget } from './document-migrations';
import type { NodeContext } from './migratePlateV54Ownership.internal';
import { pathKey } from './migratePlateV54Stage.internal';
import type { Value } from './migration-schema.internal';

export type AstChildItem = Readonly<{
  from: Path;
  location: string;
  node: Descendant;
}>;

export const migrateLegacyCalloutElement = ({
  calloutType,
  context,
  conversionTarget,
  elementTargets,
  fromPath,
  input,
  location,
  migrateChildren,
  normalizeElementProperties,
  ownsProperty,
  paragraphType,
  rootKey,
  toPath,
}: Readonly<{
  calloutType: string;
  context: NodeContext;
  conversionTarget: DocumentMigrationTarget;
  elementTargets: Map<string, Path | null>;
  fromPath: Path;
  input: ElementNode;
  location: string;
  migrateChildren: (
    items: readonly AstChildItem[],
    originalChildren: Value,
    parentTo: Path,
    startIndex: number,
    childContext: NodeContext
  ) => Value;
  normalizeElementProperties: (
    element: ElementNode,
    location: string,
    context: NodeContext
  ) => Descendant;
  ownsProperty: (type: string, key: string, context: NodeContext) => boolean;
  paragraphType: string;
  rootKey: string;
  toPath: Path;
}>): Descendant | null => {
  const isInlineChild = (child: Descendant) =>
    TextApi.isText(child) ||
    conversionTarget.schema.element(child.type)?.behavior.inline === true;
  const childContext: NodeContext = {
    ancestors: [input.type, ...context.ancestors],
    root: context.root,
  };
  const calloutProps: Record<string, unknown> = {};
  const paragraphProps: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (key === 'type' || key === 'children') continue;

    if (
      !ownsProperty(calloutType, key, context) &&
      ownsProperty(paragraphType, key, childContext)
    ) {
      paragraphProps[key] = value;
    } else {
      calloutProps[key] = value;
    }
  }

  const hasInlineChild = input.children.some(isInlineChild);
  const hasParagraphProps = Object.keys(paragraphProps).length > 0;

  if (!hasInlineChild && !hasParagraphProps) return null;

  const nextChildren: Descendant[] = [];
  let pendingInline: AstChildItem[] = [];
  const flushInline = () => {
    if (pendingInline.length === 0) return;

    const paragraphIndex = nextChildren.length;
    const paragraphPath = [...toPath, paragraphIndex];
    const paragraphChildren = migrateChildren(
      pendingInline,
      pendingInline.map((item) => item.node),
      paragraphPath,
      0,
      {
        ancestors: [paragraphType, ...childContext.ancestors],
        root: context.root,
      }
    );

    nextChildren.push(
      normalizeElementProperties(
        {
          ...paragraphProps,
          children: paragraphChildren,
          type: paragraphType,
        },
        `${location}.children.${paragraphIndex}`,
        childContext
      )
    );
    pendingInline = [];
  };

  for (const [index, child] of input.children.entries()) {
    const item: AstChildItem = {
      from: [...fromPath, index],
      location: `${location}.children.${index}`,
      node: child,
    };

    if (isInlineChild(child)) {
      pendingInline.push(item);
    } else {
      flushInline();
      const blockIndex = nextChildren.length;
      const migrated = migrateChildren(
        [item],
        [child] as Value,
        toPath,
        blockIndex,
        childContext
      );

      nextChildren.push(...migrated);
    }
  }
  flushInline();

  const callout = normalizeElementProperties(
    {
      ...calloutProps,
      children: nextChildren,
      type: calloutType,
    },
    location,
    context
  );

  if (!PathApi.equals(fromPath, toPath)) {
    elementTargets.set(pathKey(rootKey, fromPath), toPath);
  }

  return callout;
};
