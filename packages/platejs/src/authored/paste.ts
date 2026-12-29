import { type Descendant, isElementNode, isTextNode } from '../core';
import type { AuthoredApi } from './contracts';
import {
  isTablePart,
  isVoidLikeHeuristic,
  stripReviewMarksFromNode,
} from './node-helpers';

export interface PasteTracker {
  active: number;
  pendingHtml: number;
  readonly pendingHtmlReleases: Set<() => void>;
}

export const PORT_PASTE_STATE = new WeakMap<AuthoredApi, PasteTracker>();

export function markPastedNodesInserted(
  nodes: readonly Descendant[],
  makeMark: () => Record<string, unknown>,
  markElements = false
): Descendant[] {
  return nodes.map((node) => {
    const clean = stripReviewMarksFromNode(node);
    if (isTextNode(clean) || isVoidLikeHeuristic(clean)) {
      return { ...clean, authored: [makeMark()] };
    }
    if (isElementNode(clean)) {
      const shouldTagEl = markElements || isTablePart(clean);
      return {
        ...clean,
        ...(shouldTagEl ? { authored: [makeMark()] } : {}),
        children: markPastedNodesInserted(
          clean.children,
          makeMark,
          shouldTagEl
        ),
      };
    }
    return clean;
  });
}
