import {
  type ChunkedList,
  getDocMainChunks,
  snapshotDocument,
} from './chunk-list';
import { DESTROYED_DOC_VALUE, DESTROYED_READ_VIEW } from './commit-pipeline';
import { persistedFieldKey, readPersistedStateField } from './persistence';
import type { CompiledPlugins } from './plugin-core';
import { SET_PLUGINS_SYMBOL } from './plugin-core';
import { countWork } from './ports';
import {
  type EditorState,
  type EditorView,
  type Reader,
  type ReadState,
  readStateOf,
} from './read-state';
import type { CompiledSchema } from './schema';
import type { InternalSession } from './session';
import type { EditorSurfaceRuntime } from './surface-runtime';
import type { Descendant, Selection } from './types';

export {
  type EditorState,
  type EditorView,
  type Reader,
  type ReadState,
  readStateOf,
};

/** Creates a frozen `EditorState` snapshot implementing `Reader`. */
export function createEditorState(state: ReadState): EditorState {
  const { editor: _ed, ...clean } = state;
  const frozen: ReadState = Object.freeze(clean);
  return Object.freeze({ ...frozen, '~state': frozen });
}

/** Attaches non-enumerable `~state`, `state`, and plugin-setter properties to an editor surface. */
export function attachSurfaceReaderProps<T extends object>(
  target: T,
  surface: EditorSurfaceRuntime,
  getSession: () => InternalSession | null | undefined,
  getSchema: () => CompiledSchema,
  getPlugins: () => CompiledPlugins,
  onSetPlugins: (next: any) => void,
  useChunks = false,
  getSelection?: () => Selection | null,
  findNodeEntry?: ReadState['findNodeEntry']
): T & Reader & { readonly state: EditorState } {
  const getField = <F = unknown>(field: {
    readonly collab?: string;
    readonly initial: () => F;
    readonly key?: string;
    readonly persist?: {
      readonly decode?: (raw: unknown) => F;
      readonly encode?: (value: F) => unknown;
    };
  }): F => {
    if (surface.isDestroyed()) return field.initial();
    const key = persistedFieldKey(field);
    if (key) {
      const read = surface.getProjectedRead();
      return readPersistedStateField(read, key, field, 'read');
    }
    const fields = getSession()?.stateFields;
    return fields?.has(field) ? (fields.get(field) as F) : field.initial();
  };

  const getChunks = (root?: string): ChunkedList<Descendant> | null => {
    const targetRoot = root ?? surface.rootName();
    const session =
      surface.isDestroyed() ||
      surface.isProjected() ||
      (targetRoot !== undefined && targetRoot !== 'main')
        ? null
        : getSession();
    return session ? getDocMainChunks(session.valueRef) : null;
  };

  let cache: {
    live: ReadState;
    readEpoch: number;
    session: ReturnType<typeof getSession>;
    snapshot?: EditorState;
  } | null = null;

  const getEntry = (): NonNullable<typeof cache> => {
    const destroyed = surface.isDestroyed();
    const isProjected = !destroyed && surface.isProjected();
    const session = getSession();
    const liveSession = destroyed ? null : session;
    const plugins = getPlugins();
    const readOnly = surface.isReadOnly();
    const root = surface.rootName();
    const version = liveSession?.version ?? 0;
    const readEpoch = liveSession?.readEpoch ?? 0;
    const prev = cache;
    const sameMeta =
      prev !== null &&
      prev.session === session &&
      prev.readEpoch === readEpoch &&
      prev.live.destroyed === destroyed &&
      prev.live.isProjected === isProjected &&
      prev.live.version === version &&
      prev.live.plugins === plugins &&
      prev.live.readOnly === readOnly &&
      prev.live.root === root;
    if (sameMeta && !isProjected && !getSelection) return prev;
    const view = destroyed ? DESTROYED_READ_VIEW : surface.getProjectedRead();
    const doc = destroyed ? DESTROYED_DOC_VALUE : surface.getDocValue();
    const selection = destroyed
      ? null
      : getSelection
        ? getSelection()
        : view.selection;
    if (
      sameMeta &&
      prev.live.doc === doc &&
      prev.live.selection === selection &&
      prev.live.storedMarks === view.storedMarks
    ) {
      return prev;
    }
    countWork('reader.build');
    return (cache = {
      live: Object.freeze({
        destroyed,
        doc,
        docVersion: liveSession?.docVersion ?? 0,
        editor: surface.getEditor(),
        findNodeEntry: destroyed ? undefined : findNodeEntry,
        getChunks:
          useChunks && !destroyed && !isProjected ? getChunks : undefined,
        getFacet: plugins.getFacet,
        getField,
        getNodeKey: session?.getNodeKey,
        isProjected,
        plugins,
        readOnly,
        root,
        schema: getSchema(),
        selection,
        selectionVersion: liveSession?.selectionVersion ?? 0,
        storedMarks: view.storedMarks,
        version,
      }),
      readEpoch,
      session,
    });
  };

  Object.defineProperties(target, {
    [SET_PLUGINS_SYMBOL]: { value: onSetPlugins },
    state: {
      configurable: true,
      get: () => {
        const entry = getEntry();
        return (entry.snapshot ??= createEditorState({
          ...entry.live,
          doc: snapshotDocument(entry.live.doc),
          findNodeEntry: undefined,
          getChunks: undefined,
        }));
      },
    },
    '~state': {
      configurable: true,
      get: () => getEntry().live,
    },
  });
  return target as T & Reader & { readonly state: EditorState };
}
