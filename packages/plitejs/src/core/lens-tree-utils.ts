import type {
  AnyEditor as Editor,
  EditorDocumentValue,
} from '../interfaces/editor';
import {
  type Element,
  ElementApi,
  type ReadElement,
} from '../interfaces/element';
import type { IndexSchemaView } from '../interfaces/index-engine';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { TextApi } from '../interfaces/text';
import { readNamedRootChildren } from '../internal/root-location';
import { getEditorSchema } from './editor-runtime';
import type { LensCommitStream } from './lens-types';
import { getPluginRegistry } from './plugin-registry';
import { MAIN_ROOT_KEY, toInternalRoot } from './public-root';

export const intersectScopeTags = (
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined
): ReadonlySet<string> | undefined => {
  if (left === undefined) return right;
  if (right === undefined) return left;

  const out = new Set<string>();

  for (const tag of left) {
    if (right.has(tag)) out.add(tag);
  }

  return out;
};

export const matchesScopeTags = (
  requiredTags: readonly string[] | undefined,
  viewerTags: ReadonlySet<string> | undefined
): boolean => {
  if (!requiredTags || requiredTags.length === 0) return true;
  if (viewerTags === undefined) return true;

  for (const tag of requiredTags) {
    if (viewerTags.has(tag)) return true;
  }

  return false;
};

export const findElementPathById = (
  children: readonly Descendant[],
  targetId: string,
  prefix: Path = []
): Readonly<{ element: ReadElement; path: Path }> | null => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (!child || !ElementApi.isElement(child)) continue;
    const path = [...prefix, i];

    if ((child as Readonly<{ id?: unknown }>).id === targetId) {
      return { element: child as ReadElement, path };
    }
    const nested = findElementPathById(child.children, targetId, path);

    if (nested) return nested;
  }

  return null;
};

export const readElementAtPath = (
  children: readonly Descendant[],
  path: Path
): ReadElement | null => {
  if (path.length === 0) return null;

  let currentList: readonly Descendant[] = children;
  let current: Descendant | undefined;

  for (const idx of path) {
    if (idx < 0 || idx >= currentList.length) return null;
    current = currentList[idx];
    if (!current || !ElementApi.isElement(current)) return null;
    currentList = current.children;
  }

  return current && ElementApi.isElement(current)
    ? (current as ReadElement)
    : null;
};

export const isContainerBlockElement = (
  element: ReadElement,
  owner: Editor
): boolean => {
  if (getEditorSchema(owner).isVoid(element)) return false;
  if (element.children.length === 0) return true;

  return element.children.every((child) => ElementApi.isElement(child));
};

export const findElementPathAndNodeInDoc = (
  doc: EditorDocumentValue,
  targetId: string
): Readonly<{ element: Element; path: Path; root: string }> | null => {
  const inMain = findElementPathById(doc.children, targetId);

  if (inMain) {
    return {
      element: inMain.element,
      path: inMain.path,
      root: MAIN_ROOT_KEY,
    };
  }
  if (doc.roots) {
    for (const [root, children] of Object.entries(doc.roots)) {
      const found = findElementPathById(children, targetId);

      if (found) {
        return { element: found.element, path: found.path, root };
      }
    }
  }

  return null;
};

export const createFallbackSchemaView = (owner: Editor): IndexSchemaView => {
  const schema = getEditorSchema(owner);

  return Object.freeze({
    allowsElementType: schema.allowsElementType,
    element: schema.element,
    elementType: () => undefined,
    getElementBehavior: schema.getElementBehavior,
    getElementContentRoots: schema.getElementContentRoots,
    getElementSlicePolicy: schema.getElementSlicePolicy,
    getProperty: schema.getProperty,
    getVocabulary: schema.getVocabulary,
    hasContentRoots: schema.hasContentRoots,
    identity: schema.identity,
    isAtom: schema.isAtom,
    isBlock: schema.isBlock,
    isElementTypeInGroup: schema.isElementTypeInGroup,
    isInline: schema.isInline,
    isInstalled: (plugin) => {
      const name = typeof plugin === 'string' ? plugin : plugin.name;

      return getPluginRegistry(owner).plugins.has(name);
    },
    isIsolating: schema.isIsolating,
    isMarkableVoid: schema.isMarkableVoid,
    isObject: schema.isObject,
    isReadOnly: schema.isReadOnly,
    isSelectable: schema.isSelectable,
    isVoid: schema.isVoid,
    property: schema.property,
  });
};

export const collectOwnedRootsInChildren = (
  children: readonly Descendant[],
  owner: Editor,
  out: Set<string>
): void => {
  const schema = getEditorSchema(owner);

  for (const node of children) {
    if (!ElementApi.isElement(node)) continue;
    for (const owned of schema.getElementOwnedRoots(node)) {
      if (owned.root) out.add(owned.root);
    }
    collectOwnedRootsInChildren(node.children, owner, out);
  }
};

export const rootChildrenOfDoc = (
  doc: EditorDocumentValue,
  root: string
): readonly Descendant[] | undefined =>
  root === MAIN_ROOT_KEY
    ? doc.children
    : readNamedRootChildren(doc.roots, root);

export const collectDocRootNames = (
  doc: EditorDocumentValue
): readonly string[] => {
  const names: string[] = [MAIN_ROOT_KEY];

  if (doc.roots) {
    for (const key of Object.keys(doc.roots)) {
      if (key !== MAIN_ROOT_KEY) names.push(key);
    }
  }

  return names;
};

export const getFirstTextPointInSubtree = (
  node: Descendant,
  path: Path
): Point | null => {
  if (TextApi.isText(node)) {
    return { offset: 0, path };
  }
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];

    if (!child) continue;
    const found = getFirstTextPointInSubtree(child, [...path, i]);

    if (found) return found;
  }

  return null;
};

export const getLastTextPointInSubtree = (
  node: Descendant,
  path: Path
): Point | null => {
  if (TextApi.isText(node)) {
    return { offset: node.text.length, path };
  }
  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    const child = node.children[i];

    if (!child) continue;
    const found = getLastTextPointInSubtree(child, [...path, i]);

    if (found) return found;
  }

  return null;
};

export const resolveCoordinateRoot = (
  explicitRoot: string | undefined,
  defaultRoot: string
) => (explicitRoot === undefined ? defaultRoot : toInternalRoot(explicitRoot));

export const createLensCommitStream = (): LensCommitStream => ({
  committedVersion: 0,
  lastVisibleCommitValue: null,
  projectedCommits: new WeakMap(),
});
