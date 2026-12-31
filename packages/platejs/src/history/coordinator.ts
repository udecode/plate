import type { Editor } from '../core/editor';
import { historyOf, sessionOf, stepsOf } from '../core/reader';
import { createSignal } from '../core/signal';

type Direction = 'redo' | 'undo';
/** `skipped` also marks the older steps that build on this one. `blocked` keeps the step for another try. */
export type ReplayOutcome = 'applied' | 'blocked' | 'skipped';
/**
 * Nobody knows yet whether the step ran. It keeps its place, and another try asks again. `settled` moves it when the
 * answer comes without one.
 */
export interface ReplayUnanswered {
  readonly status: 'blocked';
  readonly settled: Promise<ReplayOutcome>;
}
/** Outcome returned by an undo or redo replay callback. */
export type ReplayAnswer = ReplayOutcome | ReplayUnanswered;
type Outcome = ReplayAnswer | boolean | void;
/** What a step needs to find when it runs again, and what it writes. The keys are the business of the host. */
export interface Footprint {
  readonly read: readonly string[];
  readonly write: readonly string[];
}
/** Context passed to an undo or redo replay callback. */
export interface ReplayContext {
  /** Aborts when the time is over. What the step answers after that still counts. */
  readonly signal: AbortSignal;
}
/** Undo and redo callbacks registered when a pending write is accepted. */
export interface PendingInverse {
  undo(context: ReplayContext): Promise<ReplayAnswer> | ReplayAnswer;
  redo(context: ReplayContext): Promise<ReplayAnswer> | ReplayAnswer;
  /** Replaces the one from the reservation, when only the answer names the rows. */
  readonly footprint?: Footprint;
}
/** Handle for settling a reserved history entry after a write completes. */
export interface PendingReservation {
  readonly id: string;
  /** `removed` once the history forgot the step. An answer after that changes nothing. */
  readonly state: 'accepted' | 'pending' | 'rejected' | 'removed' | 'unknown';
  accept(inverse: PendingInverse): void;
  /** Takes the step out. The redo steps from before it are there again, unless something else happened since. */
  reject(): void;
  /** Nobody knows whether the write arrived. The redo steps are gone, and `accept` or `reject` still settle it later. */
  unknown(): void;
}
/** Options for reserving a pending history entry before a write settles. */
export interface ReserveOptions {
  /** Keys alone count as read and as written. */
  readonly footprint?: Footprint | readonly string[];
  readonly label?: string;
  /** How long an undo waits for the answer to the write, and again for the answer to the undo. */
  readonly timeoutMs?: number;
  /** What an undo without a connection does. Data steps `skip`, and steps on a schema or a view `block`. */
  readonly offline?: 'block' | 'skip';
}
/** An undo order in which a write holds its place before the server answers. */
export interface PendingHistoryCoordinator {
  reserve(
    scope: string | null,
    requestId: string,
    options?: ReserveOptions
  ): PendingReservation;
}

/** Something outside of an editor that undo takes back, such as archiving a page. */
export interface HistoryCoordinatorAction {
  readonly id?: string;
  readonly label?: string;
  /** Joins this action with the one before it when both have the same key and come close to each other. */
  readonly mergeKey?: string;
  readonly mergeWindowMs?: number;
  /** The document it belongs to. */
  readonly scopeKey?: string | null;
  undo(context?: ReplayContext): Outcome | Promise<Outcome>;
  redo(context?: ReplayContext): Outcome | Promise<Outcome>;
  /** What it needs to find, and what it writes. Older steps that need what a failed one left are skipped with it. */
  readonly footprint?: Footprint;
  /** What it does without a connection. Without a word it runs. */
  readonly offline?: ReserveOptions['offline'];
}
/** One place in the timeline: an action, or edits in one editor with nothing in between. */
export interface HistoryCoordinatorEntry {
  readonly id: string;
  readonly kind: 'action' | 'editor';
  readonly key?: string;
  readonly label?: string;
  readonly timestamp: number;
}
/** Outcome of an undo, redo, or targeted action rewind on a HistoryCoordinator. */
export interface HistoryCoordinatorResult {
  /**
   * `revealed` means that another page opens first, and undo has to run again there. `blocked` keeps the step, also when
   * its answer is late. A late answer moves the step then, and `onStep` tells about it.
   */
  readonly status:
    | 'applied'
    | 'blocked'
    | 'busy'
    | 'empty'
    | 'failed'
    | 'revealed'
    | 'skipped';
  readonly entry?: HistoryCoordinatorEntry;
}
/** Direction and entry metadata passed when revealing an editor for history playback. */
export interface HistoryRevealInfo {
  readonly direction: Direction;
  readonly entry: HistoryCoordinatorEntry;
}
/** Whether an editor is ready for undo, or `revealed` when its page opens instead. */
export type HistoryRevealResult = boolean | 'revealed';
/** Callback that mounts or reveals the editor owning a history entry before replay. */
export type HistoryRevealHandler = (
  key: string,
  info: HistoryRevealInfo
) => HistoryRevealResult | Promise<HistoryRevealResult>;
/** Configuration options for creating a cross-editor HistoryCoordinator. */
export interface HistoryCoordinatorOptions {
  readonly id?: string;
  readonly maxDepth?: number;
  /** How many closed editors keep their undo steps. */
  readonly maxRetainedEditors?: number;
  /** Brings an editor on the page before one of its steps is undone. Without it, only the active editor can undo. */
  readonly ensureMounted?: HistoryRevealHandler;
  readonly onStep?: (
    event: HistoryRevealInfo & Pick<HistoryCoordinatorResult, 'status'>
  ) => void;
  readonly now?: () => number;
  readonly isOnline?: () => boolean;
  /** How long an undo waits for the answer to a write, and again for the answer to the undo. */
  readonly timeoutMs?: number;
}
/** Coordinates unified undo and redo across multiple editors and recorded actions. */
export interface HistoryCoordinator extends PendingHistoryCoordinator {
  readonly id: string | undefined;
  readonly canUndo: () => boolean;
  readonly canRedo: () => boolean;
  /** Puts an editor on the timeline. Its undo shortcuts then run the timeline. The result takes it off. */
  attach(
    key: string,
    editor: Editor,
    options?: Readonly<{
      label?: string;
      /** Keeps its undo steps for the next editor with this key. */
      preserve?: boolean;
    }>
  ): () => void;
  /** Adds an action that already ran. Returns its id. */
  record(action: HistoryCoordinatorAction): string;
  undo(): Promise<HistoryCoordinatorResult>;
  redo(): Promise<HistoryCoordinatorResult>;
  /** Takes back one action out of order, as a toast with an undo button does. */
  undoAction(id: string): Promise<HistoryCoordinatorResult>;
  remove(id: string): boolean;
  /** The entries, the latest one first. */
  entries(branch?: Direction): readonly HistoryCoordinatorEntry[];
  /** Forgets the steps of one document, or all of them. */
  clear(key?: string): void;
  getActiveKey(): string | null;
  setActive(key: string | null): void;
  getRetainedKeys(): readonly string[];
  matchesEditorId(id: string): boolean;
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

/** A write whose answer decides whether its step stays. */
interface Slot extends PendingReservation {
  state: PendingReservation['state'];
  /** The redo steps from before the write, for as long as nothing else happened. */
  frozen: readonly Item[] | null;
  readonly epoch: number;
  /** Settles with the answer, or once nobody knows. */
  readonly settled: PromiseWithResolvers<void>;
}
interface Item {
  entry: HistoryCoordinatorEntry;
  /** Goes up with every new step, and stays when the step is undone and redone. */
  readonly seq: number;
  /** Settles when the history forgets the step. Whatever still runs for it then has no say. */
  readonly gone: PromiseWithResolvers<'gone'>;
  isGone: boolean;
  action?: HistoryCoordinatorAction;
  readonly slot?: Slot;
  footprint?: Footprint;
  readonly timeoutMs?: number;
  /** The first step of the editor that belongs to this entry. */
  readonly first?: string | undefined;
  /** The last one, which is known once an undo starts. */
  last?: string | undefined;
  /** Names the last try, for as long as it has no answer. */
  open?: symbol | undefined;
}
interface Scope {
  readonly editor: Editor;
  readonly detach: () => void;
}
/** A step that still runs after its time was over. No other step runs before it is known what it did. */
interface Late {
  readonly item: Item;
  readonly direction: Direction;
  /** The id that somebody asked for, when it was not the step on top. */
  readonly name: string | undefined;
  readonly settled: Promise<ReplayOutcome>;
}
const outcomeOf = (raw: Outcome): ReplayOutcome => {
  if (raw === false || raw === 'blocked' || typeof raw === 'object') {
    return 'blocked';
  }
  return raw === 'skipped' ? raw : 'applied';
};

/** One undo order for several editors and for what happens around them. */
export function createHistoryCoordinator({
  id,
  maxDepth = 200,
  maxRetainedEditors = 24,
  ensureMounted,
  onStep,
  now = Date.now,
  isOnline = () => true,
  timeoutMs = 10_000,
}: HistoryCoordinatorOptions = {}): HistoryCoordinator {
  const scopes = new Map<string, Scope>();
  const retained = new Map<string, string>();
  const stacks: Record<Direction, Item[]> = { undo: [], redo: [] };
  const { tell, subscribe, clear } = createSignal();
  let active: string | null = null;
  let serial = 0;
  let steps = 0;
  /** Goes up with everything that ends the redo steps. */
  let epoch = 0;
  let isBusy = false;
  let late: Late | null = null;
  const nextId = (kind: string) => `${kind}-${(serial += 1)}`;
  const stepsIn = ({ key = '' }: Pick<HistoryCoordinatorEntry, 'key'>) => {
    const scope = scopes.get(key);
    const saved = scope ? historyOf(scope.editor)?.save() : retained.get(key);
    return saved ? stepsOf(saved) : { undo: [], redo: [] };
  };
  /** Whether an entry has nothing left to undo or redo. Its first step can be gone when there were too many. */
  const isOver = ({ entry, first = '', last = '' }: Item, to: Direction) => {
    if (entry.kind === 'action') return true;
    const { undo, redo } = stepsIn(entry);
    return to === 'undo'
      ? !undo.length || redo.includes(first)
      : !redo.length || undo.includes(last);
  };
  const make = (entry: HistoryCoordinatorEntry, more: Partial<Item>): Item => ({
    entry,
    seq: (steps += 1),
    gone: Promise.withResolvers(),
    isGone: false,
    ...more,
  });
  /** Puts a step on top, or below the ones that came after `last`. */
  const push = (direction: Direction, item: Item, last = Infinity) => {
    const stack = stacks[direction];
    const at = stack.findIndex(({ seq }) => seq > last);
    stack.splice(at === -1 ? stack.length : at, 0, item);
    const [oldest] = stack;
    if (stack.length > maxDepth) drop((each) => each === oldest);
  };
  /** Ends the redo steps, because something new happened. */
  const fork = (): readonly Item[] => {
    const { redo } = stacks;
    epoch += 1;
    stacks.redo = [];
    return redo;
  };
  /** Ends the step of every editor, so that none goes on after something else happened. */
  const seal = () => {
    for (const { editor } of scopes.values()) historyOf(editor)?.boundary();
  };
  /** Forgets steps for good, also those that a refused write would bring back. */
  const drop = (isOut: (item: Item) => boolean) => {
    const keep = (items: readonly Item[]) => {
      const out = new Set(items.filter(isOut));
      for (const item of out) {
        const { slot } = item;
        item.isGone = true;
        if (slot && slot.state !== 'accepted') slot.state = 'removed';
        if (slot) slot.frozen = null;
        slot?.settled.resolve();
        item.gone.resolve('gone');
      }
      return items.filter((item) => !out.has(item));
    };
    for (const direction of ['undo', 'redo'] as const) {
      stacks[direction] = keep(stacks[direction]);
    }
    for (const { slot } of stacks.undo) {
      if (slot?.frozen) slot.frozen = keep(slot.frozen);
    }
  };
  /** Whether the latest thing that happened is an edit of this editor. */
  const isLast = (key: string) => {
    const top = stacks.undo.at(-1)?.entry;
    return top?.kind === 'editor' && top.key === key;
  };
  /** Adds steps of an editor to the timeline, from the `first` one on. Edits that follow each other are one entry. */
  const note = (key: string, first: string | undefined, label?: string) => {
    fork();
    if (isLast(key)) return;
    const entry: HistoryCoordinatorEntry = {
      id: nextId('editor'),
      kind: 'editor',
      key,
      ...(label !== undefined && { label }),
      timestamp: now(),
    };
    push('undo', make(entry, { first }));
    for (const [other, { editor }] of scopes) {
      if (other !== key) historyOf(editor)?.boundary();
    }
  };

  /** What comes first: the answer, the end of the step, or the end of the time. */
  const within = async <T>(
    item: Item,
    work: Promise<T>
  ): Promise<T | 'gone' | 'late'> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), item.timeoutMs ?? timeoutMs);
    });
    try {
      return await Promise.race([work, item.gone.promise, end]);
    } finally {
      clearTimeout(timer);
    }
  };
  /** Where the timeline was when a step started, and how somebody asked for the step. */
  type Start = Readonly<{
    from: number;
    last: number;
    isTop: boolean;
    name?: string;
  }>;
  /** `rest` says what happens to the steps below: they follow, or this one is all for now. */
  type Turn = Readonly<{
    status: HistoryCoordinatorResult['status'];
    rest?: 'stay';
  }>;
  const take = (item: Item, direction: Direction) => {
    stacks[direction] = stacks[direction].filter((each) => each !== item);
  };
  /**
   * Moves a step that ran to the other side. Something new meanwhile ends what redo could bring back, and a redone step
   * goes below what is new.
   */
  const move = (
    item: Item,
    direction: Direction,
    { from, isTop, last }: Start
  ) => {
    const back = direction === 'undo' ? 'redo' : 'undo';
    if (isOver(item, direction)) take(item, direction);
    const isBack =
      isTop &&
      !item.isGone &&
      (item.entry.kind === 'action' || !isOver(item, back)) &&
      (back === 'undo' || epoch === from);
    if (isBack && !stacks[back].includes(item)) push(back, item, last);
  };
  /** Forgets the older steps that need what `item` could not take back, and the redo steps that build on it. */
  const taint = (item: Item) => {
    const lost = new Set(item.footprint?.write);
    if (!lost.size) return;
    const lists = [
      ['undo', stacks.undo.filter(({ seq }) => seq < item.seq).reverse()],
      ['redo', stacks.redo.filter(({ seq }) => seq > item.seq).reverse()],
    ] as const;
    for (const [direction, items] of lists) {
      for (const each of items) {
        const { entry, footprint } = each;
        if (!footprint?.read.some((key) => lost.has(key))) continue;
        for (const key of footprint.write) lost.add(key);
        drop((other) => other === each);
        onStep?.({ direction, entry, status: 'skipped' });
      }
    }
  };
  /** Puts a step where it belongs, once it is known what it did after nobody waited for it any more. */
  const land = (
    item: Item,
    direction: Direction,
    start: Start,
    status: ReplayOutcome
  ): ReplayOutcome => {
    if (item.isGone) return 'skipped';
    if (status === 'blocked') return status;
    if (status === 'applied') move(item, direction, start);
    else {
      taint(item);
      take(item, direction);
    }
    onStep?.({ direction, entry: item.entry, status });
    tell();
    return status;
  };
  /** Waits for the answer to a try that has none, for as long as there is no other try. */
  const follow = (
    item: Item,
    direction: Direction,
    start: Start,
    raw: Outcome
  ): ReplayOutcome => {
    if (typeof raw === 'object' && !item.isGone) {
      const open = Symbol(direction);
      item.open = open;
      const end = (status: ReplayOutcome) => {
        if (item.open !== open) return;
        item.open = undefined;
        land(item, direction, start, status);
      };
      raw.settled.then(end, () => end('blocked'));
    }
    return outcomeOf(raw);
  };
  /** Keeps the step in its place until it is known what it did. */
  const reconcile = (
    item: Item,
    direction: Direction,
    start: Start,
    work: Promise<Outcome>
  ) => {
    const settled = work
      .then(
        (raw) => follow(item, direction, start, raw),
        () => 'blocked' as const
      )
      .then((status) => {
        if (late?.settled === settled) late = null;
        return land(item, direction, start, status);
      });
    late = { item, direction, name: start.name, settled };
  };
  /** Waits for a step that is late. Null when the next one can run. */
  const waitForLate = async (
    direction: Direction,
    name?: string
  ): Promise<HistoryCoordinatorResult | null> => {
    if (!late || late.item.isGone) return null;
    const { item, settled, ...asked } = late;
    const status = await within(item, settled);
    const { entry } = item;
    if (status === 'late') return { status: 'blocked', entry };
    // Whoever asks for the same step again gets what the first try did.
    const isSame = asked.direction === direction && asked.name === name;
    return isSame && status === 'applied' ? { status, entry } : null;
  };
  const runAction = async (
    item: Item,
    direction: Direction,
    start: Start
  ): Promise<Turn> => {
    const { slot } = item;
    item.open = undefined;
    if (slot?.state === 'pending') await within(item, slot.settled.promise);
    if (item.isGone || slot?.state === 'rejected') {
      return { status: 'skipped', rest: 'stay' };
    }
    if (slot && slot.state !== 'accepted') return { status: 'blocked' };
    if (item.action?.offline && !isOnline()) {
      if (item.action.offline === 'block') return { status: 'blocked' };
      taint(item);
      return { status: 'skipped' };
    }
    const stop = new AbortController();
    const run = async () => item.action?.[direction]({ signal: stop.signal });
    const work = run();
    try {
      const outcome = await within(item, work);
      if (outcome === 'late') {
        reconcile(item, direction, start, work);
        stop.abort();
        return { status: 'blocked' };
      }
      if (outcome === 'gone') {
        stop.abort();
        return { status: 'skipped', rest: 'stay' };
      }
      const status = follow(item, direction, start, outcome);
      if (status === 'skipped') taint(item);
      return { status };
    } catch {
      return { status: item.isGone ? 'skipped' : 'failed', rest: 'stay' };
    }
  };
  /** Undoes or redoes one step of an editor. Null when none of its steps belong to the entry any more. */
  const runEditor = async (
    item: Item,
    direction: Direction
  ): Promise<Turn | null> => {
    const { entry } = item;
    const { key = '' } = entry;
    if (isOver(item, direction)) return null;
    if (direction === 'undo' && !stacks.redo.includes(item)) {
      item.last = stepsIn(entry).undo.at(-1);
    }
    if (!scopes.has(key) || (active !== null && active !== key)) {
      const ready = await ensureMounted?.(key, { direction, entry });
      if (ready === 'revealed') return { status: ready };
      if (!ready || item.isGone) return { status: 'blocked' };
    }
    const history =
      scopes.get(key) && historyOf((scopes.get(key) as Scope).editor);
    return { status: history?.[direction]().ok ? 'applied' : 'blocked' };
  };
  const guarded = async (
    run: () => Promise<HistoryCoordinatorResult>
  ): Promise<HistoryCoordinatorResult> => {
    if (isBusy) return { status: 'busy' };
    isBusy = true;
    try {
      return await run();
    } finally {
      isBusy = false;
      tell();
    }
  };
  /** A step of the other side that has no answer yet. It can still come over, so nothing on this side runs before it. */
  const waitForOther = (
    direction: Direction
  ): HistoryCoordinatorResult | null => {
    const other = stacks[direction === 'undo' ? 'redo' : 'undo'];
    // When this side is empty, a new step can be on top of the open one, which then stays where it is.
    const item = stacks[direction].length
      ? other.findLast(({ open }) => open)
      : other.at(-1);
    return item?.open ? { status: 'blocked', entry: item.entry } : null;
  };
  const turn = (direction: Direction) =>
    guarded(async () => {
      const before = (await waitForLate(direction)) ?? waitForOther(direction);
      if (before) return before;
      for (;;) {
        const item = stacks[direction].at(-1);
        if (!item) return { status: 'empty' };
        const { entry } = item;
        const start = { from: epoch, last: steps, isTop: true };
        const run = entry.kind === 'action' ? runAction : runEditor;
        const { status, rest } = (await run(item, direction, start)) ?? {
          status: null,
        };
        if (status) onStep?.({ direction, entry, status });
        if (status === null || status === 'skipped') {
          take(item, direction);
          if (status && rest) return { status, entry };
          continue;
        }
        if (status === 'applied') move(item, direction, start);
        return { status, entry };
      }
    });
  const canTurn = (direction: Direction) => {
    const item = stacks[direction].at(-1);
    if (!item) return false;
    const { kind, key = '' } = item.entry;
    if (kind === 'action') return true;
    const isHere = scopes.has(key) && (active === null || active === key);
    return (
      isHere || (!!ensureMounted && (scopes.has(key) || retained.has(key)))
    );
  };

  const coordinator: HistoryCoordinator = {
    id,
    canUndo: () => canTurn('undo'),
    canRedo: () => canTurn('redo'),
    attach(key, editor, { label, preserve } = {}) {
      scopes.get(key)?.detach();
      const history = historyOf(editor);
      if (!history) throw new Error('This editor keeps no undo steps');
      const saved = retained.get(key);
      retained.delete(key);
      if (saved) {
        try {
          history.restore(saved);
        } catch {
          // The document changed while it was closed, so its steps no longer fit.
          drop((item) => item.entry.key === key);
        }
      }
      history.route = coordinator;
      const stop = sessionOf(editor).subscribe(({ change }) => {
        const isEdit = change.steps.some((step) => step.kind !== 'selection');
        if (change.origin !== 'user' || !isEdit) return;
        // After anything else, an edit starts a step that has its name. One outside of the history has no step.
        if (stacks.redo.length || !isLast(key)) {
          if (!stepsIn({ key }).undo.includes(change.id)) return;
          note(key, change.id, label);
        } else epoch += 1;
        tell();
      });
      const scope: Scope = {
        editor,
        detach: () => {
          if (scopes.get(key) !== scope) return;
          stop();
          history.route = null;
          scopes.delete(key);
          if (active === key) active = scopes.keys().next().value ?? null;
          if (preserve && (history.canUndo || history.canRedo)) {
            retained.set(key, history.save());
            for (const oldest of retained.keys()) {
              if (retained.size <= maxRetainedEditors) break;
              retained.delete(oldest);
              drop((item) => item.entry.key === oldest);
            }
          } else {
            drop(({ entry }) => entry.kind === 'editor' && entry.key === key);
          }
          tell();
        },
      };
      scopes.set(key, scope);
      active = key;
      const isKnown = stacks.undo.some(({ entry }) => entry.key === key);
      if (history.canUndo && !isKnown) {
        note(key, stepsIn({ key }).undo[0], label);
      }
      tell();
      return scope.detach;
    },
    record(action) {
      const top = stacks.undo.at(-1);
      const { mergeKey, mergeWindowMs = 500, scopeKey, label } = action;
      const { footprint } = action;
      fork();
      const timestamp = now();
      const isSame =
        mergeKey !== undefined &&
        top?.action?.mergeKey === mergeKey &&
        late?.item !== top &&
        !top.open &&
        top.action.scopeKey === scopeKey &&
        timestamp - top.entry.timestamp <= mergeWindowMs;
      const entry: HistoryCoordinatorEntry = {
        id: isSame ? top.entry.id : (action.id ?? nextId('action')),
        kind: 'action',
        ...(typeof scopeKey === 'string' && { key: scopeKey }),
        ...(label !== undefined && { label }),
        timestamp,
      };
      if (isSame && top.action) {
        const first = top.action;
        top.action = { ...action, undo: (context) => first.undo(context) };
        top.entry = entry;
        const { read = [], write = [] } = top.footprint ?? {};
        if (footprint) {
          top.footprint = {
            read: [...read, ...footprint.read],
            write: [...write, ...footprint.write],
          };
        }
      } else {
        seal();
        push('undo', make(entry, { action, ...(footprint && { footprint }) }));
      }
      tell();
      return entry.id;
    },
    reserve(scope, requestId, options = {}) {
      const known = [...stacks.undo, ...stacks.redo].find(
        ({ slot }) => slot?.id === requestId
      );
      if (known?.slot) return known.slot;
      const { footprint, label, offline } = options;
      seal();
      const frozen = fork();
      const settle = (state: Slot['state'], run?: () => void) => {
        if (slot.state !== 'pending' && slot.state !== 'unknown') return;
        slot.state = state;
        run?.();
        slot.frozen = null;
        slot.settled.resolve();
        tell();
      };
      const slot: Slot = {
        id: requestId,
        state: 'pending',
        frozen,
        epoch,
        settled: Promise.withResolvers(),
        accept: (inverse: PendingInverse) =>
          settle('accepted', () => {
            item.action = {
              undo: (context) => inverse.undo(context as ReplayContext),
              redo: (context) => inverse.redo(context as ReplayContext),
              ...(offline && { offline }),
            };
            item.footprint = inverse.footprint ?? item.footprint;
          }),
        reject: () =>
          settle('rejected', () => {
            stacks.undo = stacks.undo.filter((each) => each !== item);
            if (slot.epoch === epoch && slot.frozen) {
              stacks.redo = [...slot.frozen];
            }
          }),
        unknown: () => settle('unknown'),
      };
      const entry: HistoryCoordinatorEntry = {
        id: requestId,
        kind: 'action',
        ...(scope !== null && { key: scope }),
        ...(label !== undefined && { label }),
        timestamp: now(),
      };
      const isPair = footprint && 'read' in footprint;
      const item = make(entry, {
        slot,
        footprint: isPair
          ? footprint
          : { read: footprint ?? [], write: footprint ?? [] },
        ...(options.timeoutMs !== undefined && {
          timeoutMs: options.timeoutMs,
        }),
      });
      push('undo', item);
      tell();
      return slot;
    },
    undo: () => turn('undo'),
    redo: () => turn('redo'),
    undoAction: (name) =>
      guarded(async () => {
        const before =
          (await waitForLate('undo', name)) ?? waitForOther('undo');
        if (before) return before;
        const item = stacks.undo.find(({ entry }) => entry.id === name);
        if (!item || (!item.action && !item.slot)) return { status: 'empty' };
        const isTop = stacks.undo.at(-1) === item;
        const start = { from: epoch, last: steps, isTop, name };
        const { status } = await runAction(item, 'undo', start);
        if (status === 'applied') move(item, 'undo', start);
        if (status === 'skipped') take(item, 'undo');
        return { status, entry: item.entry };
      }),
    remove(name) {
      const isThere = [...stacks.undo, ...stacks.redo].some(
        ({ entry }) => entry.id === name
      );
      drop(({ entry }) => entry.id === name);
      if (isThere) {
        seal();
        tell();
      }
      return isThere;
    },
    entries: (branch = 'undo') =>
      stacks[branch].map(({ entry }) => entry).reverse(),
    clear(key) {
      drop(({ entry }) => key === undefined || entry.key === key);
      if (key === undefined) retained.clear();
      else retained.delete(key);
      for (const [name, { editor }] of scopes) {
        if (key === undefined || name === key) historyOf(editor)?.clear();
      }
      tell();
    },
    getActiveKey: () => active,
    setActive(key) {
      active = key;
      tell();
    },
    getRetainedKeys: () => [...retained.keys()],
    matchesEditorId: (name) =>
      id === name ||
      [...scopes].some(
        ([key, { editor }]) => key === name || editor.id === name
      ),
    subscribe,
    destroy() {
      clear();
      for (const { detach } of [...scopes.values()]) detach();
      retained.clear();
      drop(() => true);
    },
  };
  return coordinator;
}
