import {
  type ChunkedList,
  getDocMainChunks,
  snapshotDocument,
} from './chunk-list';
import { cloneValue } from './clone';
import { DESTROYED_DOC_VALUE, DESTROYED_READ_VIEW } from './commit-pipeline';
import { persistedFieldKey, readPersistedStateField } from './persistence';
import { type CompiledPlugins, SET_PLUGINS_SYMBOL } from './plugin-core';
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
import type { Descendant, NodeKey, Selection } from './types';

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

export interface ReaderCacheEntry {
  live: ReadState;
  readEpoch: number;
  session: InternalSession | null | undefined;
  snapshot?: EditorState;
}

const dead = (s: EditorSurfaceRuntime) =>
  s.isDead ? s.isDead() : s.isDestroyed();

export function readSurfaceField<F = unknown>(
  surface: EditorSurfaceRuntime,
  session: InternalSession | null | undefined,
  field: {
    readonly collab?: string;
    readonly initial: () => F;
    readonly key?: string;
    readonly persist?: {
      readonly decode?: (raw: unknown) => F;
      readonly encode?: (value: F) => unknown;
      readonly version?: number;
    };
  }
): F {
  if (dead(surface)) return field.initial();
  if (surface.isStateFieldAllowed && !surface.isStateFieldAllowed(field.key)) {
    return field.initial();
  }
  const key = persistedFieldKey(field);
  if (key) {
    return readPersistedStateField(surface.getProjectedRead(), key, field);
  }
  const fields = session?.stateFields;
  return fields?.has(field)
    ? cloneValue(fields.get(field) as F)
    : field.initial();
}

export const readSurfaceChunks = (
  surface: EditorSurfaceRuntime,
  session: InternalSession | null | undefined,
  root?: string
): ChunkedList<Descendant> | null => {
  const tr = root ?? surface.rootName();
  const s =
    dead(surface) ||
    surface.isProjected() ||
    (tr !== undefined && tr !== 'main')
      ? null
      : session;
  return s ? getDocMainChunks(s.valueRef) : null;
};

export function resolveReaderEntry(
  prev: ReaderCacheEntry | null | undefined,
  surface: EditorSurfaceRuntime,
  session: InternalSession | null | undefined,
  schema: CompiledSchema,
  plugins: CompiledPlugins,
  getField: ReadState['getField'],
  getChunks?: ReadState['getChunks'],
  getSelection?: () => Selection | null,
  findNodeEntry?: ReadState['findNodeEntry']
): ReaderCacheEntry {
  const destroyed = dead(surface);
  const isProjected = !destroyed && surface.isProjected();
  const ls = destroyed ? null : session;
  const readOnly = surface.isReadOnly();
  const root = surface.rootName();
  const version = ls?.version ?? 0;
  const readEpoch = ls?.readEpoch ?? 0;
  const same =
    prev != null &&
    prev.session === session &&
    prev.readEpoch === readEpoch &&
    prev.live.destroyed === destroyed &&
    prev.live.isProjected === isProjected &&
    prev.live.version === version &&
    prev.live.plugins === plugins &&
    prev.live.readOnly === readOnly &&
    prev.live.root === root;
  if (same && !isProjected && !getSelection) return prev;
  const view = destroyed ? DESTROYED_READ_VIEW : surface.getProjectedRead();
  const doc = destroyed ? DESTROYED_DOC_VALUE : surface.getDocValue();
  const selection = destroyed
    ? null
    : getSelection
      ? getSelection()
      : view.selection;
  if (
    same &&
    prev.live.doc === doc &&
    prev.live.selection === selection &&
    prev.live.storedMarks === view.storedMarks
  ) {
    return prev;
  }
  countWork('reader.build');
  return {
    live: Object.freeze({
      destroyed,
      doc,
      docVersion: ls?.docVersion ?? 0,
      editor: surface.getEditor(),
      findNodeEntry: destroyed ? undefined : findNodeEntry,
      getChunks: !destroyed && !isProjected ? getChunks : undefined,
      getFacet: plugins.getFacet,
      getField,
      getLiveNodeByKey: session
        ? (k: NodeKey) => session.getLiveNodeByKey?.(k)
        : undefined,
      getNodeKey: session ? (n: object) => session.getNodeKey(n) : undefined,
      isProjected,
      plugins,
      readOnly,
      root,
      schema,
      selection,
      selectionVersion: ls?.selectionVersion ?? 0,
      storedMarks: view.storedMarks,
      version,
    }),
    readEpoch,
    session,
  };
}

export const snapshotReaderEntry = (en: ReaderCacheEntry): EditorState =>
  (en.snapshot ??= createEditorState({
    ...en.live,
    doc: snapshotDocument(en.live.doc),
    findNodeEntry: undefined,
    getChunks: undefined,
  }));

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
  const getField: ReadState['getField'] = (field) =>
    readSurfaceField(surface, getSession(), field);
  const getChunks = useChunks
    ? (root?: string) => readSurfaceChunks(surface, getSession(), root)
    : undefined;
  let cache: ReaderCacheEntry | null = null;
  const getEntry = () =>
    (cache = resolveReaderEntry(
      cache,
      surface,
      getSession(),
      getSchema(),
      getPlugins(),
      getField,
      getChunks,
      getSelection,
      findNodeEntry
    ));

  Object.defineProperties(target, {
    [SET_PLUGINS_SYMBOL]: { value: onSetPlugins },
    state: { configurable: true, get: () => snapshotReaderEntry(getEntry()) },
    '~state': { configurable: true, get: () => getEntry().live },
  });
  return target as T & Reader & { readonly state: EditorState };
}
