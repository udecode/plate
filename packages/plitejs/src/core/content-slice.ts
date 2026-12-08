import type {
  ContentSlice as ContentSliceValue,
  Descendant,
  DescendantIn,
  Element,
  Value,
} from '../interfaces';
import { ElementApi } from '../interfaces';
import { getDefined } from '../internal/get-defined';
import { PreparedTokenSlice } from './change/tokens';
import {
  isStructurallyImmutable,
  rememberDocumentNode,
  rememberDocumentNodes,
} from './clone';
import {
  getEditorJsonArrayItems,
  getEditorJsonRecordEntries,
  snapshotEditorJsonValue,
} from './value-codec';
import { countCoreWork } from './work';

export type ContentSlice<V extends Value = Value> = ContentSliceValue<V>;

type PreparedSlice = Readonly<{
  detached: boolean;
  variants: Map<string, ContentSliceValue>;
}>;

const trustedSlices = new WeakMap<object, PreparedSlice>();
const canonicalContentAuthorities = new WeakMap<object, object>();
const encodedSlices = new WeakMap<object, PreparedTokenSlice>();
const encodedContent = new WeakMap<object, PreparedTokenSlice>();

const assertOpenDepth = (
  content: readonly Descendant[],
  depth: number,
  edge: 'end' | 'start'
) => {
  let children = content;

  for (let level = 0; level < depth; level++) {
    const node = edge === 'start' ? children[0] : children.at(-1);

    if (!ElementApi.isElement(node)) {
      throw new Error(
        `Content slice open ${edge} exceeds its element context.`
      );
    }

    ({ children } = node);
  }
};

const invalidJson = (): never => {
  throw new Error('Content slice must encode to JSON-compatible data.');
};

const assertOpenDepths = (openStart: unknown, openEnd: unknown) => {
  if (
    !Number.isSafeInteger(openStart) ||
    !Number.isSafeInteger(openEnd) ||
    Object.is(openStart, -0) ||
    Object.is(openEnd, -0) ||
    (openStart as number) < 0 ||
    (openEnd as number) < 0
  ) {
    throw new Error('Content slice open depths must be non-negative integers.');
  }
};

const variantKey = (openStart: number, openEnd: number) =>
  `${openStart}:${openEnd}`;

const canMutateOwnDataProperty = (
  target: object,
  key: PropertyKey
): boolean => {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);

  return (
    descriptor !== undefined &&
    Object.hasOwn(descriptor, 'value') &&
    descriptor.writable === true &&
    descriptor.configurable === true
  );
};

const canFreezeRecordInPlace = (
  node: object,
  entries: ReadonlyArray<readonly [string, unknown]>
): boolean => {
  if (
    Object.isFrozen(node) ||
    Object.getPrototypeOf(node) !== Object.prototype
  ) {
    return false;
  }
  for (const [key] of entries) {
    if (!canMutateOwnDataProperty(node, key)) return false;
  }

  return true;
};

const snapshotSliceContent = (
  content: unknown,
  pathStack: number[] = [],
  seen?: WeakSet<object>,
  freezeOwned = false
): readonly Descendant[] => {
  const nodeSeen = seen ?? new WeakSet<object>();

  if (!Array.isArray(content)) {
    throw new Error('Content slice content must be an array.');
  }

  const items = getEditorJsonArrayItems(content) ?? invalidJson();
  const mutateArrayInPlace =
    freezeOwned &&
    !Object.isFrozen(content) &&
    Object.getPrototypeOf(content) === Array.prototype;
  let result = mutateArrayInPlace
    ? (content as Descendant[])
    : new Array<Descendant>(items.length);
  const writeResult = (index: number, value: Descendant) => {
    if (result === content && !canMutateOwnDataProperty(result, index)) {
      result = result.slice();
    }
    result[index] = value;
  };

  for (let index = 0; index < items.length; index += 1) {
    const node = items[index];

    pathStack.push(index);
    countCoreWork('pathComponents', pathStack.length);

    try {
      if (typeof node !== 'object' || node === null || Array.isArray(node)) {
        throw new Error(
          `Content slice node at [${pathStack}] must be a text or element object.`
        );
      }
      if (nodeSeen.has(node)) {
        throw new Error(
          `Content slice node at [${pathStack}] cannot be repeated or cyclic.`
        );
      }
      nodeSeen.add(node);

      const entries = getEditorJsonRecordEntries(node) ?? invalidJson();
      let hasChildren = false;
      let hasText = false;
      let textValue: unknown;
      let childrenValue: unknown;

      for (const [key, item] of entries) {
        if (key === 'children') {
          hasChildren = true;
          childrenValue = item;
        } else if (key === 'text') {
          hasText = true;
          textValue = item;
        }
      }

      if (hasChildren === hasText) {
        throw new Error(
          `Content slice node at [${pathStack}] must have exactly one structural field.`
        );
      }

      if (hasText && typeof textValue !== 'string') {
        throw new Error(
          `Content slice text at [${pathStack}] must be a string.`
        );
      }

      if (freezeOwned && canFreezeRecordInPlace(node, entries)) {
        const record = node as Record<string, unknown>;

        for (const [key, item] of entries) {
          if (key === 'children' || key === 'text') continue;
          if (
            item === null ||
            typeof item === 'boolean' ||
            typeof item === 'string' ||
            (typeof item === 'number' &&
              Number.isFinite(item) &&
              !Object.is(item, -0))
          ) {
            continue;
          }
          const snapped = snapshotEditorJsonValue(item, 'Content slice');

          if (snapped !== item) {
            if (key === '__proto__') {
              Object.defineProperty(record, key, {
                configurable: true,
                enumerable: true,
                value: snapped,
                writable: true,
              });
            } else {
              record[key] = snapped;
            }
          }
        }

        if (!hasText) {
          const frozenChildren = snapshotSliceContent(
            childrenValue,
            pathStack,
            nodeSeen,
            true
          );

          if (frozenChildren !== childrenValue) {
            record.children = frozenChildren;
          }
        }

        writeResult(
          index,
          rememberDocumentNode(Object.freeze(node as Descendant))
        );
        continue;
      }

      const nextNode: Record<string, unknown> = {};

      for (const [key, item] of entries) {
        if (key === 'children' || key === 'text') continue;
        const snapped = snapshotEditorJsonValue(item, 'Content slice');

        if (key === '__proto__') {
          Object.defineProperty(nextNode, key, {
            configurable: true,
            enumerable: true,
            value: snapped,
            writable: true,
          });
        } else {
          nextNode[key] = snapped;
        }
      }

      if (hasText) {
        nextNode.text = textValue;
      } else {
        nextNode.children = snapshotSliceContent(
          childrenValue,
          pathStack,
          nodeSeen,
          freezeOwned
        );
      }
      writeResult(
        index,
        rememberDocumentNode(Object.freeze(nextNode) as Descendant)
      );
    } finally {
      pathStack.pop();
    }
  }

  return Object.freeze(result);
};

const snapshotContentSlice = <V extends Value>(
  value: unknown
): ContentSliceValue<V> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Content slice must be an object.');
  }

  const entries = getEditorJsonRecordEntries(value) ?? invalidJson();

  const keys = entries.map(([key]) => key).sort();

  if (
    (keys.length !== 3 && keys.length !== 4) ||
    keys[0] !== 'content' ||
    keys[1] !== 'openEnd' ||
    keys[2] !== 'openStart' ||
    (keys.length === 4 && keys[3] !== 'roots')
  ) {
    throw new Error(
      'Content slice must contain only content, openEnd, openStart, and optional roots.'
    );
  }

  const fields = new Map(entries);
  const openStart = fields.get('openStart');
  const openEnd = fields.get('openEnd');
  const seen = new WeakSet<object>();

  assertOpenDepths(openStart, openEnd);
  const rootsValue = fields.get('roots');
  let roots: Readonly<Record<string, readonly Descendant[]>> | undefined;

  if (rootsValue !== undefined) {
    const rootEntries = getEditorJsonRecordEntries(rootsValue) ?? invalidJson();

    roots = Object.freeze(
      Object.fromEntries(
        rootEntries.map(([root, content]) => {
          if (root.length === 0 || root === 'main' || root === '__proto__') {
            throw new Error(
              'Content slice roots must use non-empty named root keys.'
            );
          }

          return [root, snapshotSliceContent(content, undefined, seen)];
        })
      )
    );
  }

  const result = Object.freeze({
    content: snapshotSliceContent(fields.get('content'), undefined, seen),
    openEnd: openEnd as number,
    openStart: openStart as number,
    ...(roots && Object.keys(roots).length > 0 ? { roots } : {}),
  }) as ContentSliceValue<V>;

  assertOpenDepth(result.content, result.openStart, 'start');
  assertOpenDepth(result.content, result.openEnd, 'end');

  return result;
};

const prepare = <V extends Value>(
  result: ContentSliceValue<V>,
  detached: boolean
): ContentSliceValue<V> => {
  const variants = new Map<string, ContentSliceValue>();

  variants.set(variantKey(result.openStart, result.openEnd), result);

  trustedSlices.set(
    result,
    Object.freeze({
      detached,
      variants,
    })
  );

  return result;
};

const snapshot = <V extends Value>(value: unknown): ContentSliceValue<V> =>
  prepare(snapshotContentSlice<V>(value), true);

const fromJSON = <V extends Value = Value>(
  value: unknown
): ContentSliceValue<V> => {
  if (typeof value === 'object' && value !== null && trustedSlices.has(value)) {
    return value as ContentSliceValue<V>;
  }

  return snapshot<V>(value);
};

type SliceValueFromContent<TContent extends readonly Descendant[]> = [
  Extract<TContent[number], Element>,
] extends [never]
  ? Value
  : ReadonlyArray<Extract<TContent[number], Element>>;

function closed<const TContent extends readonly Descendant[]>(
  content: TContent
): ContentSliceValue<SliceValueFromContent<TContent>>;
function closed<V extends Value>(
  content: ReadonlyArray<DescendantIn<V>>
): ContentSliceValue<V>;
function closed(content: readonly Descendant[]): ContentSliceValue {
  return snapshot<Value>({
    content,
    openEnd: 0,
    openStart: 0,
  });
}

const empty = closed<never>([]);

/**
 * Trust freshly owned, deeply immutable, shape-validated nodes.
 *
 * @internal
 */
export const createDetachedContentSlice = <V extends Value>(
  content: ReadonlyArray<DescendantIn<V>>,
  openStart: number,
  openEnd: number,
  options: Readonly<{
    /** Authority attesting that content is owned, deeply immutable, and canonical. */
    canonicalFor?: object;
    /** Validate and freeze freshly owned nodes in place in one pass. */
    freezeOwned?: boolean;
    /** Detached secondary roots referenced by the slice content. */
    roots?: Readonly<Record<string, ReadonlyArray<DescendantIn<V>>>>;
  }> = {}
): ContentSliceValue<V> => {
  assertOpenDepths(openStart, openEnd);
  const seen = new WeakSet<object>();

  if (options.freezeOwned) {
    let frozenRoots:
      | Readonly<Record<string, readonly Descendant[]>>
      | undefined;

    if (options.roots !== undefined) {
      const rootEntries =
        getEditorJsonRecordEntries(options.roots) ?? invalidJson();

      frozenRoots = Object.freeze(
        Object.fromEntries(
          rootEntries.map(([root, blocks]) => {
            if (root.length === 0 || root === 'main' || root === '__proto__') {
              throw new Error(
                'Content slice roots must use non-empty named root keys.'
              );
            }

            return [root, snapshotSliceContent(blocks, [], seen, true)];
          })
        )
      );
    }

    const frozenContent = snapshotSliceContent(content, [], seen, true);
    const result = Object.freeze({
      content: frozenContent,
      openEnd,
      openStart,
      ...(frozenRoots && Object.keys(frozenRoots).length > 0
        ? { roots: frozenRoots }
        : {}),
    }) as ContentSliceValue<V>;

    assertOpenDepth(result.content, result.openStart, 'start');
    assertOpenDepth(result.content, result.openEnd, 'end');

    if (options.canonicalFor) {
      canonicalContentAuthorities.set(frozenContent, options.canonicalFor);
    }

    return prepare(result, true);
  }

  const assertDeeplyFrozen = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return;
    if (!isStructurallyImmutable(value)) {
      throw new Error('Prepared content slice nodes must be deeply frozen.');
    }

    seen.add(value);
    for (const key in value) {
      if (Object.hasOwn(value, key)) {
        assertDeeplyFrozen((value as Readonly<Record<string, unknown>>)[key]);
      }
    }
  };

  if (options.canonicalFor) {
    if (
      !isStructurallyImmutable(content) ||
      (options.roots &&
        (!Object.isFrozen(options.roots) ||
          Object.values(options.roots).some(
            (children) => !isStructurallyImmutable(children)
          )))
    ) {
      throw new Error(
        'Canonical content slice nodes and roots must be frozen.'
      );
    }
  } else {
    assertDeeplyFrozen(content);
    assertDeeplyFrozen(options.roots);
  }

  rememberDocumentNodes(content);
  if (options.roots) {
    for (const rootChildren of Object.values(options.roots)) {
      rememberDocumentNodes(rootChildren);
    }
  }

  const result = Object.freeze({
    content,
    openEnd,
    openStart,
    ...(options.roots && Object.keys(options.roots).length > 0
      ? { roots: options.roots }
      : {}),
  }) as ContentSliceValue<V>;

  assertOpenDepth(result.content, result.openStart, 'start');
  assertOpenDepth(result.content, result.openEnd, 'end');

  if (options.canonicalFor) {
    canonicalContentAuthorities.set(content, options.canonicalFor);
  }

  return prepare(result, true);
};

/**
 * Read the schema authority that constructed canonical slice nodes.
 *
 * @internal
 */
export const getContentSliceCanonicalAuthority = (slice: ContentSliceValue) =>
  canonicalContentAuthorities.get(fromJSON(slice).content);

/**
 * Trust frozen nodes read directly from an immutable editor snapshot.
 *
 * @internal
 */
export const createContentSliceFromFragment = <V extends Value>(
  content: readonly Descendant[],
  openStart: number,
  openEnd: number,
  roots?: Readonly<Record<string, readonly Descendant[]>>
): ContentSliceValue<V> => {
  assertOpenDepths(openStart, openEnd);

  if (
    !content.every((node) => isStructurallyImmutable(node)) ||
    (roots &&
      Object.values(roots).some((children) =>
        children.some((node) => !isStructurallyImmutable(node))
      ))
  ) {
    return snapshot<V>({
      content,
      openEnd,
      openStart,
      ...(roots ? { roots } : {}),
    });
  }

  const frozenContent = Object.freeze([...content]);
  const frozenRoots =
    roots && Object.keys(roots).length > 0
      ? Object.freeze(
          Object.fromEntries(
            Object.entries(roots).map(([root, children]) => [
              root,
              Object.freeze([...children]),
            ])
          )
        )
      : undefined;

  assertOpenDepth(frozenContent, openStart, 'start');
  assertOpenDepth(frozenContent, openEnd, 'end');

  return prepare(
    Object.freeze({
      content: frozenContent,
      openEnd,
      openStart,
      ...(frozenRoots ? { roots: frozenRoots } : {}),
    }) as ContentSliceValue<V>,
    false
  );
};

/** Immutable open document content carried across host and insertion boundaries. */
export const ContentSlice = Object.freeze({
  closed,
  empty,
  fromJSON,
  withContent: <V extends Value>(
    slice: ContentSliceValue<V>,
    content: ReadonlyArray<DescendantIn<V>>,
    options: Readonly<{ open: 'closed' | 'preserve' }>
  ): ContentSliceValue<V> => {
    if (options.open !== 'closed' && options.open !== 'preserve') {
      throw new Error('Content slice openness must be closed or preserved.');
    }

    const source = fromJSON<V>(slice);
    const openEnd = options.open === 'closed' ? 0 : source.openEnd;
    const openStart = options.open === 'closed' ? 0 : source.openStart;

    if (
      content === source.content &&
      openEnd === source.openEnd &&
      openStart === source.openStart
    ) {
      return source;
    }

    const result = Object.freeze({
      content: snapshotSliceContent(content),
      openEnd,
      openStart,
      ...(source.roots ? { roots: source.roots } : {}),
    }) as ContentSliceValue<V>;

    assertOpenDepth(result.content, result.openStart, 'start');
    assertOpenDepth(result.content, result.openEnd, 'end');

    return prepare(result, true);
  },
});

/**
 * Whether a trusted slice owns detached content identities.
 *
 * @internal
 */
export const isDetachedContentSlice = (slice: ContentSliceValue) =>
  getDefined(trustedSlices.get(fromJSON(slice))).detached;

/**
 * Encode the complete trusted content behind a slice.
 *
 * @internal
 */
export const encodeContentSliceContent = (slice: ContentSliceValue) => {
  const value = fromJSON(slice);
  const prepared = getDefined(trustedSlices.get(value));
  let fullEncoded = encodedContent.get(value.content);

  if (!fullEncoded) {
    fullEncoded = prepared.detached
      ? PreparedTokenSlice.fromPreparedNodes(value.content)
      : PreparedTokenSlice.fromJSON(
          PreparedTokenSlice.fromNodes(value.content).toJSON()
        );
    encodedContent.set(value.content, fullEncoded);
  }

  return fullEncoded;
};

/**
 * Encode a trusted JSON slice while retaining its open edges.
 *
 * @internal
 */
export const encodeContentSlice = (slice: ContentSliceValue) => {
  const value = fromJSON(slice);
  let encoded = encodedSlices.get(value);

  if (encoded) return encoded;
  const fullEncoded = encodeContentSliceContent(value);

  encoded = fullEncoded.slice(
    value.openStart,
    fullEncoded.length - value.openEnd
  );
  encodedSlices.set(value, encoded);

  return encoded;
};

/**
 * Reuse one trusted content snapshot with different valid openness.
 *
 * @internal
 */
export const prepareContentSliceVariant = <V extends Value>(
  slice: ContentSliceValue<V>,
  openStart: number,
  openEnd: number
): ContentSliceValue<V> => {
  assertOpenDepths(openStart, openEnd);

  const source = fromJSON(slice);
  const prepared = getDefined(trustedSlices.get(source));
  const key = variantKey(openStart, openEnd);
  const cached = prepared.variants.get(key);

  if (cached) return cached as ContentSliceValue<V>;

  assertOpenDepth(source.content, openStart, 'start');
  assertOpenDepth(source.content, openEnd, 'end');

  const result = Object.freeze({
    content: source.content,
    openEnd,
    openStart,
    ...(source.roots ? { roots: source.roots } : {}),
  }) as ContentSliceValue<V>;

  trustedSlices.set(
    result,
    Object.freeze({
      detached: prepared.detached,
      variants: prepared.variants,
    })
  );
  prepared.variants.set(key, result);

  return result;
};

/**
 * Concatenate ordered slices at depth 0 while preserving outer open edges and
 * merging referenced detached roots.
 *
 * @internal
 */
export const concatContentSlices = <V extends Value>(
  slices: ReadonlyArray<ContentSliceValue<V>>
): ContentSliceValue<V> => {
  const nonEmpty = slices.filter((slice) => slice.content.length > 0);

  if (nonEmpty.length === 0) return ContentSlice.empty;
  if (nonEmpty.length === 1) return getDefined(nonEmpty[0]);

  const content = nonEmpty.flatMap((slice) => slice.content);
  const roots: Record<string, readonly Descendant[]> = {};

  for (const slice of nonEmpty) {
    if (!slice.roots) continue;
    for (const [key, children] of Object.entries(slice.roots)) {
      if (!Object.hasOwn(roots, key)) roots[key] = children;
    }
  }

  return createContentSliceFromFragment<V>(
    content,
    getDefined(nonEmpty[0]).openStart,
    getDefined(nonEmpty.at(-1)).openEnd,
    roots
  );
};
