import type { Editor } from '../core/editor';
import { historyOf, sessionOf, stepsOf } from '../core/reader';
import { createSignal } from '../core/signal';

type Direction = 'undo' | 'redo';
type Outcome = 'applied' | 'blocked' | 'skipped' | boolean | void;
/** Something outside of an editor that undo takes back, such as archiving a page. */
export interface HistoryCoordinatorAction {
  readonly id?: string;
  readonly label?: string;
  /** Joins this action with the one before it when both have the same key and come close to each other. */
  readonly mergeKey?: string;
  readonly mergeWindowMs?: number;
  /** The document it belongs to. */
  readonly scopeKey?: string | null;
  undo(): Outcome | Promise<Outcome>;
  redo(): Outcome | Promise<Outcome>;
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
  /** `revealed` means that another page opens first, and undo has to run again there. */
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
}
/** Coordinates unified undo and redo across multiple editors and recorded actions. */
export interface HistoryCoordinator {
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

interface Item {
  entry: HistoryCoordinatorEntry;
  action?: HistoryCoordinatorAction;
  /** The first step of the editor that belongs to this entry. */
  readonly first?: string | undefined;
  /** The last one, which is known once an undo starts. */
  last?: string | undefined;
}
interface Scope {
  readonly editor: Editor;
  readonly detach: () => void;
}

/** One undo order for several editors and for what happens around them. */
export function createHistoryCoordinator({
  id,
  maxDepth = 200,
  maxRetainedEditors = 24,
  ensureMounted,
  onStep,
  now = Date.now,
}: HistoryCoordinatorOptions = {}): HistoryCoordinator {
  const scopes = new Map<string, Scope>();
  const retained = new Map<string, string>();
  const stacks: Record<Direction, Item[]> = { undo: [], redo: [] };
  const { tell, subscribe, clear } = createSignal();
  let active: string | null = null;
  let serial = 0;
  let isBusy = false;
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
  const push = (direction: Direction, item: Item) => {
    const stack = stacks[direction];
    stack.push(item);
    if (stack.length > maxDepth) stack.shift();
  };
  /** Ends the step of every editor, so that none goes on after something else happened. */
  const seal = () => {
    for (const { editor } of scopes.values()) historyOf(editor)?.boundary();
  };
  const drop = (isGone: (item: Item) => boolean) => {
    for (const direction of ['undo', 'redo'] as const) {
      stacks[direction] = stacks[direction].filter((item) => !isGone(item));
    }
  };
  /** Whether the latest thing that happened is an edit of this editor. */
  const isLast = (key: string) => {
    const top = stacks.undo.at(-1)?.entry;
    return top?.kind === 'editor' && top.key === key;
  };
  /** Adds steps of an editor to the timeline, from the `first` one on. Edits that follow each other are one entry. */
  const note = (key: string, first: string | undefined, label?: string) => {
    stacks.redo = [];
    if (isLast(key)) return;
    const entry: HistoryCoordinatorEntry = {
      id: nextId('editor'),
      kind: 'editor',
      key,
      ...(label !== undefined && { label }),
      timestamp: now(),
    };
    push('undo', { entry, first });
    for (const [other, { editor }] of scopes) {
      if (other !== key) historyOf(editor)?.boundary();
    }
  };

  const runAction = async (
    { action }: Item,
    direction: Direction
  ): Promise<HistoryCoordinatorResult['status']> => {
    try {
      const outcome = await action?.[direction]();
      if (outcome === false || outcome === 'blocked') return 'blocked';
      return outcome === 'skipped' ? 'skipped' : 'applied';
    } catch {
      return 'failed';
    }
  };
  /** Undoes or redoes one step of an editor. Null when none of its steps belong to the entry any more. */
  const runEditor = async (
    item: Item,
    direction: Direction
  ): Promise<HistoryCoordinatorResult['status'] | null> => {
    const { entry } = item;
    const { key = '' } = entry;
    if (isOver(item, direction)) return null;
    if (direction === 'undo' && !stacks.redo.includes(item)) {
      item.last = stepsIn(entry).undo.at(-1);
    }
    if (!scopes.has(key) || (active !== null && active !== key)) {
      const ready = await ensureMounted?.(key, { direction, entry });
      if (ready === 'revealed') return ready;
      if (!ready) return 'blocked';
    }
    const history =
      scopes.get(key) && historyOf((scopes.get(key) as Scope).editor);
    if (!history) return 'blocked';
    return history[direction]().ok ? 'applied' : 'blocked';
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
  const turn = (direction: Direction) =>
    guarded(async () => {
      const back = direction === 'undo' ? 'redo' : 'undo';
      for (;;) {
        const item = stacks[direction].at(-1);
        if (!item) return { status: 'empty' };
        const { entry } = item;
        const take = () => {
          stacks[direction] = stacks[direction].filter((each) => each !== item);
        };
        const isAction = entry.kind === 'action';
        const status = await (isAction ? runAction : runEditor)(
          item,
          direction
        );
        if (status) onStep?.({ direction, entry, status });
        if (status === null || status === 'skipped') {
          take();
          continue;
        }
        if (status === 'applied') {
          if (isOver(item, direction)) take();
          // An edit that a listener made meanwhile leaves nothing to bring back.
          const isBack = isAction || !isOver(item, back);
          if (isBack && !stacks[back].includes(item)) push(back, item);
        }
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
        }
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
      stacks.redo = [];
      const timestamp = now();
      const isSame =
        mergeKey !== undefined &&
        top?.action?.mergeKey === mergeKey &&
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
        top.action = { ...action, undo: () => first.undo() };
        top.entry = entry;
      } else {
        seal();
        push('undo', { entry, action });
      }
      tell();
      return entry.id;
    },
    undo: () => turn('undo'),
    redo: () => turn('redo'),
    undoAction: (name) =>
      guarded(async () => {
        const item = stacks.undo.find(({ entry }) => entry.id === name);
        if (!item?.action) return { status: 'empty' };
        const isTop = stacks.undo.at(-1) === item;
        const status = await runAction(item, 'undo');
        if (status === 'applied' || status === 'skipped') {
          stacks.undo = stacks.undo.filter((each) => each !== item);
          if (isTop && status === 'applied') push('redo', item);
        }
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
