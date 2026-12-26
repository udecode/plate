import {
  type Descendant,
  type ElementNode,
  MAIN_ROOT_KEY,
  type Path,
  isElementNode,
  isTextNode,
} from '../core';
import type { DocumentMigrationTarget } from './document-migrations';
import type {
  NodeContext,
  PropertyOwnership,
} from './migratePlateV54Ownership.internal';
import {
  edgeTextPoint,
  pathKey,
  type ReplacementPoint,
  withoutKeys,
} from './migratePlateV54Stage.internal';

export type CaptionReplacement = Readonly<{
  first: ReplacementPoint;
  last: ReplacementPoint;
}>;

const isAbsentCaption = (children: readonly Descendant[]) =>
  children.length === 0 ||
  (children.length === 1 &&
    isTextNode(children[0]) &&
    children[0].text === '' &&
    Object.keys(children[0]).every((key) => key === 'text'));

export const migrateProfileMediaElement = ({
  captionReplacements,
  childContext,
  context,
  conversionTarget,
  element: initialElement,
  imageType,
  location,
  migrateDescendant,
  ownership,
  path,
  videoType,
}: Readonly<{
  captionReplacements: Map<string, CaptionReplacement>;
  childContext: NodeContext;
  context: NodeContext;
  conversionTarget: DocumentMigrationTarget;
  element: ElementNode;
  imageType: string | undefined;
  location: string;
  migrateDescendant: (
    input: unknown,
    location: string,
    path: Path,
    context: NodeContext
  ) => Descendant;
  ownership: PropertyOwnership;
  path: Path;
  videoType: string | undefined;
}>): ElementNode => {
  let element = initialElement;

  if (imageType && element.type === imageType) {
    element = ownership.renameElementProperty(
      element,
      'initialHeight',
      'naturalHeight',
      location,
      context
    );
    element = ownership.renameElementProperty(
      element,
      'initialWidth',
      'naturalWidth',
      location,
      context
    );
  }

  if (
    Object.hasOwn(element, 'isUpload') &&
    !ownership.ownsProperty(element.type, 'isUpload', context)
  ) {
    const isUpload = Reflect.get(element, 'isUpload');

    if (typeof isUpload !== 'boolean') {
      throw new Error(
        `Legacy media isUpload at ${location} must be a boolean.`
      );
    }
    if (
      isUpload &&
      videoType &&
      element.type === videoType &&
      Object.hasOwn(element, 'provider') &&
      element.provider !== 'file'
    ) {
      throw new Error(
        `Plate v53 migration collision at ${location}: isUpload conflicts with provider "${String(
          element.provider
        )}".`
      );
    }

    const withoutUpload = withoutKeys(element, ['isUpload']);

    element =
      isUpload && videoType && element.type === videoType
        ? { ...withoutUpload, provider: 'file' }
        : withoutUpload;
  }

  const removePlaceholder =
    Object.hasOwn(element, 'placeholderId') &&
    !ownership.ownsProperty(element.type, 'placeholderId', context);

  if (!Object.hasOwn(element, 'url') || removePlaceholder) {
    const properties = removePlaceholder
      ? withoutKeys(element, ['placeholderId'])
      : element;

    element = {
      ...properties,
      ...(Object.hasOwn(element, 'url') ? {} : { url: '' }),
    };
  }

  if (
    !Object.hasOwn(element, 'caption') ||
    ownership.ownsProperty(element.type, 'caption', context)
  ) {
    return element;
  }

  const legacyCaption = Reflect.get(element, 'caption');

  if (!Array.isArray(legacyCaption)) {
    throw new Error(`Legacy media caption at ${location} must be an array.`);
  }

  const isInlineCaptionChild = (child: Descendant) =>
    isTextNode(child) ||
    (isElementNode(child) && conversionTarget.schema.isInline(child));
  const direct = element.children;
  const migratedLegacy = legacyCaption.map((child, index) =>
    migrateDescendant(
      child,
      `${location}.caption.${index}`,
      [...path, index],
      childContext
    )
  );
  let legacy: Descendant[];

  if (migratedLegacy.every(isInlineCaptionChild)) {
    legacy = migratedLegacy;
  } else if (
    migratedLegacy.length === 1 &&
    isElementNode(migratedLegacy[0]) &&
    migratedLegacy[0].children.every(isInlineCaptionChild)
  ) {
    legacy = [...migratedLegacy[0].children];
  } else {
    throw new Error(
      `Legacy media caption at ${location} must contain inline content or one block wrapper.`
    );
  }
  if (!direct.every(isInlineCaptionChild)) {
    throw new Error(
      `Media caption at ${location}.children must contain inline content.`
    );
  }

  const nonEmptySources = [direct, legacy].filter(
    (source) => !isAbsentCaption(source)
  );

  if (nonEmptySources.length > 1) {
    throw new Error(
      `Media element at ${location} has multiple non-empty caption sources.`
    );
  }

  const migratedElement = withoutKeys(element, ['caption']);
  const rootKey = context.root ?? MAIN_ROOT_KEY;
  let nextChildren: readonly Descendant[];

  if (nonEmptySources[0] === direct) {
    nextChildren = direct;
  } else if (nonEmptySources[0] === legacy) {
    nextChildren = legacy;
    captionReplacements.set(pathKey(rootKey, path), {
      first: edgeTextPoint(legacy, path, 'first'),
      last: edgeTextPoint(legacy, path, 'last'),
    });
  } else if (
    direct.length === 1 &&
    isTextNode(direct[0]) &&
    direct[0].text === ''
  ) {
    nextChildren = direct;
  } else {
    nextChildren = [{ text: '' }];
    const start = { offset: 0, path: [...path, 0] };

    captionReplacements.set(pathKey(rootKey, path), {
      first: start,
      last: start,
    });
  }

  return {
    ...migratedElement,
    children: nextChildren,
  };
};
