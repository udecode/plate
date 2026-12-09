import { DocumentChange } from '../../core/change/document-change';
import { isElementNode, type JsonElementNode } from '../../core/change/tokens';
import {
  type DocumentChangeJson,
  isInternalRecordSet,
  type V4Place,
  type V4Step,
} from '../../core/change/v4/types';
import type { JsonEditorValue } from '../../core/document-change';
import type { OwnerCompositionScope } from '../../core/view-presentation';

export type { OwnerCompositionScope };

const AUTHORED_RECORD_SET_NAMES = new Set([
  'authored-contexts',
  'authored-events',
  'authored-meta',
  'authored-verdicts',
]);

const isCompositionAffectingRecordSet = (recordSet: string): boolean =>
  AUTHORED_RECORD_SET_NAMES.has(recordSet) || isInternalRecordSet(recordSet);

const collectSubtreeIds = (
  node: JsonElementNode,
  target: Set<string>
): void => {
  const { id } = node;

  if (typeof id === 'string' && id.length > 0) {
    target.add(id);
  }
  if (!Array.isArray(node.children)) return;
  for (const child of node.children) {
    if (isElementNode(child)) {
      collectSubtreeIds(child, target);
    }
  }
};

const elementReferencesRoot = (
  node: JsonElementNode,
  targetRoot: string
): boolean => {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'children' || key === 'id' || key === 'type') continue;
    if (value === targetRoot) return true;
  }

  return false;
};

type IndexedScopeInfo = Readonly<{
  ancestorIds: ReadonlySet<string>;
  childRootHosts: ReadonlySet<string>;
  directScopeIds: ReadonlySet<string>;
  knownDisjointIds: Set<string>;
  maxTopScopeIndex: number;
  topSiblingsBeforeScope: ReadonlySet<string>;
}>;

type CompositionScopeDocument =
  | JsonEditorValue
  | Readonly<Record<string, unknown>>;

const indexDocumentForScope = (
  doc: CompositionScopeDocument,
  scope: OwnerCompositionScope
): IndexedScopeInfo => {
  const directScopeIds = new Set<string>(scope.blockIds);
  const ancestorIds = new Set<string>();
  const knownDisjointIds = new Set<string>();
  const childRootHosts = new Set<string>();
  const topSiblingsBeforeScope = new Set<string>();
  const rootTopEntries = new Map<
    string,
    Array<Readonly<{ id: string | null; index: number }>>
  >();
  let maxTopScopeIndex = -1;
  const maxChildHostTopIndexByRoot = new Map<string, number>();

  const walk = (
    node: JsonElementNode,
    rootKey: string,
    topIndex: number,
    insideScope: boolean
  ): boolean => {
    const id =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
    const isSelfScope = id !== null && scope.blockIds.has(id);
    const nowInsideScope = insideScope || isSelfScope;
    let subtreeHasScope = isSelfScope;
    let subtreeHostsChildRoot =
      scope.root !== 'main' &&
      rootKey !== scope.root &&
      elementReferencesRoot(node, scope.root);

    if (Array.isArray(node.children)) {
      let maxScopedChildIndex = -1;
      const directChildEntries: Array<
        Readonly<{ id: string | null; index: number }>
      > = [];

      for (
        let childIndex = 0;
        childIndex < node.children.length;
        childIndex += 1
      ) {
        const child = node.children[childIndex];

        if (!isElementNode(child)) continue;
        const childId =
          typeof child.id === 'string' && child.id.length > 0 ? child.id : null;

        directChildEntries.push({ id: childId, index: childIndex });

        const childHasScope = walk(child, rootKey, topIndex, nowInsideScope);
        const childHostsRoot = childId !== null && childRootHosts.has(childId);

        if (childHasScope) subtreeHasScope = true;
        if (childHostsRoot) subtreeHostsChildRoot = true;
        if (childHasScope || childHostsRoot) {
          maxScopedChildIndex = childIndex;
        }
      }

      if (maxScopedChildIndex > 0) {
        for (const entry of directChildEntries) {
          if (entry.index < maxScopedChildIndex && entry.id !== null) {
            topSiblingsBeforeScope.add(entry.id);
          }
        }
      }
    }

    if (id !== null) {
      if (nowInsideScope) {
        directScopeIds.add(id);
        if (rootKey === scope.root && topIndex > maxTopScopeIndex) {
          maxTopScopeIndex = topIndex;
        }
      } else if (subtreeHasScope) {
        ancestorIds.add(id);
        if (rootKey === scope.root && topIndex > maxTopScopeIndex) {
          maxTopScopeIndex = topIndex;
        }
      } else {
        knownDisjointIds.add(id);
      }
      if (subtreeHostsChildRoot) {
        childRootHosts.add(id);
        const prevMax = maxChildHostTopIndexByRoot.get(rootKey) ?? -1;

        if (topIndex > prevMax) {
          maxChildHostTopIndexByRoot.set(rootKey, topIndex);
        }
      }
    }

    return subtreeHasScope;
  };

  for (const [key, value] of Object.entries(doc)) {
    if (key === 'records') continue;
    const rootKey = key === 'children' ? 'main' : key;

    if (!Array.isArray(value)) continue;
    const entries: Array<Readonly<{ id: string | null; index: number }>> = [];

    rootTopEntries.set(rootKey, entries);
    for (let i = 0; i < value.length; i += 1) {
      const child = value[i];

      if (isElementNode(child)) {
        entries.push({
          id:
            typeof child.id === 'string' && child.id.length > 0
              ? child.id
              : null,
          index: i,
        });
        walk(child, rootKey, i, false);
      }
    }
  }

  if (maxTopScopeIndex >= 0) {
    for (const entry of rootTopEntries.get(scope.root) ?? []) {
      if (entry.index < maxTopScopeIndex && entry.id !== null) {
        topSiblingsBeforeScope.add(entry.id);
      }
    }
  }

  for (const [hostRoot, hostMaxIndex] of maxChildHostTopIndexByRoot) {
    for (const entry of rootTopEntries.get(hostRoot) ?? []) {
      if (entry.index < hostMaxIndex && entry.id !== null) {
        topSiblingsBeforeScope.add(entry.id);
      }
    }
  }

  return {
    ancestorIds,
    childRootHosts,
    directScopeIds,
    knownDisjointIds,
    maxTopScopeIndex,
    topSiblingsBeforeScope,
  };
};

const placeIntersectsScope = (
  place: V4Place,
  scope: OwnerCompositionScope,
  info: IndexedScopeInfo
): boolean => {
  if ('root' in place) {
    if (place.root !== scope.root) return false;
    if (scope.blockIds.size === 0 || info.maxTopScopeIndex < 0) return true;

    return place.index <= info.maxTopScopeIndex;
  }
  if (
    info.directScopeIds.has(place.id) ||
    info.ancestorIds.has(place.id) ||
    info.childRootHosts.has(place.id)
  ) {
    return true;
  }

  return !info.knownDisjointIds.has(place.id);
};

const stepIntersectsScope = (
  step: V4Step,
  scope: OwnerCompositionScope,
  info: IndexedScopeInfo
): boolean => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text': {
      return (
        info.directScopeIds.has(step.target) ||
        !info.knownDisjointIds.has(step.target)
      );
    }

    case 'wrap_inline': {
      if (
        info.directScopeIds.has(step.target) ||
        !info.knownDisjointIds.has(step.target)
      ) {
        return true;
      }
      collectSubtreeIds(step.node, info.knownDisjointIds);

      return false;
    }

    case 'unwrap_inline': {
      return (
        info.directScopeIds.has(step.id) ||
        info.directScopeIds.has(step.parent) ||
        info.ancestorIds.has(step.id) ||
        info.ancestorIds.has(step.parent) ||
        !info.knownDisjointIds.has(step.id) ||
        !info.knownDisjointIds.has(step.parent)
      );
    }

    case 'insert_node': {
      if (placeIntersectsScope(step.to, scope, info)) return true;
      collectSubtreeIds(step.node, info.knownDisjointIds);

      return false;
    }

    case 'remove_node': {
      return (
        info.directScopeIds.has(step.id) ||
        info.ancestorIds.has(step.id) ||
        info.childRootHosts.has(step.id) ||
        info.topSiblingsBeforeScope.has(step.id) ||
        !info.knownDisjointIds.has(step.id)
      );
    }

    case 'move_node': {
      return (
        info.directScopeIds.has(step.id) ||
        info.ancestorIds.has(step.id) ||
        info.childRootHosts.has(step.id) ||
        info.topSiblingsBeforeScope.has(step.id) ||
        !info.knownDisjointIds.has(step.id) ||
        placeIntersectsScope(step.to, scope, info)
      );
    }

    case 'split_node': {
      if (
        info.directScopeIds.has(step.id) ||
        info.ancestorIds.has(step.id) ||
        info.childRootHosts.has(step.id) ||
        info.topSiblingsBeforeScope.has(step.id) ||
        !info.knownDisjointIds.has(step.id)
      ) {
        return true;
      }
      info.knownDisjointIds.add(step.newId);

      return false;
    }

    case 'join_nodes': {
      return (
        info.directScopeIds.has(step.source) ||
        info.directScopeIds.has(step.target) ||
        info.ancestorIds.has(step.source) ||
        info.ancestorIds.has(step.target) ||
        info.childRootHosts.has(step.source) ||
        info.childRootHosts.has(step.target) ||
        info.topSiblingsBeforeScope.has(step.source) ||
        info.topSiblingsBeforeScope.has(step.target) ||
        !info.knownDisjointIds.has(step.source) ||
        !info.knownDisjointIds.has(step.target)
      );
    }

    case 'set_props': {
      return (
        info.directScopeIds.has(step.id) ||
        info.ancestorIds.has(step.id) ||
        info.childRootHosts.has(step.id) ||
        !info.knownDisjointIds.has(step.id)
      );
    }

    case 'create_root':
    case 'delete_root': {
      return step.root === scope.root;
    }

    case 'patch_record': {
      return isCompositionAffectingRecordSet(step.recordSet);
    }

    default: {
      return true;
    }
  }
};

export const doesChangeIntersectComposition = (
  doc: CompositionScopeDocument,
  changeOrJson: DocumentChange | DocumentChangeJson,
  scope: OwnerCompositionScope | null
): boolean => {
  if (!scope) return true;

  let json: DocumentChangeJson;

  try {
    json =
      changeOrJson instanceof DocumentChange
        ? changeOrJson.toJSON()
        : changeOrJson;
  } catch {
    return true;
  }

  if (!json || typeof json !== 'object' || json.version !== 4) {
    return true;
  }

  if (json.records && typeof json.records === 'object') {
    for (const recordSet of Object.keys(json.records)) {
      if (isCompositionAffectingRecordSet(recordSet)) return true;
    }
  }

  const { steps } = json;

  if (!steps || steps.length === 0) {
    return false;
  }

  if (scope.blockIds.size === 0) {
    return steps.some((step) => {
      if (step.op === 'patch_record') {
        return isCompositionAffectingRecordSet(step.recordSet);
      }
      if (step.op === 'create_root' || step.op === 'delete_root') {
        return step.root === scope.root;
      }

      return true;
    });
  }

  const info = indexDocumentForScope(doc, scope);

  for (const step of steps) {
    if (stepIntersectsScope(step, scope, info)) {
      return true;
    }
  }

  return false;
};
