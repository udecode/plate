import { getDefined } from '../../internal/get-defined';
import {
  isOwnedArray,
  isOwnedJsonValue,
  isStructurallyImmutable,
  rememberDocumentNode,
  rememberOwnedArray,
} from '../clone';
import {
  createTreeIndex,
  createTreeIndexNode,
  ResolvedTokenCursor,
  type ResolvedTokenNodeEntry,
  type TreeIndexChildren,
  type TreeIndexNode,
} from '../resolved-token-cursor';
import { assertEditorJsonValue } from '../value-codec';
import { countCoreWork } from '../work';
import { cloneFrozen, cloneJson, type JsonRecord } from './json';
import { lazyRootOf, type Roots } from './lazy-root';
import {
  assertJsonNode,
  CLAIMED_PREPARED_SOURCES,
  claimNodeSubtree,
  PreparedTokenSlice,
  PreparedTokenSliceStructureError,
  encodeNodes,
  encodeTrustedNodes,
  isElementNode,
  isTextNode,
  type JsonNode,
  type JsonPoint,
  type NodeKind,
  nodeProps,
  openToken,
  PREPARED_SOURCE_TOKEN,
  type PreparedNodeSlice,
  tokensEqual,
} from './tokens';
import { transformPathAfterRemove } from './transform';

type IndexEntry = {
  contentFrom: number;
  contentTo: number;
  from: number;
  kind: NodeKind;
  path: readonly number[];
  to: number;
};

export type IndexedNodeRange = Readonly<{
  contentFrom: number;
  contentTo: number;
  from: number;
  kind: NodeKind;
  path: readonly number[];
  to: number;
}>;

type DecodeFrame = {
  children: JsonNode[];
  from: number;
  kind: NodeKind;
  openIndex: number;
  props: JsonRecord;
  text: string[];
};

export type ChangedOutputRange = readonly [number, number];

export type SparseNodes<T = JsonNode> = Readonly<{
  forEach: (visit: (node: T, index: number) => void) => void;
}>;

export type NodeList<T = JsonNode> = Readonly<{
  at: (index: number) => T | undefined;
  forEach: (visit: (node: T, index: number) => void) => void;
  length: number;
  slice: (from?: number, to?: number) => T[];
}>;

export const decodeNodes = (
  slice: PreparedTokenSlice,
  changedRanges: readonly ChangedOutputRange[] = [],
  options: Readonly<{ reuseUnpreparedSources?: boolean }> = {}
) => {
  const result: JsonNode[] = [];
  const stack: DecodeFrame[] = [];
  const tokens = [...slice.tokens];
  let index = 0;
  let position = 0;
  const claimedSources = new WeakSet<object>();
  let unpreparedSources: WeakSet<object> | null = null;
  if (
    tokens.some(
      (tok) => tok.kind === 'open' && tok[PREPARED_SOURCE_TOKEN] !== undefined
    )
  ) {
    const unprepared = new WeakSet<object>();

    unpreparedSources = unprepared;
    const markUnprepared = (node: JsonNode): void => {
      unprepared.add(node);
      if (isElementNode(node)) {
        for (const child of node.children) markUnprepared(child);
      }
    };

    for (const tok of tokens) {
      if (
        tok.kind === 'open' &&
        tok[PREPARED_SOURCE_TOKEN] === undefined &&
        tok.sourceNode
      ) {
        markUnprepared(tok.sourceNode);
      }
    }
  }

  const claimSource = (node: JsonNode, prepared: boolean) => {
    const claimed = claimNodeSubtree(
      [node],
      claimedSources,
      prepared
        ? (current) =>
            CLAIMED_PREPARED_SOURCES.has(current) ||
            unpreparedSources?.has(current) === true
        : undefined
    );

    if (!claimed) return false;
    if (prepared) {
      for (const item of claimed) CLAIMED_PREPARED_SOURCES.add(item);
    }

    return true;
  };

  const appendNode = (node: JsonNode) => {
    const parent = stack.at(-1);

    if (!parent) {
      result.push(node);
      return;
    }

    if (parent.kind !== 'element') {
      throw new PreparedTokenSliceStructureError(
        'A text node cannot contain another node.'
      );
    }

    parent.children.push(node);
  };

  while (index < tokens.length) {
    const token = tokens[index];

    if (token.kind === 'open') {
      if (stack.at(-1)?.kind === 'text') {
        throw new PreparedTokenSliceStructureError(
          'A text node cannot contain another node.'
        );
      }

      const sourceTo = position + (token.sourceLength ?? 0);
      const sourceIsChanged = changedRanges.some(([from, to]) =>
        from === to
          ? position < from && from < sourceTo
          : position < to && from < sourceTo
      );
      const source = token[PREPARED_SOURCE_TOKEN];
      const prepared = source !== undefined;
      const sourceTokensMatch = (() => {
        if (!token.sourceNode || token.sourceTokenCount === undefined) {
          return false;
        }
        if (source) {
          for (let offset = 0; offset < token.sourceTokenCount; offset++) {
            if (
              tokens[index + offset] !== source.tokens[source.index + offset]
            ) {
              return false;
            }
          }

          return true;
        }

        const sourceTokens = encodeTrustedNodes([token.sourceNode], false);

        return (
          token.sourceTokenCount === sourceTokens.length &&
          sourceTokens.every((sourceToken, offset) => {
            const candidate = tokens[index + offset];

            return !!candidate && tokensEqual(candidate, sourceToken);
          })
        );
      })();

      if (
        token.sourceNode &&
        token.sourceLength !== undefined &&
        token.sourceTokenCount !== undefined &&
        sourceTokensMatch &&
        (!sourceIsChanged || prepared) &&
        (prepared || options.reuseUnpreparedSources !== false) &&
        claimSource(token.sourceNode, prepared)
      ) {
        appendNode(token.sourceNode);
        position = sourceTo;
        index += token.sourceTokenCount;
        continue;
      }

      stack.push({
        children: [],
        from: position,
        kind: token.nodeKind,
        openIndex: index,
        props: cloneJson(token.props),
        text: [],
      });
      position += 1;
      index += 1;
      continue;
    }

    if (token.kind === 'text') {
      const frame = stack.at(-1);

      if (frame?.kind !== 'text') {
        throw new PreparedTokenSliceStructureError(
          'Text content must be inside a text node.'
        );
      }

      frame.text.push(token.text);
      position += token.text.length;
      index += 1;
      continue;
    }

    const frame = stack.pop();

    if (!frame || frame.kind !== token.nodeKind) {
      throw new PreparedTokenSliceStructureError(
        'Unbalanced JSON token slice.'
      );
    }

    position += 1;

    const decodedNode =
      frame.kind === 'text'
        ? { ...frame.props, text: frame.text.join('') }
        : { ...frame.props, children: frame.children };

    assertJsonNode(decodedNode);

    const node = rememberDocumentNode(
      frame.kind === 'element'
        ? (Object.freeze({
            ...cloneFrozen(frame.props),
            children: freezeChildrenArray(frame.children),
          }) as JsonNode)
        : cloneFrozen(decodedNode)
    );
    const sourceTokenCount = index - frame.openIndex + 1;

    tokens[frame.openIndex] = openToken(frame.kind, frame.props, {
      length: position - frame.from,
      node,
      tokenCount: sourceTokenCount,
    });
    appendNode(node);
    index += 1;
  }

  if (stack.length > 0) {
    throw new PreparedTokenSliceStructureError('Unbalanced JSON token slice.');
  }

  return {
    nodes: Object.freeze(result),
    tokens: PreparedTokenSlice.fromTokens(tokens),
  };
};

export const nodeAtPath = (
  nodes: readonly JsonNode[],
  path: readonly number[],
  start = 0
): JsonNode => {
  if (path.length === 0) throw new Error('The document root is not a node.');

  let children = nodes;
  let node: JsonNode | undefined;

  for (let i = start; i < path.length; i += 1) {
    node = children[path[i]];
    if (!node) throw new Error(`Cannot resolve node at [${path}].`);

    children = isElementNode(node) ? node.children : [];
  }

  return getDefined(node);
};

// JavaScriptCore takes O(length) to freeze or check Object.isFrozen on large
// arrays; above a small threshold, track ownership in OWNED_ARRAYS.
const LARGE_CHILDREN_FREEZE_THRESHOLD = 64;

const freezeChildrenArray = (children: readonly JsonNode[]) => {
  if (children.length > LARGE_CHILDREN_FREEZE_THRESHOLD) {
    rememberOwnedArray(children);

    return children;
  }

  return Object.freeze(children);
};

const freezeElementWithChildren = (
  node: JsonNode,
  children: readonly JsonNode[]
) => {
  const next = {
    ...node,
    children: freezeChildrenArray(children),
  } as JsonNode;

  return rememberDocumentNode(Object.freeze(next));
};

export const makeIndexedElementEntry = (
  element: JsonNode,
  children: TreeIndexChildren,
  nextChildren?: readonly JsonNode[]
): TreeIndexNode => ({
  children,
  kind: 'element',
  length: children.totalLength + 2,
  node: freezeElementWithChildren(
    element,
    nextChildren ?? children.map((child) => child.node)
  ),
});

const elementWithChildren = makeIndexedElementEntry;

const spliceJsonArray = (
  items: readonly JsonNode[],
  index: number,
  removeCount: number,
  inserted: readonly JsonNode[]
): JsonNode[] =>
  items.slice(0, index).concat(inserted, items.slice(index + removeCount));

const updateAtPath = (
  tree: TreeIndexChildren,
  path: readonly number[],
  update: (entry: TreeIndexNode) => TreeIndexNode
): TreeIndexChildren => {
  const walk = (
    current: TreeIndexChildren,
    depth: number
  ): Readonly<{ next: TreeIndexNode; tree: TreeIndexChildren }> => {
    const childIndex = path[depth];
    const entry = current.at(childIndex);

    if (!entry) throw new Error(`Cannot resolve node at [${path}].`);
    if (depth === path.length - 1) {
      const next = update(entry);

      return { next, tree: current.set(childIndex, next) };
    }
    if (!entry.children || !isElementNode(entry.node)) {
      throw new Error(
        `Cannot resolve element at [${path.slice(0, depth + 1)}].`
      );
    }
    const descended = walk(entry.children, depth + 1);
    const nextChildren = entry.node.children.slice();

    nextChildren[path[depth + 1]] = descended.next.node;
    const next = elementWithChildren(entry.node, descended.tree, nextChildren);

    return { next, tree: current.set(childIndex, next) };
  };

  return walk(tree, 0).tree;
};

const replaceIndexedChildren = (
  tree: TreeIndexChildren,
  parentPath: readonly number[],
  replace: (
    children: TreeIndexChildren,
    nodes?: readonly JsonNode[]
  ) => Readonly<{ children: TreeIndexChildren; nodes?: readonly JsonNode[] }>
): TreeIndexChildren => {
  if (parentPath.length === 0) return replace(tree).children;

  return updateAtPath(tree, parentPath, (entry) => {
    if (!entry.children || !isElementNode(entry.node)) {
      throw new Error(`Cannot resolve element at [${parentPath}].`);
    }
    const next = replace(entry.children, entry.node.children);

    return elementWithChildren(entry.node, next.children, next.nodes);
  });
};

const spliceIndexedChildren = (
  tree: TreeIndexChildren,
  parentPath: readonly number[],
  index: number,
  deleteCount: number,
  inserted: readonly JsonNode[],
  cloneInserted = true,
  insertedIndexes?: readonly TreeIndexNode[]
): TreeIndexChildren => {
  const cloned = insertedIndexes
    ? inserted
    : cloneInserted
      ? inserted.map(cloneFrozen)
      : inserted;
  const entries = insertedIndexes ?? cloned.map(createTreeIndexNode);

  return replaceIndexedChildren(tree, parentPath, (children, nodes) => ({
    children: children.splice(index, deleteCount, entries),
    nodes: nodes
      ? spliceJsonArray(nodes, index, deleteCount, cloned)
      : undefined,
  }));
};

const updateIndexedNode = (
  tree: TreeIndexChildren,
  path: readonly number[],
  update: (node: JsonNode) => JsonNode
): TreeIndexChildren => {
  if (path.length === 0) throw new Error('Cannot update the document root.');

  return updateAtPath(tree, path, (entry) => {
    const updatedNode = update(entry.node);

    return createTreeIndexNode(
      isElementNode(updatedNode)
        ? Object.freeze({
            ...cloneFrozen(nodeProps(updatedNode)),
            children: updatedNode.children,
          })
        : cloneFrozen(updatedNode)
    );
  });
};

type IndexedNodeUpdate = Readonly<{
  path: readonly number[];
  props?: JsonRecord;
  text?: string;
}>;

type IndexedNodeUpdateBranch = {
  children: Map<number, IndexedNodeUpdateBranch>;
  props?: JsonRecord;
  text?: string;
};

const updateIndexedNodesWithMap = (
  tree: TreeIndexChildren,
  branch: IndexedNodeUpdateBranch
): Readonly<{
  tree: TreeIndexChildren;
  updated: Map<number, TreeIndexNode>;
}> => {
  const updated = new Map<number, TreeIndexNode>();

  for (const [index, update] of branch.children) {
    const entry = tree.at(index);

    if (!entry) {
      throw new Error(`Cannot resolve node at child index ${index}.`);
    }

    let next = entry;

    if (update.children.size > 0) {
      if (!next.children || !isElementNode(next.node)) {
        throw new Error(`Cannot descend through text at child index ${index}.`);
      }
      const descended = updateIndexedNodesWithMap(next.children, update);
      const nextChildren = next.node.children.slice();

      for (const [childIndex, childEntry] of descended.updated) {
        nextChildren[childIndex] = childEntry.node;
      }
      next = elementWithChildren(next.node, descended.tree, nextChildren);
    }

    if (update.props) {
      const { node } = next;

      next = {
        ...next,
        node: rememberDocumentNode(
          isTextNode(node)
            ? cloneFrozen({ ...update.props, text: node.text })
            : Object.freeze({
                ...cloneFrozen(update.props),
                children: node.children,
              })
        ),
      };
    }

    if (update.text !== undefined) {
      if (!isTextNode(next.node)) {
        throw new Error(`Cannot update element text at child index ${index}.`);
      }
      next = {
        kind: 'text',
        length: update.text.length + 2,
        node: rememberDocumentNode(
          Object.freeze({ ...next.node, text: update.text })
        ),
      };
    }

    updated.set(index, next);
  }

  return { tree: tree.setAll(updated), updated };
};

type IndexedChildRunSplice = Readonly<{
  children: readonly JsonNode[];
  index: number;
  path: readonly number[];
  removeCount: number;
}>;

export type PreparedChildRunSplice = Readonly<{
  children: readonly JsonNode[];
  entries: readonly TreeIndexNode[];
  index: number;
  path: readonly number[];
  removeCount: number;
  slice: PreparedTokenSlice;
}>;

export const prepareChildRunSplice = (
  run: IndexedChildRunSplice
): PreparedChildRunSplice => {
  const len = run.children.length;
  const cloned = new Array<JsonNode>(len);
  const entries = new Array<TreeIndexNode>(len);
  let totalLength = 0;

  for (let i = 0; i < len; i += 1) {
    const raw = run.children[i];

    if (!isOwnedJsonValue(raw)) {
      assertEditorJsonValue(raw, 'Document nodes');
    }
    const frozen = cloneFrozen(raw);
    const entry = createTreeIndexNode(frozen);

    cloned[i] = frozen;
    entries[i] = entry;
    totalLength += entry.length;
  }

  Object.freeze(cloned);

  return {
    children: cloned,
    entries,
    index: run.index,
    path: run.path,
    removeCount: run.removeCount,
    slice:
      len === 0
        ? PreparedTokenSlice.empty
        : PreparedTokenSlice.fromLazyNodes(cloned, totalLength),
  };
};

type IndexedOrderedSplice = Readonly<{
  children: readonly JsonNode[];
  entries?: readonly TreeIndexNode[];
  index: number;
  order: number;
  removeCount: number;
}>;

type IndexedSpliceBranch = {
  children: Map<number, IndexedSpliceBranch>;
  splices: IndexedOrderedSplice[];
};

const orderNonOverlappingSplices = (
  splices: readonly IndexedOrderedSplice[],
  childCount: number,
  descendedKeys: ReadonlyMap<number, IndexedSpliceBranch>
): readonly IndexedOrderedSplice[] | null => {
  const ascending =
    splices.length > 1
      ? [...splices].sort((a, b) => a.index - b.index || a.order - b.order)
      : splices;

  for (let i = 0; i < ascending.length; i += 1) {
    const splice = getDefined(ascending[i]);

    if (
      splice.index < 0 ||
      splice.removeCount < 0 ||
      splice.index + splice.removeCount > childCount
    ) {
      return null;
    }
    if (i > 0) {
      const prev = getDefined(ascending[i - 1]);

      if (prev.index + prev.removeCount > splice.index) {
        return null;
      }
    }
    if (splice.removeCount > 0 && descendedKeys.size > 0) {
      const end = splice.index + splice.removeCount;

      for (const childIndex of descendedKeys.keys()) {
        if (childIndex >= splice.index && childIndex < end) {
          return null;
        }
      }
    }
  }

  return ascending;
};

const spliceIndexedChildRunsWithMap = (
  tree: TreeIndexChildren,
  branch: IndexedSpliceBranch
): Readonly<{
  tree: TreeIndexChildren;
  updated: Map<number, TreeIndexNode>;
}> | null => {
  const updated = new Map<number, TreeIndexNode>();

  for (const [index, childBranch] of branch.children) {
    const entry = tree.at(index);

    if (!entry?.children || !isElementNode(entry.node)) {
      throw new Error(`Cannot descend through node at child index ${index}.`);
    }

    let childTree = entry.children;
    let nextChildren: JsonNode[] | undefined;

    if (childBranch.children.size > 0) {
      const descended = spliceIndexedChildRunsWithMap(childTree, childBranch);

      if (!descended) return null;
      childTree = descended.tree;
      nextChildren = entry.node.children.slice();
      for (const [childIndex, childEntry] of descended.updated) {
        nextChildren[childIndex] = childEntry.node;
      }
    }

    if (childBranch.splices.length > 0) {
      const ascending = orderNonOverlappingSplices(
        childBranch.splices,
        childTree.size,
        childBranch.children
      );

      if (!ascending) return null;

      const baseChildren = nextChildren ?? entry.node.children;
      const spliced: JsonNode[] = [];
      const clonedRuns = new Array<readonly JsonNode[]>(ascending.length);
      let read = 0;

      for (let i = 0; i < ascending.length; i += 1) {
        const sp = ascending[i];
        const cloned = sp.entries ? sp.children : sp.children.map(cloneFrozen);

        clonedRuns[i] = cloned;
        while (read < sp.index) {
          spliced.push(baseChildren[read]);
          read += 1;
        }
        for (const child of cloned) spliced.push(child);
        read = sp.index + sp.removeCount;
      }
      while (read < baseChildren.length) {
        spliced.push(baseChildren[read]);
        read += 1;
      }
      for (let i = ascending.length - 1; i >= 0; i -= 1) {
        const sp = ascending[i];

        childTree = childTree.splice(
          sp.index,
          sp.removeCount,
          sp.entries ?? clonedRuns[i].map(createTreeIndexNode)
        );
      }
      nextChildren = spliced;
    }

    updated.set(
      index,
      elementWithChildren(entry.node, childTree, nextChildren)
    );
  }

  const nextTree = updated.size > 0 ? tree.setAll(updated) : tree;

  return { tree: nextTree, updated };
};

/** @internal */
export const rootIndexOf = <K extends string>(source: Roots<K>, key: K) =>
  lazyRootOf(source, key) ??
  DocumentIndex.fromLazyValue(
    (Object.hasOwn(source, key)
      ? (source[key] ?? [])
      : []) as readonly JsonNode[]
  );

export const NO_NODES: NodeList<never> = Object.freeze([]);

export const childAtPathIndex = <T>(list: NodeList<T>, index: number) =>
  Number.isInteger(index) && index >= 0 ? list.at(index) : undefined;

/**
 * An array an index built reads as that index's node list, so a root keeps
 * one identity whether a value holds it lazily or as that array.
 *
 * @internal
 */
export const rootNodesOf = <T, K extends string>(
  source: Readonly<Partial<Record<K, readonly T[]>>>,
  key: K
) =>
  (lazyRootOf(source, key)?.nodes ??
    DocumentIndex.nodesOf(
      (Object.hasOwn(source, key) ? source[key] : undefined) ?? NO_NODES
    )) as NodeList<T>;

export class DocumentIndex {
  private static readonly immutableCache = new WeakMap<object, DocumentIndex>();

  readonly length: number;

  private readonly tree: TreeIndexChildren;
  private lazyFromValue = false;
  private resolvedTokenCursor?: ResolvedTokenCursor;
  private nodeList?: NodeList;
  private tokenCache?: PreparedTokenSlice;
  private valueCache?: readonly JsonNode[];

  private constructor(
    tree: TreeIndexChildren,
    tokens?: PreparedTokenSlice,
    value?: readonly JsonNode[]
  ) {
    if (value) countCoreWork('indexedNodes', value.length);
    this.length = tree.totalLength;
    this.tokenCache = tokens;
    this.tree = tree;
    this.valueCache = value;
  }

  get size() {
    return this.tree.size;
  }

  get tokenCount() {
    return this.tokens.tokens.length;
  }

  get tokens() {
    this.tokenCache ??= encodeNodes(this.value).slice;

    return this.tokenCache;
  }

  /**
   * The top-level nodes as one array, built on the first read, since a commit
   * that edits one block copies only the sequence path to it.
   */
  get value(): readonly JsonNode[] {
    if (!this.valueCache) {
      countCoreWork('wholeReadNodes', this.tree.size);
      this.valueCache = this.tree.map((entry) => entry.node);
      DocumentIndex.remember(this);
    }

    return this.valueCache;
  }

  /** @internal */
  get builtValue(): readonly JsonNode[] | undefined {
    return this.valueCache;
  }

  static fromTokens(tokens: PreparedTokenSlice) {
    return DocumentIndex.fromChangedTokens(tokens, []);
  }

  static fromValue(value: readonly JsonNode[]) {
    const index = DocumentIndex.fromLazyValue(value);

    if (index.lazyFromValue) {
      index.lazyFromValue = false;
      void index.tokens;
    }

    return index;
  }

  /** @internal */
  static fromLazyValue(value: readonly JsonNode[]) {
    const cached = DocumentIndex.immutableCache.get(value);

    if (cached) return cached;

    if (!isOwnedJsonValue(value)) {
      assertEditorJsonValue(value, 'Document nodes');
    }

    const nodes = isStructurallyImmutable(value) ? value : cloneFrozen(value);
    const index = new DocumentIndex(createTreeIndex(nodes), undefined, nodes);

    index.lazyFromValue = true;

    return DocumentIndex.remember(
      index,
      nodes !== value || isOwnedJsonValue(value) || isOwnedArray(value)
    );
  }

  /** @internal */
  static fromIndexedNodes(nodes: readonly JsonNode[]) {
    return (
      DocumentIndex.immutableCache.get(nodes) ??
      DocumentIndex.remember(
        new DocumentIndex(
          createTreeIndex(nodes),
          PreparedTokenSlice.fromIndexedNodes(nodes),
          nodes
        )
      )
    );
  }

  static fromTree(tree: TreeIndexChildren) {
    return new DocumentIndex(tree);
  }

  /** @internal */
  static nodesOf(value: NodeList<unknown>): NodeList<unknown> {
    return DocumentIndex.immutableCache.get(value)?.nodes ?? value;
  }

  static fromChangedTokens(
    tokens: PreparedTokenSlice,
    changedRanges: readonly ChangedOutputRange[]
  ) {
    const decoded = decodeNodes(tokens, changedRanges);

    return DocumentIndex.remember(
      new DocumentIndex(
        createTreeIndex(decoded.nodes),
        decoded.tokens,
        decoded.nodes
      )
    );
  }

  private static remember(document: DocumentIndex, own = true) {
    const value = getDefined(document.valueCache);

    DocumentIndex.immutableCache.set(value, document);
    if (own) rememberOwnedArray(value);

    return document;
  }

  private checkedTree() {
    if (this.valueCache && this.valueCache.length !== this.tree.size) {
      throw new Error('A document root array changed outside the editor.');
    }

    return this.tree;
  }

  childPosition(parentPath: readonly number[], index: number) {
    const { children, contentFrom } = this.descendParent(parentPath);
    const count = children.size;

    if (!Number.isInteger(index) || index < 0 || index > count) {
      throw new RangeError(`Invalid child index ${index} at [${parentPath}].`);
    }

    return (
      contentFrom +
      (index < count ? children.startOf(index) : children.totalLength)
    );
  }

  childrenBefore(parentPath: readonly number[], position: number) {
    const { children, contentFrom } = this.descendParent(parentPath);

    return children.locate(position - contentFrom - 1) + 1;
  }

  childBoundaryAt(position: number) {
    return this.cursor().childBoundaryAt(position);
  }

  nodeRangesTouching(
    from: number,
    to?: number,
    skipSubtrees?: Readonly<WeakSet<object>>,
    includeNode?: false
  ): readonly IndexedNodeRange[];
  /** @internal */
  nodeRangesTouching(
    from: number,
    to: number,
    skipSubtrees: Readonly<WeakSet<object>> | undefined,
    includeNode: true
  ): readonly ResolvedTokenNodeEntry[];
  nodeRangesTouching(
    from: number,
    to = from,
    skipSubtrees?: Readonly<WeakSet<object>>,
    includeNode = false
  ): readonly IndexedNodeRange[] {
    return this.cursor().nodeRangesTouching(
      from,
      to,
      skipSubtrees,
      includeNode
    );
  }

  /**
   * Return the outer-to-inner node stack at one token position.
   *
   * @internal
   */
  openContextAt(position: number): readonly IndexedNodeRange[] {
    return this.cursor().openContextAt(position);
  }

  child(index: number) {
    return this.tree.at(index)?.node;
  }

  /**
   * The children of the element at `index` as an index of their own, over
   * the sequence this index already holds, or null when it holds text.
   *
   * @internal
   */
  childrenAt(index: number) {
    const children = this.tree.at(index)?.children;

    return children ? DocumentIndex.fromTree(children) : null;
  }

  get nodes(): NodeList {
    const { tree } = this;

    this.nodeList ??= Object.freeze({
      at: (index: number) => this.child(index),
      forEach: (visit: (node: JsonNode, index: number) => void) => {
        tree.forEach(0, (entry, index) => {
          visit(entry.node, index);
        });
      },
      length: tree.size,
      slice: (from = 0, to = tree.size) => {
        if (from <= 0 && to >= tree.size && tree.size > 0) {
          countCoreWork('wholeReadNodes', tree.size);
        }

        return tree.slice(from, to).map((entry) => entry.node);
      },
    });

    return this.nodeList;
  }

  /** @internal */
  topBlockSpan(from: number, to: number): readonly [number, number] {
    const { tree } = this;
    const locateBlock = (position: number) => {
      if (position <= 0) return 0;
      if (position >= tree.totalLength) return tree.size;

      return tree.locate(position);
    };
    const last = locateBlock(to);
    const lastStart =
      last === tree.size ? tree.totalLength : tree.startOf(last);

    return [locateBlock(from), to === lastStart ? last : last + 1];
  }

  /** @internal */
  changedChildren(other: DocumentIndex) {
    return this.tree.changedRanges(
      other.tree,
      (left, right) => left.node === right.node
    );
  }

  node(path: readonly number[]) {
    const top = path.length === 0 ? undefined : this.child(path[0]);

    if (!top) throw new Error(`Cannot resolve node at [${path}].`);

    return path.length === 1
      ? top
      : nodeAtPath(isElementNode(top) ? top.children : [], path, 1);
  }

  /** @internal */
  treeEntry(path: readonly number[]): TreeIndexNode {
    if (path.length === 0) {
      throw new Error('The document root does not have a tree entry.');
    }
    const { children } = this.descendParent(path.slice(0, -1));
    const entry = children.at(getDefined(path.at(-1)));

    if (!entry) throw new Error(`Cannot resolve node at [${path}].`);

    return entry;
  }

  find(path: readonly number[]) {
    if (path.length === 0) return undefined;
    let node = this.child(path[0]);

    for (let i = 1; i < path.length && node; i += 1) {
      node = isElementNode(node) ? node.children[path[i]] : undefined;
    }

    return node;
  }

  nodeRange(path: readonly number[]) {
    const { from, to } = this.entry(path);

    return { from, to };
  }

  nodeStartingAt(position: number) {
    return this.cursor().nodeStartingAt(position);
  }

  elementsOpeningIn(
    from: number,
    to: number,
    visit: (node: JsonNode, from: number) => void
  ) {
    this.cursor().elementsOpeningIn(from, to, visit);
  }

  /** @internal */
  forEachNodeTouching(
    from: number,
    to: number,
    visit: (
      path: readonly number[],
      nodeFrom: number,
      nodeTo: number,
      node: JsonNode
    ) => boolean | void
  ) {
    this.cursor().forEachNodeTouching(from, to, visit);
  }

  nodeSlice(path: readonly number[]) {
    return PreparedTokenSlice.fromIndexedNodes([this.node(path)]);
  }

  pointAt(position: number, assoc: -1 | 1 = -1): JsonPoint | null {
    return this.cursor().pointAt(position, assoc);
  }

  positionAt(point: JsonPoint) {
    const entry = this.entry(point.path);

    if (entry.kind !== 'text') {
      throw new Error(`Point path [${point.path}] is not a text node.`);
    }

    const length = entry.contentTo - entry.contentFrom;

    if (
      !Number.isInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > length
    ) {
      throw new RangeError(`Invalid text offset ${point.offset}.`);
    }

    return entry.contentFrom + point.offset;
  }

  textAt(position: number) {
    return this.cursor().textAt(position);
  }

  withInsertedNode(path: readonly number[], node: JsonNode) {
    const index = path.at(-1);

    if (index === undefined) {
      throw new Error('Cannot insert the document root.');
    }

    return this.withSplicedNodes(path.slice(0, -1), index, 0, [node]);
  }

  withSplicedNodes(
    parentPath: readonly number[],
    index: number,
    deleteCount: number,
    nodes: readonly JsonNode[],
    entries?: readonly TreeIndexNode[],
    cloneInserted = !entries
  ) {
    return DocumentIndex.fromTree(
      spliceIndexedChildren(
        this.checkedTree(),
        parentPath,
        index,
        deleteCount,
        nodes,
        cloneInserted,
        entries
      )
    );
  }

  withSplicedChildRuns(
    runs: ReadonlyArray<
      IndexedChildRunSplice & Readonly<{ entries?: readonly TreeIndexNode[] }>
    >
  ) {
    if (runs.length === 0) return this;
    if (runs.length === 1) {
      const [run] = runs;

      return this.withSplicedNodes(
        run.path,
        run.index,
        run.removeCount,
        run.children,
        run.entries
      );
    }

    const root: IndexedSpliceBranch = { children: new Map(), splices: [] };

    for (let order = 0; order < runs.length; order += 1) {
      const run = runs[order];
      let branch = root;

      for (const index of run.path) {
        let child = branch.children.get(index);

        if (!child) {
          child = { children: new Map(), splices: [] };
          branch.children.set(index, child);
        }
        branch = child;
      }
      branch.splices.push({
        children: run.children,
        entries: run.entries,
        index: run.index,
        order,
        removeCount: run.removeCount,
      });
    }

    const descended = spliceIndexedChildRunsWithMap(this.checkedTree(), root);

    if (!descended) return undefined;

    let nextTree = descended.tree;

    if (root.splices.length > 0) {
      const ascending = orderNonOverlappingSplices(
        root.splices,
        nextTree.size,
        root.children
      );

      if (!ascending) return undefined;
      for (let i = ascending.length - 1; i >= 0; i -= 1) {
        const sp = ascending[i];

        nextTree = nextTree.splice(
          sp.index,
          sp.removeCount,
          sp.entries ?? sp.children.map(cloneFrozen).map(createTreeIndexNode)
        );
      }
    }

    return DocumentIndex.fromTree(nextTree);
  }

  /**
   * Insert nodes already decoded, detached, and frozen by PreparedTokenSlice.
   *
   * @internal
   */
  withDecodedSplicedNodes(
    parentPath: readonly number[],
    index: number,
    deleteCount: number,
    nodes: readonly JsonNode[]
  ) {
    return this.withSplicedNodes(
      parentPath,
      index,
      deleteCount,
      nodes,
      undefined,
      false
    );
  }

  /**
   * Splice a prepared node slice without decoding or reindexing it.
   *
   * @internal
   */
  withPreparedSplicedNodes(
    parentPath: readonly number[],
    index: number,
    deleteCount: number,
    prepared: PreparedNodeSlice
  ) {
    return this.withSplicedNodes(
      parentPath,
      index,
      deleteCount,
      prepared.nodes,
      prepared.index.toArray()
    );
  }

  withExactNodeProperties(path: readonly number[], props: JsonRecord) {
    return DocumentIndex.fromTree(
      updateIndexedNode(this.checkedTree(), path, (node) =>
        isTextNode(node)
          ? { ...props, text: node.text }
          : { ...props, children: node.children }
      )
    );
  }

  withNodeUpdates(updates: readonly IndexedNodeUpdate[]) {
    const root: IndexedNodeUpdateBranch = { children: new Map() };

    for (const update of updates) {
      if (update.path.length === 0) {
        throw new Error('Cannot update the document root.');
      }
      let branch = root;

      for (const index of update.path) {
        const child = branch.children.get(index) ?? { children: new Map() };

        branch.children.set(index, child);
        branch = child;
      }
      branch.props = update.props;
      branch.text = update.text;
    }

    return DocumentIndex.fromTree(
      updateIndexedNodesWithMap(this.checkedTree(), root).tree
    );
  }

  withMovedNode(path: readonly number[], newPath: readonly number[]) {
    const sourceIndex = path.at(-1);
    const targetIndex = newPath.at(-1);

    if (sourceIndex === undefined || targetIndex === undefined) {
      throw new Error('Cannot move the document root.');
    }

    const sourceParent = path.slice(0, -1);
    const targetParent = newPath.slice(0, -1);

    if (
      sourceParent.length === targetParent.length &&
      sourceParent.every((seg, i) => seg === targetParent[i])
    ) {
      return DocumentIndex.fromTree(
        replaceIndexedChildren(
          this.checkedTree(),
          sourceParent,
          (children, nodes) => {
            const moved = children.at(sourceIndex);

            if (!moved) throw new Error(`Cannot resolve node at [${path}].`);
            let nextNodes: JsonNode[] | undefined;

            if (nodes) {
              nextNodes = nodes.slice();
              nextNodes.splice(sourceIndex, 1);
              nextNodes.splice(targetIndex, 0, moved.node);
            }

            return {
              children: children
                .splice(sourceIndex, 1, [])
                .splice(targetIndex, 0, [moved]),
              nodes: nextNodes,
            };
          }
        )
      );
    }

    const node = this.node(path);
    const transformedTarget = transformPathAfterRemove(newPath, path);

    if (!transformedTarget) {
      throw new Error('Cannot move a node inside itself.');
    }

    const without = spliceIndexedChildren(
      this.checkedTree(),
      sourceParent,
      sourceIndex,
      1,
      []
    );

    // The moved node is already a frozen member, and anchors follow it by identity.
    return DocumentIndex.fromTree(
      spliceIndexedChildren(
        without,
        transformedTarget.slice(0, -1),
        getDefined(transformedTarget.at(-1)),
        0,
        [node],
        false
      )
    );
  }

  withRemovedNode(path: readonly number[]) {
    const index = path.at(-1);

    if (index === undefined) {
      throw new Error('Cannot remove the document root.');
    }

    return this.withSplicedNodes(path.slice(0, -1), index, 1, []);
  }

  withText(path: readonly number[], from: number, to: number, text: string) {
    return DocumentIndex.fromTree(
      updateIndexedNode(this.checkedTree(), path, (node) => {
        if (!isTextNode(node)) {
          throw new Error(`Node at [${path}] is not text.`);
        }

        return {
          ...node,
          text: node.text.slice(0, from) + text + node.text.slice(to),
        };
      })
    );
  }

  slice(from: number, to = this.length) {
    if (from < 0 || to < from || to > this.length) {
      throw new RangeError(`Invalid token slice range ${from}-${to}.`);
    }
    if (from === to) return PreparedTokenSlice.empty;
    const text = this.textAt(from);

    if (text && to <= text.contentTo) {
      const node = this.node(text.path);

      if (isTextNode(node)) {
        return PreparedTokenSlice.text(
          node.text.slice(from - text.contentFrom, to - text.contentFrom)
        );
      }
    }
    if (this.tokenCache) return this.tokenCache.slice(from, to);

    // Encoding is compositional, so the sibling run around the range yields
    // the same tokens as the whole document without O(document) work.
    const run = this.cursor().siblingRunCovering(from, to);
    const parent =
      run.parentPath.length === 0 ? null : this.node(run.parentPath);

    if (parent && !isElementNode(parent)) {
      throw new Error(`Node at [${run.parentPath}] is not an element.`);
    }

    const siblings = parent
      ? parent.children.slice(run.first, run.last + 1)
      : this.tree.slice(run.first, run.last + 1).map((entry) => entry.node);

    return PreparedTokenSlice.fromIndexedNodes(siblings).slice(
      from - run.from,
      to - run.from
    );
  }

  private cursor() {
    if (!this.resolvedTokenCursor) {
      this.resolvedTokenCursor = new ResolvedTokenCursor(this.tree);
    }

    return this.resolvedTokenCursor;
  }

  private descendParent(parentPath: readonly number[]) {
    let children = this.tree;
    let contentFrom = 0;

    for (const seg of parentPath) {
      const found = children.atWithStart(seg);

      if (!found?.item.children) {
        throw new Error(`Node at [${parentPath}] is not an element.`);
      }
      contentFrom += found.start + 1;
      ({ children } = found.item);
    }

    return { children, contentFrom };
  }

  private entry(path: readonly number[]) {
    if (path.length === 0) {
      throw new Error('The document root does not have a node entry.');
    }
    const { children, contentFrom } = this.descendParent(path.slice(0, -1));
    const found = children.atWithStart(getDefined(path.at(-1)));

    if (!found) throw new Error(`Cannot resolve token range at [${path}].`);
    const from = contentFrom + found.start;

    return {
      contentFrom: from + 1,
      contentTo: from + found.item.length - 1,
      from,
      kind: found.item.kind,
      path,
      to: from + found.item.length,
    } satisfies IndexEntry;
  }
}
