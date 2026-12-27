import {
  MAIN_ROOT_KEY,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  nodeText,
  pathIsAncestor,
  type Descendant,
  type ElementNode,
  type Path,
  type Point,
  type TextNode,
} from '../core';
import {
  isForbiddenCssProperty,
  isSafeInterchangeCssValue,
  sanitizeInterchangeStyleString,
  sanitizeInterchangeUrl,
} from '../interchange';
import type { AuthoredMark } from './authored.internal';
import { rootChildrenOf as readRoot } from './envelope.internal';
import {
  adjacentTextPoint,
  mapStage,
  isDeclaredMigrationTextProperty,
  isRecord,
  mapDocumentRoots,
  mapElements,
  pathKey,
  mappedPath,
  builtinsFor,
  type StageResult,
  type PointEdge,
  type ReplacementPoint,
  type StageInput,
  withoutKeys,
} from './v54-context.internal';
import { drawingText, replacementText } from './v54-review.internal';

const LEGACY_INPUT_TRIGGERS = new Map([
  ['emoji_input', ':'],
  ['footnoteInput', '[^'],
  ['mention_input', '@'],
  ['slash_input', '/'],
]);
type KeptChildIndex = number;
type Replacement = Readonly<{
  caret: ReplacementPoint;
  elementIndex?: number;
}> &
  (
    | Readonly<{ endEdge: ReplacementPoint; startEdge: ReplacementPoint }>
    | Readonly<{
        text: (inner: readonly number[], offset: number) => ReplacementPoint;
      }>
  );
type ChildMapping = KeptChildIndex | Replacement;

const shown = (value: unknown, fallback: string): string => {
  if (value === null || value === undefined) return fallback;
  if (Array.isArray(value)) return value.join(',');
  if (typeof value === 'object') return '[object Object]';

  return typeof value === 'string' ? value : JSON.stringify(value);
};

const drawingData = (drawing: ElementNode): Record<string, unknown> => {
  const { data } = drawing;

  return isRecord(data) ? data : {};
};

const hasContent = (input: ElementNode) =>
  input.children.some((child) => !isTextNode(child) || child.text !== '');

const lettersBefore = (
  children: readonly Descendant[],
  [index, ...inner]: readonly number[]
): number => {
  const before = children
    .slice(0, index)
    .reduce((length, child) => length + nodeText(child).length, 0);
  const child = children[index];

  return inner.length > 0 && isElementNode(child)
    ? before + lettersBefore(child.children, inner)
    : before;
};

export const migrateInputs = ({
  document,
  target,
}: StageInput): StageResult => {
  const childMappings = new Map<string, ChildMapping[]>();
  const drawingTarget = target.schema.element('code_drawing')
    ? undefined
    : builtinsFor(target).elementType('codeBlock');

  const drawing = (
    source: ElementNode,
    codeBlockType: string,
    location: string
  ): ElementNode => {
    const { data: _data, ...input } = source;
    const record = drawingData(source);
    const authored = Reflect.get(input, 'authored') as
      | readonly AuthoredMark[]
      | undefined;

    if (
      authored?.some((mark) => mark.kind === 'format' && mark.key === 'data')
    ) {
      throw new Error(
        `Plate v54 migration cannot keep the suggested change to the drawing at ${location}, because the code block it becomes has no data.`
      );
    }

    return {
      ...input,
      children: [
        Object.hasOwn(record, 'code')
          ? drawingText(input, shown(record.code, ''))
          : replacementText(input.children, nodeText(input), location),
      ],
      language: shown(record.drawingType, 'Mermaid').toLowerCase(),
      type: codeBlockType,
    };
  };

  const literal = (
    input: ElementNode,
    trigger: string,
    previous: Descendant | undefined
  ): Descendant[] => {
    const storedTrigger = Reflect.get(input, 'trigger');
    const value = Reflect.get(input, 'value');
    const stored =
      typeof storedTrigger === 'string' && storedTrigger !== ''
        ? storedTrigger
        : trigger;
    const prefix =
      stored === '[^' &&
      previous !== undefined &&
      isTextNode(previous) &&
      previous.text.endsWith('[')
        ? '^'
        : stored;

    if (hasContent(input)) return [{ text: prefix }, ...input.children];

    return [
      {
        text: prefix + (typeof value === 'string' ? value : ''),
      },
    ];
  };

  const visitChildren = (
    children: readonly Descendant[],
    from: readonly number[],
    to: readonly number[],
    root: string
  ): readonly Descendant[] => {
    const next: Descendant[] = [];
    const mapping: ChildMapping[] = [];
    let changed = false;

    children.forEach((child, index) => {
      const at = next.length;

      if (
        drawingTarget &&
        isElementNode(child) &&
        child.type === 'code_drawing'
      ) {
        const location = [
          root === MAIN_ROOT_KEY ? 'children' : `roots.${root}`,
          [...from, index].join('.children.'),
        ].join('.');

        const path = [...to, at, 0];
        const start = { offset: 0, path };

        next.push(drawing(child, drawingTarget, location));
        mapping.push(
          Object.hasOwn(drawingData(child), 'code')
            ? {
                caret: start,
                elementIndex: at,
                endEdge: start,
                startEdge: { offset: nodeText(next[at]).length, path },
              }
            : {
                caret: start,
                elementIndex: at,
                text: (inner, offset) => ({
                  offset: lettersBefore(child.children, inner) + offset,
                  path,
                }),
              }
        );
        changed = true;

        return;
      }

      const trigger = isElementNode(child)
        ? LEGACY_INPUT_TRIGGERS.get(child.type)
        : undefined;

      if (trigger !== undefined && isElementNode(child)) {
        const text = literal(child, trigger, next.at(-1));
        const last = text.at(-1);

        next.push(...text);

        const end = {
          offset: last && isTextNode(last) ? last.text.length : 0,
          path: [...to, next.length - 1],
        };

        mapping.push(
          hasContent(child)
            ? {
                caret: end,
                text: ([first, ...inner], offset) => ({
                  offset,
                  path: [...to, at + 1 + first, ...inner],
                }),
              }
            : {
                caret: end,
                endEdge: { offset: 0, path: end.path },
                startEdge: end,
              }
        );
        changed = true;

        return;
      }

      mapping.push(at);
      if (at !== index) changed = true;

      if (isTextNode(child)) {
        next.push(child);

        return;
      }

      const migrated = visitChildren(
        child.children,
        [...from, index],
        [...to, at],
        root
      );

      next.push(
        migrated === child.children
          ? child
          : { ...child, children: [...migrated] }
      );
      if (migrated !== child.children) changed = true;
    });

    if (!changed) return children;

    childMappings.set(pathKey(root, from), mapping);

    return next;
  };

  const migratedDoc = mapDocumentRoots(document, (rootChildren, root) =>
    visitChildren(rootChildren, [], [], root)
  );

  if (migratedDoc === document) return { document };

  const mapPoint = (point: Point, edge: PointEdge): Point => {
    const root = point.root ?? MAIN_ROOT_KEY;
    const path: number[] = [];

    for (const [depth, index] of point.path.entries()) {
      const mapped = childMappings.get(
        pathKey(root, point.path.slice(0, depth))
      )?.[index];

      if (mapped === undefined) {
        path.push(index);
        continue;
      }
      if (typeof mapped === 'number') {
        path.push(mapped);
        continue;
      }

      const landing =
        edge === 'caret'
          ? mapped.caret
          : 'text' in mapped
            ? mapped.text(point.path.slice(depth + 1), point.offset)
            : edge === 'start'
              ? mapped.startEdge
              : mapped.endEdge;

      return { ...point, offset: landing.offset, path: [...landing.path] };
    }

    return { ...point, path };
  };

  const mapElementPath = (root: string, source: Path): Path | null => {
    const path: number[] = [];

    for (const [depth, index] of source.entries()) {
      const mapped = childMappings.get(pathKey(root, source.slice(0, depth)))?.[
        index
      ];

      if (mapped === undefined) {
        path.push(index);
        continue;
      }
      if (typeof mapped === 'number') {
        path.push(mapped);
        continue;
      }
      if (depth === source.length - 1 && mapped.elementIndex !== undefined) {
        path.push(mapped.elementIndex);

        return path;
      }

      return null;
    }

    return path;
  };

  return {
    document: migratedDoc,
    ...mapStage(mapPoint, mapElementPath),
  };
};

type CodePointMapping = Readonly<{ offset: number; path: Path }>;

export const migrateCodeBlocks = ({
  document,
  target,
}: StageInput): StageResult => {
  const codeBlockType = builtinsFor(target).elementType('codeBlock');

  if (!codeBlockType) return { document };

  const pointMappings = new Map<string, CodePointMapping>();
  const flattenedBlocks = new Map<string, Path[]>();
  const collectPointMappings = (
    input: Descendant,
    path: Path,
    targetPath: Path,
    root: string,
    offset: number
  ): number => {
    if (isTextNode(input)) {
      pointMappings.set(pathKey(root, path), {
        offset,
        path: targetPath,
      });

      return offset + input.text.length;
    }

    return input.children.reduce(
      (nextOffset, child, index) =>
        collectPointMappings(
          child,
          [...path, index],
          targetPath,
          root,
          nextOffset
        ),
      offset
    );
  };
  const isDisallowedDeclaredCodeTextProperty = (
    key: string,
    ancestors: readonly string[],
    root: string
  ) =>
    isDeclaredMigrationTextProperty(target, key) &&
    !target.schema.property({
      ancestors,
      key,
      placement: 'text',
      root: root === MAIN_ROOT_KEY ? null : root,
      type: codeBlockType,
    });
  const stripDisallowedCodeText = (
    child: TextNode,
    ancestors: readonly string[],
    root: string
  ): TextNode => {
    let changed = false;
    const next: Record<string, unknown> = { text: child.text };

    for (const [key, value] of Object.entries(child)) {
      if (key === 'text') continue;
      if (isDisallowedDeclaredCodeTextProperty(key, ancestors, root)) {
        changed = true;
        continue;
      }
      if (key === 'authored' && Array.isArray(value)) {
        const filtered = (value as readonly AuthoredMark[]).filter(
          (mark) =>
            mark.kind !== 'format' ||
            (typeof mark.key === 'string' &&
              !isDisallowedDeclaredCodeTextProperty(mark.key, ancestors, root))
        );

        if (filtered.length !== value.length) changed = true;

        if (filtered.length > 0) next[key] = filtered;

        continue;
      }
      next[key] = value;
    }

    return changed ? (next as TextNode) : child;
  };
  const migrated = mapElements(document, (input, path, root, ancestors) => {
    if (input.type !== codeBlockType) return undefined;
    const location = `${
      root === MAIN_ROOT_KEY ? 'children' : `roots.${root}`
    }.${path.join('.children.')}`;
    if (
      input.children.length > 0 &&
      input.children.every((child) => isTextNode(child))
    ) {
      let changed = false;
      const children = input.children.map((child) => {
        const nextChild = stripDisallowedCodeText(child, ancestors, root);

        if (nextChild !== child) changed = true;

        return nextChild;
      });

      return changed ? { ...input, children } : input;
    }

    if (!input.children.every((child) => isElementNode(child))) {
      throw new Error(
        `Plate v54 migration cannot flatten code block at ${location}: expected legacy line elements.`
      );
    }

    let offset = 0;

    input.children.forEach((line, index) => {
      offset = collectPointMappings(
        line,
        [...path, index],
        [...path, 0],
        root,
        offset
      );
      if (index < input.children.length - 1) offset += 1;
    });
    const blocks = flattenedBlocks.get(root);

    if (blocks) blocks.push(path);
    else flattenedBlocks.set(root, [path]);

    return {
      ...input,
      children: [
        replacementText(
          input.children,
          input.children.map((child) => nodeText(child)).join('\n'),
          location
        ),
      ],
    };
  });
  if (migrated === document) return { document };

  const mapPoint = (point: Point): Point => {
    const mapping = pointMappings.get(
      pathKey(point.root ?? MAIN_ROOT_KEY, point.path)
    );

    return mapping
      ? {
          ...point,
          offset: mapping.offset + point.offset,
          path: [...mapping.path],
        }
      : point;
  };

  return {
    document: migrated,
    ...mapStage(mapPoint, (root, source) => {
      const blocks = flattenedBlocks.get(root);

      return blocks?.some((blockPath) => pathIsAncestor(blockPath, source))
        ? null
        : source;
    }),
  };
};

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
    const rest = withoutKeys(element, ['style']);

    return clean.length > 0 ? { ...rest, style: clean } : rest;
  }
  if (isRecord(raw)) {
    let changed = false;
    const cleanStyle: Record<string, unknown> = {};

    for (const [sk, sv] of Object.entries(raw)) {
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
    const rest = withoutKeys(element, ['style']);

    return Object.keys(cleanStyle).length > 0
      ? { ...rest, style: cleanStyle }
      : rest;
  }

  return element;
};

export const migrateUrls = ({ document, target }: StageInput): StageResult => {
  const { elementType, mediaTypes } = builtinsFor(target);
  const fileType = elementType('file');
  const linkType = elementType('link');
  const paragraphType = elementType('paragraph') ?? 'paragraph';

  const rejects = (element: ElementNode, key: string) => {
    const value = Reflect.get(element, key);
    const validate = target.schema.property({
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
    const validate = target.schema.property({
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

  const visitNode = (
    input: Descendant,
    from: Path,
    to: Path,
    root: string,
    record: boolean
  ): readonly Descendant[] => {
    if (isTextNode(input)) {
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
      ? visitChildren(
          input.children,
          from,
          to.slice(0, -1),
          root,
          true,
          to.at(-1)
        )
      : visitChildren(input.children, from, to, root, record || replace);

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
        (child) => !isTextNode(child) || child.text !== ''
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
      return [withoutKeys(element, ['sourceUrl'])];
    }

    const urlProperty = target.schema.property({
      key: 'url',
      placement: 'element',
      type: element.type,
    });

    if (urlProperty && !urlProperty.value.required && rejects(element, 'url')) {
      return [withoutKeys(element, ['url'])];
    }

    return [element];
  };

  function visitChildren(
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
      const migrated = visitNode(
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

  const migratedDoc = mapDocumentRoots(document, (rootChildren, root) =>
    visitChildren(rootChildren, [], [], root, false)
  );

  if (migratedDoc === document) return { document };

  const rootChildrenOf = (root: string) => readRoot(migratedDoc, root) ?? [];

  const mapPoint = (point: Point, edge: PointEdge): Point | null => {
    const key = pathKey(point.root ?? MAIN_ROOT_KEY, point.path);
    const mapping = pointMappings.get(key);

    if (!mapping) return point;
    if (mapping.kind === 'moved') return { ...point, path: [...mapping.path] };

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
    document: migratedDoc,
    ...mapStage(mapPoint, (root, source) =>
      mappedPath(elementTargets, root, source)
    ),
  };
};
