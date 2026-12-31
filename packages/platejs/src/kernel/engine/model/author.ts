import { META_RECORD_KEY } from './bridge';
import { KernelRefusalError } from './canonical';
import {
  type Core,
  type Home,
  homeOf,
  isOver,
  keepsOf,
  lineAt,
  recordOf,
  shellsIn,
} from './core';
import { proposalAt } from './dependencies';
import {
  type Frame,
  type Piece,
  type Pos,
  type RootId,
  CLOSE,
  MAIN,
  boundariesIn,
  endOf,
  frameAt,
  innermost,
  isClose,
  isName,
  isOpen,
  isTextPiece,
  pieceSize,
  piecesSize,
  resolve,
  same,
  sliceTree,
} from './doc';
import { type Edit, applyEdits, dip, inOrder } from './edit';
import {
  type Folded,
  Fold,
  applyOp,
  metaPatch,
  shownIn,
  withRoom,
} from './fold';
import type { Repair } from './loom';
import { must, cloneJson, findLastIndex } from './loom-helpers';
import {
  type Act,
  type Gap,
  type Join,
  type Op,
  type Token,
  type TokenRun,
  type Write,
  type Writes,
  addRun,
  isShallow,
  ownAct,
  partsOf,
  seal,
} from './op';
import { type Schema, RESERVED, isGenerated } from './schema';
import type { Step } from './state';
import {
  type ElementJSON,
  type NodeJSON,
  type Props,
  type Tree,
  adopt,
  childBy,
  eachChild,
  isContainer,
  isText,
  sizeOf,
} from './tree';
import { type Span, type Weave, REPAIR } from './weave';

export interface Draft extends Omit<Edit, 'taken'> {
  readonly writes?: Writes;
}
type AdmissionCode =
  | 'position'
  | 'unbalanced'
  | 'text-outside-block'
  | 'unknown-type'
  | 'unknown-mark'
  | 'bad-node'
  | 'duplicate-id'
  | 'illegal-content'
  | 'selection'
  | 'read-only';
const refuse = (code: AdmissionCode, message: string): never => {
  throw new KernelRefusalError(
    code === 'position' || code === 'selection' ? 'invalid-point' : code,
    message
  );
};
function checkPosition(tree: Tree, pos: Pos): void {
  if (!Number.isSafeInteger(pos) || pos < 0 || pos > tree.size) {
    refuse('position', `Position ${pos} is outside [0, ${tree.size}]`);
  }
}
/** Which of two tokens comes later in the lineage. Null stands for the front. */
function later(weave: Weave, a: Token | null, b: Token | null): Token | null {
  if (!a || !b) return a ?? b;
  return must(weave.find(...a)).key < must(weave.find(...b)).key ? b : a;
}
export interface Authored extends Folded {
  /** Null when nothing changed. */
  readonly op: Op | null;
  /** What `patches` lead to. It can differ from `core` where a repair had to choose. */
  readonly draft: Core;
}
type Deletion = Extract<Act, { do: 'delete' }>;
/** Runs the parts of one operation. When the ranks between two spans run out, all parts run again with more room. */
export function authoring<A extends Author>(
  core: Core,
  write: (core: Core) => A
) {
  let base = core;
  let author = write(base);
  const past: Array<(author: A) => unknown> = [];
  return <T>(part: (author: A) => T): T => {
    const result = withRoom(base, (from) => {
      if (from !== base) {
        base = from;
        author = write(from);
        for (const again of past) again(author);
      }
      return part(author);
    });
    past.push(part);
    return result;
  };
}
export class Author {
  readonly fold: Fold;
  #op: Op;
  /** The acts of the operation. The list only grows, so the work of an act does not depend on those before it. */
  #acts: Act[] = [];
  readonly #clock: number;
  /** New ids of this operation start with this, so they cannot meet an old one. */
  readonly #prefix: string;
  readonly #core: Core;
  repairs: boolean;
  constructor(
    core: Core,
    id: string,
    seen: number,
    /** Whether a change that breaks the grammar is repaired. Otherwise it is refused. */
    repairs: boolean,
    saw: readonly string[] = []
  ) {
    this.#core = core;
    this.repairs = repairs;

    const known = saw.length > 0 && { saw: [...saw] };
    this.#op = { id, size: 1, seen, ...known, acts: this.#acts };
    this.#clock = partsOf(id)[1];
    this.#prefix = `${id}.`;
    this.fold = new Fold(core, this.#op);
  }
  get #schema(): Schema {
    return this.#core.schema;
  }
  tree(root: RootId): Tree {
    return this.fold.loom(root).tree;
  }
  /** Records an act and carries it out here. `shown` is what it does on the screen when that is simpler. */
  #add(act: Act, tokens = 0, shown?: Act): void {
    const own = ownAct(act);
    this.#numbered += tokens;
    const index = this.#acts.length;
    // Most operations have one act. A list that starts with it takes no more memory than it needs.
    if (index) this.#acts.push(own);
    else this.#acts = [own];
    const size = Math.max(1, this.#numbered);
    this.#op = { ...this.#op, size, acts: this.#acts };
    const record = must(recordOf(this.fold.ops, this.#op.id));
    this.fold.save({ ...record, op: this.#op });
    this.fold.perform(shown ?? own, index);
  }
  /** Tokens numbered so far. */
  #numbered = 0;
  #emptyLeaf: { root: RootId; at: number; marks: Props } | undefined;
  /** Edits so far, as a number of lists. */
  steps(root: RootId): number {
    return this.fold.patchesOf(root).length;
  }
  step(step: Step, root: RootId): void {
    if ('dest' in step) this.move(root, step.from, step.to, step.dest);
    else if ('record' in step) this.setRecord(step.record, step.value);
    else if ('root' in step) this.setRoot(step.root, step.children);
    else if ('turn' in step) {
      this.#add({ do: 'switch', ops: [...step.turn], on: step.on });
    } else if ('decide' in step) {
      const { decide: proposals, verdict } = step;
      this.#add({ do: 'decide', proposals: [...proposals], verdict });
    } else if ('guard' in step) {
      const { guard: element } = step;
      admitDepth(step.plan);
      const plan = cloneJson(step.plan);
      this.#add({ do: 'guard', root, element, plan });
    } else this.edit(root, step);
  }
  /** Applies edits that all use the positions of the current document. */
  edit(root: RootId, drafts: readonly Draft[]): void {
    const canonical = drafts.map((draft) => {
      if (!draft.insert?.length) return draft;
      // Empty leaves carry marks but own no tokens. Preserve their typing
      // attributes until the next insert into this gap in the same change.
      const { from } = draft;
      const prior = this.#emptyLeaf;
      this.#emptyLeaf = undefined;
      const insert = draft.insert.flatMap((piece): Piece[] => {
        if (!isTextPiece(piece)) return [piece];
        if ('text' in piece && piece.text === '') {
          this.#emptyLeaf = { root, at: from, marks: piece };
          return [];
        }
        if (prior?.root === root && prior.at === from) {
          return [{ ...prior.marks, ...piece }];
        }
        return [piece];
      });
      return { ...draft, insert };
    });
    const edits = inOrder(canonical) as readonly Draft[];
    for (const edit of edits) this.#admit(this.tree(root), edit);
    this.#claimRepairs(root, edits);
    this.#yieldIds();
    this.#enact(root, edits);
  }
  /** Elements that had an id that this operation gives to a new one. */
  readonly #former = new Map<string, Home>();
  readonly #yielded: Home[] = [];
  /** An element that comes back after another one took its id gets a new one. Undoing this operation gives it back. */
  #yieldIds(): void {
    for (const [id, home] of this.#former) {
      this.#yielded.push(home);
      let old: Home | undefined = this.fold.inserted.get(id) ?? home;
      for (; old; old = old.was) {
        const { root, token } = old;
        const isKnown = this.fold.loom(root).weave.find(...token);
        if (!isKnown || !this.#hasName(...token)) continue;
        const to = `${this.#prefix}was${this.#ids}`;
        this.#ids += 1;
        const runs = [[...token, 1] as const];
        const writes = { id: { to } };
        this.#add({ do: 'write', root, runs, writes, node: true });
      }
    }
    this.#former.clear();
  }
  #enact(root: RootId, drafts: readonly Draft[]): void {
    const edits = joined(drafts);
    const loom = this.fold.loom(root);
    const { tree, settled, weave } = loom;
    const own = edits.map(({ insert }) => insert?.map((p) => this.#own(p)));
    // Only what cuts an element open has open and close tokens that need a partner.
    const pieces = this.#isWhole(tree, edits)
      ? own
      : this.#label(root, tree, edits, own);
    /** The last token inserted so far. What comes later stays behind it. */
    let last: { from: Pos; token: Token } | null = null;
    let end = 0;
    /** Neighboring deletions are one act. */
    const gone = { runs: [] as TokenRun[], joins: [] as Join[] };
    const flush = () => {
      const { runs, joins } = gone;
      if (!runs.length) return;
      const act: Deletion = { do: 'delete', root, runs };
      this.#add(joins.length ? { ...act, joins } : act);
      [gone.runs, gone.joins] = [[], []];
    };
    edits.forEach(({ from, to, attrs, writes, node }, i) => {
      const insert = pieces[i];
      if (insert?.length) {
        flush();
        const at = this.#numbered;
        const size = piecesSize(insert);
        const opens = dip(insert)[0] > 0 && last?.from !== from;
        const left = from > 0 ? settled.tokenAt(from - 1) : null;
        const gap = opens
          ? this.#gapBefore(
              root,
              weave,
              this.#lasting(root, settled, settled.tokenAt(from), 1)
            )
          : this.#gapAfter(
              root,
              weave,
              later(
                weave,
                this.#lasting(root, settled, left, -1),
                last?.token ?? null
              )
            );
        this.#add({ do: 'insert', root, gap, at, pieces: insert }, size);
        last = {
          from,
          token: [partsOf(this.#op.id)[0], this.#clock + at + size - 1],
        };
      }
      if (from === to) return;
      const named = settled.runsIn(from, to, true);
      const runs = named.flatMap((run) => this.#named(settled, run));
      const change = attrs || writes;
      if (change) {
        if (!runs.length) return;
        const all = cloneJson({
          ...this.#writesOf(tree, from, attrs),
          ...writes,
        });
        const act = { do: 'write', root, runs, writes: all } as const;
        flush();
        this.#add(node ? { ...act, node } : act);
        return;
      }
      for (const run of named) if (run[0] === REPAIR) loom.drop(run);
      if (!runs.length) return;
      if (this.#op.saw && from > end) flush();
      end = to;
      gone.runs.push(...runs);
      if (frameAt(tree, from).start === frameAt(tree, to).start) return;
      const joins = boundariesIn(sliceTree(tree, from, to))
        .map(([a, b]) => [a, b].map((at) => must(settled.tokenAt(from + at))))
        .filter((pair) => pair.every(([writer]) => writer !== REPAIR));
      gone.joins.push(...(joins as unknown as Join[]));
    });
    flush();
    loom.step();
  }
  /** Whether edits only add and remove whole siblings, or letters of one block, and none reaches into another. */
  #isWhole(tree: Tree, edits: readonly Draft[]): boolean {
    let end = 0;
    let inText = true;
    let isApart = true;
    return edits.every(({ from, to, insert = [], attrs, writes }) => {
      isApart &&= from >= end;
      end = to;
      inText &&= insert.every(isTextPiece) && this.#inOneBlock(tree, from, to);
      if (!inText && !isApart) return false;
      return (
        inText ||
        attrs !== undefined ||
        writes !== undefined ||
        (frameAt(tree, from).start === frameAt(tree, to).start &&
          !insert.some((piece) => isOpen(piece) || isClose(piece)))
      );
    });
  }
  /**
   * Whether this view may name a token. Generated tokens have no name, and naming something from a proposal that does
   * not show here would build on that proposal.
   */
  #hasName(writer: string, at: number): boolean {
    if (writer === REPAIR) return false;
    const { proposals, suggested } = this.#core;
    const owner = proposalAt(suggested, writer, at);
    return !owner || proposals.get(owner.proposal)?.status === 'accepted';
  }
  /** The parts of a run that can be named. */
  #named(weave: Weave, [writer, first, size]: TokenRun): TokenRun[] {
    const { suggested } = this.#core;
    const out: TokenRun[] = [];
    const to = writer === REPAIR ? first : first + size;
    for (let at = first, end = to; at < to; at = end, end = to) {
      const next = suggested.get(writer)?.above(at);
      if (next) end = Math.min(end, next.key);
      const { value } = must(weave.find(writer, at));
      end = Math.min(end, value.at + value.size);
      if (this.#hasName(writer, at)) addRun(out, [writer, at, end - at]);
    }
    return out;
  }
  /** The closest token in the whole lineage that can be named, hidden ones included. */
  #neighbor(
    root: RootId,
    weave: Weave,
    token: Token | null,
    step: -1 | 1
  ): Token | null {
    const { spans } = weave;
    let place = token && weave.find(...token);
    if (token && place) {
      const at = token[1] + step;
      const { value } = place;
      const within = at >= value.at && at < value.at + value.size;
      if (within && value.writer !== REPAIR) return [value.writer, at];
    }
    const next = (key: number) =>
      step > 0 ? spans.above(key) : spans.below(key);
    place = place ? next(place.key) : step > 0 ? spans.first() : spans.last();
    for (; place; place = next(place.key)) {
      const { writer, at, size, bracket, shown, gone } = place.value;
      const { saw } = this.#op;
      const isMine = (claim: string) =>
        claim === this.#op.id ||
        saw?.includes(this.fold.suggestionAt(partsOf(claim))?.proposal ?? '');
      // What this edit or a waiting suggestion takes out is still there for the others.
      if (saw && !shown && !gone.some(isMine)) continue;
      const end = step > 0 ? at : at + size - 1;
      if (bracket || isOver(this.#core, root, place.value)) continue;
      if (this.#hasName(writer, end)) return [writer, end];
    }
    return null;
  }
  /** The first token from here on that has a lasting name. */
  #lasting(
    root: RootId,
    weave: Weave,
    token: Token | null,
    step: -1 | 1
  ): Token | null {
    return token?.[0] === REPAIR
      ? this.#neighbor(root, weave, token, step)
      : token;
  }
  #gapAfter(root: RootId, weave: Weave, after: Token | null): Gap {
    return { after, before: this.#neighbor(root, weave, after, 1) };
  }
  /** Something that opens around the next token stays close to that one. */
  #gapBefore(root: RootId, weave: Weave, before: Token | null): Gap {
    return { after: this.#neighbor(root, weave, before, -1), before };
  }
  #inOneBlock(tree: Tree, from: Pos, to: Pos): boolean {
    const { node, start, content } = frameAt(tree, from);
    return this.#schema.isTextblock(node) && to <= start + content.size;
  }
  #writesOf(tree: Tree, from: Pos, attrs: Edit['attrs'] = {}): Writes {
    const { node } = nodeAt(tree, from);
    const writes: Record<string, Write> = {};
    for (const [name, value] of Object.entries(attrs)) {
      const to = value ?? null;
      const was = (node as Props)[name] ?? null;
      const isSaid = this.#op.saw || (was !== null && isText(node));
      writes[name] = isSaid ? { to, was } : { to };
    }
    return writes;
  }
  /** Copies and freezes what comes from outside. */
  #own(piece: Piece): Piece {
    if (isClose(piece)) return CLOSE;
    if (isOpen(piece)) {
      return Object.freeze({
        open: Object.freeze(cloneJson(piece.open)),
      });
    }
    return adopt(copy(piece));
  }
  /** Gives each new open or close token the line of the token it pairs with. */
  #label(
    root: RootId,
    tree: Tree,
    edits: readonly Draft[],
    own: ReadonlyArray<readonly Piece[] | undefined>
  ): Array<readonly Piece[] | undefined> {
    const plain: readonly Edit[] = edits.map(
      ({ from, to, attrs, writes, node }, i) => {
        if (attrs || writes) {
          return { from, to, attrs: attrs ?? {}, ...(node && { node }) };
        }
        const insert = own[i];
        return insert !== undefined ? { from, to, insert } : { from, to };
      }
    );
    let next: Tree;
    try {
      next = applyEdits(tree, plain);
    } catch (error) {
      return refuse('unbalanced', (error as Error).message);
    }
    /** New position to old position, for tokens that stay. */
    const { weave } = this.fold.loom(root);
    const kept: Array<{ start: Pos; size: number; old: Pos }> = [];
    /** Position of each inserted shell token in the new document. */
    const placed = new Map<Pos, readonly [edit: number, piece: number]>();
    let [pos, old] = [0, 0];
    plain.forEach((edit, i) => {
      if ('attrs' in edit) return;
      const { from, to, insert } = edit;
      kept.push({ start: pos, size: from - old, old });
      pos += from - old;
      insert?.forEach((piece, k) => {
        if (isOpen(piece) || isClose(piece)) placed.set(pos, [i, k]);
        pos += pieceSize(piece);
      });
      old = to;
    });
    kept.push({ start: pos, size: Infinity, old });
    const lineOf = (at: Pos): string | undefined => {
      const range = kept.find(
        ({ start, size }) => at >= start && at < start + size
      );
      const token = range && weave.tokenAt(at - range.start + range.old);
      return token && token[0] !== REPAIR
        ? lineAt(this.fold, root, token)
        : undefined;
    };
    const out = own.map((pieces) => pieces?.slice());
    const lines = new Map<Pos, string>();
    for (const [at, [i, k]] of placed) {
      const piece = must(must(out[i])[k]);
      if (!isOpen(piece)) continue;
      const { node } = nodeAt(next, at);
      const close = at + sizeOf(node) - 1;
      const id = piece.open.id as string;
      const line = placed.has(close) ? id : (lineOf(close) ?? id);
      lines.set(at, line);
      if (line !== id) must(out[i])[k] = Object.freeze({ ...piece, line });
    }
    for (const [at, [i, k]] of placed) {
      if (!isClose(must(must(out[i])[k]))) continue;
      const open = frameAt(next, at).start - 1;
      const line = lines.get(open) ?? lineOf(open);
      if (line === undefined) {
        refuse('unbalanced', 'A close token has nothing to close');
      }
      must(out[i])[k] = Object.freeze({ close: true, line: must(line) });
    }
    return out;
  }
  /** Moves whole siblings to a gap outside them. */
  move(root: RootId, from: Pos, to: Pos, dest: Pos): void {
    const tree = this.tree(root);
    for (const pos of [from, to, dest]) checkPosition(tree, pos);
    const [start, end] = [resolve(tree, from), resolve(tree, to)];
    const frame = innermost(start);
    const last = innermost(end);
    const whole =
      from < to &&
      frame.start === last.start &&
      frame.childStart === from &&
      last.childStart === to;
    const target = frameAt(tree, dest);
    if (!whole || (dest >= from && dest <= to)) {
      refuse('position', 'A move takes whole siblings to a gap outside them');
    }
    if (target.childStart !== dest) {
      refuse('position', 'A move ends between two siblings');
    }
    const { weave } = this.fold.loom(root);
    if (weave.debts.size) {
      const wanted = [start, resolve(tree, dest)].flatMap(shellsAround);
      for (let i = frame.index; i < last.index; i += 1) {
        const { node, start: at } = childBy(frame.content, i);
        wanted.push([frame.start + at, node]);
      }
      this.#adopt(root, wanted, [dest]);
    }
    const loom = this.fold.loom(root);
    const units: Array<readonly Token[]> = [];
    const shown: Array<readonly Token[]> = [];
    eachChild(
      frame.content,
      from - frame.start,
      to - frame.start,
      (node, at) => {
        const open = frame.start + at;
        const close = open + sizeOf(node) - 1;
        if (open < from || open >= to || close < open) return;
        const { weave: now } = loom;
        const ends = [
          must(now.tokenAt(open)),
          must(now.tokenAt(close)),
        ] as const;
        const strangers = this.#strangersIn(root, open, close);
        const isNamed = (span: Span) =>
          this.#hasName(span.writer, span.at) &&
          !isOver(this.#core, root, span);
        const isSeen = (span: Span) => span.shown || isNamed(span);
        // What this author sees moves as a whole. Repairs in it have no name, so they are not in the operation.
        const [all, unit] = [
          now.partsOf(...ends, isSeen),
          now.partsOf(...ends, isNamed, strangers),
        ];
        this.#isRough ||= !same(all, unit);
        shown.push(all);
        units.push(unit);
      }
    );
    const left = dest > 0 ? loom.weave.tokenAt(dest - 1) : null;
    const place = this.#lasting(root, loom.weave, left, -1);
    const gap = this.#gapAfter(root, loom.weave, place);
    const act = { do: 'move', root, units, gap } as const;
    this.#add(act, 0, { ...act, units: shown });
    loom.step();
  }
  /** Hidden tokens inside an element that belong to elements around it. They stay behind when it moves. */
  #strangersIn(root: RootId, open: Pos, close: Pos): Token[] {
    const { tree, weave } = this.fold.loom(root);
    /** Whether an element of this line starts or ends inside the moved one and contains `pos`. */
    const isOwn = (pos: Pos, line: string, opens: boolean): boolean =>
      resolve(tree, pos).some((frame) => {
        const at = opens ? endOf(frame) - 1 : frame.start - 1;
        if (frame.start <= open) return false;
        const token = must(weave.tokenAt(at));
        return token[0] !== REPAIR && lineAt(this.fold, root, token) === line;
      });
    const out: Token[] = [];
    const waiting: Array<{ token: Token; line: string; pos: Pos }> = [];
    const last = must(weave.spans.at(close)).key;
    for (const { key, start: pos, value } of weave.spans.from(
      must(weave.spans.at(open)).key
    )) {
      if (key > last) break;
      const { writer, at, size, shown } = value;
      if (shown || !size || !this.#hasName(writer, at)) continue;
      if (isOver(this.#core, root, value)) continue;
      for (const shell of shellsIn(this.fold, root, [writer, at, size])) {
        const { token, line, opens } = shell;
        const partner = findLastIndex(waiting, (other) => other.line === line);
        if (opens) waiting.push({ token, line, pos });
        else if (partner >= 0) waiting.splice(partner, 1);
        else if (!isOwn(pos, line, false)) out.push(token);
      }
    }
    for (const { token, line, pos } of waiting) {
      if (!isOwn(pos, line, true)) out.push(token);
    }
    return out;
  }
  setRecord(id: string, value: unknown): void {
    if (!isName(id)) refuse('bad-node', `Bad record name "${String(id)}"`);
    admitDepth(value);
    const next = cloneJson(value) ?? null;
    const now = this.fold.values[id] ?? null;
    const own = id === META_RECORD_KEY ? metaPatch(now, next) : next;
    const was = metaPatch(next, now);
    this.#add({ do: 'record', id, value: own, ...(this.#op.saw && { was }) });
  }
  setRoot(root: RootId, children: readonly NodeJSON[] | null): void {
    if (!isName(root) || root === MAIN) {
      refuse('bad-node', `"${root}" is no name for another root`);
    }
    const exists = this.#core.lines[root] !== undefined;
    if (exists === (children !== null)) {
      refuse(
        'duplicate-id',
        `Root "${root}" ${exists ? 'exists' : 'is missing'}`
      );
    }
    admitDepth(children);
    const own = children?.map((node) => this.#own(node) as NodeJSON) ?? null;
    const fresh = new Set<string>();
    own?.forEach((node) => this.#admitNode(node, null, fresh));
    this.#yieldIds();
    const at = this.#numbered;
    const held = this.#op.saw &&
      !own && { held: shownIn(this.fold.loom(root)) };
    this.#add(
      { do: 'root', root, at, children: own, ...held },
      own ? piecesSize(own) : 0
    );
  }
  /** Finishes the operation and applies it. */
  finish(): Authored {
    const { patches, core } = this.#settle();
    const isShown = ({ root, token }: Home) =>
      core.lines[root]?.weave.positionOf(token)?.shown;
    if (this.#yielded.some(isShown)) {
      refuse('duplicate-id', 'Two elements cannot have one id');
    }
    Object.freeze(this.#acts);
    const op = seal(this.#op);
    if (!op.acts.length) {
      return {
        op: null,
        core: this.#core,
        patches: new Map(),
        draft: this.#core,
      };
    }
    if (!this.#isRough && !this.fold.contested) {
      return { op, core, patches, draft: core };
    }
    // Others compute the repairs from the whole operation at once. What they get is what counts.
    const { core: next } = applyOp(this.#core, op, core.order);
    return { op, core: next, patches, draft: core };
  }
  /** Set when what this author sees can differ from what the operation gives. */
  #isRough = false;
  #settle(): Folded {
    const baked = !this.#op.acts.some(
      (act) => act.do === 'switch' || act.do === 'decide'
    );
    const repair: Repair = {
      owns: (root, edits) => {
        const { settled } = this.fold.loom(root);
        const isNamed = (run: TokenRun) =>
          run[0] === REPAIR || this.#named(settled, run)[0]?.[2] === run[2];
        return edits.every(({ from, to }) =>
          settled.runsIn(from, to).every(isNamed)
        );
      },
      apply: (root, edits) => {
        if (!this.repairs && !this.fold.loom(root).disputed) {
          refuse('illegal-content', 'The change breaks the grammar');
        }
        this.#isRough = true;
        this.#claimRepairs(root, edits);
        this.#enact(root, edits);
      },
      name: () => {
        const cur = this.#ids;
        this.#ids += 1;
        return `${this.#prefix}${RESERVED}${cur}`;
      },
    };
    return this.fold.finish(baked ? repair : undefined);
  }
  // Generated elements
  /**
   * Elements that a repair made become real before anyone edits them, their inside or a gap beside them. A text block
   * that a repair brought back or added stays from now on, also when it is empty, and so does what is around it.
   */
  #claimRepairs(root: RootId, edits: readonly Draft[]): void {
    const { tree, weave } = this.fold.loom(root);
    const kept = new Map<Pos, TokenRun>();
    for (const pos of edits.flatMap(({ from, to }) => [from, to])) {
      const block = frameAt(tree, pos);
      if (!this.#schema.isTextblock(block.node)) continue;
      for (const frame of resolve(tree, pos)) {
        const made = frame.node !== null && isGenerated(frame.node.id);
        if (!made && frame.start !== block.start) continue;
        for (const at of [frame.start - 1, endOf(frame) - 1]) {
          const { value } = must(weave.spans.at(at));
          const token = must(weave.tokenAt(at));
          const isNew = made && !keepsOf(this.fold.ops, value).length;
          if ((value.forced || isNew) && token[0] !== REPAIR) {
            kept.set(at, [...token, 1]);
          }
        }
      }
    }
    if (kept.size) this.#add({ do: 'keep', root, runs: [...kept.values()] });
    else if (!weave.debts.size) return;
    const wanted = edits.flatMap(({ from, to, insert, node }): Shell[] => [
      ...(node || (insert && opensBefore(tree, from, insert))
        ? [[from, nodeAt(tree, from).node] as const]
        : []),
      ...shellsAround(resolve(tree, from)),
      ...shellsAround(resolve(tree, to)),
    ]);
    const gaps = edits.flatMap(({ from, insert }) =>
      insert?.length ? [from] : []
    );
    this.#adopt(root, wanted, gaps);
  }
  /** Makes generated shells real, and deletes the close tokens that the generated ones stand in for. */
  #adopt(root: RootId, wanted: readonly Shell[], gaps: readonly Pos[]) {
    const { tree, weave } = this.fold.loom(root);
    // All at once, so that pairing finds what is on the screen.
    const drafts = this.#adoption(root, wanted, gaps);
    const lines = new Set(
      drafts.flatMap(({ from, insert }) => {
        if (!insert?.every(isClose)) return [];
        const open = must(weave.tokenAt(frameAt(tree, from).start - 1));
        return open[0] === REPAIR ? [] : [lineAt(this.fold, root, open)];
      })
    );
    const hidden = lines.size ? [...weave.debts.from()] : [];
    const replaced = hidden.flatMap(({ key }) => {
      const { writer, at, size, shown } = must(weave.spans.get(key));
      if (shown) return [];
      return shellsIn(this.fold, root, [writer, at, size]).flatMap(
        ({ token, line, opens }): TokenRun[] =>
          opens || !lines.has(line) || !this.#hasName(...token)
            ? []
            : [[...token, 1]]
      );
    });
    this.#enact(root, drafts);
    if (replaced.length) this.#add({ do: 'delete', root, runs: replaced });
  }
  /**
   * Edits that make generated shells real. An insertion is named after the token before it, so the one before each of
   * the `gaps` becomes real as well. An open token is named after the one that follows, so what comes after a shell
   * does too.
   */
  #adoption(
    root: RootId,
    wanted: readonly Shell[],
    gaps: readonly Pos[]
  ): readonly Draft[] {
    const { tree, weave } = this.fold.loom(root);
    const drafts = new Map<Pos, Draft>();
    const take = ([start, node]: Shell): void => {
      if (drafts.has(start)) return;
      const shell = this.#shellOf(weave, start, node);
      for (const draft of shell) {
        if (drafts.has(draft.from)) continue;
        drafts.set(draft.from, draft);
        secure(draft.from, -1);
      }
      if (shell[0]?.from === start) secure(start + sizeOf(node), 1);
    };
    /** Takes the element that the token on one side of a gap belongs to. */
    const secure = (gap: Pos, side: -1 | 1): void => {
      const pos = side < 0 ? gap - 1 : gap;
      if (pos < 0 || drafts.has(pos)) return;
      const token = weave.tokenAt(pos);
      if (token?.[0] !== REPAIR) return;
      const path = resolve(tree, gap);
      const { content, start, index } = innermost(path);
      let next = index;
      // An empty text has no token of its own.
      if (side < 0) {
        do next -= 1;
        while (next > 0 && !sizeOf(childBy(content, next).node));
      }
      const near =
        next >= 0 && next < content.count ? childBy(content, next) : null;
      take(
        near ? [start + near.start, near.node] : must(shellsAround(path).at(-1))
      );
    };
    wanted.forEach(take);
    for (const gap of gaps) secure(gap, -1);
    return [...drafts.values()].sort((a, b) => a.from - b.from);
  }
  /** Replaces the generated tokens of an element's shell, if it has any. */
  #shellOf(weave: Weave, start: Pos, node: NodeJSON): Draft[] {
    if (isText(node)) return [];
    const last = start + sizeOf(node) - 1;
    const [opens, closes] = [start, last].map(
      (pos) => must(weave.tokenAt(pos))[0] === REPAIR
    );
    const end = { from: last, to: last + 1, insert: [CLOSE] };
    if (!opens) return closes ? [end] : [];
    const { children: _, ...head } = Object.fromEntries(
      Object.keys(node)
        .filter((key) => key !== 'children')
        .map((key) => [key, node[key]])
    );
    // Two people can make one element real, so each of them gives it another id.
    const own = { ...head, id: `${this.#prefix}own${this.#ids}` };
    this.#ids += 1;
    const from = { from: start, to: start + 1 };
    if (!isContainer(node)) {
      return [{ ...from, insert: [own as unknown as ElementJSON] }];
    }
    return [{ ...from, insert: [{ open: own }] }, end];
  }
  #ids = 0;
  // Admission
  #admit(tree: Tree, { from, to, insert, attrs, writes, node }: Draft) {
    checkPosition(tree, from);
    checkPosition(tree, to);
    if (to < from) refuse('position', `Range [${from}, ${to}) is reversed`);
    admitDepth([insert, attrs, writes]);
    const schema = this.#schema;
    const names = Object.keys({ ...attrs, ...writes });
    if (!names.every(isName)) refuse('bad-node', 'Bad attribute name');
    if (node) {
      const frame = frameAt(tree, from);
      const isShell = frame.childStart === from && to === from + 1;
      const target =
        isShell && frame.index < frame.content.count
          ? childBy(frame.content, frame.index).node
          : null;
      if (!target || isText(target)) {
        refuse('position', `No element opens at ${from}`);
      }
      const type = attrs?.type ?? (target as ElementJSON).type;
      this.admitType(type);
      const [was, will] = [(target as ElementJSON).type, type as string].map(
        (name) => schema.type(name).spec.content === undefined
      );
      if (was !== will || names.includes('id') || names.includes('children')) {
        refuse('bad-node', 'An atom and a container cannot replace each other');
      }
    } else if (names.length) {
      this.admitMarks(names);
      if (!this.#inOneBlock(tree, from, to)) {
        refuse('position', 'Marks are set in one text block at a time');
      }
    }
    if (!insert?.length) return;
    const frame = frameAt(tree, from);
    let inText = schema.isTextblock(frame.node);
    const fresh = new Set<string>();
    const types: Array<string | null> = [frame.node?.type ?? null];
    for (const piece of insert) {
      if (isClose(piece)) types.pop();
      else if (isOpen(piece)) {
        const { type } = piece.open;
        this.#admitHead(piece.open, fresh);
        if (schema.type(type as string).spec.content === undefined) {
          refuse('bad-node', `"${String(type)}" cannot have children`);
        }
        types.push(type as string);
      } else if (isTextPiece(piece)) {
        if (!inText) refuse('text-outside-block', 'Text needs a text block');
        this.#admitNode(piece, null, fresh);
      } else this.#admitNode(piece, null, fresh);
      const type = types.at(-1);
      if (isOpen(piece) || isClose(piece)) {
        inText =
          type === undefined || (type !== null && schema.type(type).textblock);
      }
    }
  }
  /** Checks nodes and shells without knowing where they go. */
  /** `fresh` collects new ids. Content that is put back has none, because it had its own before. */
  admitPieces(pieces: readonly Piece[], fresh: Set<string> | null): void {
    for (const piece of pieces) {
      if (isOpen(piece)) this.#admitHead(piece.open, fresh);
      else if (!isClose(piece)) this.#admitNode(piece, null, fresh);
    }
  }
  admitMarks(names: readonly string[]): void {
    for (const name of names) {
      if (
        !this.#schema.marks['*'] &&
        !Object.hasOwn(this.#schema.marks, name)
      ) {
        refuse('unknown-mark', `Unknown mark "${name}"`);
      }
    }
  }
  admitType(type: unknown): void {
    if (
      !this.#schema.types.has('*') &&
      !this.#schema.types.has(type as string)
    ) {
      refuse('unknown-type', `Unknown element type "${String(type)}"`);
    }
  }
  #admitHead(head: Props, fresh: Set<string> | null): void {
    const { id, type } = head as { id: string; type: string };
    this.admitType(type);
    if (typeof id !== 'string' || !id || id.startsWith(RESERVED)) {
      refuse('bad-node', 'An element needs an id of its own');
    }
    if (!fresh) return;
    // The first document cannot have a name that this operation made up. It is not read for that.
    const { inserted, made } = this.fold;
    const home = id.startsWith(this.#prefix)
      ? (inserted.get(id) ?? made.get(id))
      : homeOf(this.fold, id);
    if ((home && !this.#schema.types.has('*')) || fresh.has(id)) {
      refuse('duplicate-id', `Id "${id}" is in use`);
    }
    fresh.add(id);
    if (home) this.#former.set(id, home);
  }
  #admitNode(
    node: NodeJSON,
    parent: string | null,
    fresh: Set<string> | null
  ): void {
    if (isText(node)) {
      if (typeof node.text !== 'string' || (!node.text && parent === null)) {
        refuse('bad-node', 'A text needs at least one character');
      }
      this.admitMarks(Object.keys(node).filter((name) => name !== 'text'));
      if (parent !== null && !this.#schema.type(parent).textblock) {
        refuse('text-outside-block', 'Text needs a text block');
      }
      return;
    }
    this.#admitHead(node, fresh);
    const { type, children } = node;
    const isAtom = this.#schema.type(type).spec.content === undefined;
    if (isAtom === Array.isArray(children)) {
      refuse(
        'bad-node',
        `"${type}" has ${isAtom ? 'no' : 'a list of'} children`
      );
    }
    children?.forEach((child) => this.#admitNode(child, type, fresh));
  }
}
function admitDepth(value: unknown): void {
  if (!isShallow(value)) refuse('bad-node', 'It nests too many levels');
}
/** Whether an insertion starts something that goes around the element behind it. */
const opensBefore = (tree: Tree, pos: Pos, insert: readonly Piece[]) => {
  const { index, childStart, content } = frameAt(tree, pos);
  return dip(insert)[0] > 0 && childStart === pos && index < content.count;
};
const nodeAt = (tree: Tree, pos: Pos) => {
  const frame: Frame = frameAt(tree, pos);
  return childBy(frame.content, frame.index);
};
const copy = (node: NodeJSON): NodeJSON => {
  if (!isContainer(node)) return cloneJson(node);
  const { children, ...head } = node;
  return {
    ...cloneJson(head),
    children: must(children).map(copy),
  };
};
/** Makes one deletion of neighboring ones, so a boundary between them counts as one. */
const joined = (drafts: readonly Draft[]): readonly Draft[] =>
  drafts.reduce<Draft[]>((out, draft) => {
    const last = out.at(-1);
    const removes = ({ from, to, attrs, writes }: Draft) =>
      to > from && !attrs && !writes;
    if (
      last?.to === draft.from &&
      !draft.insert?.length &&
      removes(last) &&
      removes(draft)
    ) {
      out[out.length - 1] = { ...last, to: draft.to };
    } else out.push(draft);
    return out;
  }, []);
type Shell = readonly [start: Pos, node: NodeJSON];
/** The elements around a position, outermost first. */
const shellsAround = (path: readonly Frame[]): Shell[] =>
  path.slice(1).map(({ start, node }) => [start - 1, must(node)] as const);
