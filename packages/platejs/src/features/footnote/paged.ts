import {
  childrenGet,
  type Descendant,
  type Editor,
  nodeKey,
  type Path,
} from '../../core';
import {
  type PagedFlowIndex,
  sameStringSet,
} from '../../pagination/footnote-host';
import { collectFootnoteIndexFromNodes, extractFootnoteRef } from './model';

export {
  clearPendingPagedFootnoteFocus,
  getPagedFootnoteHostEditor,
  getPagedFootnoteOrdinals,
  getPendingPagedFootnoteFocus,
  getProjectedFootnoteTarget,
  isPagedFootnoteHostActive,
  type PagedFlowBlockHint,
  type PagedFlowFootnoteCitation,
  type PagedFlowIndex,
  type PagedFlowMarker,
  type PagedFlowSnapshot,
  type PagedFootnoteItem,
  type PagedFootnoteRenderContext,
  type PagedFootnoteRenderer,
  paginationFlowSource,
  paginationFootnotesRenderer,
  type PendingPagedFootnoteFocus,
  type ProjectedFootnoteTarget,
  registerPagedFootnoteHostLink,
  registerProjectedFootnoteTargets,
  resolveContributedFootnotesRenderer,
  resolveContributedPaginationFlow,
  setPagedFootnoteHostActive,
  setPagedFootnoteOrdinals,
  setPendingPagedFootnoteFocus,
  subscribePagedFootnoteOrdinals,
} from '../../pagination/footnote-host';

/** Model-only footnote citation emitted by `footnotePageFlowIndex` for pagination flow budgets. */
export type FootnotePageFlowCitation = Readonly<{
  definitionKey: string;
  id: string;
}>;

/** Model-only per-block footnote flow hint emitted by `footnotePageFlowIndex`. */
export type FootnotePageFlowBlockHint = Readonly<{
  footnotes: readonly FootnotePageFlowCitation[];
}>;

/** Snapshot produced by `footnotePageFlowIndex`, structurally compatible with `PagedFlowSnapshot`. */
export type FootnotePageFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, FootnotePageFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
}>;

const EMPTY_FOOTNOTE_PAGE_FLOW: FootnotePageFlowSnapshot = Object.freeze({
  blocks: new Map<string, FootnotePageFlowBlockHint>(),
  footnoteDefinitionKeys: new Set<string>(),
});

const sameFootnotePageFlow = (
  prev: FootnotePageFlowSnapshot,
  next: FootnotePageFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (
    !sameStringSet(prev.footnoteDefinitionKeys, next.footnoteDefinitionKeys)
  ) {
    return false;
  }
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const [blockKey, prevHint] of prev.blocks) {
    const nextHint = next.blocks.get(blockKey);
    if (!nextHint || prevHint.footnotes.length !== nextHint.footnotes.length) {
      return false;
    }
    for (let i = 0; i < prevHint.footnotes.length; i += 1) {
      if (
        prevHint.footnotes[i].definitionKey !==
        nextHint.footnotes[i].definitionKey
      ) {
        return false;
      }
    }
  }
  return true;
};

/**
 * Reactive flow index projecting top-level footnote citations and canonical
 * root `footnoteDefinition` keys into pagination's `PageFlowSource` contract
 * without mutating stored document nodes.
 */
export const footnotePageFlowIndex: PagedFlowIndex<FootnotePageFlowSnapshot> =
  Object.freeze({
    compute: (
      ctx:
        | Editor
        | {
            readonly children: () => readonly Descendant[];
            readonly key: (at: Path | Descendant) => string | null;
          }
    ): FootnotePageFlowSnapshot => {
      const readChildren =
        'children' in ctx && typeof ctx.children === 'function'
          ? () => ctx.children()
          : () => childrenGet(ctx as Editor);
      const readKey =
        'key' in ctx && typeof ctx.key === 'function'
          ? (at: Path | Descendant) => ctx.key(at)
          : (at: Path | Descendant) => nodeKey(ctx as Editor, at);
      const children = readChildren();
      const index = collectFootnoteIndexFromNodes(children);
      if (index.definitions.length === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const canonicalDefKeyByRef = new Map<string, string>();
      const footnoteDefinitionKeys = new Set<string>();

      for (const [defNode, defPath] of index.definitions) {
        if (defPath.length !== 1) continue;
        const ref = extractFootnoteRef(defNode);
        if (!ref || canonicalDefKeyByRef.has(ref)) continue;
        const rawDefKey = readKey(defNode);
        if (rawDefKey === null || rawDefKey === undefined) continue;
        const defKey = String(rawDefKey);
        if (!defKey) continue;
        canonicalDefKeyByRef.set(ref, defKey);
        footnoteDefinitionKeys.add(defKey);
      }

      if (footnoteDefinitionKeys.size === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const citationsByBlock = new Map<string, FootnotePageFlowCitation[]>();
      const seenByBlock = new Map<string, Set<string>>();

      for (const [refNode, refPath] of index.references) {
        const ref = extractFootnoteRef(refNode);
        if (!ref) continue;
        const defKey = canonicalDefKeyByRef.get(ref);
        if (!defKey) continue;
        const topIndex = refPath[0];
        const topNode = topIndex !== undefined ? children[topIndex] : undefined;
        if (!topNode) continue;
        const rawBlockKey = readKey(topNode);
        if (rawBlockKey === null || rawBlockKey === undefined) continue;
        const blockKey = String(rawBlockKey);
        if (!blockKey || blockKey === defKey) continue;

        let seen = seenByBlock.get(blockKey);
        if (!seen) {
          seen = new Set<string>();
          seenByBlock.set(blockKey, seen);
        }
        if (seen.has(defKey)) continue;
        seen.add(defKey);

        let list = citationsByBlock.get(blockKey);
        if (!list) {
          list = [];
          citationsByBlock.set(blockKey, list);
        }
        list.push(Object.freeze({ definitionKey: defKey, id: defKey }));
      }

      const blocks = new Map<string, FootnotePageFlowBlockHint>();
      for (const [blockKey, list] of citationsByBlock) {
        blocks.set(blockKey, Object.freeze({ footnotes: Object.freeze(list) }));
      }

      return Object.freeze({ blocks, footnoteDefinitionKeys });
    },
    equals: sameFootnotePageFlow,
    name: 'footnote.pageFlow',
  });
