import type { ChunkedList } from './chunk-list';
import type { Editor } from './editor-types';
import type { CompiledPlugins } from './plugin-core';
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
  readonly editor?: Editor;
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
  readonly getLiveNodeByKey?: (key: NodeKey) => object | undefined;
  readonly getNodeKey?: (node: object) => NodeKey;
  readonly isProjected: boolean;
  readonly plugins: CompiledPlugins;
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
  readonly plugins: CompiledPlugins;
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
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: Readonly<Record<string, unknown>>;
}

/** Extracts the `ReadState` backing any `Reader` (`Editor`, `EditorView`, `Tx`, or `EditorState`). */
export function readStateOf(reader: Reader): ReadState {
  return reader['~state'];
}
