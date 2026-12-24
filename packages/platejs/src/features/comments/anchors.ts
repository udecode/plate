import {
  type CompiledSchema,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  nodeGet,
  pathEquals,
  type Point,
  type Range,
  rangeEdges,
  recordPatch,
  sameValue,
  type Transaction,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import {
  buildCommentRootStream,
  encodeCommentAnchorFromStream,
  resolveCommentAnchor,
} from '../../interchange/comment-anchor.internal';
import { fnv1a64Hex } from '../../lens/sensitivity';
import { isPlainRecord, isValidCommentAnchor } from './admission';
import {
  getRootEditor,
  getRootNodes,
  readAuthoredChangeBridge,
  toDocRoot,
} from './outcomes';
import type { CommentAnchor, ObservedRange } from './types';

const streams = new WeakMap<
  readonly Descendant[],
  WeakMap<CompiledSchema, ReturnType<typeof buildCommentRootStream>>
>();

export function readStream(editor: Editor, root?: string) {
  return streamForNodes(getRootNodes(editor, root), editor.state.schema);
}

export function storedStream(editor: Editor, root?: string) {
  const value = getRawDocumentValue(editor);
  return streamForNodes(
    root && root !== 'main'
      ? value.roots && Object.hasOwn(value.roots, root)
        ? (value.roots[root] ?? [])
        : []
      : value.children,
    editor.state.schema
  );
}

export function streamForNodes(
  nodes: readonly Descendant[],
  schema: CompiledSchema
) {
  let cache = streams.get(nodes);
  if (!cache) {
    cache = new WeakMap();
    streams.set(nodes, cache);
  }
  let stream = cache.get(schema);
  if (!stream) {
    stream = buildCommentRootStream(nodes, schema);
    cache.set(schema, stream);
  }
  return stream;
}

const revisions = new WeakMap<
  Editor,
  { revision: number; fingerprint: string }
>();

export function commentRevision(editor: Editor) {
  const revision = editor.state.version;
  const cached = revisions.get(editor);
  if (cached?.revision === revision) return cached.fingerprint;
  const { children, roots } = getRawDocumentValue(editor);
  const fingerprint = `doc:${fnv1a64Hex(JSON.stringify({ children, roots }))}`;
  revisions.set(editor, { revision, fingerprint });
  return fingerprint;
}

export const observations = new WeakMap<
  Editor,
  WeakMap<CommentAnchor, ObservedRange>
>();

export function commentRangeInView(
  editor: Editor,
  stored: CommentAnchor
): Range | null {
  const preview = readAuthoredChangeBridge(editor)?.view?.()?.preview;
  const observed = preview
    ? observations.get(getRootEditor(editor))?.get(stored)
    : undefined;
  if (observed) {
    const owner = getRootEditor(editor);
    const revision = owner.state.version;
    if (observed.revision !== revision || observed.preview !== preview) {
      observed.preview = preview;
      observed.revision = revision;
      try {
        observed.resolved = observed.handle.resolve(owner);
      } catch (error) {
        console.error('Comment thread preview resolution failed', error);
      }
    }
    if (observed.resolved) {
      const current = encodeCommentAnchorFromStream(
        storedStream(owner, stored.root),
        observed.resolved,
        { root: stored.root }
      );
      if (current?.quote.exact === stored.quote.exact) {
        return resolveRangeInView(editor, current);
      }
    }
  }
  return resolveRangeInView(editor, stored);
}

function resolveRangeInView(
  editor: Editor,
  original: CommentAnchor
): Range | null {
  let stored = original;
  const root = toDocRoot(stored.root);
  const stream = readStream(editor, root);
  const owner = getRootEditor(editor);
  const raw = storedStream(owner, root);
  const sameBlock = stream.blocksById.get(stored.start.elementId)?.[0];
  const documentView = EDITOR_INTERNALS.get(editor)
    ?.getViewScopeChain?.()
    .some((s) => s.rawOptions?.document);
  if (
    documentView &&
    sameBlock &&
    stored.start.elementId === stored.end.elementId &&
    stored.quote.exact.includes('\uFFFC') &&
    sameBlock.text.length >= stored.end.offset
  ) {
    const exact = sameBlock.text.slice(stored.start.offset, stored.end.offset);
    if (exact.length !== stored.quote.exact.length) return null;
    stored = { ...stored, quote: { ...stored.quote, exact } };
  }
  const repaired =
    stream !== raw && sameBlock && !sameBlock.text.includes(stored.quote.exact)
      ? recoverCommentQuote(stream, stored)
      : null;
  const resolved = resolveCommentAnchor(stream, repaired ?? stored, {
    root,
    currentRevision:
      stream === raw ||
      (!readAuthoredChangeBridge(editor)?.view?.()?.preview &&
        !EDITOR_INTERNALS.get(editor)
          ?.getViewScopeChain?.()
          .some((s) => s.lens))
        ? commentRevision(owner)
        : undefined,
  });
  if (resolved) return resolved.range;
  if (stream === raw || !readAuthoredChangeBridge(editor)?.view?.()?.preview) {
    return null;
  }
  const from = raw.blocksById.get(stored.start.elementId)?.[0];
  const to = raw.blocksById.get(stored.end.elementId)?.[0];
  if (!from || !to) return null;
  const visible = raw.blocks.filter(
    (block) =>
      block.streamStart >= from.streamStart &&
      block.streamEnd <= to.streamEnd &&
      block.elementId &&
      stream.blocksById.has(block.elementId)
  );
  const first = visible[0];
  const last = visible.at(-1);
  if (!first?.elementId || !last?.elementId) return null;
  const head = stream.blocksById.get(first.elementId)?.[0];
  const tail = stream.blocksById.get(last.elementId)?.[0];
  if (!head || !tail) return null;
  const at = (
    block: typeof head,
    offset: number,
    end: boolean
  ): Point | null => {
    const segment = block.segments.find(
      (seg) =>
        offset >= seg.localStart &&
        (offset < seg.localEnd || (end && offset === seg.localEnd))
    );
    return segment
      ? {
          path: segment.path,
          offset: offset - segment.localStart,
          ...(root ? { root } : {}),
        }
      : null;
  };
  if (head === tail && from === to) {
    const index = head.text.indexOf(stored.quote.exact);
    if (index === -1 || index !== head.text.lastIndexOf(stored.quote.exact)) {
      return null;
    }
    const anchor = at(head, index, false);
    const focus = at(head, index + stored.quote.exact.length, true);
    return anchor && focus ? { anchor, focus } : null;
  }
  const anchor = at(head, from === first ? stored.start.offset : 0, false);
  const focus = at(
    tail,
    to === last ? stored.end.offset : tail.text.length,
    true
  );
  return anchor && focus ? { anchor, focus } : null;
}

export function recoverCommentQuote(
  stream: ReturnType<typeof readStream>,
  anchor: CommentAnchor
) {
  const { root } = anchor;
  const resolved = resolveCommentAnchor(stream, anchor, {
    root,
    allowTier3: false,
  });
  if (resolved) {
    return encodeCommentAnchorFromStream(stream, resolved.range, { root });
  }
  const fallback = () => {
    const match = resolveCommentAnchor(stream, anchor, { root });
    return (
      match && encodeCommentAnchorFromStream(stream, match.range, { root })
    );
  };
  if (anchor.start.elementId !== anchor.end.elementId) return fallback();
  const { exact, prefix = '', suffix = '' } = anchor.quote;
  if (exact.length < 4 || !(prefix || suffix)) return fallback();
  const before = prefix.split('\n').at(-1) ?? '';
  const after = suffix.split('\n')[0];
  let candidate: CommentAnchor | null = null;
  for (const block of stream.blocks) {
    if (!block.elementId || !block.text.startsWith(before)) continue;
    let end = block.text.length - after.length;
    if (!block.text.endsWith(after)) {
      // Snapshot rollback can remove later text as well as an edit inside the quote.
      if (block.elementId !== anchor.start.elementId) continue;
      const word = after.match(/^\s*\S+/u)?.[0];
      if (!word) continue;
      end = block.text.indexOf(word, before.length);
      if (end < 0 || block.text.lastIndexOf(word) !== end) continue;
    }
    const edited = block.text.slice(before.length, end);
    let common = 0;
    while (
      common < edited.length &&
      common < exact.length &&
      exact[common] === edited[common]
    ) {
      common += 1;
    }
    let tail = 0;
    while (
      tail + common < Math.min(edited.length, exact.length) &&
      exact.at(-1 - tail) === edited.at(-1 - tail)
    ) {
      tail += 1;
    }
    if (
      Math.max(edited.length, exact.length) - common - tail >
      Math.ceil(exact.length / 4)
    ) {
      continue;
    }
    if (candidate && block.elementId !== anchor.start.elementId) {
      return fallback();
    }
    candidate = {
      start: { elementId: block.elementId, offset: before.length },
      end: {
        elementId: block.elementId,
        offset: before.length + edited.length,
      },
      quote: { ...anchor.quote, exact: edited },
      ...(root ? { root } : {}),
    };
    if (block.elementId === anchor.start.elementId) return candidate;
  }
  return candidate ?? fallback();
}

export function refreshSharedCommentAnchors({
  editor,
  tx,
}: {
  editor: Editor;
  tx: Transaction;
}) {
  const doc = tx.getValue();
  const records = doc.records?.comments;
  if (!records || tx.tags.has?.('collaboration') || tx.tags.has?.('historic')) {
    return;
  }
  const { steps } = tx;
  if (
    !steps.length ||
    steps.some(
      (step) => step.kind === 'recordOp' && step.collection === 'comments'
    )
  ) {
    return;
  }
  const splices = steps.filter((step) => step.kind === 'spliceText');
  const structural = steps.some(
    (step) => step.kind === 'spliceChildren' || step.kind === 'moveNode'
  );
  if (!splices.length && !structural) return;
  for (const [id, record] of Object.entries(records)) {
    if (!isPlainRecord(record) || !isValidCommentAnchor(record.anchor)) {
      continue;
    }
    const { anchor } = record;
    const root = toDocRoot(anchor.root);
    const nodes = tx.children(root);
    let next: CommentAnchor | null = null;
    if (structural) {
      next = recoverCommentQuote(
        streamForNodes(nodes, editor.state.schema),
        anchor
      );
    } else if (anchor.start.elementId === anchor.end.elementId) {
      let start = anchor.start.offset;
      let end = anchor.end.offset;
      let { exact } = anchor.quote;
      for (const step of splices) {
        if (toDocRoot(step.root) !== root) continue;
        const top = nodes[step.path[0]];
        if (!isElementNode(top)) continue;
        const block = streamForNodes([top], editor.state.schema).blocksById.get(
          anchor.start.elementId
        )?.[0];
        const segment = block?.segments.find((item) =>
          pathEquals(item.path, [0, ...step.path.slice(1)])
        );
        if (!segment) continue;
        const at = segment.localStart + step.offset;
        const delta = step.insert.length - step.removed.length;
        if (
          at <= start &&
          at + step.removed.length >= end &&
          step.removed.length
        ) {
          exact = '';
          break;
        }
        if (at + step.removed.length <= start) {
          start += delta;
          end += delta;
        } else if (at >= start && at < end && at + step.removed.length <= end) {
          exact =
            exact.slice(0, at - start) +
            step.insert +
            exact.slice(at - start + step.removed.length);
          end += delta;
        }
      }
      if (
        exact &&
        (start !== anchor.start.offset ||
          end !== anchor.end.offset ||
          exact !== anchor.quote.exact)
      ) {
        next = {
          start: { ...anchor.start, offset: start },
          end: { ...anchor.end, offset: end },
          quote: { ...anchor.quote, exact },
          ...(root ? { root } : {}),
        };
      }
    }
    if (
      !next &&
      splices.some(
        (step) => step.removed.length > 0 && toDocRoot(step.root) === root
      )
    ) {
      const stream = streamForNodes(nodes, editor.state.schema);
      next = recoverCommentQuote(stream, anchor);
    }
    if (next && !sameValue(anchor, next)) {
      recordPatch(tx, 'comments', id, { set: { anchor: next } });
    }
  }
}

/** Serializes a CommentAnchor object into a JSON string. */
export function encodeCommentAnchor(anchor: CommentAnchor): string;
/** Encodes a live editor range into a persistent CommentAnchor object. */
export function encodeCommentAnchor(
  editor: Editor,
  range: Range
): CommentAnchor | null;
export function encodeCommentAnchor(
  editorOrAnchor: Editor | CommentAnchor,
  inputRange?: Range
): CommentAnchor | string | null {
  let range = inputRange;
  if (range === undefined) {
    return JSON.stringify(editorOrAnchor);
  }
  const editor = editorOrAnchor as Editor;
  const [start, end] = rangeEdges(range);
  const root = toDocRoot(start.root ?? end.root);
  const scopedRoot = toDocRoot(editor.state.root);
  if (
    EDITOR_INTERNALS.get(editor)?.isDestroyed() ||
    toDocRoot(start.root) !== toDocRoot(end.root) ||
    (scopedRoot && root && root !== scopedRoot)
  ) {
    return null;
  }
  const owner = getRootEditor(editor);
  const targetRoot = root ?? scopedRoot;
  if (targetRoot && !root) {
    range = {
      anchor: { ...range.anchor, root: targetRoot },
      focus: { ...range.focus, root: targetRoot },
    };
  }
  if (editor !== owner && readAuthoredChangeBridge(editor)?.view?.()?.preview) {
    const viewAnchor = encodeCommentAnchorFromStream(
      readStream(editor, targetRoot),
      range,
      { root: targetRoot }
    );
    if (!viewAnchor) return null;
    const stream = storedStream(owner, targetRoot);
    const resolved = resolveCommentAnchor(stream, viewAnchor, {
      root: targetRoot,
    });
    if (resolved) {
      return encodeCommentAnchorFromStream(stream, resolved.range, {
        root: targetRoot,
        revision: commentRevision(owner),
      });
    }
    const startBlock = stream.blocksById.get(viewAnchor.start.elementId)?.[0];
    const endBlock = stream.blocksById.get(viewAnchor.end.elementId)?.[0];
    if (!startBlock || !endBlock) return null;
    const { exact } = viewAnchor.quote;
    const at = stream.text.indexOf(exact, startBlock.streamStart);
    if (at === -1 || at + exact.length > endBlock.streamEnd) return null;
    const shifted = {
      ...viewAnchor,
      start: { ...viewAnchor.start, offset: at - startBlock.streamStart },
      end: {
        ...viewAnchor.end,
        offset: at + exact.length - endBlock.streamStart,
      },
      revision: commentRevision(owner),
    };
    const located = resolveCommentAnchor(stream, shifted, {
      root: targetRoot,
      currentRevision: shifted.revision,
    });
    return located
      ? encodeCommentAnchorFromStream(stream, located.range, {
          root: targetRoot,
          revision: shifted.revision,
        })
      : null;
  }
  for (const point of [start, end]) {
    const leaf = nodeGet(owner, point.path, targetRoot);
    if (
      !isTextNode(leaf) ||
      !Number.isInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > leaf.text.length
    ) {
      return null;
    }
  }
  return encodeCommentAnchorFromStream(storedStream(owner, targetRoot), range, {
    root: targetRoot,
    revision: commentRevision(owner),
  });
}

export const cloneAnchorMap = (
  source: ReadonlyMap<string, CommentAnchor>
): Map<string, CommentAnchor> => {
  const copy = new Map<string, CommentAnchor>();
  for (const [k, v] of source) copy.set(k, v);
  return copy;
};

export const isAnchorCollapsed = (anchor: CommentAnchor): boolean =>
  anchor.start.elementId === anchor.end.elementId &&
  anchor.start.offset === anchor.end.offset;

export const extractInsertedSpanInBlock = (
  beforeText: string,
  afterText: string
): { readonly inserted: string; readonly startOffset: number } | null => {
  if (afterText.length <= beforeText.length && afterText === beforeText) {
    return null;
  }
  let pre = 0;
  const minLen = Math.min(beforeText.length, afterText.length);
  while (
    pre < minLen &&
    beforeText.charCodeAt(pre) === afterText.charCodeAt(pre)
  ) {
    pre += 1;
  }
  let suf = 0;
  while (
    suf < beforeText.length - pre &&
    suf < afterText.length - pre &&
    beforeText.charCodeAt(beforeText.length - 1 - suf) ===
      afterText.charCodeAt(afterText.length - 1 - suf)
  ) {
    suf += 1;
  }
  const inserted = afterText.slice(pre, afterText.length - suf);
  if (inserted.length === 0) return null;
  return { inserted, startOffset: pre };
};
