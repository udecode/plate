import { type DocumentJSON, isElementNode, type NodeJSON } from '../../core';
import { isRecord } from '../../internal/engine-kit';
import { cloneValue } from '../value-utils.internal';
import type {
  BlockIdSpanMap,
  RebindDocumentIdsOptions,
  RebindDocumentIdsResult,
  TextSourceSpan,
} from './types';

const isTextSourceSpan = (value: unknown): value is TextSourceSpan =>
  isRecord(value) &&
  typeof value.startOffset === 'number' &&
  typeof value.endOffset === 'number';

/** Maps the ID of each top block to its place in the file. A list of spans has the order of the blocks. */
export function buildSpanMap(
  { children }: DocumentJSON,
  spans: NonNullable<RebindDocumentIdsOptions['nextSpans']> = []
): BlockIdSpanMap {
  const entries = children.flatMap((block, index) => {
    if (!isElementNode(block) || typeof block.id !== 'string') return [];
    const key = Array.isArray(spans) ? index : block.id;
    const span = Object.hasOwn(spans, key) && Reflect.get(spans, key);
    return block.id && isTextSourceSpan(span) ? [[block.id, span]] : [];
  });
  return Object.fromEntries(entries);
}

/** Ensures every element in a node array has a stable block ID. */
export function rebindDocumentIds(
  nodes: readonly NodeJSON[],
  idPrefix?: string
): NodeJSON[];

/** Rebinds block IDs on a document according to options and returns the span map. */
export function rebindDocumentIds(
  options: RebindDocumentIdsOptions
): RebindDocumentIdsResult;

export function rebindDocumentIds(
  input: readonly NodeJSON[] | RebindDocumentIdsOptions,
  idPrefix = 'blk'
): NodeJSON[] | RebindDocumentIdsResult {
  const { mintId, nextDoc, nextSpans }: RebindDocumentIdsOptions =
    'nextDoc' in input ? input : { nextDoc: input };
  const occupied = new Set<string>();
  let count = 0;
  const rebind = (nodes: readonly NodeJSON[]): NodeJSON[] =>
    nodes.map((node, index) => {
      if (!isElementNode(node)) return cloneValue(node);
      count += 1;
      const copy = cloneValue({ ...node, children: [] });
      const id =
        (typeof node.id === 'string' && node.id) ||
        (mintId?.(index, node, occupied) ?? `${idPrefix}_${count}`);
      occupied.add(id);
      return { ...copy, children: rebind(node.children), id };
    });
  const source = 'children' in nextDoc ? nextDoc : { children: nextDoc };
  const children = rebind(source.children);
  if (!('nextDoc' in input)) return children;
  const document = { ...source, children };
  return { blockIdSpanMap: buildSpanMap(document, nextSpans), document };
}
