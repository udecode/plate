import {
  type Doc,
  type DocumentJSON,
  type Editor,
  type EditorState,
  ends,
  facet,
  type Json,
  type Ledger,
  type NodeJSON,
  type NodeKey,
  rangeOf,
  sessionOf,
  span,
  suggestionFacet,
  type SuggestionPort,
} from '../core';
import { textblocksIn, textOf } from '../core/read';
import { flat } from '../core/rewrite';
import { diffTokens } from '../core/word-diff';
import type { EditorLens } from '../lens';
import { placedAt } from '../lens/moves';
import { stripHiddenFormat } from '../safety/untrusted';
import { isRecord, notFound, refuse } from './content';
import {
  keysOf,
  overlayOf,
  patched,
  pendingIn,
  type Placed,
  type Projection,
  projectAll,
  takesAway,
} from './overlay';
import {
  blockAround,
  blockIn,
  isWritable,
  keyIn,
  lensOf,
  MAIN,
  markdownOf,
  partsOf,
  type Shown,
  shownIn,
  type Target,
  topKeyOf,
  topOf,
} from './shown';
import type {
  AIBlock,
  AIBlockInput,
  AIRead,
  AIReadQuery,
  AIRefusal,
  AISelection,
  AIVisibilityLens,
} from './types';

type Rows = readonly NodeJSON[];

const READ_LIMIT = 20;
const OUTLINE_LIMIT = 100;
const MAX_BLOCKS = 200;
const MAX_CHARS = 16_000;

/** Tells two values apart that are not the same JSON. It is no secret and no signature. */
export function digest(value: Json): string {
  const text = JSON.stringify(value);
  let a = 5381;
  let b = 2_166_136_261;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a, 33) ^ code;
    b = Math.imul(b ^ code, 16_777_619);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

/** The document through a lens, with the pending suggestions that the lens lets in. */
export interface View extends Shown {
  /** Whether each suggestion changes a block of its own, so that the next one can start from the document alone. */
  readonly isApart: boolean;
  /** What each suggestion touches. */
  readonly pending: ReadonlyMap<string, ReadonlySet<NodeKey>>;
  readonly value: DocumentJSON;
  /** The suggestions that delete a stored block. */
  goneAt(key: NodeKey): readonly string[];
  /** The suggestions of a stored block. */
  idsAt(key: NodeKey): readonly string[];
  /** The document behind `value`, worked out when it is asked for. Null without suggestions. */
  project(): Projection | null;
}

const THREADS = 'authored-threads';
/** Threads without the text next to what they are about, which the lens can hide. */
function withoutNeighbors(value: DocumentJSON): DocumentJSON {
  const threads = value.records?.[THREADS];
  if (!threads) return value;
  const strip = (quote: Json | undefined): Json | undefined => {
    if (!isRecord(quote) || typeof quote.exact !== 'string') return quote;
    const { hint: _, ...kept } = quote;
    return { ...kept, prefix: '', suffix: '' };
  };
  const kept = Object.entries(threads).map(([id, thread]) => {
    const { place, quote } = thread;
    return [
      id,
      {
        ...thread,
        ...(place !== undefined && { place: strip(place) }),
        ...(quote !== undefined && { quote: strip(quote) }),
      },
    ];
  });
  return {
    ...value,
    records: { ...value.records, [THREADS]: Object.fromEntries(kept) },
  };
}

/** Adds suggestions to what a lens shows. `raw` is the document without the lens. */
function viewFrom(
  shown: Shown,
  raw: DocumentJSON,
  pending: View['pending'],
  more: Pick<View, 'goneAt' | 'isApart' | 'project'>
): View {
  const { image } = shown;
  const ids = new Map<NodeKey, string[]>();
  const idsAt = (key: NodeKey) => ids.get(key) ?? [];
  for (const [id, keys] of pending) {
    for (const key of keys) {
      const list = ids.get(key);
      if (list) list.push(id);
      else ids.set(key, [id]);
    }
  }
  return {
    ...shown,
    ...more,
    docAt: (key) =>
      (key && idsAt(key).length ? more.project()?.doc : null) ??
      shown.docAt(key),
    idsAt,
    pending,
    value: image ? withoutNeighbors(image.value) : raw,
  };
}
/** The document without suggestions. */
const plainView = (state: EditorState, lens: EditorLens | null): View =>
  viewFrom(shownIn(state, lens), state.doc.toJSON(), new Map(), {
    goneAt: () => [],
    isApart: true,
    project: () => null,
  });
/** Which suggestions can be shown together, and the document with them. */
interface Attempt {
  readonly out: Set<string>;
  readonly pending: ReadonlyMap<string, ReadonlySet<NodeKey>>;
  readonly placed: ReadonlyMap<string, Placed>;
  readonly projection: Projection;
}
/**
 * The document with suggestions, as the ledger works it out. Those that the lens does not let in are left out.
 *
 * @internal
 */
export function ledgerView(
  state: EditorState,
  lens: EditorLens | null,
  ledger: Ledger
): View {
  let wanted = [...ledger.proposals()].filter(
    ({ changes, status }) => status === 'pending' && changes.length
  );
  /** Null when the lens refuses the document and no suggestion can be blamed for it. */
  const showing = (ids?: readonly string[]): Attempt | null => {
    // Without `ids` the ledger takes all of them, also when some cannot be shown together.
    const projection = ids
      ? ledger.project({ ids, kind: 'proposed' })
      : projectAll(ledger, state);
    const { blocked, doc } = projection;
    const placed = new Map(projection.ranges);
    const out = new Set(blocked.keys());
    const refused = new Set<NodeKey>();
    const admission = lens?.checkWrite(
      state,
      { ...state, doc },
      undefined,
      refused
    ) ?? { allow: true };
    const pending = new Map<string, ReadonlySet<NodeKey>>();
    const count = ids?.length ?? wanted.length;
    for (const { id } of wanted) {
      const range = placed.get(id);
      if (!range || out.has(id)) continue;
      const keys = keysOf(projection, range);
      if (count === 1) for (const key of changedIn(state, doc)) keys.add(key);
      if ([...keys].some((key) => refused.has(key))) out.add(id);
      else pending.set(id, keys);
    }
    return admission.allow || out.size
      ? { out, pending, placed, projection }
      : null;
  };

  let shown = showing();
  if (shown?.out.size) {
    const { out } = shown;
    wanted = wanted.filter(({ id, needs }) => {
      if (!out.has(id) && !needs.some((need) => out.has(need))) return true;
      out.add(id);
      return false;
    });
    shown = showing(wanted.map(({ id }) => id));
  }
  if (!shown || shown.out.size) {
    // One of them changes what the lens shows elsewhere. It is looked for by halves.
    const kept: string[] = [];
    shown = null;
    const take = (ids: readonly string[]): void => {
      if (!ids.length) return;
      const next = showing([...kept, ...ids]);
      if (next && !next.out.size) {
        kept.push(...ids);
        shown = next;
      } else if (ids.length > 1) {
        const half = Math.ceil(ids.length / 2);
        take(ids.slice(0, half));
        take(ids.slice(half));
      }
    };
    take(wanted.map(({ id }) => id));
  }
  if (!shown?.pending.size) return plainView(state, lens);
  const { pending, placed, projection } = shown;
  const { doc } = projection;
  return viewFrom(shownIn(state, lens, doc), doc.toJSON(), pending, {
    goneAt(key) {
      const node = doc.node(key) ? undefined : state.doc.node(key)?.value;
      if (!node) return [];
      return [...pending.keys()].filter((id) => {
        const range = placed.get(id);
        return pending.size === 1 || (range && takesAway(range, node));
      });
    },
    isApart: false,
    project: () => projection,
  });
}
/** The keys of the blocks of the main part that are not the same, on either side. */
function changedIn(state: EditorState, doc: Doc): readonly NodeKey[] {
  const was = state.doc.toJSON().children;
  const now = doc.toJSON().children;
  const stay = new Set(was);
  const left = new Set(now);
  const keysFrom = (from: Doc, rows: Rows, others: ReadonlySet<NodeJSON>) =>
    rows.flatMap((node, i) =>
      others.has(node) ? [] : (placedAt(from, [i], undefined)?.key ?? [])
    );
  return [...keysFrom(state.doc, was, left), ...keysFrom(doc, now, stay)];
}

const views =
  /*#__PURE__*/
  new WeakMap<EditorState, Map<EditorLens | null, View>>();
/** What an agent with this lens sees now. It is worked out once for each state of the document. */
export function viewOf(editor: Editor, option: AIVisibilityLens): View {
  const lens = lensOf(editor, option);
  const { state } = sessionOf(editor);
  const known = views.get(state) ?? new Map<EditorLens | null, View>();
  views.set(state, known);
  const last = known.get(lens);
  if (last) return last;
  const [port] = facet(editor, suggestionFacet);
  const ledger = port?.ledger(editor);
  let view: View | undefined;
  // A lens that lets nothing be written lets no suggestion in either.
  if (ledger && !lens?.readOnly) {
    const overlay = overlayOf(ledger, state);
    const found = overlay?.entries.size ? patched(overlay, lens) : null;
    if (found) {
      const { image, origins, rows, touched } = found;
      const raw = { ...state.doc.toJSON(), children: rows };
      const storedKey = keyIn(state.doc, null);
      const ids = [...(overlay?.entries.keys() ?? [])].filter((id) =>
        touched.has(id)
      );
      const gone = new Map(
        ids.flatMap((id) => {
          const op = overlay?.entries.get(id)?.op;
          return op?.kind === 'delete' ? [[op.key, [id]] as const] : [];
        })
      );
      let live: Projection | undefined;
      view = viewFrom(
        {
          docAt: () => state.doc,
          image,
          keyAt(root, index) {
            const origin = root === MAIN ? origins[index] : index;
            return typeof origin === 'number'
              ? storedKey(root, origin)
              : (origin ?? null);
          },
          part: partsOf(image?.value ?? raw),
          state,
        },
        raw,
        new Map(
          ids.map((id) => {
            const [, places] = touched.get(id) ?? [0, []];
            return [
              id,
              new Set(places.map((at) => origins[at] as NodeKey)),
            ] as const;
          })
        ),
        {
          goneAt: (key) => gone.get(key) ?? [],
          isApart: true,
          project: () => (live ??= ledger.project({ kind: 'proposed', ids })),
        }
      );
    } else if (overlay ? overlay.entries.size : pendingIn(ledger).size) {
      view = ledgerView(state, lens, ledger);
    }
  }
  view ??= plainView(state, lens);
  known.set(lens, view);
  return view;
}

/** Who made a suggestion and why, without what plugins keep with it. */
function madeBy(
  port: SuggestionPort,
  editor: Editor,
  id: string
): Readonly<{ authorId: string; reason?: string }> {
  const { authorId, reason } = port.about(editor, id);
  return { authorId, ...(reason !== undefined && { reason }) };
}
const SUMMARY = 160;
const short = (text: string): string =>
  text.length > SUMMARY ? `${text.slice(0, SUMMARY)}…` : text;
/** What is different between two texts, in the words that go out and come in. */
function summaryOf(was: string, now: string): string {
  const words = (text: string) => text.match(/\s+|[^\s]+/g) ?? [];
  const [before, after] = [words(was), words(now)];
  if (before.length * after.length > 250_000) {
    return `replaces ${was.length} characters with ${now.length}`;
  }
  const parts = diffTokens(before, after).flatMap(
    ({ from, newFrom, newTo, to }) => {
      const out = before.slice(from, to).join('').trim();
      const into = after.slice(newFrom, newTo).join('').trim();
      return [...(out ? [`-${out}`] : []), ...(into ? [`+${into}`] : [])];
    }
  );
  return short(stripHiddenFormat(parts.join(' ')) || 'changes the formatting');
}
/** Changes when what is shown of a block does. */
export const revisionOf = ({ id, node, root }: Target): string =>
  digest([root, id, node]);
/** The suggestions in a shown block. */
function suggestionsIn(
  editor: Editor,
  view: View,
  block: Target
): AIBlock['suggestions'] {
  const { key, node } = block;
  const [port] = facet(editor, suggestionFacet);
  if (!port || !view.pending.size) return undefined;
  const top = topKeyOf(view, block);
  const own = key ? view.idsAt(key) : [];
  const ids = own.length || !top ? own : view.idsAt(top);
  if (!ids.length) return undefined;
  const stored = key && view.state.doc.node(key)?.value;
  const summary = summaryOf(stored ? flat(stored) : '', flat(node));
  return ids.map((id) => ({ id, ...madeBy(port, editor, id), summary }));
}
/** Blocks that pending suggestions take away, as the document has them. */
function deletedIn(
  editor: Editor,
  view: View,
  option: AIVisibilityLens,
  root: string
): readonly AIBlock[] {
  const [port] = facet(editor, suggestionFacet);
  if (!port || !view.pending.size) return [];
  const base = shownIn(view.state, lensOf(editor, option));
  return (base.part(root)?.shown ?? []).flatMap((_, i) => {
    const block = topOf(base, root, i);
    const ids = block?.key ? view.goneAt(block.key) : [];
    if (!block || !ids.length) return [];
    return [
      {
        id: block.id,
        isWritable: false,
        markdown: markdownOf(editor, [block.node]),
        revision: revisionOf(block),
        suggestions: ids.map((id) => ({
          id,
          ...madeBy(port, editor, id),
          summary: 'deletes the block',
        })),
        type: block.node.type,
      },
    ];
  });
}

/** What the person has selected, without blocks that the lens hides a part of. */
export function selectedIn(view: View, root = MAIN): AISelection | null {
  const { state } = view;
  const range = rangeOf(state.selection);
  if (!range || (range.anchor.root ?? MAIN) !== root) return null;
  const { from, to } = ends(range);
  const lines: string[] = [];
  const blockIds: string[] = [];
  for (const block of textblocksIn(state, range)) {
    const top = blockAround(view, block.key);
    if (!top?.key) continue;
    const place = span(
      Math.max(from, block.start),
      Math.min(to, block.end),
      block.root
    );
    const touched = view.idsAt(top.key).length ? view.project() : null;
    lines.push(
      touched
        ? touched
            .fromBase(place)
            .pieces.map((piece) =>
              textOf({ ...state, doc: touched.doc }, piece)
            )
            .join('')
        : textOf(state, place)
    );
    const { id = top.id } = block.node;
    if (!blockIds.includes(id)) blockIds.push(id);
  }
  return blockIds.length
    ? { blockIds, text: stripHiddenFormat(lines.join('\n')) }
    : null;
}

const HEADING = /^(?:heading|h[1-6])$/;
const CURSOR = /^(\d{1,9})(?::(\d{1,9}))?$/;
const within = (value: number, high: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= high;

/** What a read needs to know of the agent. */
export interface Reading {
  readonly blocks?: Readonly<Record<string, AIBlockInput>> | undefined;
  readonly lens: AIVisibilityLens;
  readonly authorId: string;
}
/** What an adapter reads from a block. It can be from a record, so it counts for the revision too. */
export function dataIn(
  view: View,
  { blocks }: Reading,
  block: Target
): Readonly<{ data: Json | null; revision: string }> {
  const { type } = block.node;
  const adapter =
    blocks && Object.hasOwn(blocks, type) ? blocks[type] : undefined;
  const data = adapter?.read?.(block.node, view.value) ?? null;
  const revision = revisionOf(block);
  return {
    data,
    revision: data === null ? revision : digest([revision, data]),
  };
}
/** One block as an agent reads it. */
export function describe(
  editor: Editor,
  view: View,
  reading: Reading,
  block: Target
): AIBlock {
  const { id, node } = block;
  const { data, revision } = dataIn(view, reading, block);
  const suggestions = suggestionsIn(editor, view, block);
  return {
    id,
    type: node.type,
    markdown: markdownOf(editor, [node]),
    ...(data !== null && { data }),
    revision,
    isWritable: isWritable(editor, view, block),
    ...(suggestions && { suggestions }),
  };
}

/** Reads the document through the lens. */
export function read(
  editor: Editor,
  reading: Reading,
  query: AIReadQuery = {}
): AIRead | AIRefusal {
  const { find, ids, outline = false, root = MAIN, suggestions } = query;
  const { limit = outline ? OUTLINE_LIMIT : READ_LIMIT, maxChars = MAX_CHARS } =
    query;
  const cursor = CURSOR.exec(query.cursor ?? '0');
  if (
    !cursor ||
    !within(limit, MAX_BLOCKS) ||
    !within(maxChars, Number.MAX_SAFE_INTEGER)
  ) {
    return refuse('invalid', 'The cursor, limit or maxChars is not valid.');
  }
  const view = viewOf(editor, reading.lens);
  const part = view.part(root);
  if (!part) return refuse('not_found', `There is no part "${root}".`);

  const needle = find?.toLowerCase();
  const isWanted = ({ node }: Target): boolean =>
    (!outline || HEADING.test(node.type)) &&
    (needle === undefined || flat(node).toLowerCase().includes(needle));
  const isMine = (block: AIBlock): boolean =>
    !!block.suggestions?.some(
      ({ authorId }) => suggestions === 'all' || authorId === reading.authorId
    );
  let found: Iterable<AIBlock | Target>;
  if (ids) {
    const blocks: Target[] = [];
    for (const id of ids) {
      const block = blockIn(view, id, root);
      if (!block) return notFound(id);
      blocks.push(block);
    }
    found = blocks.filter(isWanted);
  } else {
    found = (function* walk() {
      for (const i of part.shown.keys()) {
        const block = topOf(view, root, i);
        if (block && isWanted(block)) yield block;
      }
    })();
  }
  if (suggestions) {
    const list = [...found].flatMap((block) => {
      const key = 'key' in block ? topKeyOf(view, block) : null;
      return key && view.idsAt(key).length && 'key' in block
        ? [describe(editor, view, reading, block)]
        : [];
    });
    found = [...list, ...deletedIn(editor, view, reading.lens, root)].filter(
      isMine
    );
  }

  const start = Number(cursor[1]);
  let offset = Number(cursor[2] ?? 0);
  let left = maxChars;
  let index = -1;
  let nextCursor: string | null = null;
  const blocks: AIBlock[] = [];
  for (const each of found) {
    index += 1;
    if (index < start) continue;
    if (blocks.length === limit || left <= 0) {
      nextCursor = String(index);
      break;
    }
    const block = 'key' in each ? describe(editor, view, reading, each) : each;
    const { length } = block.markdown;
    const rest = length - offset;
    if (rest <= left) {
      blocks.push(
        offset
          ? {
              ...block,
              markdown: block.markdown.slice(offset),
              part: { from: offset, of: length },
            }
          : block
      );
      left -= Math.max(1, rest);
      offset = 0;
      continue;
    }
    if (blocks.length) nextCursor = String(index);
    else {
      let end = offset + left;
      // A pair of code units is one character.
      if (/[\uD800-\uDBFF]/.test(block.markdown[end - 1] ?? '')) end += 1;
      blocks.push({
        ...block,
        markdown: block.markdown.slice(offset, end),
        part: { from: offset, of: length },
      });
      nextCursor = `${index}:${end}`;
    }
    break;
  }
  return {
    ok: true,
    blocks,
    ...(query.selection && { selection: selectedIn(view, root) }),
    nextCursor,
  };
}
