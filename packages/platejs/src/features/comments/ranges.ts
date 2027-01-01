// Where the text of each thread is. A thread is looked up once, by the marks in the text or by its quote. From then on an
// anchor follows that text, and an edit is only about the threads in the blocks that it changed.
import {
  type Anchor,
  cutRange,
  type Doc,
  type Editor,
  ends,
  type HighlightLook,
  innerText,
  type NodeKey,
  RangeLayer,
  type Receipt,
  runsIn,
  span,
  type Span,
  visitBlocks,
} from '../../core';
import { textblockOf } from '../../core/read';
import { recall } from '../../core/recall';
import { sameJsonValue } from './admission';
import { resolveCommentAnchorSpan } from './anchors';
import {
  COMMENT_MARK,
  commentIdsFromMarkValue,
  docRoots,
} from './runtime-helpers';
import type { CommentAnchor, CommentThread } from './types';

type Cut = readonly [block: NodeKey, from: number, to: number];
/** Text with nothing else in between. Its places count from the start of each block, so edits elsewhere leave them as they are. */
export interface CommentPart {
  readonly cuts: readonly Cut[];
  readonly size: number;
}
/** What is known about a thread. Nothing looks for text that the document does not have until an edit could have brought it. */
interface Held {
  readonly anchor?: Anchor;
  /** What the text was found by: a range that somebody gave here, the marks in the text, or a saved anchor. */
  readonly by?: 'mark' | 'range' | CommentAnchor;
  /** Whether there was no text in it, as in an image, when the document last had it. No block of text tells where that is. */
  readonly isBare?: boolean;
  /** Undefined while the document has nothing of it. */
  readonly parts?: readonly CommentPart[];
}

const OPEN: HighlightLook = { channel: 'comment' };
const ACTIVE: HighlightLook = { channel: 'comment-active' };
/** A thread that is done has a color only while somebody looks at it. */
const DONE: HighlightLook = { channel: 'comment-active', print: false };

/** One anchor for all that some name. Letters that follow each other stay one run, so that typing does not make it longer. */
function join(anchors: readonly Anchor[]): Anchor {
  const [all, ...rest] = anchors.map(
    ({ encoded }) =>
      JSON.parse(encoded) as {
        runs: Array<[writer: string, at: number, size: number]>;
      }
  );
  for (const run of rest.flatMap(({ runs }) => runs)) {
    const last = all.runs.find(
      ([writer, at, size]) => writer === run[0] && at + size === run[1]
    );
    if (last) last[2] += run[2];
    else all.runs.push(run);
  }
  return { ...anchors[0], encoded: JSON.stringify(all) };
}

/** From the start of the first cut to the end of the last one, or null when the document has no such blocks. */
function around(doc: Doc, cuts: readonly Cut[]): Span | null {
  const [first] = cuts;
  const last = cuts.at(-1);
  const start = first && doc.node(first[0])?.at;
  const end = last && doc.node(last[0])?.at;
  return start && end && start.root === end.root
    ? span(start.pos + 1 + first[1], end.pos + 1 + last[2], start.root)
    : null;
}

const marked =
  /*#__PURE__*/
  new WeakMap<Doc, ReadonlyMap<string, readonly Span[]>>();
/** The text that names each thread with a mark, in the first root that has any. One pass is for all threads. */
const markedIn = (editor: Editor) => {
  const { doc } = editor.state;
  return recall(marked, doc, () => {
    const found = new Map<string, Span[]>();
    /** The last text with each thread. */
    const ended = new Map<string, readonly [block: NodeKey, run: number]>();
    let count = 0;
    for (const root of docRoots(doc)) {
      visitBlocks(
        editor,
        span(0, doc.size(root), root),
        ({ end, key, start }) => {
          for (const run of runsIn(doc, span(start, end, root))) {
            count += 1;
            for (const id of commentIdsFromMarkValue(run.marks[COMMENT_MARK])) {
              const spans = recall(found, id, () => []);
              const [block, last] = ended.get(id) ?? [];
              if (spans[0] && spans[0].anchor.root !== root) continue;
              // Text without the mark is a part of it in the same block. Between blocks it is something that moved there.
              const isOn = block === key || last === count - 1;
              const { from } = ends((isOn && spans.pop()) || span(run.from));
              spans.push(span(from, run.to, root));
              ended.set(id, [key, count]);
            }
          }
        }
      );
    }
    return found;
  });
};

/** Follows the text of threads, and colors that of each one that is open or active. */
export function createCommentRanges(
  editor: Editor,
  {
    activeIds,
    getAnchor,
    getThread,
    threadIds,
  }: Readonly<{
    activeIds: () => readonly string[];
    getAnchor: (id: string) => CommentAnchor | undefined;
    getThread: (id: string) => CommentThread | undefined;
    threadIds: () => Iterable<string>;
  }>
) {
  const layer = new RangeLayer<HighlightLook>(editor);
  const held = new Map<string, Held>();
  /** Finds the threads in a block by what their anchors name, also when an edit brings their text back. */
  const names = new RangeLayer<null>(editor);
  /** The document that the parts are in. */
  let seen = editor.state.doc;
  let isShown = false;

  const partIn = (range: Span | null): CommentPart | undefined => {
    const { state } = editor;
    const cuts = range ? [...cutRange(state, range)] : [];
    const own = around(state.doc, cuts);
    const size = own ? own.focus.pos - own.anchor.pos : 0;
    return size > 0 ? { cuts, size } : undefined;
  };
  const partsIn = (spans: readonly Span[]) =>
    spans.flatMap((range) => partIn(range) ?? []);
  const drop = (id: string) => {
    held.delete(id);
    names.delete(id);
  };
  /** Reads where an anchor is. What `before` did not have between two parts is new, so it goes to them. The rest moved there. */
  const hold = (
    id: string,
    anchor: Anchor,
    by: Held['by'],
    before?: Doc
  ): void => {
    const { doc } = editor.state;
    const { conflicts, pieces } = doc.locate(anchor);
    if (conflicts.includes('wrong-session')) {
      drop(id);
      return;
    }
    const added = before
      ? pieces.slice(1).flatMap((next, i) => {
          const { root, to } = ends(pieces[i]);
          const gap = doc.anchor(span(to, ends(next).from, root));
          return before.locate(gap).pieces.length ? [] : gap;
        })
      : [];
    if (added.length) {
      hold(id, join([anchor, ...added]), by);
      return;
    }
    const parts = pieces.length ? partsIn(pieces) : undefined;
    const isBare = parts ? !parts.length : held.get(id)?.isBare;
    held.set(id, { anchor, by, isBare, parts });
    names.set(id, anchor, null);
  };
  const look = (id: string): Held => {
    const was = held.get(id) ?? {};
    const mark = markedIn(editor).get(id);
    const saved = was.by === 'range' ? undefined : getAnchor(id);
    const range = !mark && saved && resolveCommentAnchorSpan(editor, saved);
    const spans = mark ?? (range ? [range] : []);
    held.set(id, was);
    if (spans.length) {
      const { doc } = editor.state;
      const anchors = spans.map((each) => doc.anchor(each));
      hold(id, join(anchors), mark ? 'mark' : saved);
    }
    return held.get(id) ?? was;
  };
  const find = (id: string) => held.get(id) ?? look(id);
  /** Colors threads again. Text that went keeps its place here, since undo brings it back. */
  const show = (ids: Iterable<string>) => {
    if (!isShown) return;
    const active = new Set(activeIds());
    layer.batch(() => {
      for (const id of new Set(ids)) {
        const thread = getThread(id);
        const isOpen = thread?.resolution === null;
        const isOn = active.has(id);
        const anchor =
          thread?.target.type === 'range' && (isOn || isOpen)
            ? find(id).anchor
            : undefined;
        const color = isOn ? (isOpen ? ACTIVE : DONE) : OPEN;
        const was = layer.get(id);
        if (!anchor) layer.delete(id);
        else if (was?.anchor !== anchor || was.value !== color) {
          layer.set(id, anchor, color);
        }
      }
    });
  };
  /** Takes another saved anchor for a thread. Text that something else found stays. */
  const reread = (id: string) => {
    const { by, parts } = held.get(id) ?? {};
    if (typeof by === 'object' && !sameJsonValue(by, getAnchor(id))) drop(id);
    else if (!parts) look(id);
  };
  return {
    drop,
    reread,
    show,
    anchorOf: (id: string) => find(id).anchor,
    /** The text of a thread in its blocks. The same objects as long as nothing in it changes. */
    partsOf: (id: string) => find(id).parts,
    /** Each part of the text of a thread. What moved in between is in none of them. */
    spansOf: (id: string): readonly Span[] => {
      const { doc } = editor.state;
      const { anchor, parts } = find(id);
      if (!anchor) return [];
      const own = seen === doc ? parts : partsIn(doc.locate(anchor).pieces);
      const spans = own?.flatMap(({ cuts }) => around(doc, cuts) ?? []);
      return spans?.length ? spans : doc.locate(anchor).pieces;
    },
    /** The colors for a view. Nothing makes them before one asks. */
    layer: () => {
      if (!isShown) {
        isShown = true;
        show(threadIds());
      }
      return layer;
    },
    /** Holds on to a range from here on. False when the document has no such range. */
    hold(id: string, target: Anchor | Span) {
      try {
        const isAnchor = 'encoded' in target;
        hold(id, isAnchor ? target : editor.doc.anchor(target), 'range');
        return true;
      } catch {
        return false;
      }
    },
    /** Takes an edit in, and returns the threads that it is about: those with these records, and those with text in it. */
    follow(
      { after, before, changes, dirty, reshaped }: Receipt,
      {
        anchors,
        threads,
      }: Readonly<Record<'anchors' | 'threads', readonly string[]>>
    ): ReadonlySet<string> {
      const { state } = editor;
      const { doc } = state;
      const last = seen;
      const ids = new Set([...threads, ...anchors]);
      if (doc === last) return ids;
      seen = doc;
      // A checkpoint does not say what it changed, and a hook can make an edit before others heard of the last one.
      const isNext =
        changes.length > 0 && before.doc === last && after.doc === doc;
      const edited = new Set(dirty);
      const isOther = (part: CommentPart) =>
        part.cuts.some(([key]) => edited.has(key)) ||
        (reshaped && !sameJsonValue(partIn(around(doc, part.cuts)), part));
      for (const [id, { isBare, parts }] of held) {
        // Parts can meet again when a block moves.
        const isLoose = reshaped && (isBare || (parts && parts.length > 1));
        if (!isNext || isLoose || parts?.some(isOther)) ids.add(id);
      }
      const blocks = dirty.flatMap((key) => textblockOf(editor, key) ?? []);
      if (isNext) {
        for (const { key } of blocks) {
          for (const { id } of names.in(key)) ids.add(id);
        }
      } else for (const id of threadIds()) ids.add(id);
      for (const id of ids) {
        const { anchor, by, parts } = held.get(id) ?? {};
        if (anchor) hold(id, anchor, by, last);
        if ((parts || !isNext) && !held.get(id)?.parts) look(id);
      }
      // Comes last, since the document before says nothing about what this finds.
      for (const id of anchors) reread(id);
      const gone = [...held].filter(([, { parts }]) => !parts);
      if (gone.length) {
        const texts = blocks.map((block) =>
          innerText(state, block).replaceAll('\uFFFC', '')
        );
        const marks = new Set(
          blocks.flatMap(({ end, root, start }) =>
            [...runsIn(doc, span(start, end, root))].flatMap((run) =>
              commentIdsFromMarkValue(run.marks[COMMENT_MARK])
            )
          )
        );
        for (const [id, { by }] of gone) {
          const { end, quote, start } = getAnchor(id) ?? {};
          const isBack =
            by !== 'range' &&
            (start?.elementId !== end?.elementId ||
              texts.some((text) => quote && text.includes(quote.exact)));
          if ((isBack || marks.has(id)) && look(id).parts) ids.add(id);
        }
      }
      show(ids);
      return ids;
    },
  };
}
