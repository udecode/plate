import {
  type EditorSnapshot,
  type Element,
  type NodeKey,
  NodeApi,
  type Path,
  type Text,
  TextApi,
} from '../..';
import {
  hasNonWritableAt,
  hasNonWritableContributors,
  schemaHasReadOnlyElement,
} from '../../core/non-writable';
import { MAIN_ROOT_KEY } from '../../core/public-root';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { getSnapshot, toInternalRoot } from './runtime-editor-api';

type StructuralExternalTextBinding = {
  element: Element;
  path: Path;
  snapshot: EditorSnapshot;
  staticReadOnly?: boolean;
  text: Text;
  textKey: NodeKey;
  textPath: Path;
};

type ExternalTextBinding = {
  element: Element;
  path: Path;
  readOnly: boolean;
  snapshot: EditorSnapshot;
  text: Text;
  textKey: NodeKey;
  textPath: Path;
};

// Same-root views share structural canonical facts, never DOM or view-local read-only state.
const BINDINGS = new WeakMap<
  EditorSnapshot,
  Map<NodeKey, StructuralExternalTextBinding>
>();

export const failTextProjectionConflict: () => never = () => {
  throw new Error(
    'An element permits only one text projection: children or externalText.'
  );
};

export const assertExternalTextSchema = (
  editor: ReactRuntimeEditor,
  element: Element
) => {
  const facts = editor.read((state) => state.schema.element(element.type));
  const content = facts?.content;

  if (
    !content ||
    !content.allowsText ||
    content.allowsUnknownElements ||
    content.allowedElementTypes.length !== 0 ||
    content.min !== 1 ||
    facts.behavior.void ||
    facts.behavior.inline ||
    facts.behavior.atom
  ) {
    throw new Error(
      'externalText requires a nonvoid text-only block with min 1 holding exactly one Text. Render rich or partially marked children natively.'
    );
  }
};

export const readExternalTextBinding = (
  editor: ReactRuntimeEditor,
  elementKey: NodeKey
): ExternalTextBinding | null => {
  const snapshot = getSnapshot(editor);
  const dynamicReadOnly = hasNonWritableContributors(editor);
  const hasSchemaReadOnly =
    !dynamicReadOnly && schemaHasReadOnlyElement(editor);
  let bindings = BINDINGS.get(snapshot);
  let structural = bindings?.get(elementKey);

  if (!structural) {
    const path = snapshot.index.pathOf(elementKey);
    if (!path) return null;
    const element = editor.read.nodes.get(path)?.[0];
    if (!NodeApi.isElement(element)) return null;
    assertExternalTextSchema(editor, element);
    if (element.children.length !== 1) return null;
    const textPath = [...path, 0] as Path;
    const textKey = snapshot.index.keyAt(textPath);
    if (!textKey) return null;
    const text = element.children[0];
    if (!TextApi.isText(text)) return null;
    structural = {
      element,
      path,
      snapshot,
      text,
      textKey,
      textPath,
    };
    if (!bindings) {
      bindings = new Map();
      BINDINGS.set(snapshot, bindings);
    }
    bindings.set(elementKey, structural);
  }

  let readOnly: boolean;
  if (!dynamicReadOnly && !hasSchemaReadOnly) {
    readOnly = false;
  } else {
    const viewRoot = toInternalRoot(editor.read.view.root());
    if (dynamicReadOnly || viewRoot !== MAIN_ROOT_KEY) {
      readOnly = hasNonWritableAt(editor, structural.textPath, {
        root: viewRoot,
      });
    } else {
      if (structural.staticReadOnly === undefined) {
        structural.staticReadOnly = hasNonWritableAt(
          editor,
          structural.textPath,
          { root: viewRoot }
        );
      }
      readOnly = structural.staticReadOnly;
    }
  }

  return {
    element: structural.element,
    path: structural.path,
    readOnly,
    snapshot: structural.snapshot,
    text: structural.text,
    textKey: structural.textKey,
    textPath: structural.textPath,
  };
};
