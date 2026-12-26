import {
  type Descendant,
  type ElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  isElementNode,
  isTextNode,
} from '../core';
import type { DocumentMigrationContext } from './document-migrations';
import { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import {
  createPropertyOwnership,
  type NodeContext,
} from './migratePlateV54Ownership.internal';
import {
  type LegacyListMetadata,
  migrateProfileListElement,
  normalizeMigratedListChildren,
} from './migratePlateV54ProfileList.internal';
import {
  type CaptionReplacement,
  migrateProfileMediaElement,
} from './migratePlateV54ProfileMedia.internal';
import {
  migrateProfileTableCellElement,
  migrateProfileTableElement,
} from './migratePlateV54ProfileTable.internal';
import {
  createStageMapping,
  formatMigrationValue,
  mapDocumentRoots,
  pathKey,
  type PlateV54StageResult,
  type PointEdge,
  withoutKeys,
} from './migratePlateV54Stage.internal';
import type { Value } from './migration-schema.internal';
import { V53_ELEMENT_IDENTITIES } from './v53-manifest.internal';

const LEGACY_HEADING_TYPE_RE = /^h([1-6])$/;

export const migratePlateV54Profile = ({
  document,
  target: conversionTarget,
}: Pick<
  DocumentMigrationContext,
  'document' | 'target'
>): PlateV54StageResult => {
  const captionReplacements = new Map<string, CaptionReplacement>();
  const ownership = createPropertyOwnership(conversionTarget);
  const { declares, ownsProperty, ownsTextProperty, renameElementProperty } =
    ownership;
  const { board, declared, elementType, mediaTypes, scriptKey } =
    resolveV54BuiltIns(conversionTarget);
  const tableCellType = elementType('tableCell');
  const codeBlockType = elementType('codeBlock');
  const headingType = elementType('heading');
  const imageType = elementType('image');
  const tableRowType = elementType('tableRow');
  const tableType = elementType('table');
  const videoType = elementType('video');
  const legacyListLocations = new Map<string, LegacyListMetadata>();
  const typeMigrations = new Map<string, string>();
  const strippedCellSizes = new WeakMap<Descendant, unknown>();
  const firstPartyElementTypes = new Set<string>();

  for (const entry of V53_ELEMENT_IDENTITIES) {
    const owner = 'owner' in entry ? entry.owner : entry.identity;
    const target = elementType(owner);
    const kept = conversionTarget.schema.element(entry.identity);

    if (target) {
      if (!kept) firstPartyElementTypes.add(entry.identity);
      firstPartyElementTypes.add(target);
    }

    const migrated = owner === 'codeLine' ? 'codeLine' : target;

    if ('owner' in entry && !kept && migrated) {
      typeMigrations.set(entry.identity, migrated);
    }
  }

  if (board.board) {
    firstPartyElementTypes.add(board.board);
  }

  const migrateText = (
    text: Descendant,
    location: string,
    context: NodeContext
  ): Descendant => {
    const [parentType, ...parentAncestors] = context.ancestors;

    if (
      !isTextNode(text) ||
      !scriptKey ||
      !parentType ||
      !firstPartyElementTypes.has(parentType)
    ) {
      return text;
    }

    const parentContext = { ancestors: parentAncestors, root: context.root };
    const hasSubscript =
      Object.hasOwn(text, 'subscript') &&
      !ownsTextProperty(parentType, 'subscript', parentContext);
    const hasSuperscript =
      Object.hasOwn(text, 'superscript') &&
      !ownsTextProperty(parentType, 'superscript', parentContext);

    if (!hasSubscript && !hasSuperscript) return text;

    const subscript = hasSubscript ? Reflect.get(text, 'subscript') : undefined;
    const superscript = hasSuperscript
      ? Reflect.get(text, 'superscript')
      : undefined;

    if (subscript !== undefined && typeof subscript !== 'boolean') {
      throw new Error(
        `Legacy script mark at ${location}.subscript must be a boolean.`
      );
    }
    if (superscript !== undefined && typeof superscript !== 'boolean') {
      throw new Error(
        `Legacy script mark at ${location}.superscript must be a boolean.`
      );
    }
    if (subscript === true && superscript === true) {
      throw new Error(
        `Legacy script mark at ${location} cannot be both subscript and superscript.`
      );
    }

    const migrated =
      subscript === true ? 'sub' : superscript === true ? 'sup' : undefined;
    const current = Reflect.get(text, scriptKey);

    if (
      migrated !== undefined &&
      current !== undefined &&
      current !== migrated
    ) {
      throw new Error(
        `Legacy script mark at ${location} conflicts with ${scriptKey} "${formatMigrationValue(
          current
        )}".`
      );
    }

    const keysToRemove: string[] = [];

    if (hasSubscript) keysToRemove.push('subscript');
    if (hasSuperscript) keysToRemove.push('superscript');

    const next = withoutKeys(text, keysToRemove);

    return migrated === undefined ? next : { ...next, [scriptKey]: migrated };
  };

  const migrateDescendant = (
    input: unknown,
    location: string,
    path: Path,
    context: NodeContext
  ): Descendant => {
    if (isTextNode(input)) return migrateText(input, location, context);
    if (!isElementNode(input)) {
      throw new Error(`Invalid Plate document node at ${location}.`);
    }

    let changed = false;
    let { type } = input;

    if (
      (type === 'th' || type === 'tableCellHeader') &&
      !conversionTarget.schema.element(type) &&
      tableCellType
    ) {
      if (Object.hasOwn(input, 'header') && input.header !== true) {
        throw new Error(
          `Legacy table header at ${location} conflicts with header "${String(
            input.header
          )}".`
        );
      }
      type = tableCellType;
      changed = true;
    } else {
      const migratedType = typeMigrations.get(type);

      if (migratedType) {
        type = migratedType;
        changed = true;
      }
    }

    const childContext = {
      ancestors: [type, ...context.ancestors],
      root: context.root,
    };
    const children = input.children.map((child, index) => {
      const migrated = migrateDescendant(
        child,
        `${location}.children.${index}`,
        [...path, index],
        childContext
      );

      if (migrated !== child) changed = true;

      return migrated;
    });
    let element: ElementNode = changed ? { ...input, children, type } : input;

    if (
      (input.type === 'th' || input.type === 'tableCellHeader') &&
      type === tableCellType &&
      element.header !== true
    ) {
      element = { ...element, header: true };
    }

    if (firstPartyElementTypes.has(element.type)) {
      element = renameElementProperty(
        element,
        'align',
        'textAlign',
        location,
        context
      );
    }

    const legacyHeading = LEGACY_HEADING_TYPE_RE.exec(input.type);

    if (headingType && element.type === headingType && legacyHeading) {
      const level = Number(legacyHeading[1]);

      if (Object.hasOwn(element, 'level') && element.level !== level) {
        throw new Error(
          `Plate v53 migration collision at ${location}: heading "${
            input.type
          }" conflicts with level "${String(element.level)}".`
        );
      }
      if (element.level !== level) element = { ...element, level };
    }

    if (codeBlockType && element.type === codeBlockType) {
      element = renameElementProperty(
        element,
        'lang',
        'language',
        location,
        context
      );
    }

    if (tableType && element.type === tableType) {
      element = migrateProfileTableElement(
        element,
        input,
        location,
        context,
        strippedCellSizes,
        ownership
      );
    }

    if (tableRowType && element.type === tableRowType) {
      element = renameElementProperty(
        element,
        'size',
        'height',
        location,
        context
      );
    }

    if (tableCellType && element.type === tableCellType) {
      element = migrateProfileTableCellElement(
        element,
        input,
        location,
        context,
        strippedCellSizes,
        ownership
      );
    }

    if (
      declares(declared.list, element.type, 'listType', context) &&
      Object.hasOwn(element, 'listStyleType') &&
      !ownsProperty(element.type, 'listStyleType', context)
    ) {
      element = migrateProfileListElement(
        element,
        location,
        legacyListLocations
      );
    }

    if (!mediaTypes.has(element.type)) return element;

    return migrateProfileMediaElement({
      captionReplacements,
      childContext,
      context,
      conversionTarget,
      element,
      imageType,
      location,
      migrateDescendant,
      ownership,
      path,
      videoType,
    });
  };

  const migratedDocument = mapDocumentRoots(document, (rootChildren, root) => {
    const location = root === MAIN_ROOT_KEY ? 'main' : `roots.${root}`;
    const nodeRoot = root === MAIN_ROOT_KEY ? null : root;
    let changed = false;
    const next = rootChildren.map((child, index) => {
      const migrated = migrateDescendant(
        child,
        `${location}.${index}`,
        [index],
        {
          ancestors: [],
          root: nodeRoot,
        }
      );

      if (migrated !== child) changed = true;

      return migrated;
    }) as Value;
    const normalized = normalizeMigratedListChildren(
      next,
      location,
      headingType,
      legacyListLocations
    );

    return changed || normalized !== next ? normalized : rootChildren;
  });

  if (captionReplacements.size === 0) return { document: migratedDocument };

  const mapPoint = (point: Point, edge: PointEdge): Point => {
    const root = point.root ?? MAIN_ROOT_KEY;

    for (let depth = 1; depth < point.path.length; depth++) {
      const replacement = captionReplacements.get(
        pathKey(root, point.path.slice(0, depth))
      );

      if (!replacement) continue;

      const landing = edge === 'start' ? replacement.last : replacement.first;

      return { ...point, offset: landing.offset, path: [...landing.path] };
    }

    return point;
  };

  return {
    document: migratedDocument,
    ...createStageMapping(mapPoint),
  };
};
