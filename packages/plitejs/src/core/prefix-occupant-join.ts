import { node as getNode } from '../editor/node';
import { NodeApi, PathApi, SelectionApi, TextApi } from '../interfaces';
import type {
  AnyEditor as Editor,
  EditorCoreStateView,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import type { Descendant, NodeEntry } from '../interfaces/node';
import type { Text } from '../interfaces/text';
import { authoredDocumentCapabilityPoint } from './authored-document-capability';
import {
  childAtPathIndex,
  NO_NODES,
  type NodeList,
  rootNodesOf,
} from './change/document-index';
import {
  getCurrentSelection,
  withEditorUpdateRootScope,
} from './draft-selection';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
} from './editor-runtime';
import {
  isBlock as editorIsBlock,
  isEmpty as editorIsEmpty,
} from './editor-static-api';
import {
  getActiveUpdateRoot,
  getEditorChildrenRoot,
  getUpdateStartSnapshot,
} from './owner-store';
import { getPluginContributions } from './plugin-registry';
import { MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import { EditorSchemaValidationError } from './schema-validation';
import { getChildList } from './state-live-queries';
import { getNodeKey } from './state-snapshots';

const sameNodeAtUpdateStart = (
  editor: Editor,
  root: string,
  [occupant, path]: NodeEntry<Element>
) => {
  const start = getUpdateStartSnapshot(editor);

  if (!start) return true;

  let siblings: NodeList<Descendant> = rootNodesOf(start.roots, root);
  let held: Descendant | undefined;

  for (const index of path) {
    held = childAtPathIndex(siblings, index);
    siblings = NodeApi.isElement(held) ? held.children : NO_NODES;
  }

  if (held === undefined || held === occupant) return true;

  const startKey = start.baseRuntimeIndexes.get(root)?.().keyAt(path);

  return startKey != null && startKey === getNodeKey(editor, path);
};

const holdsOccupantText = (occupant: Element, joined: Element) =>
  joined.children.every((text) =>
    occupant.children.every((own) =>
      TextApi.equals(text as Text, own as Text, { loose: true })
    )
  );

export const joinKeepsPrefixOccupant = (
  editor: Editor,
  [occupant, path]: NodeEntry,
  [joined, joinedPath]: NodeEntry,
  state?: EditorCoreStateView
) => {
  const slot = path.at(-1);

  if (
    slot === undefined ||
    !PathApi.equals(joinedPath, PathApi.next(path)) ||
    !NodeApi.isElement(occupant) ||
    !NodeApi.isElement(joined) ||
    !editorIsEmpty(editor, occupant) ||
    getPluginContributions(
      getEditorRuntimeOwner(editor),
      authoredDocumentCapabilityPoint
    ).length > 0
  ) {
    return false;
  }

  const schema = getEditorSchema(editor);
  const stateSelection = state?.selection();
  const root = state
    ? ((stateSelection ? SelectionApi.root(stateSelection) : undefined) ??
      state.view.root() ??
      MAIN_ROOT_KEY)
    : (getActiveUpdateRoot(editor) ??
      getEditorChildrenRoot(editor) ??
      SelectionApi.root(getCurrentSelection(editor)) ??
      getEditorRuntimeRoot(editor));

  return withEditorUpdateRootScope(editor, root, () => {
    const parent =
      path.length > 1
        ? (getNode(editor, PathApi.parent(path))[0] as Element)
        : null;
    const content = parent
      ? schema.getElementContent(String(parent.type))
      : schema.getRootContent(root);

    if (
      !content?.prefix ||
      slot >= content.prefix.length ||
      !sameNodeAtUpdateStart(editor, root, [occupant, path])
    ) {
      return false;
    }

    const min = content.min ?? 0;
    const remainingCount =
      (parent ? parent.children.length : getChildList(editor).length) - 1;
    const parentKeepsMin = remainingCount >= min;
    const { children } = joined;

    if (
      [occupant, joined].some(
        (element) =>
          schema.isAtom(element) ||
          schema.isVoid(element) ||
          schema.isReadOnly(element)
      ) ||
      schema.getElementOwnedRoots(joined).length > 0 ||
      children.some(
        (child) => NodeApi.isElement(child) && editorIsBlock(editor, child)
      ) ||
      (editorIsEmpty(editor, joined) && !holdsOccupantText(occupant, joined)) ||
      !schema.canPlaceAt(occupant, [], children, 0, { root })
    ) {
      return false;
    }

    if (parentKeepsMin) {
      if (
        !schema.canPlaceAtPath(joinedPath, [], { removing: [slot + 1], root })
      ) {
        return false;
      }
    } else {
      if (remainingCount + 1 < min || editorIsEmpty(editor, joined)) {
        return false;
      }

      let defaultRemainder: Descendant | null;

      try {
        defaultRemainder = schema.tryCreateDefaultChild({
          at: joinedPath,
          root: toPublicRoot(root),
        });
      } catch {
        return false;
      }

      if (
        !defaultRemainder ||
        !schema.canPlaceAtPath(joinedPath, [defaultRemainder], {
          removing: [slot + 1],
          root,
        })
      ) {
        return false;
      }
    }

    const ancestors: Element[] = [];

    for (let depth = path.length - 1; depth > 0; depth--) {
      ancestors.push(getNode(editor, path.slice(0, depth))[0] as Element);
    }

    try {
      schema.validateChildrenAt(children, root, [occupant, ...ancestors]);

      return true;
    } catch (error) {
      if (error instanceof EditorSchemaValidationError) return false;

      throw error;
    }
  });
};
