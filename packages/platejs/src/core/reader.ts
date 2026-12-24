import { type ChunkedList, snapshotDocument } from './chunk-list';
import {
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  type EditorSurfaceRuntime,
  READ_NODE_LOOKUPS,
} from './commit-pipeline';
import type { Editor, EditorRead } from './editor-types';
import { SET_EXTENSIONS_SYMBOL } from './extension-core';
import type { CompiledSchema } from './schema';
import type {
  Descendant,
  DocumentValue,
  NodeKey,
  Path,
  Selection,
} from './types';

/** Snapshot of readable editor state carried by every `Reader` (`Editor`, `EditorView`, `Tx`, `EditorState`). */
export interface ReadState {
  readonly destroyed: boolean;
  readonly doc: DocumentValue;
  readonly docVersion: number;
  readonly findNodeEntry?: (
    at: unknown,
    root?: string,
    idOnly?: boolean
  ) =>
    | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
    | undefined;
  readonly getChunks?: (root?: string) => ChunkedList<Descendant> | null;
  readonly getFacet?: <Out>(token: {
    readonly combine: (values: readonly any[]) => Out;
  }) => Out;
  readonly getField?: <T>(field: { readonly initial: () => T }) => T;
  readonly getNodeKey?: (node: object) => NodeKey;
  readonly isProjected: boolean;
  readonly readOnly: boolean;
  readonly root?: string;
  readonly schema: CompiledSchema;
  readonly selection: Selection | null;
  readonly selectionVersion: number;
  readonly storedMarks: Readonly<Record<string, unknown>> | null;
  readonly version: number;
}

/** Shared read-only contract implemented by `Editor`, `EditorView`, `Tx`, and `EditorState`. */
export interface Reader {
  readonly '~state': ReadState;
}

/** Immutable snapshot of editor state implementing `Reader`. */
export interface EditorState extends Reader {
  readonly destroyed: boolean;
  readonly doc: DocumentValue;
  readonly docVersion: number;
  readonly isProjected: boolean;
  readonly readOnly: boolean;
  readonly root?: string;
  readonly schema: CompiledSchema;
  readonly selection: Selection | null;
  readonly selectionVersion: number;
  readonly storedMarks: Readonly<Record<string, unknown>> | null;
  readonly version: number;
}

/** Scoped or lensed editor view implementing `Editor` and `Reader`. */
export interface EditorView extends Editor {
  readonly options?: Readonly<Record<string, unknown>>;
}

/** Extracts the `ReadState` backing any `Reader` (`Editor`, `EditorView`, `Tx`, or `EditorState`). */
export function readStateOf(reader: Reader): ReadState {
  return reader['~state'];
}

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
