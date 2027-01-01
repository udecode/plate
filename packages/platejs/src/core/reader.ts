import type {
  CapabilitySlot,
  DocumentSession,
  EditorState,
} from '../kernel/model';
import type { Editor } from './editor';
import type { EditorHistory } from './history';
import type { MountedHost } from './mounted';
import type { CompiledPlugins } from './plugin';
import type { EditorSchema } from './schema';
import type { StateStore } from './stores';

/** Anything the state of an editor can be read from. */
export type Reader = EditorState | Readonly<{ state: EditorState }>;

/** What the plugins of one editor share. It stays the same object when the plugins change. */
export interface PluginHost {
  compiled: CompiledPlugins;
  schema?: () => EditorSchema;
  /** The last export as JSON. There is one, since each holds the text of the whole document. */
  serialized?: { value: object; children: string; document?: string };
  readonly stores: Map<string, StateStore<object>>;
  /** Null in a program that runs without an editor, as in a room on a server. */
  editor: Editor | null;
  session: DocumentSession | null;
  history: EditorHistory | null;
  readonly mounted: Set<MountedHost>;
  /** Mounts the plugins, once. Null after the editor is destroyed. */
  start: (() => void) | null;
  /** Opens a detached, history-free peer editor for the same plugin input without statically importing `openEditor`. */
  openDetached: ((userId: string) => Editor) | null;
  /** True while `editor.can` runs a dry-run probe. */
  isDry: boolean;
}
export const createHost = (compiled: CompiledPlugins): PluginHost => ({
  compiled,
  stores: new Map(),
  editor: null,
  session: null,
  history: null,
  mounted: new Set(),
  start: null,
  openDetached: null,
  isDry: false,
});
const KEY =
  /*#__PURE__*/
  Symbol('platejs.plugins');
export const hostSlot = (host: PluginHost): CapabilitySlot<PluginHost> => ({
  key: KEY,
  initial: () => host,
  reduce: (previous) => previous,
});

/** Extracts the `EditorState` snapshot from an editor, transaction, or state value. */
export const stateOf = (reader: Reader): EditorState =>
  'field' in reader ? reader : reader.state;
export const hostOf = (reader: Reader): PluginHost =>
  stateOf(reader).field({ key: KEY } as CapabilitySlot<PluginHost>);
export const compiledOf = (reader: Reader): CompiledPlugins =>
  hostOf(reader).compiled;
/** The editor that a state or a transaction belongs to. */
export function editorOf(reader: Reader): Editor {
  const { editor } = hostOf(reader);
  if (!editor) throw new Error('This document has no editor');
  return editor;
}
/** The kernel session of an editor. Sync and review connect to it. */
export const sessionOf = (editor: Editor): DocumentSession =>
  hostOf(editor).session as DocumentSession;
/** The undo history of an editor, or null when it has none. */
export const historyOf = (editor: Editor): EditorHistory | null =>
  hostOf(editor).history;

/** The names of the steps in a saved history, the latest one last. A step keeps its name through undo and redo. */
export function stepsOf(
  saved: string
): Readonly<Record<'undo' | 'redo', readonly string[]>> {
  const { undo, redo } = JSON.parse(saved) as Record<
    'undo' | 'redo',
    Array<{ id: string }>
  >;
  return { undo: undo.map(({ id }) => id), redo: redo.map(({ id }) => id) };
}
