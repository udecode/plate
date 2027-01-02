// What a comment can be about: some text, a block, or a suggestion.
import {
  byId,
  contributionFacet,
  type Editor,
  facet,
  innerText,
  isCollapsed,
  type NodeKey,
  type Point,
  rangeOf,
  type Selection,
  selectionOf,
  span,
  type Span,
} from '../../core';
import { textblockOf } from '../../core/read';
import { isCommentId, isPlainRecord } from './admission';
import { normalizeCommentRoot } from './anchors';
import type {
  AuthoredChangeBridgeLike,
  CommentAttachment,
  CommentChangeTargetStatus,
  CommentInvalidReason,
  CommentTarget,
  CreateCommentThreadTarget,
} from './types';

export type ChangeTarget = Extract<CommentTarget, { type: 'change' }>;

const contributed = (editor: Editor, id: string): unknown =>
  facet(editor, contributionFacet).find((entry) => entry.id === id)?.value;
/** What the plugin of suggestions tells, when the editor has it. */
export const suggestionsOf = (
  editor: Editor
): AuthoredChangeBridgeLike | null | undefined =>
  (
    contributed(editor, 'authored.changes') as
      | ((editor: Editor) => AuthoredChangeBridgeLike | null)
      | undefined
  )?.(editor);
/** The last edit that the room of the document has confirmed here. Undefined without a room. */
export const roomOrder = (editor: Editor): number | undefined =>
  (
    contributed(editor, 'sync.order') as
      | ((editor: Editor) => number | undefined)
      | undefined
  )?.(editor);

export const isSpanLike = (value: unknown): value is Span =>
  isPlainRecord(value) &&
  isPlainRecord(value.anchor) &&
  isPlainRecord(value.focus) &&
  typeof value.anchor.pos === 'number' &&
  typeof value.focus.pos === 'number';
export const selectionSpan = (editor: Editor): Span | null => {
  const selection = selectionOf(editor.state);
  return selection?.kind === 'multi-range'
    ? (selection.ranges[selection.primary] ?? null)
    : rangeOf(selection);
};
/** What a place names: some text, a caret, or all text of a block, which has a key or an id. */
export const spanAt = (
  editor: Editor,
  at: Point | Span | Selection | NodeKey | string | null
): Span | null => {
  if (typeof at === 'string') {
    const key = byId(editor.state, at) ?? (at as NodeKey);
    const block = textblockOf(editor, key);
    return block && span(block.start, block.end, block.root);
  }
  if (!at || isSpanLike(at)) return at;
  if ('pos' in at) return span(at.pos, at.pos, at.root);
  if (at.kind === 'text') return at.range;
  return at.kind === 'multi-range' ? (at.ranges[at.primary] ?? null) : null;
};

/** The text that a new thread is about, null for one about a suggestion, or what is wrong with the target. */
export const resolveCreateTargetRange = (
  editor: Editor,
  target: CreateCommentThreadTarget
): Span | CommentInvalidReason | null => {
  if (target.type === 'change') {
    return isCommentId(target.id) ? null : 'invalid-target';
  }
  if (target.type === 'range') {
    const range = target.range ?? selectionSpan(editor);
    if (!range) return 'invalid-range';
    return isCollapsed(range) ? 'empty-range' : range;
  }
  if (target.type !== 'element') return 'invalid-target';
  const root = normalizeCommentRoot(target.root);
  if (root && !editor.state.doc.roots().includes(root)) return 'root-not-found';
  const key = byId(editor.state, target.id, root);
  const block = key && textblockOf(editor, key);
  if (!block) return 'element-not-found';
  const text = innerText(editor.state, block);
  const { occurrence, quote } = target;
  if (quote === undefined) {
    return text.length
      ? span(block.start, block.start + text.length, root)
      : 'empty-range';
  }
  const hits: number[] = [];
  let hit = quote ? text.indexOf(quote) : -1;
  while (hit !== -1) {
    hits.push(hit);
    hit = text.indexOf(quote, hit + 1);
  }
  if (!hits.length) return 'quote-not-found';
  if (occurrence === undefined && hits.length > 1) return 'ambiguous-quote';
  const index = (occurrence ?? 1) - 1;
  if (!Number.isSafeInteger(index) || index < 0) return 'invalid-occurrence';
  if (index >= hits.length) return 'occurrence-out-of-range';
  const start = block.start + hits[index];
  return span(start, start + quote.length, root);
};

/** What names a suggestion, without anything else that the target has. */
export const changeTarget = ({
  id,
  incarnation,
  members,
}: ChangeTarget): ChangeTarget => ({
  type: 'change',
  id,
  ...(incarnation && { incarnation }),
  ...(members && { members }),
});

/** Where a suggestion is and what became of it. It can come in several parts, and each of those can be made again. */
export const resolveChangeAttachment = (
  editor: Editor,
  target: ChangeTarget
): Extract<CommentAttachment, { type: 'change' }> => {
  const bridge = suggestionsOf(editor);
  const { id: first, incarnation } = target;
  const members = target.members?.length
    ? target.members
    : [{ id: first, incarnations: incarnation ? [incarnation] : undefined }];
  const locations: Array<Readonly<{ changeId: string; range: Span }>> = [];
  let activeChangeId: string | null = null;
  let status: CommentChangeTargetStatus = 'unavailable';
  for (const { id: changeId, incarnations } of members) {
    let found: readonly Span[] = [];
    let outcome: CommentChangeTargetStatus | null = null;
    for (const each of incarnations?.length ? incarnations : [undefined]) {
      const ranges = bridge?.change?.(changeId, each)?.ranges;
      if (ranges?.length) found = ranges;
      const next = bridge?.outcome?.(changeId, each) ?? null;
      outcome = next === 'pending' ? next : (outcome ?? next);
      if (next === 'pending') break;
    }
    if (outcome === 'pending' || found.length) {
      status = 'pending';
      activeChangeId ??= changeId;
      locations.push(...found.map((range) => ({ changeId, range })));
    } else if (status === 'unavailable' && outcome) status = outcome;
  }
  const groupOf = (id: string) => bridge?.groupOf?.(id)?.id;
  return {
    ...changeTarget(target),
    activeChangeId,
    groupId:
      (activeChangeId === null
        ? groupOf(first)
        : (groupOf(activeChangeId) ?? activeChangeId)) ?? null,
    locations,
    ranges: locations.map(({ range }) => range),
    status,
  };
};
