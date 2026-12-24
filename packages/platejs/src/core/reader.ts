import { snapshotDocument } from './chunk-list';
import {
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  READ_NODE_LOOKUPS,
} from './commit-pipeline';
import type { EditorRead } from './editor-types';
import { SET_EXTENSIONS_SYMBOL } from './extension-core';
import {
  type EditorState,
  type Reader,
  type ReadState,
  readStateOf,
} from './read-state';
import type { EditorSurfaceRuntime } from './surface-runtime';
import type { NodeKey, Selection } from './types';

export { type EditorState, type Reader, type ReadState, readStateOf };

/** Creates a frozen `EditorState` snapshot implementing `Reader`. */
export function createEditorState(state: ReadState): EditorState {
  const frozen: ReadState = Object.freeze({ ...state });
  return Object.freeze({ ...frozen, '~state': frozen });
}

/** Attaches non-enumerable `~state`, `state`, and extension-setter properties to an editor surface. */
export function attachSurfaceReaderProps<T extends object>(
  target: T,
  surface: EditorSurfaceRuntime,
  getRead: () => EditorRead,
  getSession: () =>
    | {
        readonly docVersion: number;
        readonly getNodeKey?: (node: object) => NodeKey;
        readonly selectionVersion: number;
        readonly version: number;
      }
    | null
    | undefined,
  getFacet: () => ReadState['getFacet'],
  onSetExtensions: (next: any) => void,
  useChunks = false,
  getSelection?: () => Selection | null
): T & Reader & { readonly state: EditorState } {
  const build = (snapshot: boolean): ReadState => {
    const dead = surface.isDestroyed();
    const projected = !dead && surface.isProjected();
    const view = dead ? DESTROYED_READ_VIEW : surface.getProjectedRead();
    const rawDoc = dead ? DESTROYED_DOC_VALUE : surface.getDocValue();
    const read = getRead();
    const session = getSession();
    return {
      destroyed: dead,
      doc: snapshot ? snapshotDocument(rawDoc) : rawDoc,
      docVersion: dead ? 0 : (session?.docVersion ?? 0),
      findNodeEntry:
        !snapshot && !dead ? READ_NODE_LOOKUPS.get(read) : undefined,
      getChunks:
        useChunks && !snapshot && !dead && !projected ? read.chunks : undefined,
      getFacet: getFacet(),
      getField: read.getField,
      getNodeKey: session?.getNodeKey,
      isProjected: projected,
      readOnly: surface.isReadOnly(),
      root: surface.rootName(),
      schema: surface.getEditor().kit.schema,
      selection: dead ? null : getSelection ? getSelection() : view.selection,
      selectionVersion: dead ? 0 : (session?.selectionVersion ?? 0),
      storedMarks: view.storedMarks,
      version: dead ? 0 : (session?.version ?? 0),
    };
  };
  Object.defineProperties(target, {
    [SET_EXTENSIONS_SYMBOL]: {
      configurable: false,
      enumerable: false,
      value: onSetExtensions,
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
