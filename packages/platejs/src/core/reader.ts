import {
  type ChunkedList,
  getDocMainChunks,
  snapshotDocument,
} from './chunk-list';
import { DESTROYED_DOC_VALUE, DESTROYED_READ_VIEW } from './commit-pipeline';
import { persistedFieldKey, readPersistedStateField } from './persistence';
import type { CompiledPlugins } from './plugin-core';
import { SET_PLUGINS_SYMBOL } from './plugin-core';
import {
  type EditorState,
  type EditorView,
  type Reader,
  type ReadState,
  readStateOf,
} from './read-state';
import type { CompiledSchema } from './schema';
import type { EditorSurfaceRuntime } from './surface-runtime';
import type { Descendant, DocumentValue, NodeKey, Selection } from './types';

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
  getSession: () =>
    | {
        readonly docVersion: number;
        readonly getNodeKey?: (node: object) => NodeKey;
        readonly selectionVersion: number;
        readonly stateFields: Map<object, unknown>;
        readonly valueRef: DocumentValue;
        readonly version: number;
      }
    | null
    | undefined,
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
      return readPersistedStateField(
        surface.getProjectedRead(),
        key,
        field,
        'read'
      );
    }
    const session = getSession();
    return session?.stateFields.has(field)
      ? (session.stateFields.get(field) as F)
      : field.initial();
  };

  const getChunks = (root?: string): ChunkedList<Descendant> | null => {
    const targetRoot = root ?? surface.rootName();
    if (
      surface.isDestroyed() ||
      surface.isProjected() ||
      (targetRoot !== undefined && targetRoot !== 'main')
    ) {
      return null;
    }
    const session = getSession();
    return session ? getDocMainChunks(session.valueRef) : null;
  };

  const build = (snapshot: boolean): ReadState => {
    const dead = surface.isDestroyed();
    const projected = !dead && surface.isProjected();
    const view = dead ? DESTROYED_READ_VIEW : surface.getProjectedRead();
    const rawDoc = dead ? DESTROYED_DOC_VALUE : surface.getDocValue();
    const session = getSession();
    const plugins = getPlugins();
    return {
      destroyed: dead,
      doc: snapshot ? snapshotDocument(rawDoc) : rawDoc,
      docVersion: dead ? 0 : (session?.docVersion ?? 0),
      ...(!snapshot ? { editor: surface.getEditor() } : {}),
      findNodeEntry: !snapshot && !dead ? findNodeEntry : undefined,
      getChunks:
        useChunks && !snapshot && !dead && !projected ? getChunks : undefined,
      getFacet: plugins.getFacet,
      getField,
      getNodeKey: session?.getNodeKey,
      isProjected: projected,
      plugins,
      readOnly: surface.isReadOnly(),
      root: surface.rootName(),
      schema: getSchema(),
      selection: dead ? null : getSelection ? getSelection() : view.selection,
      selectionVersion: dead ? 0 : (session?.selectionVersion ?? 0),
      storedMarks: view.storedMarks,
      version: dead ? 0 : (session?.version ?? 0),
    };
  };
  Object.defineProperties(target, {
    [SET_PLUGINS_SYMBOL]: {
      configurable: false,
      enumerable: false,
      value: onSetPlugins,
    },
    state: {
      configurable: true,
      enumerable: false,
      get: () => createEditorState(build(true)),
    },
    '~state': {
      configurable: true,
      enumerable: false,
      get: () => build(false),
    },
  });
  return target as T & Reader & { readonly state: EditorState };
}
