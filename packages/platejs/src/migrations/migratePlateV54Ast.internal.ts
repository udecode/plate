import {
  type Descendant,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  isElementNode,
  isTextNode,
  pathEquals,
} from '../core';
import type { DocumentMigrationContext } from './document-migrations';
import { createAstElementNormalizer } from './migratePlateV54AstProps.internal';
import { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import {
  type AstChildItem,
  migrateLegacyCalloutElement,
} from './migratePlateV54Callout.internal';
import {
  createPropertyOwnership,
  type NodeContext,
} from './migratePlateV54Ownership.internal';
import {
  createStageMapping,
  forEachDocumentRoot,
  isNonEmptyString,
  mapDocumentRoots,
  pathKey,
  type PlateV54StageResult,
  type PointEdge,
  type ReplacementPoint,
  resolveTargetMapPath,
} from './migratePlateV54Stage.internal';
import { migrateLegacyToggleRun } from './migratePlateV54Toggle.internal';
import type { Value } from './migration-schema.internal';

type AstReplacement = Readonly<{
  caret: ReplacementPoint;
  endEdge: ReplacementPoint;
  startEdge: ReplacementPoint;
}>;

export const migratePlateV54Ast = ({
  document,
  target: conversionTarget,
}: Pick<
  DocumentMigrationContext,
  'document' | 'target'
>): PlateV54StageResult => {
  const leafTargets = new Map<string, Path>();
  const elementTargets = new Map<string, Path | null>();
  const replacements = new Map<string, AstReplacement>();
  const builtIns = resolveV54BuiltIns(conversionTarget);
  const ownership = createPropertyOwnership(conversionTarget);
  const { detailsSummaryType, detailsType, elementType } = builtIns;
  const calloutType = elementType('callout');
  const paragraphType = elementType('paragraph');
  const footnoteDefinitionType = elementType('footnoteDefinition');
  const footnoteReferenceType = elementType('footnote');

  const occupiedFootnoteRefs = new Set<string>();
  const collectFootnoteRefs = (input: Descendant) => {
    if (isTextNode(input)) return;

    if (
      input.type === footnoteDefinitionType ||
      input.type === footnoteReferenceType
    ) {
      if (isNonEmptyString(input.identifier)) {
        occupiedFootnoteRefs.add(input.identifier);
      }
      if (isNonEmptyString(input.ref)) occupiedFootnoteRefs.add(input.ref);
    }

    input.children.forEach(collectFootnoteRefs);
  };

  forEachDocumentRoot(document, (children) => {
    children.forEach(collectFootnoteRefs);
  });

  const allocateUnresolvedFootnoteRef = (location: string) => {
    const base = `unresolved:${location}`;
    let candidate = base;
    let suffix = 1;

    while (occupiedFootnoteRefs.has(candidate)) {
      candidate = `${base}:${suffix}`;
      suffix += 1;
    }
    occupiedFootnoteRefs.add(candidate);

    return candidate;
  };

  const normalizeElementProperties = createAstElementNormalizer({
    allocateUnresolvedFootnoteRef,
    builtIns,
    ownership,
  });

  let migrateChildren: (
    items: readonly AstChildItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    context: NodeContext
  ) => Value;

  const migrateDescendant = (
    input: Descendant,
    fromPath: Path,
    toPath: Path,
    location: string,
    context: NodeContext
  ): Descendant => {
    const rootKey = context.root ?? MAIN_ROOT_KEY;

    if (isTextNode(input)) {
      if (!pathEquals(fromPath, toPath)) {
        leafTargets.set(pathKey(rootKey, fromPath), toPath);
      }

      return input;
    }

    if (calloutType && paragraphType && input.type === calloutType) {
      const migratedCallout = migrateLegacyCalloutElement({
        calloutType,
        context,
        conversionTarget,
        elementTargets,
        fromPath,
        input,
        location,
        migrateChildren,
        normalizeElementProperties,
        ownsProperty: ownership.ownsProperty,
        paragraphType,
        rootKey,
        toPath,
      });

      if (migratedCallout) return migratedCallout;
    }

    const childItems: AstChildItem[] = input.children.map((child, index) => ({
      from: [...fromPath, index],
      location: `${location}.children.${index}`,
      node: child,
    }));
    const children = migrateChildren(childItems, input.children, toPath, 0, {
      ancestors: [input.type, ...context.ancestors],
      root: context.root,
    });
    const updated =
      children === input.children ? input : { ...input, children };
    const normalized = normalizeElementProperties(updated, location, context);

    if (isTextNode(normalized)) {
      const end = { offset: normalized.text.length, path: toPath };

      replacements.set(pathKey(rootKey, fromPath), {
        caret: end,
        endEdge: { offset: 0, path: toPath },
        startEdge: end,
      });
      elementTargets.set(pathKey(rootKey, fromPath), null);

      return normalized;
    }

    if (!pathEquals(fromPath, toPath)) {
      elementTargets.set(pathKey(rootKey, fromPath), toPath);
    }

    return normalized;
  };

  migrateChildren = (
    items: readonly AstChildItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    context: NodeContext
  ): Value => {
    const rootKey = context.root ?? MAIN_ROOT_KEY;
    let changed = false;
    const next: Descendant[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const child = item?.node;

      if (!item || !child) continue;

      const toPath = [...toParent, toStart + next.length];

      if (isElementNode(child) && child.type === 'toggle') {
        const migratedToggle = migrateLegacyToggleRun({
          child,
          context,
          detailsSummaryType,
          detailsType,
          elementTargets,
          index,
          item,
          items,
          migrateChildren,
          normalizeElementProperties,
          ownsProperty: ownership.ownsProperty,
          rootKey,
          toPath,
        });

        next.push(migratedToggle.element);
        changed = true;
        index = migratedToggle.lastIndex;
        continue;
      }

      const migrated = migrateDescendant(
        child,
        item.from,
        toPath,
        item.location,
        context
      );

      if (migrated !== child) changed = true;
      next.push(migrated);
    }

    return changed || original === null ? next : original;
  };

  const migratedDocument = mapDocumentRoots(document, (rootChildren, root) => {
    const location = root === MAIN_ROOT_KEY ? 'main' : `roots.${root}`;
    const items: AstChildItem[] = rootChildren.map((node, index) => ({
      from: [index],
      location: `${location}.${index}`,
      node,
    }));

    return migrateChildren(items, rootChildren, [], 0, {
      ancestors: [],
      root: root === MAIN_ROOT_KEY ? null : root,
    });
  });

  if (
    leafTargets.size === 0 &&
    elementTargets.size === 0 &&
    replacements.size === 0
  ) {
    return { document: migratedDocument };
  }

  const mapPoint = (point: Point, edge: PointEdge): Point => {
    const root = point.root ?? MAIN_ROOT_KEY;

    for (let depth = 1; depth <= point.path.length; depth++) {
      const replacement = replacements.get(
        pathKey(root, point.path.slice(0, depth))
      );

      if (!replacement) continue;

      const landing =
        edge === 'caret'
          ? replacement.caret
          : edge === 'start'
            ? replacement.startEdge
            : replacement.endEdge;

      return { ...point, offset: landing.offset, path: [...landing.path] };
    }

    const leafTarget = leafTargets.get(pathKey(root, point.path));

    return leafTarget ? { ...point, path: [...leafTarget] } : point;
  };

  return {
    document: migratedDocument,
    ...createStageMapping(mapPoint, (root, source) =>
      resolveTargetMapPath(elementTargets, root, source)
    ),
  };
};
