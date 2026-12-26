import {
  type Descendant,
  type ElementNode,
  type NodeEntry,
  type Path,
  isElementNode,
  pathHasPrevious,
  pathPrevious,
} from '../core';
import { formatMigrationValue } from './migratePlateV54Stage.internal';
import type { Value } from './migration-schema.internal';

const BULLETED_LIST_STYLES = new Set([
  'circle',
  'disc',
  'disclosure-closed',
  'disclosure-open',
  'square',
]);

export type LegacyListMetadata = Readonly<{
  derivedStart: number | undefined;
}>;

export const normalizeListIndent = (value: unknown) =>
  typeof value === 'number' ? value : 1;

export const normalizeListStyle = (listType: unknown, listStyle: unknown) =>
  (listType === 'numbered' && listStyle === 'decimal') ||
  (listType === 'bulleted' && listStyle === 'disc')
    ? undefined
    : listStyle;

const readFiniteListNumber = (
  element: ElementNode,
  key: string,
  label: string,
  location: string
): number | undefined => {
  if (!Object.hasOwn(element, key)) return undefined;
  const value = Reflect.get(element, key);

  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} at ${location} must be a finite number.`);
  }

  return value;
};

export const migrateProfileListElement = (
  element: ElementNode,
  location: string,
  legacyListLocations: Map<string, LegacyListMetadata>
): ElementNode => {
  const legacyStyle = Reflect.get(element, 'listStyleType');

  if (typeof legacyStyle !== 'string') {
    throw new Error(
      `Legacy list style at ${location}.listStyleType must be a string.`
    );
  }

  const listType =
    legacyStyle === 'todo'
      ? 'task'
      : BULLETED_LIST_STYLES.has(legacyStyle)
        ? 'bulleted'
        : 'numbered';
  const listStyle =
    legacyStyle === 'todo' ||
    legacyStyle === 'disc' ||
    legacyStyle === 'decimal'
      ? undefined
      : legacyStyle;
  const equivalentDefaultStyle =
    legacyStyle === 'decimal'
      ? 'decimal'
      : legacyStyle === 'disc'
        ? 'disc'
        : undefined;

  if (Object.hasOwn(element, 'listType') && element.listType !== listType) {
    throw new Error(
      `Plate v53 migration collision at ${location}: listStyleType "${legacyStyle}" conflicts with listType "${String(
        element.listType
      )}".`
    );
  }
  if (
    Object.hasOwn(element, 'listStyle') &&
    element.listStyle !== undefined &&
    element.listStyle !== (listStyle ?? equivalentDefaultStyle)
  ) {
    throw new Error(
      `Plate v53 migration collision at ${location}: listStyleType "${legacyStyle}" conflicts with listStyle "${formatMigrationValue(
        element.listStyle
      )}".`
    );
  }

  const restart = readFiniteListNumber(
    element,
    'listRestart',
    'Legacy list restart',
    location
  );
  const restartPolite = readFiniteListNumber(
    element,
    'listRestartPolite',
    'Legacy polite list restart',
    location
  );
  const derivedStart = readFiniteListNumber(
    element,
    'listStart',
    'Legacy list start',
    location
  );
  const listRestart =
    restart !== undefined && restart !== 0 ? restart : undefined;
  const listStart =
    restartPolite !== undefined && restartPolite !== 0
      ? restartPolite
      : undefined;

  legacyListLocations.set(location, { derivedStart });

  const {
    listRestart: _listRestart,
    listRestartPolite: _listRestartPolite,
    listStart: _listStart,
    listStyle: _listStyle,
    listStyleType: _listStyleType,
    ...withoutLegacyList
  } = element;

  return {
    ...withoutLegacyList,
    listType,
    ...(listStyle === undefined ? {} : { listStyle }),
    ...(listRestart === undefined ? {} : { listRestart }),
    ...(listStart === undefined ? {} : { listStart }),
  };
};

export const normalizeMigratedListChildren = (
  inputChildren: Value,
  location: string,
  headingType: string | undefined,
  legacyListLocations: ReadonlyMap<string, LegacyListMetadata>
): Value => {
  const getNodeAtPath = (path: Path): Descendant | undefined => {
    let children: readonly Descendant[] = inputChildren;
    let node: Descendant | undefined;

    for (const index of path) {
      node = children[index];
      if (!node) return undefined;
      children = isElementNode(node) ? node.children : [];
    }

    return node;
  };
  const getElementEntry = (path: Path): NodeEntry<ElementNode> | undefined => {
    const node = getNodeAtPath(path);

    return node && isElementNode(node) ? [node, path] : undefined;
  };
  const isHeading = (element: ElementNode) =>
    headingType !== undefined && element.type === headingType;
  const getPreviousEntry = ([, path]: NodeEntry<ElementNode>) =>
    pathHasPrevious(path) ? getElementEntry(pathPrevious(path)) : undefined;

  const getPreviousListEntry = (
    entry: NodeEntry<ElementNode>
  ): NodeEntry<ElementNode> | undefined => {
    const [element] = entry;
    const indent = normalizeListIndent(element.indent);
    let previous = getPreviousEntry(entry);

    while (previous) {
      const [previousElement] = previous;
      const previousIndent = normalizeListIndent(previousElement.indent);
      const sameSequence =
        previousElement.listType === element.listType &&
        normalizeListStyle(
          previousElement.listType,
          previousElement.listStyle
        ) === normalizeListStyle(element.listType, element.listStyle);

      if (previousIndent < indent) return undefined;
      if (previousIndent === indent) {
        return sameSequence && isHeading(previousElement) === isHeading(element)
          ? previous
          : undefined;
      }

      previous = getPreviousEntry(previous);
    }

    return undefined;
  };

  let changed = false;
  const normalizeDescendant = (
    descendant: Descendant,
    path: Path,
    descendantLocation: string
  ): Descendant => {
    if (!isElementNode(descendant)) return descendant;

    const normalizedChildren = descendant.children.map((child, index) =>
      normalizeDescendant(
        child,
        [...path, index],
        `${descendantLocation}.children.${index}`
      )
    );
    const childrenChanged = normalizedChildren.some(
      (child, index) => child !== descendant.children[index]
    );
    let element = childrenChanged
      ? ({ ...descendant, children: normalizedChildren } as ElementNode)
      : descendant;
    const metadata = legacyListLocations.get(descendantLocation);

    if (
      metadata &&
      element.listType === 'numbered' &&
      metadata.derivedStart !== undefined &&
      metadata.derivedStart !== 1 &&
      !Object.hasOwn(element, 'listRestart') &&
      !Object.hasOwn(element, 'listStart') &&
      getPreviousListEntry([descendant, path]) === undefined
    ) {
      element = { ...element, listStart: metadata.derivedStart };
    }

    if (element !== descendant) changed = true;

    return element;
  };

  const normalized = inputChildren.map((child, index) =>
    normalizeDescendant(child, [index], `${location}.${index}`)
  ) as Value;

  return changed ? normalized : inputChildren;
};
