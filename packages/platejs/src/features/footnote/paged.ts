import { chainAt, type Editor, elementOf, point } from '../../core';
import {
  type PagedFlowIndex,
  type PagedFlowSnapshot,
  sameStringSet,
} from '../../pagination/footnote-host';
import { collectFootnoteIndex, extractFootnoteRef } from './model';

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
  prev: PagedFlowSnapshot,
  next: PagedFlowSnapshot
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
    const prevFootnotes = prevHint.footnotes ?? [];
    const nextFootnotes = nextHint?.footnotes ?? [];
    if (!nextHint || prevFootnotes.length !== nextFootnotes.length) {
      return false;
    }
    for (let i = 0; i < prevFootnotes.length; i += 1) {
      if (prevFootnotes[i].definitionKey !== nextFootnotes[i].definitionKey) {
        return false;
      }
    }
  }
  return true;
};

/**
 * Reactive flow index projecting top-level footnote citations and canonical
 * root `footnoteDefinition` keys into pagination's `PageFlowSource` contract.
 */
export const footnotePageFlowIndex: PagedFlowIndex = Object.freeze({
  compute: (ctx: Editor): FootnotePageFlowSnapshot => {
    const index = collectFootnoteIndex(ctx);
    if (index.definitions.length === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

    const canonicalDefKeyByRef = new Map<string, string>();
    const footnoteDefinitionKeys = new Set<string>();

    for (const def of index.definitions) {
      const ref = extractFootnoteRef(def.node);
      if (!ref || canonicalDefKeyByRef.has(ref)) continue;
      canonicalDefKeyByRef.set(ref, def.key);
      footnoteDefinitionKeys.add(def.key);
    }

    if (footnoteDefinitionKeys.size === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

    const citationsByBlock = new Map<string, FootnotePageFlowCitation[]>();
    const seenByBlock = new Map<string, Set<string>>();

    for (const refEntry of index.references) {
      const ref = extractFootnoteRef(refEntry.node);
      if (!ref) continue;
      const defKey = canonicalDefKeyByRef.get(ref);
      if (!defKey) continue;
      const topBlock = chainAt(ctx, point(refEntry.pos, refEntry.root))[0];
      const blockKey = topBlock?.key ?? elementOf(ctx, refEntry.key)?.key;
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
