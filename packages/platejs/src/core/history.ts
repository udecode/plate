import {
  attachHistory,
  type DocumentSession,
  type History,
} from '../kernel/model';
import { createSignal } from './signal';

/** Options configuring undo stack depth, typing batching delay, and saved state. */
export interface HistoryOptions {
  /** How many undo steps are kept. */
  readonly limit?: number;
  /** Milliseconds of rest after which typing starts a new undo step. */
  readonly delay?: number;
  /** What `save` returned for the same document. */
  readonly saved?: string;
  readonly now?: () => number;
}
/** What undo runs when it is not only about one editor, such as a coordinator. */
interface HistoryRoute {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): unknown;
  redo(): unknown;
  subscribe(listener: () => void): () => void;
}
/** The undo history of one editor. It stays the same when the document goes into a room. */
export interface EditorHistory extends Omit<History, 'detach'> {
  /** Runs in place of this history when a view or a toolbar asks for undo. */
  route: HistoryRoute | null;
  /** Undo or redo as a person asks for it, by the route when there is one. */
  turn(step: 'undo' | 'redo'): void;
  /** Takes the edits of a saved history in, after the document that they belong to is back. */
  restore(saved: string): void;
  /** Runs before each update, so that edits after a rest start a new step. */
  rest(): void;
  /** Calls the listener after an edit, an undo or a redo, and after the steps were cleared or restored. */
  subscribe(listener: () => void): () => void;
  detach(): void;
}

/** Keeps the undo steps of a session. Edits are recorded once, by the kernel. */
export function openHistory(
  session: DocumentSession,
  { limit = 200, delay = 500, saved, now = Date.now }: HistoryOptions = {}
): EditorHistory {
  const open = (text?: string) =>
    attachHistory(session, {
      limit,
      ...(text !== undefined && { saved: text }),
    });
  let inner = open(saved);
  let last = -Infinity;
  let route: HistoryRoute | null = null;
  const { tell, subscribe, clear } = createSignal();
  const stop = session.subscribe(({ change }) => {
    if (change.origin === 'user') last = now();
    tell();
  });
  const history: EditorHistory = {
    get route() {
      return route;
    },
    set route(next) {
      route = next;
      tell();
    },
    get canUndo() {
      return inner.canUndo;
    },
    get canRedo() {
      return inner.canRedo;
    },
    undo: () => inner.undo(),
    redo: () => inner.redo(),
    revert: (changeId) => inner.revert(changeId),
    boundary: () => inner.boundary(),
    save: () => inner.save(),
    turn: (step) => void (route ?? history)[step](),
    clear() {
      inner.clear();
      tell();
    },
    restore(text) {
      const next = open(text);
      inner.detach();
      inner = next;
      tell();
    },
    rest() {
      if (now() - last >= delay) inner.boundary();
    },
    subscribe,
    detach() {
      stop();
      clear();
      inner.detach();
    },
  };
  return history;
}
