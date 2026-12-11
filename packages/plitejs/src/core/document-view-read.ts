import { getActiveScopeFrame, withActiveScopeField } from './active-scope';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  hasEditorRuntime,
} from './editor-runtime';

const DOCUMENT_VIEWS = new WeakSet<EditorRuntimeCarrier>();
const DOCUMENT_VIEW_RUNTIMES = new WeakSet<object>();
const DOCUMENT_VIEW_DOCUMENTS = new WeakMap<object, object>();
let activeDocumentViewReadCount = 0;

/** Whether a view renders its own document. @internal */
export const isDocumentView = (view: object) => {
  const carrier = view as EditorRuntimeCarrier;

  return (
    DOCUMENT_VIEWS.has(carrier) ||
    (hasEditorRuntime(carrier) &&
      DOCUMENT_VIEW_RUNTIMES.has(getEditorRuntime(carrier)))
  );
};

/** The document object bound to a document view, if registered. @internal */
export const getDocumentViewDocument = (view: object): object | undefined => {
  const carrier = view as EditorRuntimeCarrier;

  return (
    DOCUMENT_VIEW_DOCUMENTS.get(carrier) ??
    (hasEditorRuntime(carrier)
      ? DOCUMENT_VIEW_DOCUMENTS.get(getEditorRuntime(carrier))
      : undefined)
  );
};

/** Mark a view bound to its own document. @internal */
export const registerDocumentView = (
  view: EditorRuntimeCarrier,
  document?: object
) => {
  DOCUMENT_VIEWS.add(view);
  if (document) DOCUMENT_VIEW_DOCUMENTS.set(view, document);
  if (hasEditorRuntime(view)) {
    const runtime = getEditorRuntime(view);

    DOCUMENT_VIEW_RUNTIMES.add(runtime);
    if (document) DOCUMENT_VIEW_DOCUMENTS.set(runtime, document);
  }
};

/**
 * Run code on behalf of a document view. While it runs, reading the source
 * editor through its own API throws: plugin code must read the view's
 * document through the editor or state passed to it. Other editors run `fn`
 * unchanged.
 *
 * @internal
 */
export const withDocumentViewRead = <T>(
  editor: EditorRuntimeCarrier,
  fn: () => T
): T => {
  if (!isDocumentView(editor)) return fn();

  const currentDepth = getActiveScopeFrame(editor).documentViewReadDepth;

  if (currentDepth > 0) return fn();

  activeDocumentViewReadCount += 1;
  try {
    return withActiveScopeField(
      editor,
      'documentViewReadDepth',
      currentDepth + 1,
      fn
    );
  } finally {
    activeDocumentViewReadCount -= 1;
  }
};

/** @internal */
export const isDocumentViewReading = (editor: EditorRuntimeCarrier) =>
  activeDocumentViewReadCount > 0 &&
  getActiveScopeFrame(editor).documentViewReadDepth > 0;

/** Refuse a source-editor read made while a document view is reading. @internal */
export const assertNoDocumentViewRead = (editor: EditorRuntimeCarrier) => {
  if (isDocumentViewReading(editor)) {
    throw new Error(
      'Editor read its own document while a document view was reading. Read through the editor or state passed to this call: an editor captured when a plugin was created is the source editor.'
    );
  }
};
