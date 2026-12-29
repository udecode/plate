import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  sameValue,
  type TextNode,
} from '../core';
import { isMarkdownPropertyPreserved } from './attributes';
import type {
  MarkdownEncoded,
  MdMark,
  SerializeMdContext,
} from './mapping-types';
import type {
  BlockContent,
  DefinitionContent,
  List as MdList,
  MdxJsxTextElement,
  RootContent,
  RootContent as MdRootContent,
} from './mdast';
import {
  encodeLiteralText,
  encodeMarkdownParagraph,
  getMarkdownParagraphLanding,
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
  landsMarkdownParagraph,
} from './paragraphs';
import {
  isListElement,
  isSameMarkdownList,
  listItemDepth,
  listToMdastTree,
  type SerializableListElement,
} from './rules/lists';

const NO_CLAIMS: ReadonlySet<string> = new Set();

export const convertNodesSerialize = (
  nodes: readonly Descendant[],
  options: SerializeMdContext,
  // To other readers of a component, only a hard break is a break.
  { hardBreaks = options.mdx }: Readonly<{ hardBreaks?: boolean }> = {}
): MdRootContent[] => {
  const mdastNodes: MdRootContent[] = [];
  let phrasing: Descendant[] = [];

  const listBlock: ElementNode[] = [];
  /** The blocks of the run that the next block may stand in, the deepest last. */
  let openBlocks: ElementNode[] = [];
  let restartedFrom: MdList | undefined;

  for (let i = 0; i <= nodes.length; i++) {
    const node = nodes[i];

    if (node && (isTextNode(node) || options.isInline(node))) {
      phrasing.push(node);
    } else {
      if (phrasing.length > 0) {
        mdastNodes.push(
          ...convertPhrasingSerialize(
            phrasing,
            options,
            buildMdastNodes,
            hardBreaks
          )
        );
      }
      phrasing = [];
      if (!node) continue;

      if (
        isListElement(node, options) ||
        isListContinuation(openBlocks, node, options)
      ) {
        const depth = listItemDepth(node);
        const end = openBlocks.findLastIndex(
          (block) => listItemDepth(block) < depth
        );

        listBlock.push(node);
        openBlocks = [...openBlocks.slice(0, end + 1), node];

        const next = nodes[i + 1];
        const isNextIndent =
          isListElement(next, options) ||
          isListContinuation(openBlocks, next, options);
        const firstList = listBlock.find((block) =>
          isListElement(block, options)
        );
        const isSameIndent =
          isListElement(next, options) &&
          firstList &&
          (next.indent ?? 1) === (firstList.indent ?? 1);
        const isOtherList =
          isSameIndent && !isSameMarkdownList(next, firstList);
        const hasExplicitRestart =
          isSameIndent &&
          next.listType === 'numbered' &&
          typeof next.listRestart === 'number';

        if (!isNextIndent || isOtherList || hasExplicitRestart) {
          const list = listToMdastTree(listBlock, options, encodeMdastNode);

          if (restartedFrom) continueMarkdownList(options, list, restartedFrom);
          restartedFrom = hasExplicitRestart && !isOtherList ? list : undefined;
          mdastNodes.push(list);

          listBlock.length = 0;
          openBlocks = [];
        }
      } else {
        mdastNodes.push(...buildMdastNodes(node, options));
      }
    }
  }

  return mdastNodes;
};

const isLandedParagraph = (node: ElementNode, options: SerializeMdContext) => {
  if (!landsMarkdownParagraph(options.registry)) return false;

  const location = options.modelLocation(node);

  return (
    location?.root === undefined &&
    location?.path?.length === 1 &&
    node.children.every(
      (child) => isTextNode(child) || options.isInline(child)
    ) &&
    getMarkdownParagraphLanding(options.state.schema, location.path[0])
      ?.type === node.type
  );
};

/** Encode one element without reporting its unclaimed properties. */
const encodeMdastNode = (
  node: ElementNode,
  options: SerializeMdContext
): MarkdownEncoded | undefined => {
  const encoders = options.mappings.encodeByType.get(node.type);

  if (encoders) {
    for (const encode of encoders) {
      const result = encode(node, options);

      if (result !== 'declined') return result;
    }
  }
  if (
    node.type === getMarkdownParagraphType(options.registry) ||
    isLandedParagraph(node, options)
  ) {
    return {
      claimed: NO_CLAIMS,
      nodes: [encodeMarkdownParagraph(node, options)],
      owner: 'markdown',
    };
  }
  if (options.clipboardUnwrapTypes?.has(node.type)) {
    const blocks = options.state.schema.isVoid(node)
      ? []
      : groupMarkdownInlineRuns(node.children, {
          isBlock: (child) => !options.isInline(child),
          paragraphType: getMarkdownParagraphType(options.registry),
        });

    return {
      claimed: NO_CLAIMS,
      nodes: convertNodesSerialize(blocks, options),
      owner: 'markdown',
    };
  }

  options.report({
    action: 'dropped',
    code: 'markdown-unsupported-node',
    impact: 'lossy',
    message: `Plate node "${node.type}" has no installed Markdown mapping.`,
    model: options.modelLocation(node),
    nodeType: node.type,
    owner: 'markdown',
    phase: 'serialize',
    severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
  });

  return undefined;
};

const buildMdastNodes = (
  node: ElementNode,
  options: SerializeMdContext
): readonly MdRootContent[] => {
  const encoded = encodeMdastNode(node, options);

  if (!encoded) return [];
  reportOmittedProperties(node, encoded.claimed, options, encoded.owner);

  return encoded.nodes;
};

// Markdown list parsing gives an item's later blocks its indent + 1 and no
// listType, so such a block stays in the open item at its indent - 1.
const mayContinueListItem = (
  node: Descendant | undefined,
  options: Pick<SerializeMdContext, 'mappings' | 'state'>
): node is ElementNode & { indent: number } =>
  !!node &&
  !isTextNode(node) &&
  !isListElement(node, options) &&
  typeof node.indent === 'number' &&
  node.indent >= 2;

const isListContinuation = (
  openBlocks: readonly ElementNode[],
  node: Descendant | undefined,
  options: Pick<SerializeMdContext, 'mappings' | 'state'>
): node is ElementNode => {
  if (!mayContinueListItem(node, options)) return false;
  const ownerIndent = node.indent - 1;
  const owner = openBlocks.findLast(
    (block) => listItemDepth(block) <= ownerIndent
  );

  return (
    owner !== undefined &&
    listItemDepth(owner) === ownerIndent &&
    isListElement(owner, options)
  );
};

type Mark = Readonly<{ container: MdContainer; key: string }>;
type Item = Readonly<{
  content: readonly MdRootContent[];
  marks: readonly Mark[];
}>;

const SPANNING_KINDS: ReadonlySet<string> = new Set([
  'delete',
  'emphasis',
  'strong',
]);

const resolveLeafMark = (
  leaf: TextNode,
  key: string,
  options: SerializeMdContext
): ResolvedLeafMark => {
  const cached = getCachedLeafMark(options, leaf, key);

  if (cached) return cached;

  const value = leaf[key];
  const writers = options.mappings.markWriters.get(key) ?? [];
  let lastDeclinedOwner: string | undefined;
  let resolved: ResolvedLeafMark | undefined;

  for (const writer of writers) {
    if (!writer.accepts(value)) continue;
    switch (writer.kind) {
      case 'delete':
      case 'emphasis':
      case 'strong': {
        resolved = {
          container: { children: [], type: writer.kind },
          kind: 'container',
        };
        break;
      }
      case 'inlineCode': {
        resolved = { kind: 'inlineCode' };
        break;
      }
      case 'wrap': {
        const wrapped = writer.wrap?.(leaf, options);

        if (wrapped === undefined || wrapped === 'declined') {
          lastDeclinedOwner = writer.owner;
          continue;
        }
        if (wrapped.kind === 'refused' || wrapped.kind === 'unsafe') {
          resolved = wrapped;
          break;
        }
        if (isMdMarkContainer(wrapped.node)) {
          resolved = {
            container: { ...wrapped.node, children: [] },
            kind: 'container',
          };
          break;
        }
        lastDeclinedOwner = writer.owner;
        continue;
      }
    }
    if (resolved) break;
  }

  const finalResult: ResolvedLeafMark = resolved ?? {
    kind: 'omitted',
    owner: lastDeclinedOwner ?? key,
  };

  setCachedLeafMark(options, leaf, key, finalResult);

  return finalResult;
};

const hasNonEmptyText = (nodes: readonly Descendant[]): boolean =>
  nodes.some((child) =>
    isTextNode(child) ? child.text.length > 0 : hasNonEmptyText(child.children)
  );

const hasInlineCodeMark = (
  leaf: TextNode,
  options: SerializeMdContext,
  plainMarkSet: ReadonlySet<string>
): boolean =>
  Object.keys(leaf).some(
    (key) =>
      key !== 'text' &&
      Boolean(leaf[key]) &&
      !plainMarkSet.has(key) &&
      !options.enclosedMarks?.get(leaf)?.has(key) &&
      resolveLeafMark(leaf, key, options).kind === 'inlineCode'
  );

const collectSplitCrLeaves = (
  nodes: readonly Descendant[],
  options: SerializeMdContext,
  plainMarkSet: ReadonlySet<string>
): WeakSet<TextNode> => {
  const split = new WeakSet<TextNode>();
  let previous: TextNode | undefined;

  const visit = (list: readonly Descendant[]) => {
    for (const child of list) {
      if (isTextNode(child)) {
        if (!child.text) continue;
        if (previous?.text.endsWith('\r') && child.text.startsWith('\n')) {
          const skipCodeBoundary =
            options.textWire === false &&
            (hasInlineCodeMark(previous, options, plainMarkSet) ||
              hasInlineCodeMark(child, options, plainMarkSet));

          if (!skipCodeBoundary) {
            split.add(previous);
          }
        }
        previous = child;
        continue;
      }
      if (
        options.state.schema.element(child.type)?.behavior.void ||
        !hasNonEmptyText(child.children)
      ) {
        previous = undefined;
        continue;
      }
      visit(child.children);
    }
  };

  visit(nodes);

  return split;
};

/** The empty text of an element that holds nothing else, where its marks are. */
const bareLeafOf = ({ children }: ElementNode): TextNode | null => {
  const [only, more] = children;

  return !more && only && isTextNode(only) && !only.text ? only : null;
};

/** The leaves that show their marks: those with text, and one of each bare element. */
const leavesOf = (node: Descendant): TextNode[] => {
  if (isTextNode(node)) return node.text ? [node] : [];
  const bare = bareLeafOf(node);

  return bare ? [bare] : node.children.flatMap(leavesOf);
};

const convertPhrasingSerialize = (
  nodes: readonly Descendant[],
  options: SerializeMdContext,
  encodeInline: (
    node: ElementNode,
    options: SerializeMdContext
  ) => readonly MdRootContent[],
  hardBreaks: boolean
): MdRootContent[] => {
  const plainMarkSet = new Set(options.plainMarks);
  const splitCrLeaves =
    options.splitCrLeaves ?? collectSplitCrLeaves(nodes, options, plainMarkSet);
  const phrasingOptions = options.splitCrLeaves
    ? options
    : { ...options, splitCrLeaves };
  const { mappings } = phrasingOptions;

  const ownResolutionOf = (leaf: TextNode, key: string) =>
    leaf[key] &&
    !plainMarkSet.has(key) &&
    !options.enclosedMarks?.get(leaf)?.has(key)
      ? resolveLeafMark(leaf, key, phrasingOptions)
      : undefined;

  const reportOmitted = (leaf: TextNode, isBare = false) => {
    for (const [key, value] of Object.entries(leaf)) {
      if (
        key === 'text' ||
        !value ||
        plainMarkSet.has(key) ||
        options.enclosedMarks?.get(leaf)?.has(key) ||
        options.state.schema.property({ key, placement: 'text' })?.role ===
          'metadata'
      ) {
        continue;
      }
      const resolved = resolveLeafMark(leaf, key, phrasingOptions);

      if (
        resolved.kind === 'container' ||
        (resolved.kind === 'inlineCode' && !isBare)
      ) {
        continue;
      }
      if (resolved.kind === 'unsafe') {
        options.report({
          code: 'markdown-unsafe-content',
          impact: 'lossy',
          message: resolved.message,
          model: { ...options.modelLocation(leaf), property: key },
          nodeType: resolved.nodeType,
          phase: 'serialize',
          severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
        });
        continue;
      }
      options.report({
        code: 'markdown-property-omitted',
        impact: 'lossy',
        key,
        message:
          resolved.kind === 'refused'
            ? resolved.message
            : `Markdown cannot represent text property "${key}"; it was omitted.`,
        model: { ...options.modelLocation(leaf), property: key },
        owner: resolved.kind === 'inlineCode' ? key : resolved.owner,
        phase: 'serialize',
        reason: 'unsupported',
        severity: 'warning',
      });
    }
  };

  const marksOf = (leaf: TextNode) => {
    const marks: Mark[] = [];
    let code = false;

    for (const key of mappings.markOrder) {
      const resolved = ownResolutionOf(leaf, key);

      if (!resolved) continue;
      if (resolved.kind === 'inlineCode') {
        code = true;
      } else if (resolved.kind === 'container') {
        marks.push({ container: resolved.container, key });
      }
    }

    return { code, marks };
  };

  const spanningMarksOf = (leaves: readonly TextNode[]) =>
    leaves[0]
      ? marksOf(leaves[0]).marks.filter(
          ({ container, key }) =>
            SPANNING_KINDS.has(container.type) &&
            leaves.every((leaf) => {
              const resolved = ownResolutionOf(leaf, key);

              return (
                resolved?.kind === 'container' &&
                resolved.container.type === container.type
              );
            })
        )
      : [];

  const items: Item[] = [];

  for (const node of nodes) {
    if (isTextNode(node)) {
      reportOmitted(node);
      const { code, marks } = marksOf(node);
      const text = splitCrLeaves.has(node) ? node.text.slice(0, -1) : node.text;
      const lines =
        hardBreaks && !(code && phrasingOptions.textWire === false)
          ? text.split(/\r?\n/)
          : [text];
      const breakMarks = marks.filter(({ container }) =>
        SPANNING_KINDS.has(container.type)
      );
      const allowEmptyParagraphMarker =
        node === phrasingOptions.emptyParagraphPlaceholder;

      lines.forEach((value, index) => {
        if (index > 0) {
          items.push({ content: [{ type: 'break' }], marks: breakMarks });
        }
        if (value) {
          items.push({
            content: code
              ? [{ type: 'inlineCode', value }]
              : phrasingOptions.textWire === false
                ? [{ type: 'text', value }]
                : encodeLiteralText(value, { allowEmptyParagraphMarker }),
            marks,
          });
        }
      });
      continue;
    }

    const leaves = leavesOf(node);
    const spanning = spanningMarksOf(leaves);
    const enclosedMarks = new WeakMap<TextNode, ReadonlySet<string>>();

    for (const leaf of leaves) {
      enclosedMarks.set(
        leaf,
        new Set([
          ...(phrasingOptions.enclosedMarks?.get(leaf) ?? []),
          ...spanning.map(({ key }) => key),
        ])
      );
    }
    const content = encodeInline(
      node,
      spanning.length > 0
        ? { ...phrasingOptions, enclosedMarks }
        : phrasingOptions
    );
    const bare = bareLeafOf(node);
    // The label of a link has its own marks, as that of a mention.
    const isLabel = content.some(
      (item) => item.type === 'link' && item.children.length > 0
    );

    if (!bare) {
      items.push({ content, marks: spanning });
    } else if (isLabel) {
      items.push({ content, marks: [] });
    } else {
      reportOmitted(bare, true);
      items.push({ content, marks: marksOf(bare).marks });
    }
  }

  const carries = (item: Item | undefined, mark: Mark) =>
    !!item?.marks.some(
      (other) =>
        other.key === mark.key && sameContainer(other.container, mark.container)
    );
  const runEnds = items.map(() => new Map<string, number>());

  for (let index = items.length - 1; index >= 0; index -= 1) {
    for (const mark of items[index].marks) {
      runEnds[index].set(
        mark.key,
        carries(items[index + 1], mark)
          ? (runEnds[index + 1].get(mark.key) ?? index)
          : index
      );
    }
  }

  const root: MdRootContent[] = [];
  const own: OwnContainers = new WeakSet();
  const open: Array<{ mark: Mark; node: MdContainer }> = [];
  const target = () =>
    (open.at(-1)?.node.children as MdRootContent[] | undefined) ?? root;

  items.forEach((item, index) => {
    const kept = open.findIndex((entry) => !carries(item, entry.mark));

    if (kept !== -1) open.splice(kept);
    const runEnd = (mark: Mark) => runEnds[index].get(mark.key) ?? index;
    const longestRunFirst = (left: Mark, right: Mark) =>
      runEnd(right) - runEnd(left);
    const opening = item.marks
      .filter((mark) => !open.some((entry) => entry.mark.key === mark.key))
      .sort(longestRunFirst);

    for (const mark of opening) {
      const node = { ...mark.container, children: [] } as MdContainer;

      own.add(node);
      target().push(node);
      open.push({ mark, node });
    }
    target().push(...item.content);
  });

  return mergePhrasing(withEdgesOutside(root, own), own);
};

type OwnContainers = WeakSet<MdRootContent>;

const LEADING_SPACES = /^ +/;
const TRAILING_SPACES = / +$/;

const isMdMarkContainer = (node: MdRootContent): node is MdContainer =>
  node.type === 'delete' ||
  node.type === 'emphasis' ||
  node.type === 'mdxJsxTextElement' ||
  node.type === 'strong';

const sameContainer = (left: MdRootContent, right: MdRootContent): boolean =>
  left.type === right.type &&
  (left.type !== 'mdxJsxTextElement' ||
    (left.name === (right as typeof left).name &&
      sameValue(left.attributes, (right as typeof left).attributes)));

const isOwn = (
  own: OwnContainers,
  node: MdRootContent | undefined
): node is MdContainer => !!node && own.has(node);

const copyOwn = (
  own: OwnContainers,
  node: MdContainer,
  children: MdRootContent[]
): MdContainer => {
  const copy = { ...node, children } as MdContainer;

  own.add(copy);

  return copy;
};

const takeEdgeWhitespace = (
  children: MdRootContent[],
  end: 'end' | 'start'
): MdRootContent[] => {
  const taken: MdRootContent[] = [];

  for (;;) {
    const index = end === 'start' ? 0 : children.length - 1;
    const edge = children[index];

    if (edge?.type === 'break') {
      children.splice(index, 1);
      taken.push(edge);
      continue;
    }
    if (edge?.type !== 'text') break;
    const spaces = (end === 'start' ? LEADING_SPACES : TRAILING_SPACES).exec(
      edge.value
    )?.[0];

    if (!spaces) break;
    taken.push({ type: 'text', value: spaces });
    const rest =
      end === 'start'
        ? edge.value.slice(spaces.length)
        : edge.value.slice(0, -spaces.length);

    if (rest) {
      children[index] = { ...edge, value: rest };
      break;
    }
    children.splice(index, 1);
  }

  return end === 'start' ? taken : taken.reverse();
};

const hasContent = (node: MdRootContent, own: OwnContainers): boolean =>
  node.type === 'text' || node.type === 'inlineCode'
    ? node.value !== ''
    : !isOwn(own, node) ||
      (node.children as MdRootContent[]).some((child) =>
        hasContent(child, own)
      );

/**
 * A delimiter run cannot open before or close after a space or a line break,
 * so the spaces and line breaks at the ends of a container are written
 * outside it.
 */
const withEdgesOutside = (
  nodes: readonly MdRootContent[],
  own: OwnContainers
): MdRootContent[] =>
  nodes.flatMap((node): MdRootContent[] => {
    if (!isOwn(own, node)) return [node];
    const children = withEdgesOutside(node.children, own);
    const before = takeEdgeWhitespace(children, 'start');
    const after = takeEdgeWhitespace(children, 'end');

    return [
      ...before,
      ...(children.some((child) => hasContent(child, own))
        ? [copyOwn(own, node, children)]
        : []),
      ...after,
    ];
  });

const mergePhrasing = (
  nodes: readonly MdRootContent[],
  own: OwnContainers
): MdRootContent[] => {
  const merged: MdRootContent[] = [];

  for (const node of nodes) {
    const last = merged.at(-1);

    if (node.type === 'text' && node.value === '') continue;
    // Two code spans side by side would read as one span holding backticks.
    if (
      (last?.type === 'text' && node.type === 'text') ||
      (last?.type === 'inlineCode' && node.type === 'inlineCode')
    ) {
      merged[merged.length - 1] = { ...last, value: last.value + node.value };
    } else if (
      isOwn(own, last) &&
      isOwn(own, node) &&
      sameContainer(last, node)
    ) {
      merged[merged.length - 1] = copyOwn(
        own,
        last,
        mergePhrasing(
          [
            ...(last.children as MdRootContent[]),
            ...(node.children as MdRootContent[]),
          ],
          own
        )
      );
    } else if (isOwn(own, node)) {
      merged.push(copyOwn(own, node, mergePhrasing(node.children, own)));
    } else {
      merged.push(node);
    }
  }

  return merged;
};

type MdFlowContent = BlockContent | DefinitionContent;
type MdPhrasingContent = MdxJsxTextElement['children'][number];

const NON_FLOW_TYPES = new Set([
  'break',
  'delete',
  'emphasis',
  'footnoteReference',
  'image',
  'imageReference',
  'inlineCode',
  'inlineMath',
  'link',
  'linkReference',
  'listItem',
  'mdxJsxTextElement',
  'mdxTextExpression',
  'strong',
  'tableCell',
  'tableRow',
  'text',
  'wikilink',
]);

const PHRASING_TYPES = new Set([
  'break',
  'delete',
  'emphasis',
  'footnoteReference',
  'html',
  'image',
  'imageReference',
  'inlineCode',
  'inlineMath',
  'link',
  'linkReference',
  'mdxJsxTextElement',
  'mdxTextExpression',
  'strong',
  'text',
  'wikilink',
]);

export const isMdFlowContent = (node: RootContent): node is MdFlowContent =>
  node.type === 'html' || !NON_FLOW_TYPES.has(node.type);

export const isMdPhrasingContent = (
  node: RootContent
): node is MdPhrasingContent => PHRASING_TYPES.has(node.type);

/**
 * Report persisted content properties that the encoder did not claim.
 * Markdown cannot carry them; omission warns instead of failing the export.
 * A value equal to its schema default reads back unchanged, so it needs no
 * claim.
 */
export const reportOmittedProperties = (
  node: Descendant,
  claimed: ReadonlySet<string>,
  options: SerializeMdContext,
  owner: string
) => {
  if (!isElementNode(node)) return;

  for (const [key, value] of Object.entries(node)) {
    if (
      key === 'type' ||
      key === 'children' ||
      claimed.has(key) ||
      isMarkdownPropertyPreserved(node, key) ||
      value === undefined
    ) {
      continue;
    }
    const property = options.state.schema.property({
      key,
      placement: 'element',
      type: node.type,
    });

    if (!property || property.role === 'metadata') continue;
    const descriptor = property.value as Readonly<{ default?: unknown }>;

    if ('default' in descriptor && sameValue(descriptor.default, value)) {
      continue;
    }
    options.report({
      code: 'markdown-property-omitted',
      impact: 'lossy',
      key,
      message: `Markdown cannot represent "${key}" on "${node.type}"; it was omitted.`,
      model: options.modelLocation(node),
      owner,
      phase: 'serialize',
      reason: 'unsupported',
      severity: 'warning',
    });
  }
};

type MdContainer = Exclude<MdMark, { type: 'inlineCode' | 'text' }>;

type ResolvedLeafMark =
  | Readonly<{ container: MdContainer; kind: 'container' }>
  | Readonly<{ kind: 'inlineCode' }>
  | Readonly<{ kind: 'omitted'; owner: string }>
  | Readonly<{ kind: 'refused'; message: string; owner: string }>
  | Readonly<{ kind: 'unsafe'; message: string; nodeType: string }>;

type MarkdownListAudit = {
  countsAs: Map<MdList, MdList>;
  firstItems: Map<MdList, SerializableListElement>;
  items: Array<
    Readonly<{ id: string; list: MdList; node: SerializableListElement }>
  >;
};

type ScopeOptions = Pick<SerializeMdContext, 'encodeScope' | 'operation'>;

const scopeOf = (options: ScopeOptions): object =>
  options.encodeScope ?? options.operation;

const getOrCreateScoped = <T>(
  map: WeakMap<object, T>,
  scope: object,
  create: () => T
): T => {
  let entry = map.get(scope);

  if (!entry) {
    entry = create();
    map.set(scope, entry);
  }

  return entry;
};

const lookupScoped = <T, R>(
  map: WeakMap<object, T>,
  options: ScopeOptions,
  read: (entry: T) => R | undefined
): R | undefined => {
  let cursor = options.encodeScope;

  while (cursor) {
    const entry = map.get(cursor);
    const hit = entry ? read(entry) : undefined;

    if (hit !== undefined) return hit;
    cursor = cursor.parent;
  }

  const root = map.get(options.operation);

  return root ? read(root) : undefined;
};

const structureKeys = new WeakMap<
  object,
  WeakMap<Descendant, ReadonlySet<string>>
>();
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Record properties of `node` that the enclosing Markdown structure writes,
 * such as list topology, so the node's own tag does not repeat them.
 */
export const setMarkdownStructureKeys = (
  options: ScopeOptions,
  node: Descendant,
  keys: ReadonlySet<string>
) => {
  getOrCreateScoped(structureKeys, scopeOf(options), () => new WeakMap()).set(
    node,
    keys
  );
};

export const getMarkdownStructureKeys = (
  options: ScopeOptions,
  node: Descendant
): ReadonlySet<string> =>
  lookupScoped(structureKeys, options, (byNode) => byNode.get(node)) ?? NO_KEYS;

const listAudits = new WeakMap<object, MarkdownListAudit>();

const createEmptyListAudit = (): MarkdownListAudit => ({
  countsAs: new Map(),
  firstItems: new Map(),
  items: [],
});

export const getMarkdownListAudit = (
  options: ScopeOptions
): MarkdownListAudit =>
  getOrCreateScoped(listAudits, scopeOf(options), createEmptyListAudit);

export const peekMarkdownListAudit = (
  options: ScopeOptions
): MarkdownListAudit | undefined => listAudits.get(scopeOf(options));

export const commitMarkdownListAudit = (fromScope: object, toScope: object) => {
  const source = listAudits.get(fromScope);

  if (!source) return;
  const target = getOrCreateScoped(listAudits, toScope, createEmptyListAudit);

  for (const [list, previous] of source.countsAs) {
    target.countsAs.set(list, previous);
  }
  for (const [list, first] of source.firstItems) {
    target.firstItems.set(list, first);
  }
  target.items.push(...source.items);
};

const continueMarkdownList = (
  options: ScopeOptions,
  list: MdList,
  previous: MdList
) => {
  getMarkdownListAudit(options).countsAs.set(list, previous);
};

const resolvedLeafMarks = new WeakMap<
  object,
  WeakMap<TextNode, Map<string, ResolvedLeafMark>>
>();

const getCachedLeafMark = (
  options: ScopeOptions,
  leaf: TextNode,
  key: string
): ResolvedLeafMark | undefined =>
  lookupScoped(resolvedLeafMarks, options, (byLeaf) =>
    byLeaf.get(leaf)?.get(key)
  );

const setCachedLeafMark = (
  options: ScopeOptions,
  leaf: TextNode,
  key: string,
  value: ResolvedLeafMark
) => {
  const byLeaf = getOrCreateScoped(
    resolvedLeafMarks,
    scopeOf(options),
    () => new WeakMap()
  );
  let byKey = byLeaf.get(leaf);

  if (!byKey) {
    byKey = new Map();
    byLeaf.set(leaf, byKey);
  }
  byKey.set(key, value);
};
