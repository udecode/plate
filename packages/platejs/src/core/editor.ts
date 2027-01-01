import { openSession } from '../kernel/model';
import { markdownReadFacet } from './ai-ports';
import type { Plugin } from './facet';
import { historyFacet, type HistorySettings, lifecycleFacet } from './facets';
import { openHistory } from './history';
import { type CompiledPlugins, compilePlugins } from './plugin';
import { programOf } from './program';
import { createHost, historyOf, hostOf, sessionOf } from './reader';
import { rootsReplace } from './records';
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

/** Format of `initialValue` or `setContent` input. */
export type ContentType = 'json' | 'markdown';
type InitialContent = DocumentJSON | readonly NodeJSON[] | string;

/** Configuration options accepted by `createEditor`. */
export interface EditorOptions {
  readonly id?: string | undefined;
  readonly plugins?: readonly Plugin[] | undefined;
  readonly initialValue?: InitialContent | undefined;
  /** How to interpret `initialValue`. Defaults to `'json'`; pass `'markdown'` with `MarkdownPlugin` for Markdown strings. */
  readonly contentType?: ContentType | undefined;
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
  /** Detaches all mounted DOM views without destroying the editor, document, history, or plugins. */
  unmount(): void;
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
function parseContent(
  compiled: CompiledPlugins,
  target: Editor | readonly Plugin[],
  value: EditorOptions['initialValue'],
  contentType?: ContentType
): DocumentJSON {
  const raw =
    contentType === 'markdown'
      ? compiled.getFacet(markdownReadFacet)[0]?.parseDocument?.(target, value)
      : typeof value === 'string'
        ? undefined
        : (value ?? [EMPTY]);
  if (!raw) {
    throw new TypeError('MarkdownPlugin / contentType: "markdown"');
  }
  return 'children' in raw ? raw : { children: raw };
}

/**
 * Makes an editor whose plugins are not mounted yet. React can throw away what a render made without a word, and
 * nothing would clean up after a plugin then.
 */
export function openEditor(options: EditorOptions = {}): Editor {
  const { plugins = [], initialValue, contentType } = options;
  const { userId = 'local', id = `editor-${(count += 1)}` } = options;
  const compiled = compilePlugins(plugins);
  const initial = parseContent(compiled, plugins, initialValue, contentType);
  const host = createHost(compiled);
  const session = openSession(
    programOf(host),
    initial,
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
  const updateResult: Editor['updateResult'] = (run, meta) => {
    const nextMeta: UpdateMeta = { ...meta };
    return session.update((tx) => {
      ACTIVE_UPDATE_META.set(tx, nextMeta);
      try {
        return run(tx);
      } finally {
        ACTIVE_UPDATE_META.delete(tx);
      }
    }, nextMeta);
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
      const result = updateResult(run, meta);
      return result.status === 'committed' ? result.receipt : null;
    },
    updateResult,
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
    unmount() {
      host.mounted.forEach((mounted) => mounted.destroy());
    },
    destroy() {
      editor.unmount();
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

/** Options configuring `setContent`. */
export interface SetContentOptions {
  readonly contentType?: ContentType | undefined;
  readonly root?: string | undefined;
}
/** Replaces the document (or a named root) with JSON nodes or Markdown text. */
export function setContent<T extends ContentType = 'json'>(
  editor: Editor,
  content: T extends 'markdown' ? string : DocumentJSON | readonly NodeJSON[],
  options?: SetContentOptions & Readonly<{ contentType?: T }>
): Receipt | null {
  const { contentType, root } = options ?? {};
  const nextDoc = parseContent(editor.plugins, editor, content, contentType);
  return editor.update((tx) => {
    rootsReplace(tx, root, nextDoc.children);
    if (!root && nextDoc.meta) tx.step({ kind: 'meta', value: nextDoc.meta });
  });
}
/** Gives an editor other plugins. The document, its history and the state of the plugins stay. */
export const setPlugins = (editor: Editor, plugins: readonly Plugin[]): void =>
  editor.configure(plugins);
