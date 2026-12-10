import {
  type ContentSlice,
  type Descendant,
  type Element,
  ElementApi,
  type Path,
  type Point,
  TextApi,
} from '../interfaces';
import type {
  AnyEditor as Editor,
  EditorDocumentValue,
} from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import { readDocumentRootChildren } from '../internal/root-location';
import { inheritNodeKey } from '../utils/node-keys';
import { setNodesChange } from './change/atomic-ops';
import type { SinceValidated } from './change/builder';
import {
  createInternalDocumentChange,
  type DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentRootChange,
  mapInternalDocumentChangePosition,
  valueRootIndex,
} from './change/document-change';
import { DocumentIndex, type NodeList } from './change/document-index';
import { jsonEqual, type JsonRecord } from './change/json';
import {
  type CarriedDrop,
  formerPlace,
  type LineageStep,
} from './change/lineage';
import {
  keptRunsOf,
  RootChange,
  reconcileChildrenStep,
  type SectionData,
} from './change/root-change';
import {
  type JsonEditorValue,
  type JsonNode,
  nodeProps,
  type PreparedTokenSlice,
} from './change/tokens';
import {
  admitsEmptyText,
  canonicalizeContentChildren,
  canonicalizeInlineChildren,
  computeOrderedPrefixContractions,
  type ConstructionTake,
  type ContentCompletion,
  type ContentCompletionSchema,
  completeContent,
  contentKindOf,
  holdsContent,
  type OrderedPrefixEvent,
  type PrefixOccupantFate,
} from './content-completion';
import {
  ContentSlice as ContentSliceValue,
  getContentSliceCanonicalAuthority,
} from './content-slice';
import { carriesContentMark, carriesDefault } from './default-storage';
import { getEditorSchema } from './editor-runtime';
import { getCompiledEditorSchemaFromApi } from './editor-schema';
import { profileCoreDuration } from './profiling';
import type {
  CompiledEditorSchema,
  CompiledSchemaContentProgram,
} from './schema-compiler';
import type { RepresentationRepairSink } from './slice-fit/fit-report';
import { textPropertiesEqual } from './value-codec';

export type RepresentationSchema = ReturnType<typeof getEditorSchema>;
type RepresentationContext = Editor &
  Partial<Readonly<{ getSchema: () => RepresentationSchema }>>;
const resolveRepresentationSchema = (context: RepresentationContext) =>
  context.getSchema?.() ?? getEditorSchema(context);

const isInline = (
  editor: Editor,
  node: Descendant,
  schema: RepresentationSchema = resolveRepresentationSchema(editor)
) => ElementApi.isElement(node) && schema.isInline(node);

type CanonicalizeOptions = Readonly<{
  displacement?: 'change' | 'none';
  displacedFrom?: Readonly<{
    change: RootChange | undefined;
    document: DocumentIndex;
  }>;
  document?: import('../interfaces/editor').EditorDocumentValue;
  orderedPrefixEvents?: ReadonlyArray<OrderedPrefixEvent<JsonNode>>;
  preserveInlineSpacersAdjacentTo?: ReadonlySet<Descendant>;
  rebuilt?: Map<Descendant, Descendant>;
  report?: RepresentationRepairSink;
  schema?: RepresentationSchema;
  carried?: CarriedWindowHook;
}>;

/**
 * Asked for a value whose new place cannot hold it, in one root's window
 * pass: `at` is the node's open token in the pass's input, or null for a
 * node the pass made.
 *
 * @internal
 */
export type CarriedWindowHook = (
  at: number | null,
  node: Readonly<Record<string, unknown>>,
  key: string,
  forbidsContentMarks?: boolean
) => boolean;

/**
 * Drops a value its new place cannot hold when the node carried it, as the
 * left-out default, from where it stood when the recording span began, or as a
 * content mark moved into an element with `contentMarks: false`, or any such
 * value in a `view`, and records the drop in `drops`.
 *
 * @internal
 */
export const carriedHook =
  (
    schema: CompiledEditorSchema,
    {
      drops,
      steps,
      view,
    }: Readonly<{
      drops: CarriedDrop[];
      steps: readonly LineageStep[];
      view: boolean;
    }>
  ) =>
  (root: string): CarriedWindowHook => {
    const dropped = new Set<string>();

    return (at, node, key, forbidsContentMarks = false) => {
      if (at === null) return false;

      const place = formerPlace(steps, root, at);

      if (
        !view &&
        !carriesDefault(schema, place, node, key) &&
        !(forbidsContentMarks && carriesContentMark(schema, place, node, key))
      ) {
        return false;
      }

      const id = `${at}\u0000${key}`;

      if (!dropped.has(id)) {
        dropped.add(id);
        drops.push({ at, key, place, root, value: node[key] });
      }

      return true;
    };
  };

/**
 * `site` is the completed element and its ancestors, nearest first, or empty
 * at a root. `take` gives a stored element for a build, which it then skips,
 * and the slot's construction properties apply over it as over a built one.
 */
const completionSchemaAt = (
  schema: RepresentationSchema,
  site: readonly Element[],
  root: string,
  take?: ConstructionTake
): ContentCompletionSchema => ({
  create: (type, properties, slot) => {
    const taken = take?.(type, slot);

    if (!taken) {
      return schema.createAt(type, properties, { ancestors: site, root });
    }

    return properties ? { ...taken, ...properties } : taken;
  },
  fitsPrefix: (child, slot) =>
    schema.canContainAt(site[0] ?? null, child, slot, root),
  isInline: schema.isInline,
  isOpaqueUnknownElement: schema.isOpaqueUnknownElement,
});

const inlineContentWithoutProgram = (
  editor: Editor,
  parent: Editor | Element,
  children: readonly Descendant[],
  schema: RepresentationSchema = resolveRepresentationSchema(editor)
) => {
  if (!ElementApi.isElement(parent)) return false;

  const first = children[0];

  return (
    schema.isInline(parent) ||
    TextApi.isText(first) ||
    (first !== undefined && isInline(editor, first, schema))
  );
};

const completeAt = (
  schema: RepresentationSchema,
  content: CompiledSchemaContentProgram,
  site: readonly Element[],
  children: readonly Descendant[],
  root: string,
  options: Readonly<{
    dropsFromEmptyText?: (key: string, value: unknown) => boolean;
    editing?: Readonly<{
      occupant: (slot: number, candidate: Descendant) => PrefixOccupantFate;
    }>;
    editor?: Editor;
    flattenInto?: Element;
    preserveInlineSpacersAdjacentTo?: ReadonlySet<Descendant>;
    report?: RepresentationRepairSink;
    take?: ConstructionTake;
  }>
) =>
  completeContent({
    ...options,
    children:
      site.length > 0
        ? canonicalizeContentChildren(children, content, {
            ...options,
            schema,
          })
        : children,
    content,
    element: site.length > 0,
    schema: completionSchemaAt(schema, site, root, options.take),
  });

/**
 * A run of the children of a root or an element completed apart from the
 * rest. The head starts the list and fills its prefix slots. `min` is the
 * share of the list's minimum the run fills: the minimum appends at the
 * list's end, so only the run that ends the list fills any, the count the
 * other runs leave.
 *
 * @internal
 */
export type ListPart = Readonly<{ head: boolean; min: number }>;

/**
 * Canonical children at their element's site, as the canonical pass would
 * give them, and each element completion built. `sources` holds, at each
 * index of `children`, the node before the canonical pass, so a given child
 * the pass rewrote can still be traced. `site` is the element and its
 * ancestors, nearest first, or empty at a root; `occupant` gives the fate of
 * a prefix slot's starting occupant when `candidate` is the slot's
 * candidate; `take` gives a stored element for a build of the children
 * themselves, which the caller fits to its new place.
 *
 * @internal
 */
export const completeChildrenAt = (
  editor: Editor,
  site: readonly Element[],
  children: readonly Descendant[],
  root: string,
  occupant?: (slot: number, candidate: Descendant) => PrefixOccupantFate,
  part?: ListPart,
  take?: ConstructionTake
): ContentCompletion & Readonly<{ sources: readonly Descendant[] }> => {
  const completion = completeDirectChildren(
    editor,
    site[0] ?? editor,
    children,
    root,
    {},
    site.slice(1),
    occupant,
    part,
    take
  );
  // As the canonical pass does after completion, so an empty text it builds
  // takes the properties its site declares. The pass maps child for child.
  const canonical = resolveRepresentationSchema(editor).canonicalizeChildren(
    completion.children,
    root,
    site,
    false
  );

  return {
    built: completion.built.map((item) => ({
      ...item,
      node: canonical[item.index] as Element,
    })),
    children: canonical,
    sources: completion.children,
  };
};

/** @internal */
export const partOf = (
  content: CompiledSchemaContentProgram | null | undefined,
  part: ListPart | undefined
) => {
  if (!content || !part) return content;

  const { prefix, ...rest } = content;

  return { ...rest, min: part.min, ...(part.head && prefix ? { prefix } : {}) };
};

const canonicalizeDirectChildren = (
  editor: Editor,
  parent: Editor | Element,
  source: readonly Descendant[],
  root: string,
  options: CanonicalizeOptions = {},
  ancestors: readonly Element[] = []
) =>
  completeDirectChildren(editor, parent, source, root, options, ancestors)
    .children;

const isCanonicalNonEmptyTextRun = (source: readonly Descendant[]): boolean => {
  let prev: Extract<Descendant, { text: string }> | null = null;

  for (const child of source) {
    if (!TextApi.isText(child) || child.text.length === 0) return false;
    if (prev !== null && textPropertiesEqual(prev, child)) return false;
    prev = child;
  }

  return true;
};

const completeDirectChildren = (
  editor: Editor,
  parent: Editor | Element,
  source: readonly Descendant[],
  root: string,
  options: CanonicalizeOptions,
  ancestors: readonly Element[],
  occupant?: (slot: number, candidate: Descendant) => PrefixOccupantFate,
  part?: ListPart,
  take?: ConstructionTake
): ContentCompletion => {
  const schema = options.schema ?? resolveRepresentationSchema(editor);
  const element = ElementApi.isElement(parent);
  const contentSpec = partOf(
    element
      ? schema.getElementContent(parent.type)
      : schema.getRootContent(root, options.document),
    part
  );
  if (
    element &&
    source.length > 0 &&
    !occupant &&
    !take &&
    (!contentSpec ||
      (contentSpec.allowsText &&
        !contentSpec.prefix?.length &&
        contentSpec.min <= source.length &&
        (contentSpec.max === null || contentSpec.max >= source.length))) &&
    (source.length === 1
      ? TextApi.isText(source[0]) && source[0].text.length > 0
      : !schema.isVoid(parent) && isCanonicalNonEmptyTextRun(source))
  ) {
    return { built: [], children: source };
  }
  const { report } = options;
  let children: readonly Descendant[] = source;

  if (!element && !contentSpec?.allowsText) {
    let filtered: Element[] | null = null;

    for (let index = 0; index < source.length; index += 1) {
      const child = source[index];

      if (ElementApi.isElement(child)) {
        if (filtered) filtered.push(child);
      } else {
        if (!filtered) filtered = source.slice(0, index) as Element[];
        report?.({
          code: 'remove-noncanonical-child',
          impact: 'lossy',
          inputs: [child],
        });
      }
    }
    if (filtered) children = filtered;
  }
  const runOptions = {
    dropsFromEmptyText: schema.emptyTextDrops({
      ancestors,
      parent: element ? parent : undefined,
      root,
    }),
    editor,
    ...(element ? { flattenInto: parent } : {}),
    preserveInlineSpacersAdjacentTo: options.preserveInlineSpacersAdjacentTo,
    report,
    schema,
  };

  if (contentSpec) {
    return completeAt(
      schema,
      contentSpec,
      element ? [parent, ...ancestors] : [],
      children,
      root,
      {
        ...runOptions,
        ...(occupant ? { editing: { occupant } } : {}),
        ...(take ? { take } : {}),
      }
    );
  }

  const isUnknownParent = element && schema.isOpaqueUnknownElement(parent);

  if (inlineContentWithoutProgram(editor, parent, children, schema)) {
    return {
      built: [],
      children: canonicalizeInlineChildren(children, {
        ...runOptions,
        schema: isUnknownParent
          ? { ...schema, allowsUnknownInline: true }
          : schema,
      }),
    };
  }

  if (isUnknownParent) {
    return { built: [], children };
  }

  const blocks = children.filter((child) => {
    if (ElementApi.isElement(child) && !isInline(editor, child)) return true;
    report?.({
      code: 'remove-noncanonical-child',
      impact: 'lossy',
      inputs: [child],
    });

    return false;
  });

  if (element && blocks.length === 0) {
    const emptyText = { text: '' };

    report?.({ code: 'insert-empty-text', inputs: [], output: emptyText });

    return { built: [], children: [emptyText] };
  }

  return {
    built: [],
    children: blocks.length === children.length ? children : blocks,
  };
};

const canonicalizeNode = (
  editor: Editor,
  node: Descendant,
  root: string,
  options: CanonicalizeOptions = {},
  ancestors: readonly Element[] = []
): Descendant => {
  if (TextApi.isText(node)) return node;

  const source = node.children;
  const site = [node, ...ancestors];
  const nested = source.map((child) =>
    canonicalizeNode(editor, child, root, options, site)
  );
  const unchangedNested = nested.every(
    (child, index) => child === source[index]
  );
  const candidate = unchangedNested
    ? node
    : ({ ...node, children: nested } as Element);
  const children = canonicalizeDirectChildren(
    editor,
    candidate,
    unchangedNested ? source : nested,
    root,
    options,
    ancestors
  );

  if (candidate === node && children === source) return node;

  const canonical =
    children === candidate.children
      ? candidate
      : ({ ...candidate, children } as Element);

  inheritNodeKey(canonical, node, editor);
  options.rebuilt?.set(canonical, node);
  options.report?.({
    from: candidate === node ? [node] : [node, candidate],
    rebuilt: canonical,
  });

  return canonical;
};

const sameElementOwnProps = (left: Element, right: Element): boolean => {
  const leftKeys = Object.keys(left).filter((key) => key !== 'children');
  const rightKeys = Object.keys(right).filter((key) => key !== 'children');

  if (leftKeys.length !== rightKeys.length) return false;

  return leftKeys.every(
    (key) =>
      Object.hasOwn(right, key) &&
      jsonEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key]
      )
  );
};

const chainRebuiltElements = (
  before: readonly Descendant[],
  after: readonly Descendant[],
  rebuilt: Map<Descendant, Descendant>
) => {
  if (before === after || before.length !== after.length) return;

  for (let index = 0; index < before.length; index += 1) {
    const prev = before[index];
    const next = after[index];

    if (!ElementApi.isElement(prev) || !ElementApi.isElement(next)) continue;
    if (prev !== next) {
      if (!sameElementOwnProps(prev, next)) continue;
      rebuilt.set(next, rebuilt.get(prev) ?? prev);
    }
    chainRebuiltElements(prev.children, next.children, rebuilt);
  }
};

const sameChildren = (
  left: readonly Descendant[],
  right: readonly Descendant[]
) =>
  left.length === right.length &&
  left.every((child, index) => child === right[index]);

/** Full-root canonicalization for explicit snapshot replacement/maintenance. */
export const canonicalizeRootChildren = (
  editor: Editor,
  current: readonly Descendant[],
  topLevelIndexes: ReadonlySet<number> | null,
  root: string,
  options: CanonicalizeOptions = {}
) => {
  let nested: Descendant[] | null = null;

  for (let index = 0; index < current.length; index += 1) {
    const child = current[index];
    const next =
      topLevelIndexes === null || topLevelIndexes.has(index)
        ? canonicalizeNode(editor, child, root, options)
        : child;

    if (next !== child) {
      if (!nested) nested = current.slice();
      nested[index] = next;
    } else if (nested) {
      nested[index] = child;
    }
  }

  const canonical = canonicalizeDirectChildren(
    editor,
    editor,
    nested ?? current,
    root,
    options
  );

  return sameChildren(canonical, current) ? current : canonical;
};

/** @internal */
export const canonicalizeElement = (
  editor: Editor,
  element: Element,
  root: string,
  ancestorsNearestFirst: readonly Element[]
) =>
  canonicalizeNode(editor, element, root, {}, ancestorsNearestFirst) as Element;

const getRootChildren = (value: JsonEditorValue, root: string) =>
  (readDocumentRootChildren(value, root) ?? []) as readonly Descendant[];

const getDescendant = (
  children: NodeList<Descendant>,
  path: readonly number[]
) => {
  let descendants = children;
  let node: Descendant | undefined;

  for (const index of path) {
    node = descendants.at(index);
    if (!node) return undefined;
    descendants = ElementApi.isElement(node) ? node.children : [];
  }

  return node;
};

/**
 * Resolve inline nodes whose adjacent spacers carry selection.
 *
 * @internal
 */
export const getProtectedInlineSpacerEntries = (
  editor: Editor,
  children: readonly Descendant[],
  points: readonly Point[],
  schema: RepresentationSchema = resolveRepresentationSchema(editor)
): ReadonlyArray<Readonly<{ node: Descendant; path: Path }>> => {
  const entries = new Map<Descendant, Path>();

  for (const point of points) {
    for (let depth = point.path.length - 1; depth > 0; depth--) {
      const node = getDescendant(children, point.path.slice(0, depth));

      if (!node || !ElementApi.isElement(node)) continue;
      const isKnownInline = schema.isInline(node);
      let isUnknownInline = false;

      if (!isKnownInline && schema.isOpaqueUnknownElement(node)) {
        const parentNode = getDescendant(
          children,
          point.path.slice(0, depth - 1)
        );

        if (parentNode && ElementApi.isElement(parentNode)) {
          const parentContent = schema.getElementContent(parentNode.type);

          isUnknownInline = parentContent
            ? parentContent.allowsText && parentContent.allowsUnknownElements
            : parentNode.children.some((sibling) => TextApi.isText(sibling));
        }
      }
      if (isKnownInline || isUnknownInline) {
        entries.set(node, point.path.slice(0, depth));
        break;
      }
    }
  }

  return [...entries].map(([node, path]) => Object.freeze({ node, path }));
};

const carryProtectedInlineNodes = (
  source: readonly Descendant[],
  canonical: readonly Descendant[],
  protectedNodes?: ReadonlySet<Descendant>
) => {
  if (!protectedNodes || protectedNodes.size === 0) return protectedNodes;
  const result = new Set(protectedNodes);
  const visit = (
    sourceChildren: readonly Descendant[],
    canonicalChildren: readonly Descendant[]
  ) => {
    sourceChildren.forEach((node, index) => {
      const next = canonicalChildren[index];

      if (!next) return;
      if (protectedNodes.has(node)) result.add(next);
      if (ElementApi.isElement(node) && ElementApi.isElement(next)) {
        visit(node.children, next.children);
      }
    });
  };

  visit(source, canonical);

  return result;
};

const nodeOfIndex = (document: DocumentIndex, path: readonly number[]) =>
  document.find(path) as Descendant | undefined;

type ContentPlace = Readonly<{
  elementCounts: readonly number[];
  elementIndexes: readonly number[];
  letters: number;
  textRun: number;
}>;

const countElements = (container: Element) => {
  let count = 0;

  for (const child of container.children) {
    if (!TextApi.isText(child)) count += 1;
  }

  return count;
};

const findElementAt = (container: Element, elementIndex: number) => {
  let seen = -1;

  for (let index = 0; index < container.children.length; index++) {
    const child = getDefined(container.children[index]);

    if (TextApi.isText(child)) continue;
    seen += 1;
    if (seen === elementIndex) return { element: child, index };
  }

  return null;
};

const readContentPlace = (
  ancestor: Element,
  ancestorPath: readonly number[],
  point: Point
): ContentPlace | null => {
  const elementCounts: number[] = [];
  const elementIndexes: number[] = [];
  let container = ancestor;

  for (let depth = ancestorPath.length; depth < point.path.length; depth++) {
    const index = getDefined(point.path[depth]);
    let elementsBefore = 0;
    let lettersInRun = 0;

    for (let sibling = 0; sibling < index; sibling++) {
      const node = container.children[sibling];

      if (TextApi.isText(node)) {
        lettersInRun += node.text.length;
      } else {
        elementsBefore += 1;
        lettersInRun = 0;
      }
    }

    const node = container.children[index];

    elementCounts.push(countElements(container));
    if (TextApi.isText(node)) {
      return depth === point.path.length - 1
        ? {
            elementCounts,
            elementIndexes,
            letters: lettersInRun + point.offset,
            textRun: elementsBefore,
          }
        : null;
    }
    if (!node) return null;

    elementIndexes.push(elementsBefore);
    container = node;
  }

  return null;
};

const findContentPlace = (
  ancestor: Element,
  ancestorPath: readonly number[],
  place: ContentPlace,
  side: -1 | 1
): Point | null => {
  const path = [...ancestorPath];
  let container = ancestor;

  for (const [depth, elementCount] of place.elementCounts.entries()) {
    if (countElements(container) !== elementCount) return null;

    const elementIndex = place.elementIndexes[depth];

    if (elementIndex === undefined) break;

    const { element, index } = getDefined(
      findElementAt(container, elementIndex)
    );

    path.push(index);
    container = element;
  }

  const places: Point[] = [];
  let textRun = 0;
  let letters = 0;

  for (let index = 0; index < container.children.length; index++) {
    const node = getDefined(container.children[index]);

    if (!TextApi.isText(node)) {
      if (textRun === place.textRun) break;
      textRun += 1;
      continue;
    }
    if (textRun < place.textRun) continue;

    const end = letters + node.text.length;

    if (letters <= place.letters && place.letters <= end) {
      places.push({ offset: place.letters - letters, path: [...path, index] });
    }
    if (place.letters < end) break;
    letters = end;
  }

  return (side < 0 ? places[0] : places.at(-1)) ?? null;
};

/** @internal */
export const mapCanonicalRepresentationPoint = (
  editor: Editor,
  beforeDocument: DocumentIndex,
  afterDocument: DocumentIndex,
  change: DocumentChange,
  root: string,
  point: Point,
  association: -1 | 1
): Point | null => {
  const node = nodeOfIndex(beforeDocument, point.path);
  const startsLetteredText =
    point.offset === 0 && node && TextApi.isText(node) && node.text !== '';
  const side = startsLetteredText ? 1 : association;

  for (let depth = point.path.length - 1; depth > 0; depth--) {
    const ancestorPath = point.path.slice(0, depth);
    const ancestor = nodeOfIndex(beforeDocument, ancestorPath);

    if (
      !ancestor ||
      !ElementApi.isElement(ancestor) ||
      resolveRepresentationSchema(editor).isInline(ancestor)
    ) {
      continue;
    }

    const place = readContentPlace(ancestor, ancestorPath, point);

    if (!place) continue;

    const ancestorFrom = beforeDocument.nodeRange(ancestorPath).from;
    const mappedFrom = mapInternalDocumentChangePosition(
      change,
      root,
      ancestorFrom,
      1
    );
    const mappedAncestor =
      mappedFrom === null ? null : afterDocument.nodeStartingAt(mappedFrom);

    if (!mappedAncestor || mappedAncestor.kind !== 'element') continue;

    const mappedNode = nodeOfIndex(afterDocument, mappedAncestor.path);
    const mapped =
      mappedNode && ElementApi.isElement(mappedNode)
        ? findContentPlace(mappedNode, mappedAncestor.path, place, side)
        : null;

    if (mapped) return mapped;
  }

  const position = beforeDocument.positionAt(point);
  const mapped = mapInternalDocumentChangePosition(
    change,
    root,
    position,
    association
  );

  if (mapped === null) return null;

  const result =
    afterDocument.pointAt(mapped, association) ??
    afterDocument.pointAt(mapped, association === -1 ? 1 : -1);

  return result ? { offset: result.offset, path: [...result.path] } : null;
};

const comparePathsDeepestFirst = (
  left: readonly number[],
  right: readonly number[]
) => {
  if (left.length !== right.length) return right.length - left.length;

  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return right[index] - left[index];
  }

  return 0;
};

type ChildWindow = {
  from: number;
  to: number;
};

type CanonicalRootDraft = {
  /** The change from the pass's input to the document before `pending`. */
  composed: RootChange;
  document: DocumentIndex;
  /** The window steps since `composed`, in order. */
  pending: RootChange[];
  /** Batched property-only updates across disjoint sibling windows at one depth. */
  pendingNodeUpdates: Array<{ path: readonly number[]; props: JsonRecord }>;
};

const flushDraftPropertyUpdates = (draft: CanonicalRootDraft) => {
  if (draft.pendingNodeUpdates.length === 0) return;

  const nodeUpdates = draft.pendingNodeUpdates;

  draft.pendingNodeUpdates = [];
  draft.pending.push(
    setNodesChange(
      draft.document,
      nodeUpdates.map(({ path, props }) => ({
        newProperties: props,
        path,
        properties: nodeProps(draft.document.node(path)),
      })),
      undefined,
      null,
      true
    )
  );
  draft.document = draft.document.withNodeUpdates(nodeUpdates);
};

const addDraftStep = (
  draft: CanonicalRootDraft,
  step: Readonly<{ after: DocumentIndex; change: RootChange }>
) => {
  flushDraftPropertyUpdates(draft);
  draft.pending.push(step.change);
  draft.document = step.after;
};

// Composing each window's step onto the whole change so far would cost the
// change's size per window, so the steps compose pairwise once, when read.
const draftChange = (draft: CanonicalRootDraft) => {
  flushDraftPropertyUpdates(draft);
  let level = draft.pending;

  while (level.length > 1) {
    const next: RootChange[] = [];

    for (let index = 0; index < level.length; index += 2) {
      const right = level[index + 1];

      next.push(right ? level[index].compose(right) : level[index]);
    }
    level = next;
  }
  if (level[0]) {
    draft.composed = draft.composed.empty
      ? level[0]
      : draft.composed.compose(level[0]);
  }
  draft.pending = [];

  return draft.composed;
};

/** Where a token of the draft's document stood in the pass's input, or null for a token the pass made. */
const draftInputAt = (draft: CanonicalRootDraft, position: number) => {
  let at = position;

  for (let index = draft.pending.length - 1; index >= -1; index -= 1) {
    const change = index < 0 ? draft.composed : draft.pending[index];

    if (change.empty) continue;

    const [kept] = keptRunsOf(change, at, at + 1);

    if (!kept) return null;
    ({ at } = kept);
  }

  return at;
};

declare const CANONICAL_FIT_PREPARATION: unique symbol;

/**
 * Opaque proof that closed slice interiors match one schema revision.
 *
 * @internal
 */
export type CanonicalFitPreparation = Readonly<{
  [CANONICAL_FIT_PREPARATION]: true;
}>;

type CanonicalFitPreparationDescriptor = Readonly<{
  currentSchema: () => object | null;
  forceRoots?: ReadonlySet<string>;
  inserts?: ReadonlySet<SectionData>;
  protectedInlineSpacerPaths?: ReadonlyMap<string, readonly Path[]>;
  root?: string;
  schema: object | null;
  trustedNodes: WeakSet<object>;
}>;

const CANONICAL_FIT_PREPARATIONS = new WeakMap<
  object,
  CanonicalFitPreparationDescriptor
>();

/**
 * Canonicalize and brand only fully closed slice subtrees.
 *
 * @internal
 */
export const prepareCanonicalFitSlice = (
  editor: Editor,
  schema: object | null,
  slice: ContentSlice,
  currentSchema: () => object | null,
  root: string,
  representationSchema: RepresentationSchema = resolveRepresentationSchema(
    editor
  )
) => {
  if (getContentSliceCanonicalAuthority(slice) === representationSchema) {
    const preparation = Object.freeze({}) as CanonicalFitPreparation;

    CANONICAL_FIT_PREPARATIONS.set(preparation, {
      currentSchema,
      root,
      schema,
      trustedNodes: new WeakSet(slice.content),
    });

    return Object.freeze({ preparation, slice });
  }

  const trustedPaths: number[][] = [];
  const prepareChildren = (
    children: readonly Descendant[],
    openStart: number,
    openEnd: number,
    parentPath: readonly number[]
  ): readonly Descendant[] => {
    const prepared = children.map((child, index) => {
      const path = [...parentPath, index];
      const opensStart = openStart > 0 && index === 0;
      const opensEnd = openEnd > 0 && index === children.length - 1;

      if (!opensStart && !opensEnd) {
        trustedPaths.push(path);

        return canonicalizeNode(editor, child, root, {
          schema: representationSchema,
        });
      }
      if (!ElementApi.isElement(child)) return child;

      const nested = prepareChildren(
        child.children,
        opensStart ? openStart - 1 : 0,
        opensEnd ? openEnd - 1 : 0,
        path
      );

      return nested === child.children ||
        (nested.length === child.children.length &&
          nested.every(
            (node, childIndex) => node === child.children[childIndex]
          ))
        ? child
        : { ...child, children: nested };
    });

    return prepared.every((child, index) => child === children[index])
      ? children
      : prepared;
  };
  const content = prepareChildren(
    slice.content,
    slice.openStart,
    slice.openEnd,
    []
  );
  const preparedSlice =
    content === slice.content
      ? slice
      : ContentSliceValue.withContent(slice, content, { open: 'preserve' });
  const trustedNodes = new WeakSet<object>();

  for (const path of trustedPaths) {
    const node = getDescendant(preparedSlice.content, path);

    if (node) trustedNodes.add(node);
  }

  const preparation = Object.freeze({}) as CanonicalFitPreparation;

  CANONICAL_FIT_PREPARATIONS.set(preparation, {
    currentSchema,
    root,
    schema,
    trustedNodes,
  });

  return Object.freeze({ preparation, slice: preparedSlice });
};

/**
 * Force canonical construction of one externally fitted root.
 *
 * @internal
 */
export const prepareCanonicalRootFit = (
  schema: object | null,
  currentSchema: () => object | null,
  root: string,
  protectedInlineSpacerPaths?: readonly Path[]
): CanonicalFitPreparation => {
  const preparation = Object.freeze({}) as CanonicalFitPreparation;

  CANONICAL_FIT_PREPARATIONS.set(preparation, {
    currentSchema,
    forceRoots: new Set([root]),
    ...(protectedInlineSpacerPaths && protectedInlineSpacerPaths.length > 0
      ? {
          protectedInlineSpacerPaths: new Map([
            [root, protectedInlineSpacerPaths],
          ]),
        }
      : {}),
    schema,
    trustedNodes: new WeakSet<object>(),
  });

  return preparation;
};

/**
 * Bind a canonical slice proof to the exact lowerer insertions.
 *
 * @internal
 */
export const bindCanonicalFitPreparation = (
  preparation: CanonicalFitPreparation,
  inserts: readonly PreparedTokenSlice[]
): CanonicalFitPreparation => {
  const source = CANONICAL_FIT_PREPARATIONS.get(preparation);

  if (!source) throw new Error('Unknown canonical fit preparation.');

  const bound = Object.freeze({}) as CanonicalFitPreparation;

  CANONICAL_FIT_PREPARATIONS.set(bound, {
    ...source,
    inserts: new Set(inserts),
  });

  return bound;
};

/**
 * Bind one combined canonical slice proof across multiple disjoint insertions.
 *
 * @internal
 */
export const bindCanonicalFitPreparations = (
  schema: object | null,
  currentSchema: () => object | null,
  trustedNodes: readonly object[],
  inserts: readonly PreparedTokenSlice[]
): CanonicalFitPreparation => {
  const bound = Object.freeze({}) as CanonicalFitPreparation;

  CANONICAL_FIT_PREPARATIONS.set(bound, {
    currentSchema,
    inserts: new Set(inserts),
    schema,
    trustedNodes: new WeakSet(trustedNodes),
  });

  return bound;
};

const addChildWindow = (
  windows: Map<string, { path: readonly number[]; window: ChildWindow }>,
  path: readonly number[],
  from: number,
  to: number
) => {
  const key = path.join('.');
  const current = windows.get(key);

  if (current) {
    current.window.from = Math.min(current.window.from, from);
    current.window.to = Math.max(current.window.to, to);
  } else {
    windows.set(key, {
      path: [...path],
      window: { from, to },
    });
  }
};

const isRangeInsideOneText = (
  document: DocumentIndex,
  from: number,
  to: number
) => {
  const start = document.textAt(from);
  const end = document.textAt(to);

  return Boolean(
    start &&
    end &&
    start.path.length === end.path.length &&
    start.path.every((part, index) => part === end.path[index]) &&
    start.contentFrom <= from &&
    to <= start.contentTo
  );
};

const isTextOnlyRepresentationChange = (
  change: RootChange,
  before: DocumentIndex,
  after: DocumentIndex
) => {
  let changed = false;
  let textOnly = true;

  change.iterChangedRanges((fromBefore, toBefore, fromAfter, toAfter) => {
    changed = true;
    if (
      !isRangeInsideOneText(before, fromBefore, toBefore) ||
      !isRangeInsideOneText(after, fromAfter, toAfter)
    ) {
      textOnly = false;
    }
  });

  return changed && textOnly;
};

const holdsAfter = (
  nodes: NodeList<Descendant>,
  node: Descendant,
  from: number
) => {
  for (let index = from; index < nodes.length; index += 1) {
    if (nodes.at(index) === node) return true;
  }

  return false;
};

/**
 * Whether `change` joined the node at `path` of `before` into the node
 * before it: its open token goes and its close token stays, closing that node.
 *
 * @internal
 */
export const joinedAway = (
  before: DocumentIndex,
  change: RootChange,
  path: readonly number[]
) => {
  const { from, to } = before.nodeRange(path);

  return (
    change.mapPos(from, 1, 'after') === null &&
    change.mapPos(to - 1, 1, 'after') !== null
  );
};

const positionsAfterJoins = (
  previous: NodeList<Descendant>,
  path: readonly number[],
  before: DocumentIndex,
  change: RootChange
) => {
  const positions = new Map<Descendant, number>();
  let index = 0;
  let joined = 0;

  return (child: Descendant) => {
    while (!positions.has(child) && index < previous.length) {
      positions.set(getDefined(previous.at(index)), index - joined);

      if (joinedAway(before, change, [...path, index])) joined += 1;

      index += 1;
    }

    return positions.get(child) ?? previous.length;
  };
};

const collectPropertyOnlyUpdates = (
  path: readonly number[],
  from: number,
  current: readonly Descendant[],
  propertyCanonical: readonly Descendant[]
): {
  nodeUpdates: Array<{ path: readonly number[]; props: JsonRecord }>;
  touchesText: boolean;
} | null => {
  if (current.length === 0 || current.length !== propertyCanonical.length) {
    return null;
  }

  const nodeUpdates: Array<{ path: readonly number[]; props: JsonRecord }> = [];
  let touchesText = false;

  const visit = (
    beforeNode: Descendant,
    afterNode: Descendant,
    nodePath: readonly number[]
  ): boolean => {
    if (beforeNode === afterNode) return true;

    const beforeIsText = TextApi.isText(beforeNode);
    const afterIsText = TextApi.isText(afterNode);

    if (beforeIsText !== afterIsText) return false;

    if (beforeIsText && afterIsText) {
      if (beforeNode.text !== afterNode.text) return false;
      const beforeProps = nodeProps(beforeNode);
      const afterProps = nodeProps(afterNode);

      if (!jsonEqual(beforeProps, afterProps)) {
        touchesText = true;
        nodeUpdates.push({ path: nodePath, props: afterProps });
      }

      return true;
    }

    if (ElementApi.isElement(beforeNode) && ElementApi.isElement(afterNode)) {
      if (beforeNode.children.length !== afterNode.children.length) {
        return false;
      }
      const beforeProps = nodeProps(beforeNode);
      const afterProps = nodeProps(afterNode);

      if (!jsonEqual(beforeProps, afterProps)) {
        nodeUpdates.push({ path: nodePath, props: afterProps });
      }

      if (beforeNode.children !== afterNode.children) {
        for (let i = 0; i < beforeNode.children.length; i += 1) {
          if (
            !visit(beforeNode.children[i], afterNode.children[i], [
              ...nodePath,
              i,
            ])
          ) {
            return false;
          }
        }
      }

      return true;
    }

    return false;
  };

  for (let i = 0; i < current.length; i += 1) {
    if (!visit(current[i], propertyCanonical[i], [...path, from + i])) {
      return null;
    }
  }

  return { nodeUpdates, touchesText };
};

const writePropertiesFirst = (
  draft: CanonicalRootDraft,
  path: readonly number[],
  from: number,
  current: readonly Descendant[],
  propertyCanonical: readonly Descendant[],
  deferElementOnly = false
) => {
  if (sameChildren(propertyCanonical, current)) return current;

  const collected = collectPropertyOnlyUpdates(
    path,
    from,
    current,
    propertyCanonical
  );

  if (collected) {
    if (collected.nodeUpdates.length > 0) {
      for (const n of collected.nodeUpdates) draft.pendingNodeUpdates.push(n);
      if (!deferElementOnly || collected.touchesText) {
        flushDraftPropertyUpdates(draft);
      }
    }

    return propertyCanonical;
  }

  flushDraftPropertyUpdates(draft);
  let index = 0;

  while (index < current.length) {
    if (propertyCanonical[index] === current[index]) {
      index += 1;
      continue;
    }

    const start = index;

    while (
      index < current.length &&
      propertyCanonical[index] !== current[index]
    ) {
      index += 1;
    }
    addDraftStep(
      draft,
      reconcileChildrenStep(
        draft.document,
        path,
        from + start,
        index - start,
        propertyCanonical.slice(start, index)
      )
    );
  }

  return propertyCanonical;
};

// The representation pass hands back each element it keeps as the same
// object, and `rebuilt` names the source of each element it rebuilt with new
// children, so the changes replace only the runs between those elements, and
// a later write in the same update that maps back through them still lands
// inside the element it targets.
const writeKeepingElements = (
  draft: CanonicalRootDraft,
  path: readonly number[],
  from: number,
  written: readonly Descendant[],
  canonical: readonly Descendant[],
  rebuilt?: ReadonlyMap<Descendant, Descendant>
) => {
  const { document } = draft;
  let { length } = document;
  const writeRuns = (
    parent: readonly number[],
    start: number,
    before: readonly Descendant[],
    after: readonly Descendant[]
  ) => {
    const indexes = new Map(before.map((child, index) => [child, index]));
    const kept: Array<readonly [number, number]> = [[-1, -1]];

    after.forEach((child, index) => {
      const found = ElementApi.isElement(child)
        ? indexes.get(rebuilt?.get(child) ?? child)
        : undefined;

      if (found !== undefined && found > getDefined(kept.at(-1))[0]) {
        kept.push([found, index]);
      }
    });
    kept.push([before.length, after.length]);

    for (let pair = kept.length - 1; pair > 0; pair -= 1) {
      const [beforeTo, afterTo] = getDefined(kept[pair]);
      const [beforeFrom, afterFrom] = getDefined(kept[pair - 1]);
      const source = before[beforeTo];
      const target = after[afterTo];

      if (
        source !== target &&
        ElementApi.isElement(source) &&
        ElementApi.isElement(target)
      ) {
        writeRuns(
          [...parent, start + beforeTo],
          0,
          source.children,
          target.children
        );
      }

      const removed = before.slice(beforeFrom + 1, beforeTo);
      const inserted = after.slice(afterFrom + 1, afterTo);

      if (sameChildren(removed, inserted)) continue;

      const change = RootChange.betweenWhole(
        DocumentIndex.fromValue(removed),
        DocumentIndex.fromValue(inserted)
      ).embed(length, document.childPosition(parent, start + beforeFrom + 1));

      if (change.empty) continue;
      draft.pending.push(change);
      length = change.newLength;
    }
  };

  const pending = draft.pending.length;

  writeRuns(path, from, written, canonical);

  if (draft.pending.length > pending) {
    draft.document = document.withSplicedNodes(
      path,
      from,
      written.length,
      canonical
    );
  }
};

const vacatedBlockId = (
  schema: RepresentationSchema,
  left: Descendant | undefined,
  nodes: NodeList<Descendant>
) => {
  if (
    !getCompiledEditorSchemaFromApi(schema) ||
    !ElementApi.isElement(left) ||
    typeof left.id !== 'string'
  ) {
    return undefined;
  }
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes.at(index);

    if (ElementApi.isElement(node) && node.id === left.id) return undefined;
  }

  return { id: left.id };
};

const replaceCanonicalChildWindow = (
  draft: CanonicalRootDraft,
  editor: Editor,
  schema: RepresentationSchema,
  root: string,
  rootContent: ReturnType<RepresentationSchema['getRootContent']>,
  path: readonly number[],
  window: ChildWindow,
  beforeDocument: DocumentIndex | null,
  rootChange: RootChange | undefined,
  options: CanonicalizeOptions = {},
  skipChildrenNodes?: ReadonlySet<object>
) => {
  const rootChildren = draft.document.nodes as NodeList<Descendant>;
  const { document } = draft;
  const rootData = {
    get children() {
      return document.value;
    },
  } as unknown as Editor;
  const node = path.length === 0 ? rootData : getDescendant(rootChildren, path);

  if (!node || TextApi.isText(node as Descendant)) return;

  const source: NodeList<Descendant> =
    path.length === 0 ? rootChildren : (node as Element).children;
  const parent = ElementApi.isElement(node) ? node : rootData;
  const contentSpec = ElementApi.isElement(parent)
    ? schema.getElementContent(parent.type)
    : rootContent;
  const ancestors: Element[] =
    path.length === 1 && ElementApi.isElement(node) ? [node] : [];

  if (path.length > 1) {
    for (let depth = path.length; depth > 0; depth--) {
      const ancestor = getDescendant(rootChildren, path.slice(0, depth));

      if (ancestor && ElementApi.isElement(ancestor)) ancestors.push(ancestor);
    }
  }
  const baselineAt = (from: number) =>
    beforeDocument
      ? { afterLength: source.length, document: beforeDocument, from, path }
      : undefined;
  const { carried } = options;
  const kind =
    ElementApi.isElement(parent) && contentSpec
      ? contentKindOf(contentSpec)
      : null;
  const inlineContent =
    ElementApi.isElement(parent) &&
    (kind === null
      ? inlineContentWithoutProgram(editor, parent, parent.children, schema)
      : kind === 'text');

  if (inlineContent && source.length === 1 && !carried) {
    const onlyChild = source.at(0);

    if (onlyChild && TextApi.isText(onlyChild) && onlyChild.text.length > 0) {
      const selected = [onlyChild];
      const propertyCanonical = schema.canonicalizeChildren(
        selected,
        root,
        ancestors,
        false,
        baselineAt(0),
        undefined,
        skipChildrenNodes
      );

      if (
        (propertyCanonical === selected ||
          (propertyCanonical.length === 1 &&
            propertyCanonical[0] === onlyChild)) &&
        (!contentSpec ||
          ((!contentSpec.prefix || contentSpec.prefix.length === 0) &&
            contentSpec.min <= 1))
      ) {
        return;
      }
    }
  }

  const dropsFromEmptyText = schema.emptyTextDrops({
    ancestors: ancestors.slice(1),
    parent: ancestors[0],
    root,
  });
  // Texts below this window's children that drop a carried value, by their
  // parent's path: only a window over that parent merges them with a text
  // the drop made equal.
  let droppedBelow:
    | Map<string, { path: readonly number[]; window: ChildWindow }>
    | undefined;
  const carriedFrom = (first: number) =>
    carried &&
    ((
      relative: readonly number[],
      child: Readonly<Record<string, unknown>>,
      key: string,
      forbidsContentMarks?: boolean
    ) => {
      const at = [
        ...path,
        first + getDefined(relative[0]),
        ...relative.slice(1),
      ];
      const drops = carried(
        draftInputAt(draft, draft.document.nodeRange(at).from),
        child,
        key,
        forbidsContentMarks
      );

      if (drops && relative.length > 1 && typeof child.text === 'string') {
        const index = getDefined(at.at(-1));

        droppedBelow ??= new Map();
        addChildWindow(droppedBelow, at.slice(0, -1), index, index + 1);
      }

      return drops;
    });
  let propertyNodes: Map<number, Descendant> | undefined;
  const propertyNodeAt = (index: number) => {
    const cached = propertyNodes?.get(index);

    if (cached) return cached;
    const canonical = schema.canonicalizeChildren(
      [getDefined(source.at(index))],
      root,
      ancestors,
      false,
      baselineAt(index),
      carriedFrom(index)
    )[0];

    propertyNodes ??= new Map();
    propertyNodes.set(index, canonical);

    return canonical;
  };
  // The changed range plus two unchanged children on each side contains each
  // radius-one representation dependency. Inline content's edge context below
  // prevents the local window from behaving like the start or end of its parent.
  let from = Math.max(0, Math.min(source.length, window.from) - 2);
  let to = Math.min(source.length, Math.max(window.to, window.from) + 2);

  if (
    ElementApi.isElement(parent) &&
    !contentSpec &&
    from === 0 &&
    to < source.length
  ) {
    const previousParent =
      beforeDocument && path.length > 0
        ? getDescendant(beforeDocument.nodes as NodeList<Descendant>, path)
        : null;
    const previousInline =
      previousParent && ElementApi.isElement(previousParent)
        ? inlineContentWithoutProgram(
            editor,
            previousParent,
            previousParent.children,
            schema
          )
        : null;

    if (previousInline === null || previousInline !== inlineContent) {
      to = source.length;
    }
  }

  if (inlineContent) {
    while (from > 0) {
      const left = propertyNodeAt(from - 1);
      const right = propertyNodeAt(from);

      if (
        !TextApi.isText(left) ||
        !TextApi.isText(right) ||
        !textPropertiesEqual(left, right)
      ) {
        break;
      }
      from -= 1;
    }
    while (to < source.length) {
      const left = propertyNodeAt(to - 1);
      const right = propertyNodeAt(to);

      if (
        !TextApi.isText(left) ||
        !TextApi.isText(right) ||
        !textPropertiesEqual(left, right)
      ) {
        break;
      }
      to += 1;
    }
  }

  const selected = source.slice(from, to);
  const propertyCanonical = schema.canonicalizeChildren(
    selected,
    root,
    ancestors,
    false,
    baselineAt(from),
    carriedFrom(from),
    skipChildrenNodes
  );

  if (droppedBelow && droppedBelow.size > 0) {
    // Those windows change only their parents' children, so this window's
    // range still holds when it runs again over their result.
    for (const below of [...droppedBelow.values()].sort((left, right) =>
      comparePathsDeepestFirst(left.path, right.path)
    )) {
      replaceCanonicalChildWindow(
        draft,
        editor,
        schema,
        root,
        rootContent,
        below.path,
        below.window,
        beforeDocument,
        rootChange,
        options
      );
    }
    replaceCanonicalChildWindow(
      draft,
      editor,
      schema,
      root,
      rootContent,
      path,
      window,
      beforeDocument,
      rootChange,
      options
    );

    return;
  }

  const written = writePropertiesFirst(
    draft,
    path,
    from,
    selected,
    propertyCanonical,
    !inlineContent && !carried
  );

  const preserveInlineSpacersAdjacentTo = carryProtectedInlineNodes(
    selected,
    propertyCanonical,
    options.preserveInlineSpacersAdjacentTo
  );
  const windowRebuilt = new Map<Descendant, Descendant>();
  const windowInlineSchema = (
    contentSpec
      ? contentSpec.allowsUnknownElements
      : ElementApi.isElement(parent) && schema.isOpaqueUnknownElement(parent)
  )
    ? { ...schema, allowsUnknownInline: true }
    : schema;
  const representationCanonical = ElementApi.isElement(parent)
    ? inlineContent
      ? canonicalizeInlineChildren(propertyCanonical, {
          ...(from > 0 ? { siblingBefore: propertyNodeAt(from - 1) } : {}),
          ...(to < source.length ? { siblingAfter: propertyNodeAt(to) } : {}),
          dropsFromEmptyText,
          editor,
          fillsEmpty: !contentSpec || admitsEmptyText(contentSpec),
          preserveInlineSpacersAdjacentTo,
          schema: windowInlineSchema,
        })
      : contentSpec
        ? propertyCanonical
        : canonicalizeDirectChildren(
            editor,
            parent,
            propertyCanonical,
            root,
            { rebuilt: windowRebuilt, schema },
            ancestors.slice(1)
          )
    : contentSpec
      ? propertyCanonical.filter((child): child is Element =>
          ElementApi.isElement(child)
        )
      : canonicalizeDirectChildren(editor, parent, propertyCanonical, root, {
          rebuilt: windowRebuilt,
          schema,
        });
  const canonical =
    representationCanonical === propertyCanonical
      ? propertyCanonical
      : schema.canonicalizeChildren(
          representationCanonical,
          root,
          ancestors,
          false,
          baselineAt(from)
        );

  if (canonical !== representationCanonical) {
    chainRebuiltElements(representationCanonical, canonical, windowRebuilt);
  }
  if (canonical !== written && !sameChildren(written, canonical)) {
    writeKeepingElements(draft, path, from, written, canonical, windowRebuilt);
  }

  if (!contentSpec) return;

  const children =
    path.length === 0 ? null : (draft.document.node(path) as Element).children;
  const nodes = children ?? (draft.document.nodes as NodeList<Descendant>);
  const displacedDocument = options.displacedFrom?.document ?? beforeDocument;
  const displacedChange = options.displacedFrom
    ? options.displacedFrom.change
    : rootChange;
  const previousParent = displacedDocument
    ? path.length === 0
      ? null
      : getDescendant(displacedDocument.nodes as NodeList<Descendant>, path)
    : null;
  const previousChildren =
    displacedDocument && options.displacement !== 'none'
      ? path.length === 0
        ? (displacedDocument.nodes as NodeList<Descendant>)
        : previousParent && ElementApi.isElement(previousParent)
          ? previousParent.children
          : null
      : null;
  let positionAfterJoins: ((child: Descendant) => number) | undefined;
  let orderedContracted: ReadonlySet<Descendant> | undefined;
  const prefixSlotCount = contentSpec.prefix?.length ?? 0;
  const completion = {
    content: contentSpec,
    dropsFromEmptyText,
    editor,
    element: ElementApi.isElement(parent),
    preserveInlineSpacersAdjacentTo: options.preserveInlineSpacersAdjacentTo,
    schema: completionSchemaAt(schema, ancestors, root),
    ...(previousChildren
      ? {
          editing: {
            occupant: (slot: number, child: Descendant): PrefixOccupantFate => {
              if (
                nodes.length >= previousChildren.length ||
                previousChildren.at(slot) === child ||
                !holdsAfter(previousChildren, child, slot + 1)
              ) {
                return 'kept';
              }
              if (!displacedDocument || !displacedChange) return 'displaced';

              const rawEvents = options.orderedPrefixEvents;

              if (rawEvents && rawEvents.length > 0 && prefixSlotCount > 0) {
                if (orderedContracted === undefined) {
                  const prevArray = Array.from(
                    { length: previousChildren.length },
                    (_, i) => getDefined(previousChildren.at(i))
                  );
                  const prevSet = new Set<unknown>(prevArray);
                  const relevant: Array<OrderedPrefixEvent<Descendant>> = [];
                  const seen = new Set<unknown>();

                  for (const ev of rawEvents) {
                    if (prevSet.has(ev.node)) {
                      relevant.push(ev as OrderedPrefixEvent<Descendant>);
                      seen.add(ev.node);
                    }
                  }
                  for (let i = 0; i < prevArray.length; i += 1) {
                    const prevNode = prevArray[i];

                    if (
                      !seen.has(prevNode) &&
                      joinedAway(displacedDocument, displacedChange, [
                        ...path,
                        i,
                      ])
                    ) {
                      relevant.push({ kind: 'join', node: prevNode });
                    }
                  }
                  orderedContracted = computeOrderedPrefixContractions(
                    prevArray,
                    prefixSlotCount,
                    relevant
                  );
                }

                let at = -1;
                let contractedBefore = 0;

                for (let i = 0; i < previousChildren.length; i += 1) {
                  const prevNode = getDefined(previousChildren.at(i));

                  if (prevNode === child && i > slot) {
                    at = i;
                    break;
                  }
                  if (orderedContracted.has(prevNode)) contractedBefore += 1;
                }

                return at !== -1 && at - contractedBefore <= slot
                  ? 'joined'
                  : 'displaced';
              }

              positionAfterJoins ??= positionsAfterJoins(
                previousChildren,
                path,
                displacedDocument,
                displacedChange
              );

              return positionAfterJoins(child) <= slot ? 'joined' : 'displaced';
            },
            vacatedProperties: (slot: number) =>
              vacatedBlockId(schema, previousChildren.at(slot), nodes),
          },
        }
      : {}),
  };

  if (holdsContent({ ...completion, children: nodes })) return;

  const current = children ?? (draft.document.value as readonly Descendant[]);
  const { children: completed } = completeContent({
    ...completion,
    children: current,
  });

  if (completed === current) return;

  writeKeepingElements(draft, path, 0, current, completed);
};

const fitRootChildren = (
  editor: Editor,
  current: readonly Descendant[],
  root: string,
  options: CanonicalizeOptions & Readonly<{ schema: RepresentationSchema }>
) => {
  const { schema } = options;
  const propertyCanonical = schema.canonicalizeChildren(
    current,
    root,
    [],
    false
  );
  const representationCanonical = canonicalizeRootChildren(
    editor,
    propertyCanonical,
    null,
    root,
    {
      ...options,
      preserveInlineSpacersAdjacentTo: carryProtectedInlineNodes(
        current,
        propertyCanonical,
        options.preserveInlineSpacersAdjacentTo
      ),
      report: schema.fitReportSink(root),
    }
  );
  const canonical =
    representationCanonical === propertyCanonical
      ? propertyCanonical
      : schema.canonicalizeChildren(representationCanonical, root, [], false);

  if (options.rebuilt && canonical !== representationCanonical) {
    chainRebuiltElements(representationCanonical, canonical, options.rebuilt);
  }

  return {
    canonical: sameChildren(canonical, current) ? current : canonical,
    propertyCanonical: sameChildren(propertyCanonical, current)
      ? current
      : propertyCanonical,
  };
};

const loadedRoots = (document: JsonEditorValue) => [
  'main',
  ...Object.keys(document.roots ?? {}),
];

export const isLoadedDocumentCanonical = (
  editor: Editor,
  document: JsonEditorValue,
  schema: RepresentationSchema
) => {
  schema.assertDocument(document);

  return loadedRoots(document).every((root) => {
    const current = getRootChildren(document, root);

    return (
      fitRootChildren(editor, current, root, { document, schema }).canonical ===
      current
    );
  });
};

/** An explicit initial value loads canonical under the schema it publishes with. */
export const constructLoadedDocumentChange = (
  editor: Editor,
  document: JsonEditorValue,
  schema: RepresentationSchema = resolveRepresentationSchema(editor)
) => {
  const changes = new Map<string, RootChange>();

  schema.assertDocument(document);

  for (const root of loadedRoots(document)) {
    const current = getRootChildren(document, root);
    const { canonical } = fitRootChildren(editor, current, root, {
      document,
      schema,
    });

    if (canonical === current) continue;
    changes.set(
      root,
      reconcileChildrenStep(
        DocumentIndex.fromValue(current),
        [],
        0,
        current.length,
        canonical
      ).change
    );
  }

  return createInternalDocumentChange(changes);
};

/** Build the sparse representation change required by one raw document change. */
export const constructCanonicalDocumentChange = (
  editor: Editor,
  after: JsonEditorValue,
  change: DocumentChange,
  options: Readonly<{
    before?: JsonEditorValue;
    fitPreparation?: object;
    indexedAfter?: ReadonlyMap<string, DocumentIndex>;
    indexedBefore?: ReadonlyMap<string, DocumentIndex>;
    orderedPrefixEvents?: ReadonlyMap<
      string,
      ReadonlyArray<OrderedPrefixEvent<JsonNode>>
    >;
    preserveInlineSpacersAdjacentTo?: (
      root: string
    ) => ReadonlySet<Descendant> | undefined;
    schema?: RepresentationSchema;
    sinceValidated?: SinceValidated;
    displacement?: CanonicalizeOptions['displacement'];
    carried?: (root: string) => CarriedWindowHook;
  }> = {}
): DocumentChange => {
  const schema = options.schema ?? resolveRepresentationSchema(editor);
  const changes = new Map<string, RootChange>();
  const carriedHooks = new Map<string, CarriedWindowHook>();
  const carriedFor = (root: string) => {
    if (!options.carried) return undefined;
    const hook = carriedHooks.get(root) ?? options.carried(root);

    carriedHooks.set(root, hook);

    return hook;
  };
  const fitPreparation = options.fitPreparation
    ? CANONICAL_FIT_PREPARATIONS.get(options.fitPreparation)
    : undefined;
  const preparationIsCurrent =
    !fitPreparation || fitPreparation.currentSchema() === fitPreparation.schema;

  if (fitPreparation?.forceRoots && !preparationIsCurrent) {
    throw new Error('Stale canonical root-fit preparation.');
  }
  const fitChanges = [...getInternalDocumentChangeEntries(change)].map(
    ([, rootChange]) => rootChange
  );
  const trustedFitNodes =
    fitPreparation?.inserts &&
    preparationIsCurrent &&
    fitChanges.length === 1 &&
    fitChanges[0].data.some((value) => fitPreparation.inserts?.has(value))
      ? fitPreparation.trustedNodes
      : undefined;

  if (trustedFitNodes) {
    profileCoreDuration('representation-fit-proof-hit', () => undefined);
  }
  const protectedInlineSpacersFor = (root: string) => {
    const fromOptions = options.preserveInlineSpacersAdjacentTo?.(root);
    const fromPreparation = new Set(
      (fitPreparation?.protectedInlineSpacerPaths?.get(root) ?? []).flatMap(
        (path) => {
          const node = getDescendant(getRootChildren(after, root), path);

          return node && ElementApi.isElement(node) && schema.isInline(node)
            ? [node]
            : [];
        }
      )
    );

    if (!fromOptions?.size) {
      return fromPreparation.size > 0 ? fromPreparation : undefined;
    }
    if (fromPreparation.size === 0) return fromOptions;

    return new Set([...fromOptions, ...fromPreparation]);
  };
  const touchedRoots = new Set([
    ...[...getInternalDocumentChangeEntries(change)].map(([root]) => root),
    ...change.createRoots,
    ...(fitPreparation?.forceRoots ?? []),
  ]);

  for (const root of touchedRoots) {
    if (change.deleteRoots.has(root)) continue;

    const document =
      options.indexedAfter?.get(root) ?? valueRootIndex(after, root);
    const draft: CanonicalRootDraft = {
      composed: RootChange.empty(document.length),
      document,
      pending: [],
      pendingNodeUpdates: [],
    };
    const rootChange = getInternalDocumentRootChange(change, root);
    const beforeDocument = options.before
      ? (options.indexedBefore?.get(root) ??
        valueRootIndex(options.before, root))
      : null;
    const since = options.sinceValidated;
    const displacedFrom = since && {
      change: getInternalDocumentRootChange(since.change, root),
      document:
        since.indexedBefore.get(root) ?? valueRootIndex(since.before, root),
    };
    const move =
      beforeDocument && rootChange
        ? rootChange.exactMove(beforeDocument)
        : null;
    const movedNode = move ? document.node(move.targetPath) : undefined;
    const moveParent = move?.path.slice(0, -1);
    const targetParent = move?.targetPath.slice(0, -1);
    const localBlockMove =
      move &&
      moveParent &&
      targetParent &&
      moveParent.length === targetParent.length &&
      moveParent.every((part, index) => part === targetParent[index]) &&
      movedNode &&
      ElementApi.isElement(movedNode) &&
      !schema.isInline(movedNode)
        ? [
            {
              path: moveParent,
              window: {
                from: getDefined(move.path.at(-1)),
                to: getDefined(move.path.at(-1)) + 1,
              },
            },
            {
              path: targetParent,
              window: {
                from: getDefined(move.targetPath.at(-1)),
                to: getDefined(move.targetPath.at(-1)) + 1,
              },
            },
          ]
        : null;
    const windows = new Map<
      string,
      { path: readonly number[]; window: ChildWindow }
    >();
    const textOnlyRepresentationChange =
      beforeDocument && rootChange
        ? isTextOnlyRepresentationChange(rootChange, beforeDocument, document)
        : false;

    if (textOnlyRepresentationChange) {
      profileCoreDuration('representation-text-locality-hit', () => undefined);
    }

    if (fitPreparation?.forceRoots?.has(root)) {
      const current = getRootChildren(after, root);
      const rebuilt = new Map<Descendant, Descendant>();
      const { canonical, propertyCanonical } = fitRootChildren(
        editor,
        current,
        root,
        {
          document: after as EditorDocumentValue,
          preserveInlineSpacersAdjacentTo: protectedInlineSpacersFor(root),
          rebuilt,
          schema,
        }
      );

      const written = writePropertiesFirst(
        draft,
        [],
        0,
        current,
        propertyCanonical
      );

      if (canonical !== written) {
        writeKeepingElements(draft, [], 0, written, canonical, rebuilt);
      }

      const fitted = draftChange(draft);

      if (!fitted.empty) changes.set(root, fitted);
      continue;
    }

    if (localBlockMove) {
      profileCoreDuration('representation-move-locality-hit', () => undefined);
    } else if (rootChange) {
      profileCoreDuration('representation-window-discovery', () => {
        rootChange.iterChangedRanges(
          (_fromBefore, _toBefore, fromAfter, toAfter) => {
            for (const position of [fromAfter, toAfter]) {
              const boundary = document.childBoundaryAt(position);

              if (boundary) {
                addChildWindow(
                  windows,
                  boundary.parentPath,
                  boundary.index,
                  boundary.index
                );
              }
            }

            const rootTrustedFitNodes =
              trustedFitNodes &&
              (fitPreparation?.root === undefined ||
                fitPreparation.root === root)
                ? trustedFitNodes
                : undefined;
            const touching = document.nodeRangesTouching(
              fromAfter,
              toAfter,
              rootTrustedFitNodes
            );
            const seenPaths = new Set<string>();

            for (const { from, path, to } of touching) {
              const pathId = path.join('.');

              if (seenPaths.has(pathId)) continue;
              seenPaths.add(pathId);

              const index = path.at(-1);

              if (index === undefined) continue;

              const node = document.node(path);

              if (
                !textOnlyRepresentationChange ||
                TextApi.isText(node) ||
                (ElementApi.isElement(node) && schema.isInline(node))
              ) {
                addChildWindow(windows, path.slice(0, -1), index, index + 1);
              }

              if (rootTrustedFitNodes?.has(node)) continue;

              if (
                ElementApi.isElement(node) &&
                from >= fromAfter &&
                to <= toAfter
              ) {
                addChildWindow(windows, path, 0, node.children.length);
              }
            }
          }
        );
      });
    }

    const rootSpec = schema.getRootContent(
      root,
      after as import('../interfaces/editor').EditorDocumentValue
    );

    if (rootSpec && document.size < rootSpec.min) {
      addChildWindow(windows, [], document.size, document.size);
    }

    profileCoreDuration('representation-window-apply', () => {
      const sortedWindows = [
        ...(localBlockMove ?? []),
        ...windows.values(),
      ].sort((left, right) => comparePathsDeepestFirst(left.path, right.path));
      const canonicalizedChildren = new Set<object>();
      const rootCarried = carriedFor(root);
      const windowOptions = {
        carried: rootCarried,
        displacement: options.displacement,
        displacedFrom,
        document: after as EditorDocumentValue,
        orderedPrefixEvents: options.orderedPrefixEvents?.get(root),
        preserveInlineSpacersAdjacentTo: protectedInlineSpacersFor(root),
      };
      let currentDepth = -1;
      let depthPaths: Array<readonly number[]> = [];

      const finishDepth = () => {
        flushDraftPropertyUpdates(draft);
        if (!rootCarried && depthPaths.length > 0) {
          for (const donePath of depthPaths) {
            if (donePath.length === 0) continue;
            const doneNode = draft.document.find(donePath);

            if (doneNode && ElementApi.isElement(doneNode)) {
              canonicalizedChildren.add(doneNode);
            }
          }
          depthPaths = [];
        }
      };

      for (const { path, window } of sortedWindows) {
        if (currentDepth !== -1 && path.length !== currentDepth) {
          finishDepth();
        }
        currentDepth = path.length;
        replaceCanonicalChildWindow(
          draft,
          editor,
          schema,
          root,
          rootSpec,
          path,
          window,
          beforeDocument,
          rootChange,
          windowOptions,
          canonicalizedChildren.size > 0 ? canonicalizedChildren : undefined
        );
        if (!rootCarried && path.length > 0) {
          depthPaths.push(path);
        }
      }
      finishDepth();
    });

    const canonical = draftChange(draft);

    if (!canonical.empty) changes.set(root, canonical);
  }

  return createInternalDocumentChange(changes);
};
