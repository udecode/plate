import type { EditorDocumentRecords, NodeKey } from '../../interfaces/editor';
import { getDefined } from '../../internal/get-defined';
import {
  preparedNodeKeyAt,
  type PreparedNodeKeyRange,
  reservePreparedNodeKeyRange,
} from '../../utils/node-keys';
import { isOwnedJsonValue, isStructurallyImmutable } from '../clone';
import {
  createTreeIndex,
  type TreeIndexChildren,
} from '../resolved-token-cursor';
import { assertEditorJsonValue } from '../value-codec';
import { countCoreWork } from '../work';
import {
  cloneFrozen,
  cloneJson,
  isRecord,
  type JsonRecord,
  jsonEqual,
} from './json';

export const PROPERTY_SECTION_LENGTH = -2;

export type JsonNode = JsonRecord &
  (
    | { children: readonly JsonNode[]; text?: never }
    | { children?: never; text: string }
  );

export type JsonEditorValue = JsonRecord & {
  children: readonly JsonNode[];
  records?: EditorDocumentRecords;
  roots?: Readonly<Record<string, readonly JsonNode[]>>;
};

export type JsonPoint = {
  offset: number;
  path: readonly number[];
};

export type JsonElementNode = JsonRecord & {
  children: readonly JsonNode[];
};

export type JsonTextNode = JsonRecord & {
  text: string;
};

export type NodeKind = 'element' | 'text';

export const PREPARED_SOURCE_TOKEN = Symbol('prepared-source-token');
export const CLAIMED_PREPARED_SOURCES = new WeakSet<object>();

export const claimNodeSubtree = (
  nodes: readonly JsonNode[],
  target: WeakSet<object>,
  reject?: (node: JsonNode) => boolean
): JsonNode[] | null => {
  const claimed: JsonNode[] = [];
  const collect = (node: JsonNode): boolean => {
    if (target.has(node) || reject?.(node)) return false;

    target.add(node);
    claimed.push(node);

    if (isElementNode(node)) {
      for (const child of node.children) {
        if (!collect(child)) return false;
      }
    }

    return true;
  };

  for (const node of nodes) {
    if (!collect(node)) {
      for (const item of claimed) target.delete(item);

      return null;
    }
  }

  return claimed;
};

export const claimPreparedNodeSlice = (nodes: readonly JsonNode[]) =>
  claimNodeSubtree(nodes, CLAIMED_PREPARED_SOURCES) !== null;

export type OpenToken = {
  // The encoding a prepared token came from. A weak map from each token to
  // the next made JavaScriptCore's collector mark one token per pass.
  [PREPARED_SOURCE_TOKEN]?: Readonly<{
    index: number;
    tokens: readonly JsonToken[];
  }>;
  kind: 'open';
  nodeKind: NodeKind;
  props: Readonly<JsonRecord>;
  sourceLength?: number;
  sourceNode?: JsonNode;
  sourceTokenCount?: number;
};

export type TextToken = {
  kind: 'text';
  text: string;
};

export type CloseToken = {
  kind: 'close';
  nodeKind: NodeKind;
};

export type JsonToken = CloseToken | OpenToken | TextToken;

export type JsonTokenData =
  | {
      kind: 'close';
      nodeKind: NodeKind;
    }
  | {
      kind: 'open';
      nodeKind: NodeKind;
      props: JsonRecord;
    }
  | {
      kind: 'text';
      text: string;
    };

/**
 * A token slice cannot form a balanced JSON node tree here.
 *
 * @internal
 */
export class PreparedTokenSliceStructureError extends Error {
  override name = 'PreparedTokenSliceStructureError';
}

export const isElementNode = (node: JsonNode): node is JsonElementNode =>
  Array.isArray(node.children);

export const isTextNode = (node: JsonNode): node is JsonTextNode =>
  typeof node.text === 'string';

export const pathKey = (path: readonly number[]) => JSON.stringify(path);

export const tokenLength = (token: JsonToken) =>
  token.kind === 'text' ? token.text.length : 1;

export const tokensEqual = (left: JsonToken, right: JsonToken) => {
  if (left.kind !== right.kind) return false;

  if (left.kind === 'text' && right.kind === 'text') {
    return left.text === right.text;
  }

  if (left.kind === 'open' && right.kind === 'open') {
    return (
      left.nodeKind === right.nodeKind && jsonEqual(left.props, right.props)
    );
  }

  return (
    left.kind === 'close' &&
    right.kind === 'close' &&
    left.nodeKind === right.nodeKind
  );
};

export const commonPrefixLength = (
  left: readonly JsonToken[],
  right: readonly JsonToken[]
) => {
  let length = 0;

  for (let index = 0; index < left.length && index < right.length; index += 1) {
    const leftToken = left[index];
    const rightToken = right[index];

    if (tokensEqual(leftToken, rightToken)) {
      length += tokenLength(leftToken);
      continue;
    }

    if (leftToken.kind === 'text' && rightToken.kind === 'text') {
      const limit = Math.min(leftToken.text.length, rightToken.text.length);

      for (let offset = 0; offset < limit; offset += 1) {
        if (leftToken.text[offset] !== rightToken.text[offset]) return length;

        length += 1;
      }
    }

    return length;
  }

  return length;
};

export const commonSuffixLength = (
  left: readonly JsonToken[],
  right: readonly JsonToken[],
  limit: number
) => {
  let length = 0;
  let leftIndex = left.length - 1;
  let rightIndex = right.length - 1;

  while (leftIndex >= 0 && rightIndex >= 0 && length < limit) {
    const leftToken = left[leftIndex];
    const rightToken = right[rightIndex];
    const remaining = limit - length;

    if (tokensEqual(leftToken, rightToken)) {
      const size = Math.min(tokenLength(leftToken), remaining);
      length += size;

      if (size < tokenLength(leftToken)) return length;

      leftIndex -= 1;
      rightIndex -= 1;
      continue;
    }

    if (leftToken.kind === 'text' && rightToken.kind === 'text') {
      const textLimit = Math.min(
        leftToken.text.length,
        rightToken.text.length,
        remaining
      );

      for (let offset = 1; offset <= textLimit; offset += 1) {
        if (leftToken.text.at(-offset) !== rightToken.text.at(-offset)) {
          return length;
        }

        length += 1;
      }
    }

    return length;
  }

  return length;
};

export const openToken = (
  nodeKind: NodeKind,
  props: JsonRecord,
  source?: {
    length: number;
    node: JsonNode;
    tokenCount: number;
  }
): OpenToken => {
  assertEditorJsonValue(props, 'Document node properties');

  if (Object.hasOwn(props, 'children') || Object.hasOwn(props, 'text')) {
    throw new Error('Token props cannot contain structural node fields.');
  }

  return Object.freeze({
    kind: 'open',
    nodeKind,
    props: cloneFrozen(props),
    ...(source
      ? {
          sourceLength: source.length,
          sourceNode: source.node,
          sourceTokenCount: source.tokenCount,
        }
      : {}),
  });
};

export const closeToken = (nodeKind: NodeKind): CloseToken =>
  Object.freeze({
    kind: 'close',
    nodeKind,
  });

export const textToken = (text: string): TextToken =>
  Object.freeze({ kind: 'text', text });

const normalizeTokens = (tokens: readonly JsonToken[]) => {
  const normalized: JsonToken[] = [];

  for (const token of tokens) {
    if (token.kind === 'text') {
      if (token.text.length === 0) continue;

      const previous = normalized.at(-1);

      if (previous?.kind === 'text') {
        normalized[normalized.length - 1] = textToken(
          previous.text + token.text
        );
      } else {
        normalized.push(token);
      }
    } else {
      normalized.push(token);
    }
  }

  return Object.freeze(normalized);
};

export type PreparedNodeSlice = Readonly<{
  index: TreeIndexChildren;
  nodes: readonly JsonNode[];
  nodeKeys: PreparedNodeKeyRange;
}>;

const DOCUMENT_SLICE_TOKENS = new WeakMap<
  PreparedTokenSlice,
  readonly JsonToken[]
>();
const DOCUMENT_SLICE_OFFSETS = new WeakMap<
  PreparedTokenSlice,
  readonly number[]
>();
export const DOCUMENT_SLICE_PREPARED_NODES = new WeakMap<
  PreparedTokenSlice,
  PreparedNodeSlice
>();
const DOCUMENT_SLICE_LAZY_NODES = new WeakMap<
  PreparedTokenSlice,
  readonly JsonNode[]
>();
export const DOCUMENT_SLICE_DEFERRED_VIEWS = new WeakMap<
  PreparedTokenSlice,
  Readonly<{
    from: number;
    source: PreparedTokenSlice;
    to: number;
  }>
>();
const DOCUMENT_SLICE_RUNTIME_NODE_KEYS = new WeakMap<
  PreparedTokenSlice,
  ReadonlyMap<number, NodeKey>
>();

/**
 * Runtime-only identities carried by inserted token content.
 *
 * @internal
 */
export const getDocumentSliceNodeKeys = (slice: PreparedTokenSlice) =>
  DOCUMENT_SLICE_RUNTIME_NODE_KEYS.get(slice) ?? new Map<number, NodeKey>();

/**
 * Read the immutable node/index run behind a prepared slice.
 *
 * @internal
 */
export const getPreparedDocumentSlice = (slice: PreparedTokenSlice) =>
  DOCUMENT_SLICE_PREPARED_NODES.get(slice);

/**
 * Resolve one prepared node path without materializing slice tokens.
 *
 * @internal
 */
export const getPreparedDocumentNodeKey = (
  slice: PreparedTokenSlice,
  path: readonly number[]
) => {
  const prepared = DOCUMENT_SLICE_PREPARED_NODES.get(slice);

  if (!prepared || path.length === 0) return null;
  let children = prepared.index;
  let position = 0;

  for (let depth = 0; depth < path.length; depth++) {
    const index = path[depth];
    const found = children.atWithStart(index);

    if (!found) return null;
    const node = found.item;

    position += found.start;

    if (depth === path.length - 1) {
      return (
        DOCUMENT_SLICE_RUNTIME_NODE_KEYS.get(slice)?.get(position) ??
        preparedNodeKeyAt(prepared.nodeKeys, position)
      );
    }
    if (!node.children) return null;
    position += 1;
    ({ children } = node);
  }

  return null;
};

/**
 * Report whether a slice has paid the token-materialization cost.
 *
 * @internal
 */
export const hasMaterializedDocumentSliceTokens = (slice: PreparedTokenSlice) =>
  DOCUMENT_SLICE_TOKENS.has(slice);

/**
 * Whether a slice is a lazy view over prepared document content.
 *
 * @internal
 */
export const isDeferredPreparedDocumentSlice = (slice: PreparedTokenSlice) =>
  DOCUMENT_SLICE_DEFERRED_VIEWS.has(slice);

const EMPTY_TOKENS: readonly JsonToken[] = Object.freeze([]);
const EMPTY_OFFSETS: readonly number[] = Object.freeze([]);

export class PreparedTokenSlice {
  static readonly empty: PreparedTokenSlice = (() => {
    const slice = new PreparedTokenSlice(EMPTY_TOKENS, true);

    Object.freeze(slice);

    return slice;
  })();

  readonly length: number;

  private constructor(
    tokens: readonly JsonToken[],
    normalized = false,
    preparedNodes?: PreparedNodeSlice,
    deferredView?: Readonly<{
      from: number;
      source: PreparedTokenSlice;
      to: number;
    }>,
    runtimeNodeKeys?: ReadonlyMap<number, NodeKey>,
    lazyNodes?: Readonly<{
      length: number;
      nodes: readonly JsonNode[];
    }>
  ) {
    const source = normalized ? Object.freeze(tokens) : normalizeTokens(tokens);
    let length = 0;

    if (preparedNodes) {
      length = preparedNodes.index.totalLength;
      DOCUMENT_SLICE_PREPARED_NODES.set(this, preparedNodes);
    } else if (lazyNodes) {
      ({ length } = lazyNodes);
      DOCUMENT_SLICE_LAZY_NODES.set(this, lazyNodes.nodes);
    } else if (deferredView) {
      length = deferredView.to - deferredView.from;
      DOCUMENT_SLICE_DEFERRED_VIEWS.set(this, deferredView);
    } else if (source.length === 0) {
      DOCUMENT_SLICE_TOKENS.set(this, EMPTY_TOKENS);
      DOCUMENT_SLICE_OFFSETS.set(this, EMPTY_OFFSETS);
    } else {
      length = this.storeTokens(source);
    }

    if (runtimeNodeKeys && runtimeNodeKeys.size > 0) {
      DOCUMENT_SLICE_RUNTIME_NODE_KEYS.set(this, new Map(runtimeNodeKeys));
    }

    this.length = length;
    Object.freeze(this);
  }

  get offsets(): readonly number[] {
    this.materializeTokens();

    return getDefined(DOCUMENT_SLICE_OFFSETS.get(this));
  }

  get tokens(): readonly JsonToken[] {
    return this.materializeTokens();
  }

  private storeTokens(tokens: readonly JsonToken[]) {
    const offsets = new Array<number>(tokens.length);
    let length = 0;

    for (let i = 0; i < tokens.length; i += 1) {
      offsets[i] = length;
      length += tokenLength(tokens[i]);
    }
    DOCUMENT_SLICE_TOKENS.set(this, tokens);
    DOCUMENT_SLICE_OFFSETS.set(this, Object.freeze(offsets));

    return length;
  }

  private materializeTokens() {
    const cached = DOCUMENT_SLICE_TOKENS.get(this);

    if (cached) return cached;
    const deferred = DOCUMENT_SLICE_DEFERRED_VIEWS.get(this);
    let tokens: readonly JsonToken[];

    if (deferred) {
      ({ tokens } = deferred.source.sliceMaterialized(
        deferred.from,
        deferred.to
      ));
    } else {
      const lazyNodes = DOCUMENT_SLICE_LAZY_NODES.get(this);
      const sourceNodes =
        lazyNodes ?? DOCUMENT_SLICE_PREPARED_NODES.get(this)?.nodes;

      if (!sourceNodes) return EMPTY_TOKENS;
      tokens = Object.freeze(encodeTrustedNodes(sourceNodes, !lazyNodes));
    }
    this.storeTokens(tokens);

    return tokens;
  }

  static fromJSON(json: readonly JsonTokenData[]) {
    assertEditorJsonValue(json, 'Token slice JSON');

    const fail = (): never => {
      throw new Error('Invalid token slice JSON.');
    };

    if (!Array.isArray(json)) fail();

    const tokens = json.map((token): JsonToken => {
      if (!isRecord(token)) fail();
      if (token.kind === 'text' && typeof token.text === 'string') {
        return textToken(token.text);
      }
      if (
        (token.kind === 'close' || token.kind === 'open') &&
        (token.nodeKind === 'element' || token.nodeKind === 'text')
      ) {
        if (token.kind === 'close') return closeToken(token.nodeKind);
        if (isRecord(token.props)) {
          return openToken(token.nodeKind, token.props);
        }
      }

      return fail();
    });

    return new PreparedTokenSlice(tokens);
  }

  static fromNodes(nodes: readonly JsonNode[]) {
    return encodeNodes(nodes).slice;
  }

  /**
   * Encode already detached, frozen, and shape-validated nodes.
   *
   * @internal
   */
  static fromPreparedNodes(
    nodes: readonly JsonNode[],
    nodeKeyAt?: (path: readonly number[]) => NodeKey | null
  ) {
    const index = createTreeIndex(nodes);
    const runtimeNodeKeys = new Map<number, NodeKey>();
    const collectNodeKeys = (
      children: TreeIndexChildren,
      path: readonly number[] = [],
      position = 0
    ) => {
      children.forEach(0, (child, childIndex, start) => {
        const childPath = [...path, childIndex];
        const childPosition = position + start;
        const nodeKey = nodeKeyAt?.(childPath);

        if (nodeKey) runtimeNodeKeys.set(childPosition, nodeKey);
        if (child.children) {
          collectNodeKeys(child.children, childPath, childPosition + 1);
        }
      });
    };

    if (nodeKeyAt) collectNodeKeys(index);
    const prepared = Object.freeze({
      index,
      nodes,
      nodeKeys: reservePreparedNodeKeyRange(index.totalLength),
    });

    return new PreparedTokenSlice(
      [],
      true,
      prepared,
      undefined,
      runtimeNodeKeys
    );
  }

  /**
   * Wrap already detached, frozen nodes with a known token length and defer
   * token encoding until `.tokens` or `.offsets` is read.
   *
   * @internal
   */
  static fromLazyNodes(nodes: readonly JsonNode[], length: number) {
    if (nodes.length === 0 || length === 0) return PreparedTokenSlice.empty;

    return new PreparedTokenSlice([], true, undefined, undefined, undefined, {
      length,
      nodes,
    });
  }

  /**
   * Encode immutable nodes already owned by an indexed document.
   *
   * @internal
   */
  static fromIndexedNodes(nodes: readonly JsonNode[]) {
    return new PreparedTokenSlice(encodeTrustedNodes(nodes, false), true);
  }

  static fromTokens(tokens: readonly JsonToken[]) {
    return new PreparedTokenSlice(tokens);
  }

  withNodeKeys(nodeKeys: ReadonlyMap<number, NodeKey>) {
    const lazyNodes = DOCUMENT_SLICE_LAZY_NODES.get(this);

    return new PreparedTokenSlice(
      DOCUMENT_SLICE_TOKENS.get(this) ?? [],
      true,
      DOCUMENT_SLICE_PREPARED_NODES.get(this),
      DOCUMENT_SLICE_DEFERRED_VIEWS.get(this),
      nodeKeys,
      lazyNodes ? { length: this.length, nodes: lazyNodes } : undefined
    );
  }

  static text(text: string) {
    return text.length === 0
      ? PreparedTokenSlice.empty
      : new PreparedTokenSlice([textToken(text)], true);
  }

  /**
   * Concatenate normalized slices with one token/offset pass.
   *
   * @internal
   */
  static concat(slices: readonly PreparedTokenSlice[]) {
    const tokens: JsonToken[] = [];
    const runtimeNodeKeys = new Map<number, NodeKey>();
    let position = 0;

    for (const slice of slices) {
      for (const [offset, nodeKey] of getDocumentSliceNodeKeys(slice)) {
        runtimeNodeKeys.set(position + offset, nodeKey);
      }
      for (const token of slice.tokens) tokens.push(token);
      position += slice.length;
    }

    return tokens.length === 0
      ? PreparedTokenSlice.empty
      : new PreparedTokenSlice(
          tokens,
          false,
          undefined,
          undefined,
          runtimeNodeKeys
        );
  }

  concat(other: PreparedTokenSlice) {
    if (this.length === 0) return other;
    if (other.length === 0) return this;

    return PreparedTokenSlice.concat([this, other]);
  }

  slice(from: number, to = this.length) {
    if (from < 0 || to < from || to > this.length) {
      throw new RangeError(`Invalid token slice range ${from}-${to}.`);
    }

    if (from === to) return PreparedTokenSlice.empty;
    if (from === 0 && to === this.length) return this;
    const runtimeNodeKeys = new Map<number, NodeKey>();

    for (const [offset, nodeKey] of getDocumentSliceNodeKeys(this)) {
      if (offset >= from && offset < to) {
        runtimeNodeKeys.set(offset - from, nodeKey);
      }
    }

    const deferred = DOCUMENT_SLICE_DEFERRED_VIEWS.get(this);

    if (deferred || DOCUMENT_SLICE_PREPARED_NODES.has(this)) {
      return new PreparedTokenSlice(
        [],
        true,
        undefined,
        {
          from: (deferred?.from ?? 0) + from,
          source: deferred?.source ?? this,
          to: (deferred?.from ?? 0) + to,
        },
        runtimeNodeKeys
      );
    }

    return this.sliceMaterialized(from, to, runtimeNodeKeys);
  }

  private sliceMaterialized(
    from: number,
    to: number,
    runtimeNodeKeys = new Map<number, NodeKey>()
  ) {
    if (from < 0 || to < from || to > this.length) {
      throw new RangeError(`Invalid token slice range ${from}-${to}.`);
    }

    const result: JsonToken[] = [];
    let low = 0;
    let high = this.tokens.length;

    while (low < high) {
      const middle = (low + high) >> 1;
      const tokenEnd = this.offsets[middle] + tokenLength(this.tokens[middle]);

      if (tokenEnd <= from) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    for (let index = low; index < this.tokens.length; index++) {
      const token = this.tokens[index];
      const position = this.offsets[index];
      const length = tokenLength(token);
      const end = position + length;
      const overlapFrom = Math.max(from, position);
      const overlapTo = Math.min(to, end);

      if (overlapFrom < overlapTo) {
        if (token.kind === 'text') {
          result.push(
            textToken(
              token.text.slice(overlapFrom - position, overlapTo - position)
            )
          );
        } else {
          if (overlapFrom !== position || overlapTo !== end) {
            throw new Error('A structural token cannot be split.');
          }

          result.push(token);
        }
      }

      if (end >= to) break;
    }

    return new PreparedTokenSlice(
      result,
      false,
      undefined,
      undefined,
      runtimeNodeKeys
    );
  }

  toJSON(): readonly JsonTokenData[] {
    return this.tokens.map((token) =>
      token.kind === 'open'
        ? {
            kind: token.kind,
            nodeKind: token.nodeKind,
            props: cloneJson(token.props),
          }
        : { ...token }
    );
  }
}

export const nodeProps = (node: JsonNode) => {
  const { children: _children, text: _text, ...props } = node;

  return props;
};

const isDeeplyImmutableValue = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') return true;
  const obj: unknown = value;

  if (isOwnedJsonValue(obj)) return true;
  if (!Object.isFrozen(value)) return false;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isDeeplyImmutableValue(item)) return false;
    }

    return true;
  }
  for (const key of Object.keys(value)) {
    if (!isDeeplyImmutableValue((value as JsonRecord)[key])) return false;
  }

  return true;
};

const arePropsDeeplyImmutable = (props: JsonRecord): boolean => {
  for (const key of Object.keys(props)) {
    if (!isDeeplyImmutableValue(props[key])) return false;
  }

  return true;
};

const encodeNodeList = (
  nodes: readonly JsonNode[],
  prepared: boolean,
  validate: boolean
) => {
  if (validate) assertEditorJsonValue(nodes, 'Document nodes');

  const tokens: JsonToken[] = [];
  let position = 0;

  const encode = (node: JsonNode): boolean => {
    if (validate) assertJsonNodeShallow(node);

    const from = position;
    const isText = isTextNode(node);
    const kind: NodeKind = isText ? 'text' : 'element';
    const openIndex = tokens.length;
    const rawProps = nodeProps(node);
    const props = validate ? cloneFrozen(rawProps) : Object.freeze(rawProps);
    let immutable =
      !validate ||
      isOwnedJsonValue(node) ||
      (Object.isFrozen(node) && arePropsDeeplyImmutable(rawProps));
    const open: OpenToken = {
      ...(prepared
        ? {
            [PREPARED_SOURCE_TOKEN]: Object.freeze({
              index: openIndex,
              tokens,
            }),
          }
        : {}),
      kind: 'open',
      nodeKind: kind,
      props,
    };

    tokens.push(open);
    position += 1;

    if (isText) {
      if (node.text.length > 0) {
        tokens.push(textToken(node.text));
        position += node.text.length;
      }
    } else if (isElementNode(node)) {
      if (validate) immutable &&= isStructurallyImmutable(node.children);
      for (const child of node.children) immutable = encode(child) && immutable;
    } else {
      throw new Error('A JSON node must contain either text or children.');
    }

    tokens.push(closeToken(kind));
    position += 1;

    if (immutable) {
      open.sourceLength = position - from;
      open.sourceNode = node;
      open.sourceTokenCount = tokens.length - openIndex;
    }
    Object.freeze(open);

    return immutable;
  };

  for (const node of nodes) encode(node);
  countCoreWork('encodedTokens', tokens.length);

  return tokens;
};

export const encodeTrustedNodes = (
  nodes: readonly JsonNode[],
  prepared: boolean
) => encodeNodeList(nodes, prepared, false);

export function assertJsonNodeShallow(node: unknown): asserts node is JsonNode {
  if (!isRecord(node)) throw new Error('A JSON node must be an object.');

  const hasText = Object.hasOwn(node, 'text');
  const hasChildren = Object.hasOwn(node, 'children');

  if (hasText === hasChildren) {
    throw new Error('A JSON node must contain either text or children.');
  }

  if (hasText && typeof node.text !== 'string') {
    throw new Error('A JSON text node must contain string text.');
  }

  if (hasChildren && !Array.isArray(node.children)) {
    throw new Error('A JSON element node must contain child nodes.');
  }
}

export function assertJsonNode(node: unknown): asserts node is JsonNode {
  assertJsonNodeShallow(node);
  if (Object.hasOwn(node, 'children')) {
    (node as JsonElementNode).children.forEach(assertJsonNode);
  }
}

export const encodeNodes = (nodes: readonly JsonNode[]) => ({
  slice: PreparedTokenSlice.fromTokens(encodeNodeList(nodes, false, true)),
});
