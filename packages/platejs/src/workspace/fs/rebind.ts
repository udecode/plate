import { type DocumentJSON, isElementNode, type NodeJSON } from '../../core';
import { cloneValue } from '../value-utils.internal';
import type {
  BlockIdSpanMap,
  RebindDocumentIdsOptions,
  RebindDocumentIdsResult,
  TextSourceSpan,
} from './types';

const isTextSourceSpan = (value: unknown): value is TextSourceSpan =>
  typeof value === 'object' &&
  value !== null &&
  'startOffset' in value &&
  typeof value.startOffset === 'number' &&
  'endOffset' in value &&
  typeof value.endOffset === 'number';

export const buildSpanMap = (
  doc: DocumentJSON,
  spans: RebindDocumentIdsOptions['nextSpans']
): BlockIdSpanMap => {
  const entries: Array<[string, TextSourceSpan]> = [];
  if (!spans) return {};
  for (const [index, child] of doc.children.entries()) {
    if (!isElementNode(child) || typeof child.id !== 'string' || !child.id) {
      continue;
    }
    const key = Array.isArray(spans) ? index : child.id;
    if (!Object.hasOwn(spans, key)) continue;
    const span = Reflect.get(spans, key);
    if (isTextSourceSpan(span)) entries.push([child.id, span]);
  }
  return Object.fromEntries(entries);
};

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
  nodesOrOptions: readonly NodeJSON[] | RebindDocumentIdsOptions,
  idPrefix = 'blk'
): NodeJSON[] | RebindDocumentIdsResult {
  const isOptions = 'nextDoc' in nodesOrOptions;
  const rawNext = isOptions ? nodesOrOptions.nextDoc : nodesOrOptions;
  const nodes = 'children' in rawNext ? rawNext.children : rawNext;
  const mintId = isOptions ? nodesOrOptions.mintId : undefined;
  const occupied = new Set<string>();
  let seq = 0;
  const walk = (list: readonly NodeJSON[]): NodeJSON[] =>
    list.map((node, index) => {
      if (!isElementNode(node)) return cloneValue(node);
      seq += 1;
      const cloned = cloneValue(node);
      const id =
        typeof cloned.id === 'string' && cloned.id
          ? cloned.id
          : mintId
            ? mintId(index, cloned, occupied)
            : `${idPrefix}_${seq}`;
      occupied.add(id);
      return {
        ...cloned,
        children: walk(cloned.children),
        id,
      };
    });
  const rebound = walk(nodes);
  if (isOptions) {
    const document =
      'children' in rawNext
        ? { ...rawNext, children: rebound }
        : { children: rebound };
    return {
      blockIdSpanMap: buildSpanMap(document, nodesOrOptions.nextSpans),
      document,
    };
  }
  return rebound;
}
