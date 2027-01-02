import { SUGGESTED } from '../core/ai-ports';
import type { Editor } from '../core/editor';
import { facet } from '../core/facet';
import { projectRecords } from '../core/projection';
import { ends, span, valueOf } from '../core/read';
import { schemaFacet } from '../core/schema';
import {
  type DocumentJSON,
  isElementNode,
  type Json,
  type Lens,
  type NodeKey,
  type Result,
  type Span,
  type Transaction,
  type Turn,
  type UpdateMeta,
} from '../core/types';
import type { Proposal } from '../kernel/model';
import { userOf } from '../sync/writer';
import { IMPORTED_AUTHOR, IMPORTED_CREATED_AT } from './hydrate-review';
import {
  carrierOf,
  type Desk,
  deskOf,
  isMadeHere,
  isPending,
  makeId,
  proposalsOf,
  refused,
  takeBack,
  timeOf,
} from './ledger';
import { partsOf } from './parts';
import { partsShown, readerOf, showsProjection } from './reading';
import type {
  AuthoredChange,
  AuthoredReviewState,
  AuthoredViewMode,
} from './types';

function stateOf({ status, changes }: Proposal): AuthoredReviewState {
  if (status !== 'pending') return status;
  return changes.length ? 'pending' : 'withdrawn';
}
interface Listed {
  readonly proposals: ReadonlyMap<string, Proposal>;
  readonly dependents: ReadonlyMap<string, readonly string[]>;
}
function listIn(desk: Desk): Listed {
  const proposals = proposalsOf(desk);
  const dependents = new Map<string, string[]>();
  for (const proposal of proposals.values()) {
    if (!isPending(proposal)) continue;
    for (const need of proposal.needs) {
      const list = dependents.get(need);
      if (list) list.push(proposal.id);
      else dependents.set(need, [proposal.id]);
    }
  }
  return { proposals, dependents };
}
const NONE: readonly string[] = [];
const editsOf = (proposal: Proposal | undefined): readonly string[] =>
  proposal?.changes.map(({ id }) => id) ?? NONE;
/** Who made a suggestion: the author that an import or an agent names, or else the user that wrote it. */
export function authorOf(
  { importedAuthors }: Desk,
  { author: writer, id }: Proposal,
  dataIn: () => AuthoredChange['data']
): string {
  const known = importedAuthors.get(id);
  if (known !== undefined) return known;
  const { [IMPORTED_AUTHOR]: imported, authorId } = dataIn();
  const named =
    !isMadeHere(id) && typeof imported === 'string' ? imported : authorId;
  if (typeof named !== 'string' || (named === authorId && !named)) {
    return userOf(writer);
  }
  importedAuthors.set(id, named);
  return named;
}
function createdAtOf(id: string, dataIn: () => AuthoredChange['data']) {
  const fromId = timeOf(id);
  if (fromId !== null) return fromId;
  const imported = dataIn()[IMPORTED_CREATED_AT];
  return typeof imported === 'number' &&
    Number.isFinite(imported) &&
    imported > 0
    ? imported
    : null;
}
function changeOf(
  desk: Desk,
  proposal: Proposal,
  { proposals, dependents }: Listed
): AuthoredChange {
  const { id, author: writer } = proposal;
  const needs = proposal.needs.filter((need) => {
    const other = proposals.get(need);
    return !!other && isPending(other);
  });
  const neededBy = dependents.get(id) ?? NONE;
  let data: AuthoredChange['data'] | undefined;
  const readData = () => (data ??= dataOf(desk, proposal));
  const author = authorOf(desk, proposal, readData);
  const createdAt = createdAtOf(id, readData);
  return {
    id,
    writer,
    author,
    createdAt,
    state: stateOf(proposal),
    isOutdated: partsOf(desk).isOutdated(id),
    edits: editsOf(proposal),
    incarnation: proposal.changes[0]?.id ?? null,
    needs,
    neededBy,
    linkedEdits: Object.fromEntries(
      [...needs, ...neededBy].map((each) => [
        each,
        editsOf(proposals.get(each)),
      ])
    ),
    get data() {
      data ??= dataOf(desk, proposal);
      return data;
    },
    get parts() {
      return partsOf(desk).read().get(id) ?? [];
    },
  };
}
function dataOf(desk: Desk, proposal: Proposal): AuthoredChange['data'] {
  const { id } = proposal;
  // What a waiting suggestion says is in it, and not in the document yet.
  const lens: Lens = isPending(proposal)
    ? { kind: 'proposed', ids: [id] }
    : { kind: 'base' };
  return (desk.ledger.project(lens).doc.record(SUGGESTED, id) ??
    {}) as AuthoredChange['data'];
}

/** Filter options for querying authored suggestions. */
export interface AuthoredQuery {
  /** Those that wait for a decision when omitted. */
  readonly state?: AuthoredReviewState | 'any';
  readonly author?: string;
}
interface Memory {
  readonly on: object;
  readonly changes: ReadonlyMap<string, AuthoredChange>;
  readonly versions: ReadonlyMap<string, number>;
}
const memories =
  /*#__PURE__*/
  new WeakMap<Desk, Memory>();
/** All suggestions by their ids. It is the same map until the document changes. */
function allIn(desk: Desk): Memory['changes'] {
  const on = desk.session.state;
  const known = memories.get(desk);
  if (known?.on === on) return known.changes;
  const listed = listIn(desk);
  const parts = partsOf(desk);
  const changes = new Map<string, AuthoredChange>();
  const versions = new Map<string, number>();
  for (const proposal of listed.proposals.values()) {
    const { id } = proposal;
    const next = changeOf(desk, proposal, listed);
    const last = known?.changes.get(id);
    versions.set(id, parts.versionOf(id));
    changes.set(
      id,
      last &&
        known?.versions.get(id) === versions.get(id) &&
        isSameChange(last, next)
        ? last
        : next
    );
  }
  memories.set(desk, { on, changes, versions });
  return changes;
}
const isSameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((each, at) => each === b[at]);
/** Whether a side of a suggestion has the same suggestions with the same edits. */
const isSameSide = (
  a: AuthoredChange,
  b: AuthoredChange,
  side: 'needs' | 'neededBy'
): boolean =>
  isSameList(a[side], b[side]) &&
  b[side].every((id) =>
    isSameList(a.linkedEdits[id] ?? NONE, b.linkedEdits[id] ?? NONE)
  );
const isSameChange = (a: AuthoredChange, b: AuthoredChange): boolean =>
  a.state === b.state &&
  isSameList(a.edits, b.edits) &&
  isSameSide(a, b, 'needs') &&
  isSameSide(a, b, 'neededBy');
/** The suggestions of a document, in the order of the places they change. */
export function authoredChanges(
  editor: Editor,
  { state = 'pending', author }: AuthoredQuery = {}
): readonly AuthoredChange[] {
  void editor.state;
  const found = [...allIn(deskOf(editor)).values()].filter(
    (change) =>
      (state === 'any' || change.state === state) &&
      (author === undefined || change.author === author)
  );
  const places = new Map(
    found.map((change) => {
      const [first] = change.parts;
      return [change.id, first ? ends(first.base) : null] as const;
    })
  );
  const placeOf = ({ id }: AuthoredChange) => {
    const { root = '', from = Infinity } = places.get(id) ?? {};
    return { root, from };
  };
  return found.sort((x, y) => {
    const [a, b] = [placeOf(x), placeOf(y)];
    return a.root === b.root ? a.from - b.from || 0 : a.root < b.root ? -1 : 1;
  });
}
/** One suggestion, whatever became of it, or null when there is none with this id. */
export const authoredChange = (
  editor: Editor,
  id: string
): AuthoredChange | null => {
  void editor.state;
  return allIn(deskOf(editor)).get(id) ?? null;
};
/** What became of a suggestion, or null when there is none with this id. */
export const authoredOutcome = (
  editor: Editor,
  id: string
): AuthoredReviewState | null => authoredChange(editor, id)?.state ?? null;
/** The suggestions that change an element or something in it. */
export function authoredReviewOf(
  editor: Editor,
  node: NodeKey
): readonly AuthoredChange[] {
  const shown = partsShown(editor) ?? partsOf(deskOf(editor)).read();
  const side = partsShown(editor) ? 'shown' : 'base';
  const { doc } = editor;
  const at = doc.node(node)?.at;
  if (!at) return [];
  return authoredChanges(editor).filter(({ id }) =>
    shown
      .get(id)
      ?.some(
        (part) =>
          part.node === node ||
          doc.resolve(part[side].anchor).some(({ key }) => key === node) ||
          doc.resolve(part[side].focus).some(({ key }) => key === node)
      )
  );
}
/** Where a suggestion is in the document as an editor shows it, to scroll there or to put something next to it. */
export function authoredRanges(editor: Editor, id: string): readonly Span[] {
  const shown = partsShown(editor);
  return shown
    ? (shown.get(id) ?? []).map((part) => part.shown)
    : (partsOf(deskOf(editor)).read().get(id) ?? []).map(({ base }) => base);
}

/** Options for proposing edits through `authoredPropose`. */
export interface ProposeOptions extends UpdateMeta {
  /** Adds to the suggestion with this id, or starts one that has it. A new one when omitted. */
  readonly id?: string;
  /** What to say about the suggestion, such as a reason. */
  readonly data?: Readonly<Record<string, Json>>;
  /**
   * The document that the edit starts from: `base` has no suggestions, `proposed` has all that wait, and a lens with
   * `ids` has some of them. What the editor shows when omitted.
   */
  readonly on?: Lens['kind'] | Lens;
}
/** What came of a suggestion, with its id. */
export type Proposed<T> = Result<T> & Readonly<{ id: string }>;
function validateProposedNodes(tx: Transaction): void {
  if (tx.state.doc === tx.start.doc) return;
  const schema = facet(tx.state, schemaFacet);
  if (schema.properties.size === 0 && schema.marks.size === 0) return;
  const roots: Array<string | undefined> = [undefined, ...tx.state.doc.roots()];
  for (const root of roots) {
    const size = tx.state.doc.size(root);
    if (size <= 0) continue;
    for (const [key, , node] of tx.state.doc.nodes(span(0, size, root))) {
      const prev = tx.start.doc.node(key)?.value;
      if (prev === node) continue;
      let names: readonly string[] | undefined;
      if (prev && isElementNode(prev) && isElementNode(node)) {
        if (prev.type === node.type) {
          const changed: string[] = [];
          for (const prop of new Set([
            ...Object.keys(prev),
            ...Object.keys(node),
          ])) {
            if (prop === 'children' || prop === 'id') continue;
            if (prev[prop] !== node[prop]) changed.push(prop);
          }
          if (changed.length === 0) continue;
          names = changed;
        }
      } else if (prev && !isElementNode(prev) && !isElementNode(node)) {
        const changed: string[] = [];
        for (const prop of new Set([
          ...Object.keys(prev),
          ...Object.keys(node),
        ])) {
          if (prop === 'text') continue;
          if (prev[prop] !== node[prop]) changed.push(prop);
        }
        if (changed.length === 0) continue;
        names = changed;
      }
      if (schema.invalid(schema, node, names).length > 0) {
        tx.refuse('invalid-content');
      }
    }
  }
}

/**
 * Makes an edit as a suggestion. It starts from the document as the editor shows it: without suggestions for the editor
 * itself, and with them for `authoredEditor` when they are in the text.
 */
export function authoredPropose<T>(
  editor: Editor,
  run: (tx: Transaction) => T,
  { id: own, data, on, ...meta }: ProposeOptions = {}
): Proposed<T> {
  const desk = deskOf(editor);
  const id = own ?? makeId();
  const known = proposalsOf(desk).get(id);
  if (!known && own !== undefined && isMadeHere(own)) {
    return { ...refused('missing', [own]), id };
  }
  if (known && !isOwn(desk, known)) {
    return { ...refused('foreign-suggestion', [id]), id };
  }
  // The document that the edit starts from may not have what the suggestion says already.
  const said = data && known && dataOf(desk, known);
  const edit = (tx: Transaction): T => {
    const value = run(tx);
    validateProposedNodes(tx);
    if (data && tx.state.doc !== tx.start.doc) {
      const before =
        said ?? (tx.state.doc.record(SUGGESTED, id) as typeof data | undefined);
      tx.step({
        kind: 'record',
        collection: SUGGESTED,
        id,
        value: { ...before, ...data },
      });
    }
    return value;
  };
  const lens = typeof on === 'string' ? { kind: on } : on;
  const reader =
    lens === undefined && showsProjection(editor)
      ? readerOf(editor)
      : undefined;
  const result = reader
    ? reader.propose(id, edit, meta)
    : desk.ledger.propose(id, lens ?? { kind: 'base' }, edit, undefined, meta);
  return { ...result, id };
}
const isOwn = ({ editor }: Desk, { author }: Proposal): boolean =>
  userOf(author) === userOf(editor.userId);

/** A suggestion as it was read, or its id to take it as it is now. */
export type AuthoredTarget = string | AuthoredChange;
const listOf = (
  targets: AuthoredTarget | readonly AuthoredTarget[]
): readonly AuthoredTarget[] =>
  typeof targets === 'string' || 'id' in targets ? [targets] : targets;

function decide(
  editor: Editor,
  action: 'accept' | 'reject',
  targets: AuthoredTarget | readonly AuthoredTarget[]
): Result<void> {
  const desk = deskOf(editor);
  const all = allIn(desk);
  const chosen = new Set<string>();
  const missing: string[] = [];
  const grown: string[] = [];
  const side = action === 'accept' ? 'needs' : 'neededBy';
  const settled: AuthoredReviewState =
    action === 'accept' ? 'accepted' : 'rejected';
  for (const target of listOf(targets)) {
    const id = typeof target === 'string' ? target : target.id;
    const now = all.get(id);
    if (!now || now.state === 'withdrawn') missing.push(id);
    else if (now.state === 'pending') {
      const isRead =
        typeof target === 'string' ||
        (isSameList(target.edits, now.edits) && isSameSide(target, now, side));
      if (!isRead) grown.push(id);
      chosen.add(id);
      for (const other of now[side]) chosen.add(other);
    } else if (now.state !== settled) missing.push(id);
  }
  if (missing.length) return refused('missing', missing);
  // Nobody accepts or rejects what they have not seen.
  if (grown.length) return refused('grown', grown);
  if (!chosen.size) return { status: 'unchanged', value: undefined };
  const proposals = proposalsOf(desk);
  return desk.ledger.decide(
    [...proposals.values()]
      .filter(({ id }) => chosen.has(id))
      .map(({ id, revision }) => [id, revision]),
    action
  );
}
/**
 * Puts suggestions into the document, with those that they build on. When one of them has changed since the suggestion
 * was read, nothing happens and the code is `grown`.
 */
export const authoredAccept = (
  editor: Editor,
  targets: AuthoredTarget | readonly AuthoredTarget[]
): Result<void> => decide(editor, 'accept', targets);
/** Drops suggestions, with those that build on them. It is refused like `authoredAccept` when one of them has changed. */
export const authoredReject = (
  editor: Editor,
  targets: AuthoredTarget | readonly AuthoredTarget[]
): Result<void> => decide(editor, 'reject', targets);

const refusedTurn = (code: string, blockers: readonly string[]): Turn => ({
  ok: false,
  reason: code,
  blockers,
});
/**
 * Takes back the decision about a suggestion, so that it waits again. It works for decisions that came in while the
 * document was open, and as long as nothing that came later needs them.
 */
export function authoredRevert(editor: Editor, id: string): Turn {
  const desk = deskOf(editor);
  const decision = desk.decisions.get(id);
  if (decision === undefined) return refusedTurn('expired', [id]);
  const turn = takeBack(desk, decision);
  if (turn.ok) {
    for (const [other, change] of desk.decisions) {
      if (change === decision) desk.decisions.delete(other);
    }
  }
  return turn;
}
/**
 * Takes back a suggestion of this user. It is refused while another suggestion builds on it. One that is older than the
 * log of the document is rejected instead, which needs the right to decide.
 */
export function authoredWithdraw(editor: Editor, id: string): Turn {
  const desk = deskOf(editor);
  const proposal = proposalsOf(desk).get(id);
  if (!proposal || !isPending(proposal)) return refusedTurn('missing', [id]);
  if (!isOwn(desk, proposal)) return refusedTurn('foreign-suggestion', [id]);
  const blockers = authoredChange(editor, id)?.neededBy ?? [];
  if (blockers.length) return refusedTurn('dependents', blockers);
  let last: Turn = refusedTurn('missing', [id]);
  // Letters typed in a row are one change, so taking back the last one can take back more.
  for (let left = proposal.changes; left.length;) {
    const edit = left.at(-1)?.id ?? '';
    last = takeBack(desk, carrierOf(edit));
    const now = proposalsOf(desk).get(id)?.changes ?? [];
    if (!last.ok || now.length >= left.length) break;
    left = now;
  }
  if (last.ok || last.reason !== 'missing') return last;
  const result = authoredReject(editor, id);
  if (result.status === 'committed') {
    return { ok: true, receipt: result.receipt };
  }
  return result.status === 'refused'
    ? refusedTurn(result.code, result.blockers)
    : last;
}

/**
 * The document as JSON with all suggestions accepted, with none, or with some of them. Ink is on the same words as when
 * they are accepted. It builds the whole document, so call it to export or to compare and not on each change.
 */
export function projectAuthoredDocument(
  editor: Editor,
  which:
    | Extract<AuthoredViewMode, 'accepted' | 'original'>
    | Readonly<{ ids: readonly string[] }>
): DocumentJSON {
  const { editor: original, ledger, session } = deskOf(editor);
  if (which === 'original') return valueOf(session);
  const lens: Lens =
    which === 'accepted'
      ? { kind: 'proposed' }
      : { kind: 'proposed', ids: which.ids };
  const { doc, fromBase } = ledger.project(lens);
  return projectRecords(original, { document: doc.toJSON(), fromBase });
}
