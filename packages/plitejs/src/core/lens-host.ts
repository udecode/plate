import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorUpdateTransaction,
  RootKey,
  Value,
} from '../interfaces/editor';
import type { EditorLens } from '../interfaces/lens';
import type { Selection } from '../interfaces/selection';
import type { DocumentChange } from './change/document-change';
import type { LensSession } from './lens-runtime';
import { toInternalRoot } from './public-root';
import type { CompiledEditorSchema } from './schema-compiler';

export type LensRuntimeHost = Readonly<{
  areProjectedDocsEqual: (
    left: EditorDocumentValue,
    right: EditorDocumentValue
  ) => boolean;
  lensSessionOf: (owner: Editor, lens: EditorLens) => LensSession;
  diffProjectedDocuments: (
    beforeDoc: EditorDocumentValue,
    afterDoc: EditorDocumentValue,
    schema?: CompiledEditorSchema | null
  ) => DocumentChange;
  wrapLensTransaction: <V extends Value>(
    owner: Editor,
    viewTx: EditorUpdateTransaction<V>,
    baseTx: EditorUpdateTransaction<V>,
    session: LensSession,
    viewRoot: RootKey
  ) => EditorUpdateTransaction<V>;
}>;

const LENS_SESSIONS = new WeakMap<object, LensSession>();
const VIEW_LENSES = new WeakMap<object, EditorLens>();

let registeredLensRuntimeHost: LensRuntimeHost | null = null;

/** Register the lens runtime implementation without adding SCC cycles into core. */
export const registerLensRuntimeHost = (host: LensRuntimeHost): void => {
  registeredLensRuntimeHost = host;
};

/** Return the registered lens runtime host. */
export const getLensRuntimeHost = (): LensRuntimeHost => {
  if (!registeredLensRuntimeHost) {
    throw new Error(
      'Lens runtime host is not registered before creating a lens view.'
    );
  }

  return registeredLensRuntimeHost;
};

/** Register a view editor's associated `EditorLens` and `LensSession`. */
export const registerViewLensSession = (
  viewEditor: object,
  viewRuntime: object,
  lens: EditorLens,
  session: LensSession
): void => {
  VIEW_LENSES.set(viewEditor, lens);
  VIEW_LENSES.set(viewRuntime, lens);
  LENS_SESSIONS.set(viewEditor, session);
  LENS_SESSIONS.set(viewRuntime, session);
};

/** Return the `EditorLens` bound to `editor`, if any. */
export const getEditorViewLens = (editor: unknown): EditorLens | undefined =>
  typeof editor === 'object' && editor !== null
    ? VIEW_LENSES.get(editor)
    : undefined;

/** Return whether `editor` is a view bound to an `EditorLens`. */
export const isEditorLensView = (editor: unknown): boolean =>
  getEditorViewLens(editor) !== undefined;

/** Return the `LensSession` bound to a view editor or runtime, if any. */
export const getViewLensSession = (editor: unknown): LensSession | undefined =>
  typeof editor === 'object' && editor !== null
    ? LENS_SESSIONS.get(editor)
    : undefined;

/**
 * Maps a canonical selection into `view`'s lens paths, or returns it as is
 * for a view without a lens. Null when the lens hides it.
 */
export const toLensViewSelection = (
  view: Editor,
  selection: Selection
): Selection => {
  const lensSession = getViewLensSession(view);

  return lensSession
    ? lensSession.mapSelectionToView(
        selection,
        toInternalRoot(view.read.view.root()),
        lensSession.projectCurrent('stored')
      )
    : selection;
};
