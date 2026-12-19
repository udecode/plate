import {
  type Descendant,
  type ElementNode,
  isSafeObjectKey,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  RangeApi,
  SelectionApi,
  TextApi,
  type TextNode,
} from '../core';
import {
  isForbiddenCssProperty,
  isSafeInterchangeCssValue,
  sanitizeInterchangeStyleString,
  sanitizeInterchangeUrl,
} from '../interchange';
import type { DocumentMigrationContext } from './document-migrations';
import { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import {
  adjacentTextPoint,
  createRangeMapper,
  mapDocumentRoots,
  mapNodeSelectionPaths,
  pathKey,
  type PlateV54StageResult,
  type PointEdge,
  type ReplacementPoint,
} from './migratePlateV54Stage.internal';
import { readDocumentRootChildren } from './migration-schema.internal';

type TextPointMapping =
  | Readonly<{ kind: 'moved'; path: Path }>
  | Readonly<{
      first: ReplacementPoint;
      kind: 'replaced';
      last: ReplacementPoint;
    }>
  | Readonly<{ index: number; kind: 'removed'; parent: Path; root: string }>;

const sanitizeElementStyle = (element: ElementNode): ElementNode => {
  if (!Object.hasOwn(element, 'style')) return element;
  const raw = Reflect.get(element, 'style');

  if (typeof raw === 'string') {
    const clean = sanitizeInterchangeStyleString(raw);

    if (clean === raw) return element;
    const { style: _style, ...rest } = element;

    return clean.length > 0 ? { ...rest, style: clean } : rest;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    let changed = false;
    const cleanStyle: Record<string, unknown> = {};

    for (const [sk, sv] of Object.entries(rec)) {
      if (
        !isSafeObjectKey(sk) ||
        isForbiddenCssProperty(sk) ||
        (typeof sv === 'string' && !isSafeInterchangeCssValue(sv, sk))
      ) {
        changed = true;
        continue;
      }
      cleanStyle[sk] = sv;
    }
    if (!changed) return element;
    const { style: _style, ...rest } = element;

    return Object.keys(cleanStyle).length > 0
      ? { ...rest, style: cleanStyle }
      : rest;
  }

  return element;
};

export const migratePlateV54Urls = ({
  document,
  target: conversionTarget,
}: Pick<
  DocumentMigrationContext,
  'document' | 'target'
>): PlateV54StageResult => {
  const { elementType, mediaTypes } = resolveV54BuiltIns(conversionTarget);
  const fileType = elementType('file');
  const linkType = elementType('link');
  const paragraphType = elementType('paragraph') ?? 'paragraph';

  const rejects = (element: ElementNode, key: string) => {
    const value = Reflect.get(element, key);
    const validate = conversionTarget.schema.property({
      key,
      placement: 'element',
      type: element.type,
    })?.value.validate;

    return (
      Object.hasOwn(element, key) &&
      typeof value === 'string' &&
      validate !== undefined &&
      !validate(value)
    );
  };
  const rejectsLinkHref = (element: ElementNode) => {
    if (!Object.hasOwn(element, 'href')) return false;
    const href = Reflect.get(element, 'href');

    if (typeof href !== 'string') return false;

    return href !== '' && sanitizeInterchangeUrl(href, 'navigation') === null;
  };
  const styleMarkKeys = new Set([
    'backgroundColor',
    'color',
    'fontFamily',
    'fontSize',
  ]);
  const isUnsafeStyleMarkValue = (key: string, value: unknown): boolean => {
    if (!styleMarkKeys.has(key) || typeof value !== 'string') return false;
    const validate = conversionTarget.schema.property({
      key,
      placement: 'text',
    })?.value.validate;

    return validate !== undefined && !validate(value);
  };
  const stripUnsafeStyleMarks = (leaf: TextNode): TextNode => {
    let next: Record<string, unknown> | undefined;

    for (const key of styleMarkKeys) {
      if (!Object.hasOwn(leaf, key)) continue;
      if (isUnsafeStyleMarkValue(key, Reflect.get(leaf, key))) {
        next ??= { ...leaf };
        delete next[key];
      }
    }

    const authored = Reflect.get(leaf, 'authored');

    if (Array.isArray(authored)) {
      let authoredChanged = false;
      const sanitized: unknown[] = [];

      for (const entry of authored) {
        if (
          !entry ||
          typeof entry !== 'object' ||
          Reflect.get(entry, 'kind') !== 'format'
        ) {
          sanitized.push(entry);
          continue;
        }
        const key = Reflect.get(entry, 'key');

        if (typeof key !== 'string' || !styleMarkKeys.has(key)) {
          sanitized.push(entry);
          continue;
        }

        const hasBefore = Object.hasOwn(entry, 'before');
        const beforeUnsafe =
          hasBefore &&
          isUnsafeStyleMarkValue(key, Reflect.get(entry, 'before'));
        const write = Reflect.get(entry, 'write');
        const writeUnsafe =
          !!write &&
          typeof write === 'object' &&
          Reflect.get(write, 'kind') === 'set' &&
          isUnsafeStyleMarkValue(key, Reflect.get(write, 'value'));

        if (!beforeUnsafe && !writeUnsafe) {
          sanitized.push(entry);
          continue;
        }

        authoredChanged = true;
        const nextHasBefore = hasBefore && !beforeUnsafe;
        const nextWrite = writeUnsafe ? { kind: 'remove' } : write;

        if (
          !nextHasBefore &&
          nextWrite &&
          typeof nextWrite === 'object' &&
          Reflect.get(nextWrite, 'kind') === 'remove'
        ) {
          continue;
        }

        const cleaned = { ...(entry as Record<string, unknown>) };

        if (beforeUnsafe) delete cleaned.before;
        if (writeUnsafe) cleaned.write = nextWrite;
        sanitized.push(cleaned);
      }

      if (authoredChanged) {
        next ??= { ...leaf };
        if (sanitized.length > 0) next.authored = sanitized;
        else delete next.authored;
      }
    }

    return (next as TextNode | undefined) ?? leaf;
  };
  const pointMappings = new Map<string, TextPointMapping>();
  const elementTargets = new Map<string, Path | null>();
  const recordedKeys: string[] = [];

  const migrateDescendant = (
    input: Descendant,
    from: Path,
    to: Path,
    root: string,
    record: boolean
  ): readonly Descendant[] => {
    if (TextApi.isText(input)) {
      if (record) {
        const key = pathKey(root, from);

        pointMappings.set(key, { kind: 'moved', path: to });
        recordedKeys.push(key);
      }

      return [stripUnsafeStyleMarks(input)];
    }

    const isLegacyLink =
      input.type === linkType || (!linkType && input.type === 'a');
    const unwrap =
      (input.type === linkType &&
        (rejects(input, 'url') || rejectsLinkHref(input))) ||
      (isLegacyLink && rejectsLinkHref(input));
    const replace =
      !unwrap && mediaTypes.has(input.type) && rejects(input, 'url');
    const recorded = recordedKeys.length;
    const children = unwrap
      ? migrateChildren(
          input.children,
          from,
          to.slice(0, -1),
          root,
          true,
          to.at(-1)
        )
      : migrateChildren(input.children, from, to, root, record || replace);

    if (unwrap) {
      elementTargets.set(pathKey(root, from), null);

      return children;
    }

    let element: ElementNode =
      children === input.children
        ? input
        : { ...input, children: [...children] };

    element = sanitizeElementStyle(element);

    if (replace) {
      const label = Reflect.get(
        element,
        element.type === fileType ? 'name' : 'alt'
      );
      const caption = children.some(
        (child) => !TextApi.isText(child) || child.text !== ''
      );
      const labelText =
        !caption && typeof label === 'string' && label !== ''
          ? label
          : undefined;
      const content = caption
        ? [...children]
        : labelText !== undefined
          ? [{ text: labelText }]
          : undefined;

      elementTargets.set(pathKey(root, from), content ? to : null);
      if (!caption) {
        const removalParent = to.slice(0, -1);
        const removalIndex = to.at(-1) ?? 0;

        for (const key of recordedKeys.slice(recorded)) {
          pointMappings.set(
            key,
            labelText !== undefined
              ? {
                  first: { offset: 0, path: [...to, 0] },
                  kind: 'replaced',
                  last: { offset: labelText.length, path: [...to, 0] },
                }
              : {
                  index: removalIndex,
                  kind: 'removed',
                  parent: removalParent,
                  root,
                }
          );
        }
      }

      return content ? [{ children: content, type: paragraphType }] : [];
    }

    if (record) elementTargets.set(pathKey(root, from), to);
    if (mediaTypes.has(element.type) && rejects(element, 'sourceUrl')) {
      const { sourceUrl: _sourceUrl, ...withoutSourceUrl } = element;

      return [withoutSourceUrl];
    }

    const urlProperty = conversionTarget.schema.property({
      key: 'url',
      placement: 'element',
      type: element.type,
    });

    if (urlProperty && !urlProperty.value.required && rejects(element, 'url')) {
      const { url: _url, ...withoutUrl } = element;

      return [withoutUrl];
    }

    return [element];
  };

  function migrateChildren(
    children: readonly Descendant[],
    from: Path,
    to: Path,
    root: string,
    record: boolean,
    start = 0
  ): readonly Descendant[] {
    let changed = false;
    const next: Descendant[] = [];

    children.forEach((child, index) => {
      const at = start + next.length;
      const migrated = migrateDescendant(
        child,
        [...from, index],
        [...to, at],
        root,
        record || at !== index
      );

      if (migrated.length !== 1 || migrated[0] !== child) changed = true;
      next.push(...migrated);
    });

    return changed ? next : children;
  }

  const migratedDocument = mapDocumentRoots(document, (rootChildren, root) =>
    migrateChildren(rootChildren, [], [], root, false)
  );

  if (migratedDocument === document) return { document };

  const rootChildrenOf = (root: string) =>
    readDocumentRootChildren(migratedDocument, root) ?? [];

  const mapPoint = (point: Point, edge: PointEdge): Point | null => {
    const key = pathKey(point.root ?? MAIN_ROOT_KEY, point.path);
    const mapping = pointMappings.get(key);

    if (!mapping) return point;
    if (mapping.kind === 'moved') {
      return { ...point, path: [...mapping.path] };
    }
    if (mapping.kind === 'replaced') {
      const landing = edge === 'start' ? mapping.last : mapping.first;

      return { ...point, offset: landing.offset, path: [...landing.path] };
    }

    const rootChildren = rootChildrenOf(mapping.root);
    const landing =
      edge === 'start'
        ? adjacentTextPoint(
            rootChildren,
            mapping.parent,
            mapping.index,
            'forward'
          )
        : edge === 'end'
          ? adjacentTextPoint(
              rootChildren,
              mapping.parent,
              mapping.index,
              'backward'
            )
          : (adjacentTextPoint(
              rootChildren,
              mapping.parent,
              mapping.index,
              'backward'
            ) ??
            adjacentTextPoint(
              rootChildren,
              mapping.parent,
              mapping.index,
              'forward'
            ));

    return landing
      ? { ...point, offset: landing.offset, path: [...landing.path] }
      : null;
  };

  return {
    document: migratedDocument,
    mapRange: createRangeMapper(mapPoint),
    mapSelection: (selection) => {
      if (!selection) return selection;
      if (RangeApi.isRange(selection)) {
        const anchor = mapPoint(selection.anchor, 'caret');
        const focus = mapPoint(selection.focus, 'caret');

        return anchor && focus ? { ...selection, anchor, focus } : null;
      }
      if (SelectionApi.isNode(selection)) {
        return mapNodeSelectionPaths(selection, (root, source) => {
          const key = pathKey(root, source);

          return elementTargets.has(key)
            ? (elementTargets.get(key) ?? null)
            : source;
        });
      }

      return selection;
    },
  };
};
