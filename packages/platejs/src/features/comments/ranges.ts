// Where the text of each thread is. An anchor names the letters, so nothing has to follow the edits of a document. An edit is
// only about the threads in the blocks that it changed.
import {
  type Anchor,
  blocksIn,
  type Doc,
  type Editor,
  type EditorState,
  type HighlightLook,
  innerText,
  type NodeKey,
  RangeLayer,
  type Receipt,
  sessionOf,
  span,
  type Span,
} from '../../core';
import { inText, joinAnchors } from '../../core/places';
import { textblockOf } from '../../core/read';
import { isOwnVisit } from '../../core/visits';
import { resolveCommentAnchorSpans } from './anchors';
import type { CommentAnchor } from './types';

/** What the letters of one saved anchor are called here, and what they were called before each move, the last one first. */
type Chain = readonly Anchor[];
/** Where the text of a thread is in one document. */
export interface CommentPlace {
  readonly anchor: Anchor;
  /** The chain that `anchor` is from. */
  readonly chain: Chain;
  readonly doc: Doc;
  /** Whether the document has all of it. */
  readonly isWhole: boolean;
  /** None while the text is deleted. An undo brings it back, so the anchor stays as it is. */
  readonly pieces: readonly Span[];
}
interface Held {
  /** The latest place first. None while the document has nothing like a saved anchor. */
  readonly chains: readonly Chain[];
  readonly saved: readonly CommentAnchor[];
  /** Where the text was when somebody last looked. */
  at: CommentPlace | null;
  /** The same for a view that has suggestions in the text. */
  inView: CommentPlace | null;
}

const isNamedIn = (doc: Doc, anchor: Anchor) =>
  !doc.locate(anchor).conflicts.includes('wrong-session');

/** Finds the text of threads, and colors it for the views. */
export function createCommentRanges(
  editor: Editor,
  {
    anchorsOf,
    colorOf,
    ids,
  }: Readonly<{
    /** The places that are saved for a thread, the latest first. */
    anchorsOf: (id: string) => readonly CommentAnchor[];
    /** Undefined for a thread whose text has no color. */
    colorOf: (id: string) => HighlightLook | undefined;
    ids: () => Iterable<string>;
  }>
) {
  const layer = new RangeLayer<HighlightLook>(editor);
  const held = new Map<string, Held>();
  /** Finds the threads in a block by what their anchors name, also when an edit brings their text back. */
  const names = new RangeLayer<null>(editor);
  let seen = editor.state;
  let isShown = false;
  /** Whether a thread came that nobody has looked for. */
  let isBehind = true;

  /** Only a document that has other names for all letters is searched for the quote. Deleted text is not looked for. */
  const nameIn = (state: EditorState, saved: CommentAnchor): Chain => {
    const { doc } = state;
    const { before = [], docAnchor, visit } = saved;
    const isOwn = !visit || isOwnVisit(sessionOf(editor), visit);
    if (docAnchor && isOwn && isNamedIn(doc, docAnchor)) {
      return [docAnchor, ...before.filter((each) => isNamedIn(doc, each))];
    }
    const parts = resolveCommentAnchorSpans(state, saved);
    return parts.length
      ? [joinAnchors(parts.map((range) => doc.anchor(range)))]
      : [];
  };
  const look = (id: string, state = editor.state): Held => {
    const saved = anchorsOf(id);
    const known = held.get(id)?.chains ?? [];
    // A quote is of the text as it was once, and the names stay with the text as it changes.
    const chains =
      known.length > 0 &&
      known.flat().every((each) => isNamedIn(state.doc, each))
        ? known
        : saved
            .map((each) => nameIn(state, each))
            .filter(({ length }) => length);
    const next: Held = { at: null, chains, inView: null, saved };
    held.set(id, next);
    if (chains.length) names.set(id, joinAnchors(chains.flat()), null);
    else names.delete(id);
    return next;
  };
  const lookForAll = (state = editor.state) => {
    if (!isBehind) return;
    isBehind = false;
    for (const id of ids()) if (!held.has(id)) look(id, state);
  };
  /**
   * The text of a thread now, as an editor or a view of it shows that. An undo can bring all of it back where it was before
   * a move, and then it is there, even when some of it is also left at the last place.
   */
  const locate = (id: string, from = editor): CommentPlace | null => {
    const own = held.get(id) ?? look(id);
    const { doc } = from.state;
    const slot = doc === editor.state.doc ? 'at' : 'inView';
    if (own[slot]?.doc === doc) return own[slot];
    own[slot] = null;
    for (const chain of own.chains) {
      const all = chain.map((anchor): CommentPlace => {
        const { conflicts, deleted, pieces } = doc.locate(anchor);
        return {
          anchor,
          chain,
          doc,
          isWhole: !conflicts.length && !deleted.length,
          pieces: pieces.flatMap((piece) => inText(from.state, piece) ?? []),
        };
      });
      const some = all.filter(({ pieces }) => pieces.length);
      own[slot] ??= all[0];
      if (!some.length) continue;
      own[slot] = some.find(({ isWhole }) => isWhole) ?? some[0];
      break;
    }
    return own[slot];
  };
  const paint = (some: Iterable<string>) => {
    if (!isShown) return;
    layer.batch(() => {
      for (const id of new Set(some)) {
        const color = colorOf(id);
        const anchor = color && locate(id)?.anchor;
        const was = layer.get(id);
        if (!anchor) layer.delete(id);
        else if (was?.anchor !== anchor || was.value !== color) {
          layer.set(id, anchor, color);
        }
      }
    });
  };
  const show = (some: Iterable<string>) => {
    isBehind = true;
    paint(some);
  };

  return {
    /** Forgets where a thread was, as when it has another anchor. */
    drop: (id: string) => {
      held.delete(id);
      names.delete(id);
    },
    /** The threads with text in the blocks of a range. */
    idsIn(range: Span, { state }: Editor): readonly string[] {
      lookForAll();
      const found = blocksIn(state, range).flatMap(({ key }) =>
        names.in(key, state).map(({ id }) => id)
      );
      return [...new Set(found)];
    },
    /** Whether the document had text of a thread when an edit was last about it. */
    isFound: (id: string): boolean =>
      !!(held.get(id)?.at ?? locate(id))?.pieces.length,
    /** Whether another reading of the document has text of a thread. */
    isIn: (id: string, doc: Doc): boolean =>
      (held.get(id) ?? look(id)).chains
        .flat()
        .some((anchor) => doc.locate(anchor).pieces.length),
    /** The colors for a view. Nothing makes them before one asks. */
    layer: () => {
      if (!isShown) {
        isShown = true;
        show(ids());
      }
      return layer;
    },
    locate,
    show,
    /** Takes an edit in, and returns the threads whose text it changed, moved apart or brought back. */
    follow({
      after,
      before,
      changes,
      dirty,
      reshaped,
    }: Receipt): ReadonlySet<string> {
      const { doc } = editor.state;
      const found = new Set<string>();
      if (doc === seen.doc) return found;
      // The quote of a thread that came since is of the text before this edit.
      lookForAll(seen);
      // A checkpoint does not say what it changed, and a hook can make an edit before others heard of the last one.
      const isNext =
        changes.length > 0 && before.doc === seen.doc && after.doc === doc;
      seen = editor.state;
      if (!isNext) {
        for (const id of ids()) {
          look(id);
          found.add(id);
        }
        paint(found);
        return found;
      }
      const add = (key: NodeKey, state: EditorState) => {
        for (const { id } of names.in(key, state)) found.add(id);
      };
      const blocks = dirty.flatMap((key) => textblockOf(editor, key) ?? []);
      for (const { key } of blocks) {
        add(key, before);
        add(key, after);
      }
      if (reshaped) {
        const roots = [undefined, ...before.doc.roots(), ...doc.roots()];
        for (const root of new Set(roots)) {
          const addIn = (state: EditorState, from: number, to: number) => {
            // The edit can have made the root, or deleted it.
            if (root && !state.doc.roots().includes(root)) return;
            for (const { key } of state.doc.blocks(span(from, to, root))) {
              add(key, state);
            }
          };
          for (const [from, to, start, end] of doc.splices(before.doc, root)) {
            addIn(before, from, to);
            addIn(after, start, end);
          }
        }
      }
      const texts = blocks.map((block) =>
        innerText(after, block).replaceAll('\uFFFC', '')
      );
      for (const [id, { at, chains, saved }] of held) {
        const pieces = at?.pieces ?? [];
        // Parts can meet again when a block between them goes.
        if (reshaped && pieces.length > 1) found.add(id);
        const isBack =
          !chains.length &&
          saved
            .flatMap(({ more = [], ...first }) => [first, ...more])
            .some(
              ({ end, quote: { exact }, start }) =>
                (reshaped && start.elementId !== end.elementId) ||
                (exact && texts.some((text) => text.includes(exact)))
            );
        if (isBack && look(id).chains.length) found.add(id);
      }
      for (const id of found) locate(id);
      paint(found);
      return found;
    },
  };
}
