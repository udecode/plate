import { openSession } from '../kernel/model';
import type { Plugin } from './facet';
import { historyFacet, type HistorySettings, lifecycleFacet } from './facets';
import { openHistory } from './history';
import { type CompiledPlugins, compilePlugins } from './plugin';
import { programOf } from './program';
import { createHost, historyOf, hostOf, sessionOf } from './reader';
import { createSignal } from './signal';
import type {
  Doc,
  DocumentJSON,
  EditorState,
  NodeJSON,
  Receipt,
  Result,
  Selection,
  Transaction,
  UpdateMeta,
} from './types';
import { EMPTY } from './verbs';

/** Configuration options accepted by `createEditor`. */
export interface EditorOptions {
  readonly id?: string | undefined;
  readonly plugins?: readonly Plugin[] | undefined;
  readonly initialValue?: DocumentJSON | readonly NodeJSON[] | undefined;
  readonly initialSelection?: Selection | null | undefined;
  /** Names this writer in a document that others can write to. */
  readonly userId?: string | undefined;
  /** Stops input. Code can still update the document. */
  readonly readOnly?: boolean | undefined;
  /** False keeps no undo steps. */
  readonly history?:
    | false
    | (HistorySettings & Readonly<{ saved?: string; now?: () => number }>)
    | undefined;
}
/** Live Plate editor instance owning document state, plugins, selection, and transactions. */
export interface Editor {
  readonly id: string;
  readonly userId: string;
  readonly state: EditorState;
  readonly doc: Doc;
  readonly selection: Selection | null;
  readonly plugins: CompiledPlugins;
  /** Stops input. Code can still update the document. */
  readOnly: boolean;
  /** Runs an edit. The result is null when nothing changed, or when the document refused the edit. */
  update(run: (tx: Transaction) => unknown, meta?: UpdateMeta): Receipt | null;
  /** Runs an edit and tells what came of it, with the reason when the document refused it. */
  updateResult<T>(run: (tx: Transaction) => T, meta?: UpdateMeta): Result<T>;
  /** Whether the document would take an edit. It does not change anything. */
  can(run: (tx: Transaction) => void): boolean;
  subscribe(listener: (receipt: Receipt) => void): () => void;
  /** Calls the listener when plugins or `readOnly` change, and when `refresh` runs. */
  readonly onConfigure: (listener: () => void) => () => void;
  /** Draws again. Call it when something outside of the document changes how it looks. */
  refresh(): void;
  configure(plugins: readonly Plugin[]): void;
  destroy(): void;
}
export { historyOf, sessionOf };

/** Mounts the plugins of an editor that `openEditor` made. */
export const startEditor = (editor: Editor): void => hostOf(editor).start?.();

const ACTIVE_UPDATE_META = new WeakMap<Transaction, { save?: boolean }>();

/** Marks the active transaction so undo history does not record it or clear redo. */
export const skipHistory = (tx: Transaction): void => {
  const meta = ACTIVE_UPDATE_META.get(tx);
  if (meta) meta.save = false;
};

let count = 0;

/** Makes an editor. It needs no page, so it runs on a server as well. */
export function createEditor(options?: EditorOptions): Editor {
  const editor = openEditor(options);
  startEditor(editor);
  return editor;
}
/**
 * Makes an editor whose plugins are not mounted yet. React can throw away what a render made without a word, and
 * nothing would clean up after a plugin then.
 */
export function openEditor(options: EditorOptions = {}): Editor {
  const { plugins = [], initialValue: value = [EMPTY] } = options;
  const { userId = 'local', id = `editor-${(count += 1)}` } = options;
  const host = createHost(compilePlugins(plugins));
  const session = openSession(
    programOf(host),
    'children' in value ? value : { children: value },
    userId,
    options.initialSelection ?? null
  );
  host.session = session;
  host.openDetached = (writer) =>
    openEditor({
      plugins: host.compiled.input,
      userId: writer,
      history: false,
    });
  if (
    options.history !== false &&
    host.compiled.options.get('history')?.enabled !== false
  ) {
    host.history = openHistory(session, {
      ...host.compiled.getFacet(historyFacet),
      ...options.history,
    });
  }
  let readOnly = options.readOnly ?? false;
  /** Null until the plugins are mounted. */
  let cleanups: Array<() => void> | null = null;
  const { tell: refresh, subscribe: onConfigure, clear } = createSignal();
  host.start = () => {
    if (cleanups) return;
    const mine: Array<() => void> = [];
    cleanups = mine;
    for (const { mount } of host.compiled.getFacet(lifecycleFacet)) {
      const clean = mount?.({ editor });
      if (clean) mine.push(clean);
      // A plugin can destroy the editor or give it other plugins while it mounts.
      if (cleanups !== mine) {
        clean?.();
        return;
      }
    }
  };
  /** Whether plugins were mounted. */
  const stop = () => {
    const last = cleanups;
    cleanups = null;
    for (const clean of last?.reverse() ?? []) clean();
    return !!last;
  };
  const editor: Editor = {
    id,
    userId,
    get state() {
      return session.state;
    },
    get doc() {
      return session.state.doc;
    },
    get selection() {
      return session.state.selection;
    },
    get plugins() {
      return host.compiled;
    },
    get readOnly() {
      return readOnly;
    },
    set readOnly(next) {
      if (next === readOnly) return;
      readOnly = next;
      refresh();
    },
    update(run, meta) {
      const nextMeta: UpdateMeta = meta ? { ...meta } : {};
      const result = session.update((tx) => {
        ACTIVE_UPDATE_META.set(tx, nextMeta);
        try {
          return run(tx);
        } finally {
          ACTIVE_UPDATE_META.delete(tx);
        }
      }, nextMeta);
      return result.status === 'committed' ? result.receipt : null;
    },
    updateResult(run, meta) {
      const nextMeta: UpdateMeta = meta ? { ...meta } : {};
      return session.update((tx) => {
        ACTIVE_UPDATE_META.set(tx, nextMeta);
        try {
          return run(tx);
        } finally {
          ACTIVE_UPDATE_META.delete(tx);
        }
      }, nextMeta);
    },
    can: (run) => {
      const prev = host.isDry;
      host.isDry = true;
      try {
        return session.can(run);
      } finally {
        host.isDry = prev;
      }
    },
    subscribe: (listener) => session.subscribe(listener),
    onConfigure,
    refresh,
    configure(next) {
      const before = host.compiled;
      host.compiled = compilePlugins(next);
      try {
        session.reconfigure(programOf(host));
      } catch (error) {
        host.compiled = before;
        throw error;
      }
      if (stop()) host.start?.();
      refresh();
    },
    destroy() {
      host.start = null;
      delete host.serialized;
      stop();
      clear();
      host.history?.detach();
      session.destroy();
    },
  };
  host.editor = editor;
  return editor;
}
/** Gives an editor other plugins. The document, its history and the state of the plugins stay. */
export const setPlugins = (editor: Editor, plugins: readonly Plugin[]): void =>
  editor.configure(plugins);
