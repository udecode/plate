import { useCallback, useContext, useState } from 'react';

import type {
  Descendant,
  EditorCommit,
  EditorCommitChanged,
  EditorSnapshot,
  Element as ElementNode,
  NamedRootKey,
  NodeKey,
  Path,
  Text as TextNode,
  Value,
} from '../..';
import { NodeApi } from '../..';
import {
  childAtPathIndex,
  rootNodesOf,
} from '../../core/change/document-index';
import {
  getEditorCommitRootShiftBand,
  getEditorCommitSnapshot,
  keyMovedAt,
} from '../../core/commit';
import { readSnapshotRootNodeKeys } from '../../core/snapshot-index';
import { isDOMElement } from '../../dom';
import {
  EDITOR_TO_KEY_TO_ELEMENT,
  ELEMENT_TO_NODE,
  getOrCreateDOMNodeKey,
  findDOMRootRuntime,
  findEditorDOMRootRuntime,
  markDOMSyncMutationTarget,
  NODE_TO_ELEMENT,
} from '../../dom/internal';
import {
  readDOMTextFlowRecordPath,
  syncDOMTextFlowRecordPath,
} from '../../dom/plugin/dom-text-flow-index';
import { isDOMHTMLElement } from '../../dom/utils/dom';
import {
  EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS,
  EDITOR_TO_RUNTIME_ID_TO_KEY,
  EDITOR_TO_RUNTIME_ID_TO_ELEMENTS,
  ELEMENT_TO_EDITOR,
  NODE_TO_KEY,
} from '../../dom/utils/weak-maps';
import type { PliteDecorationStore } from '../decoration-context';
import {
  EditableDOMRuntime,
  findMountedEditableDOMRuntime,
} from '../editable/editable-dom-runtime';
import {
  type Editor,
  getNodeKey as editorGetNodeKey,
  getPathByNodeKey as editorGetPathByNodeKey,
  hasPath as editorHasPath,
  getEditorRuntime,
  getNodeKeyDOMValue,
  isInline as editorIsInline,
} from '../editable/runtime-editor-api';
import { readRuntimeNode } from '../editable/runtime-live-state';
import { getTextBlockDirection } from '../editable/text-direction';
import {
  applyNodeDecorationsToElement,
  clearNodeDecorationsFromElement,
  reapplyNodeDecorationsAfterRender,
} from '../node-decoration-host';
import { recordPliteReactRender } from '../render-profiler';
import { useOptionalPliteViewContext } from '../view-context';
import { EditableDOMRuntimeContext } from './use-claim-editable-dom-commit';
import { useRequiredEditorSelectorContext } from './use-editor-selector';
import { useRootHydrated } from './use-hydrated';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';

const EDITOR_TO_SYNCED_TEXT_PATHS = new WeakMap<object, Set<string>>();
const EDITOR_TO_TEXT_RENDER_REVISIONS = new WeakMap<
  object,
  Map<NodeKey, number>
>();
const ELEMENT_TO_PATH = new WeakMap<HTMLElement, Path>();
const EDITOR_TO_DRAWN_BLOCK_DIRECTIONS = new WeakMap<
  object,
  Map<NodeKey, 'ltr' | 'rtl' | undefined>
>();
export type ElementRenderBind = Readonly<{ node: ElementNode }>;

export const ELEMENT_TO_RENDER_BIND = new WeakMap<
  HTMLElement,
  ElementRenderBind
>();

const pathKey = (path: readonly number[]) =>
  path.length === 1
    ? String(path[0])
    : path.length === 2
      ? `${path[0]}.${path[1]}`
      : path.join('.');

const formatPathAttr = (path: readonly number[]) =>
  path.length === 1
    ? String(path[0])
    : path.length === 2
      ? `${path[0]},${path[1]}`
      : path.join(',');

const isTextNode = (node: Descendant): node is TextNode =>
  typeof (node as TextNode).text === 'string';

const getMountedFlowElements = (
  map: Map<NodeKey, Set<HTMLElement>> | undefined,
  nodeKey: NodeKey
) => {
  const elements = map?.get(nodeKey);
  if (!elements) return [];
  for (const element of elements) {
    if (!element.isConnected) elements.delete(element);
  }
  if (elements.size === 0) map?.delete(nodeKey);
  return [...elements];
};

const recordDOMTextSyncProfile = (id: string) => {
  recordPliteReactRender({
    id,
    kind: 'dom-text-sync',
  });
};

const getNodeKeyElementMap = (editor: Editor) => {
  const owner = getEditorRuntime(editor);
  const existing = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner);

  if (existing) {
    return existing;
  }

  const next = new Map<NodeKey, Set<HTMLElement>>();
  EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.set(owner, next);
  return next;
};

const bindNodeKeyElement = (
  editor: Editor,
  nodeKey: NodeKey,
  element: HTMLElement
) => {
  const runtimeElementMap = getNodeKeyElementMap(editor);
  const elements = runtimeElementMap.get(nodeKey) ?? new Set<HTMLElement>();

  elements.add(element);
  runtimeElementMap.set(nodeKey, elements);

  return () => {
    elements.delete(element);

    if (elements.size === 0) {
      runtimeElementMap.delete(nodeKey);
    }
  };
};

const syncPliteElementPath = ({
  element,
  path,
  nodeKey,
  skipNodeKeyCheck = false,
  skipObserverMark = false,
}: {
  editor?: Editor;
  element: HTMLElement;
  path: Path;
  nodeKey: NodeKey;
  skipNodeKeyCheck?: boolean;
  skipObserverMark?: boolean;
}) => {
  const attributePath = formatPathAttr(path);
  const previousPath = ELEMENT_TO_PATH.get(element);
  let pathChanged = true;

  if (
    previousPath &&
    previousPath.length === path.length &&
    previousPath[0] === path[0] &&
    (previousPath.length === 1 ||
      (previousPath.length === 2
        ? previousPath[1] === path[1]
        : formatPathAttr(previousPath) === attributePath))
  ) {
    pathChanged = false;
  }

  ELEMENT_TO_PATH.set(element, path);
  if (pathChanged) {
    if (!previousPath) {
      if (element.getAttribute('data-editor-path') !== attributePath) {
        if (!skipObserverMark) {
          markDOMSyncMutationTarget(element, 'attributes', 'data-editor-path');
        }
        element.setAttribute('data-editor-path', attributePath);
      }
    } else {
      if (!skipObserverMark) {
        markDOMSyncMutationTarget(element, 'attributes', 'data-editor-path');
      }
      element.setAttribute('data-editor-path', attributePath);
    }
  } else if (element.getAttribute('data-editor-path') !== attributePath) {
    if (!skipObserverMark) {
      markDOMSyncMutationTarget(element, 'attributes', 'data-editor-path');
    }
    element.setAttribute('data-editor-path', attributePath);
  }
  if (
    !skipNodeKeyCheck &&
    element.getAttribute('data-editor-node-key') !== nodeKey
  ) {
    if (!skipObserverMark) {
      markDOMSyncMutationTarget(element, 'attributes', 'data-editor-node-key');
    }
    element.setAttribute('data-editor-node-key', nodeKey);
  }
};

type RowChildShiftBand = Readonly<{
  bLen: number;
  beforeGrandchildKeyAt: (index: number) => NodeKey | null;
  delta: number;
  prefixLen: number;
  suffixBeforeStart: number;
}>;

type ContainerChildShiftBand = Readonly<{
  bLen: number;
  beforeChildKeyAt: (index: number) => NodeKey | null;
  childDelta: number;
  getRowBand: (childIndex: number) => RowChildShiftBand | null;
  isSameChildKeyAt: (childIndex: number, nodeKey: NodeKey) => boolean;
  prefixLen: number;
  rootIndex: number;
  suffixBeforeStart: number;
}>;

type RootShiftBand = Readonly<{
  bLen: number;
  beforeRootKeyAt: (index: number) => NodeKey | null;
  childBand: ContainerChildShiftBand | null;
  prefixLen: number;
  rootDelta: number;
  suffixBeforeStart: number;
}>;

const computeRootShiftBand = <V extends Value>(
  commit: EditorCommit<V> | undefined,
  snapshot: EditorSnapshot<V> | undefined,
  root: NamedRootKey | undefined,
  mountedCount: number
): RootShiftBand | null => {
  if (!commit || !snapshot) return null;

  const internalRoot = root ?? 'main';
  let band = getEditorCommitRootShiftBand(commit, internalRoot);
  const beforeSnapshot = getEditorCommitSnapshot(
    commit,
    internalRoot,
    'before'
  );

  const beforeRootNodes = rootNodesOf(beforeSnapshot, 'children');
  const afterRootNodes = rootNodesOf(snapshot, 'children');

  if (!band) {
    if (
      beforeRootNodes.length === 1 &&
      afterRootNodes.length === 1 &&
      beforeSnapshot.index.keyAt([0]) === snapshot.index.keyAt([0])
    ) {
      band = {
        bLen: 1,
        prefixLen: 0,
        rootDelta: 0,
        suffixBeforeStart: 1,
      };
    } else {
      return null;
    }
  }

  let beforeRootKeys: readonly NodeKey[] | null | undefined;
  let childBand: ContainerChildShiftBand | null = null;

  if (band.rootDelta === 0 && band.suffixBeforeStart - band.prefixLen === 1) {
    const singleRootIndex = band.prefixLen;
    const beforeRootNode = childAtPathIndex(beforeRootNodes, singleRootIndex);
    const afterRootNode = childAtPathIndex(afterRootNodes, singleRootIndex);

    if (
      beforeRootNode &&
      afterRootNode &&
      NodeApi.isElement(beforeRootNode) &&
      NodeApi.isElement(afterRootNode) &&
      beforeSnapshot.index.keyAt([singleRootIndex]) ===
        snapshot.index.keyAt([singleRootIndex])
    ) {
      const beforeChildren = beforeRootNode.children;
      const afterChildren = afterRootNode.children;
      const bLen = beforeChildren.length;
      const aLen = afterChildren.length;
      const minLen = Math.min(bLen, aLen);
      let childPrefix = 0;

      while (
        childPrefix < minLen &&
        beforeChildren[childPrefix] === afterChildren[childPrefix]
      ) {
        childPrefix += 1;
      }

      let childSuffix = 0;
      const maxSuffix = minLen - childPrefix;

      while (
        childSuffix < maxSuffix &&
        beforeChildren[bLen - 1 - childSuffix] ===
          afterChildren[aLen - 1 - childSuffix]
      ) {
        childSuffix += 1;
      }

      const canUsePerRowBands = bLen === aLen && bLen > 0;

      if (childPrefix > 0 || childSuffix > 0 || canUsePerRowBands) {
        const rowBandCache = new Map<number, RowChildShiftBand | null>();
        const sameChildKeyCache = new Map<number, NodeKey | null>();

        const isSameChildKeyAt = (
          childIndex: number,
          nodeKey: NodeKey
        ): boolean => {
          let cached = sameChildKeyCache.get(childIndex);

          if (cached === undefined) {
            const beforeKey = beforeSnapshot.index.keyAt([
              singleRootIndex,
              childIndex,
            ]);
            const afterKey = snapshot.index.keyAt([
              singleRootIndex,
              childIndex,
            ]);

            cached =
              beforeKey !== null && beforeKey === afterKey ? beforeKey : null;
            sameChildKeyCache.set(childIndex, cached);
          }

          return cached !== null && cached === nodeKey;
        };

        const getRowBand = (childIndex: number): RowChildShiftBand | null => {
          if (!canUsePerRowBands) return null;
          const cached = rowBandCache.get(childIndex);

          if (cached !== undefined) return cached;

          const beforeRow = beforeChildren[childIndex];
          const afterRow = afterChildren[childIndex];
          let computed: RowChildShiftBand | null = null;

          if (
            beforeRow &&
            afterRow &&
            NodeApi.isElement(beforeRow) &&
            NodeApi.isElement(afterRow) &&
            beforeSnapshot.index.keyAt([singleRootIndex, childIndex]) ===
              snapshot.index.keyAt([singleRootIndex, childIndex])
          ) {
            const bRowLen = beforeRow.children.length;
            const aRowLen = afterRow.children.length;
            const rowMin = Math.min(bRowLen, aRowLen);
            let rowPrefix = 0;

            while (
              rowPrefix < rowMin &&
              beforeRow.children[rowPrefix] === afterRow.children[rowPrefix]
            ) {
              rowPrefix += 1;
            }

            let rowSuffix = 0;
            const maxRowSuffix = rowMin - rowPrefix;

            while (
              rowSuffix < maxRowSuffix &&
              beforeRow.children[bRowLen - 1 - rowSuffix] ===
                afterRow.children[aRowLen - 1 - rowSuffix]
            ) {
              rowSuffix += 1;
            }

            if (rowPrefix > 0 || rowSuffix > 0) {
              computed = {
                bLen: bRowLen,
                beforeGrandchildKeyAt: (index) =>
                  beforeSnapshot.index.keyAt([
                    singleRootIndex,
                    childIndex,
                    index,
                  ]),
                delta: aRowLen - bRowLen,
                prefixLen: rowPrefix,
                suffixBeforeStart: bRowLen - rowSuffix,
              };
            }
          }

          rowBandCache.set(childIndex, computed);

          return computed;
        };

        childBand = {
          bLen,
          beforeChildKeyAt: (index) =>
            beforeSnapshot.index.keyAt([singleRootIndex, index]),
          childDelta: aLen - bLen,
          getRowBand,
          isSameChildKeyAt,
          prefixLen: childPrefix,
          rootIndex: singleRootIndex,
          suffixBeforeStart: bLen - childSuffix,
        };
      }
    }
  }

  return {
    ...band,
    beforeRootKeyAt: (index) => {
      if (beforeRootKeys === undefined) {
        if (mountedCount * 4 >= band.bLen) {
          const keys = readSnapshotRootNodeKeys(beforeSnapshot.index);

          beforeRootKeys = keys?.length === band.bLen ? keys : null;
        } else {
          beforeRootKeys = null;
        }
      }

      return beforeRootKeys
        ? (beforeRootKeys[index] ?? null)
        : beforeSnapshot.index.keyAt([index]);
    },
    childBand,
  };
};

const shiftPathByBand = (
  band: RootShiftBand,
  prevPath: Path,
  nodeKey: NodeKey
): 'unchanged' | 'unknown' | Path => {
  const rootIndex = prevPath[0];

  if (rootIndex === undefined || rootIndex < 0 || rootIndex >= band.bLen) {
    return 'unknown';
  }
  if (rootIndex >= band.prefixLen && rootIndex < band.suffixBeforeStart) {
    const { childBand } = band;

    if (
      childBand &&
      rootIndex === childBand.rootIndex &&
      prevPath.length >= 2
    ) {
      const childIndex = prevPath[1];

      if (childIndex < 0 || childIndex >= childBand.bLen) {
        return 'unknown';
      }
      if (
        childIndex >= childBand.prefixLen &&
        childIndex < childBand.suffixBeforeStart
      ) {
        if (prevPath.length === 2) {
          return childBand.isSameChildKeyAt(childIndex, nodeKey)
            ? 'unchanged'
            : 'unknown';
        }
        const rowBand = childBand.getRowBand(childIndex);

        if (!rowBand) return 'unknown';

        const grandchildIndex = prevPath[2];

        if (grandchildIndex < 0 || grandchildIndex >= rowBand.bLen) {
          return 'unknown';
        }
        if (
          grandchildIndex >= rowBand.prefixLen &&
          grandchildIndex < rowBand.suffixBeforeStart
        ) {
          return 'unknown';
        }
        if (
          prevPath.length === 3 &&
          rowBand.beforeGrandchildKeyAt(grandchildIndex) !== nodeKey
        ) {
          return 'unknown';
        }
        if (grandchildIndex < rowBand.prefixLen || rowBand.delta === 0) {
          return 'unchanged';
        }

        const nextGrandchild = grandchildIndex + rowBand.delta;

        if (prevPath.length === 3) {
          return [rootIndex, childIndex, nextGrandchild] as Path;
        }
        if (prevPath.length === 4) {
          return [rootIndex, childIndex, nextGrandchild, prevPath[3]] as Path;
        }
        if (prevPath.length === 5) {
          return [
            rootIndex,
            childIndex,
            nextGrandchild,
            prevPath[3],
            prevPath[4],
          ] as Path;
        }

        return [
          rootIndex,
          childIndex,
          nextGrandchild,
          ...prevPath.slice(3),
        ] as Path;
      }
      if (
        prevPath.length === 2 &&
        childBand.beforeChildKeyAt(childIndex) !== nodeKey
      ) {
        return 'unknown';
      }
      if (childIndex < childBand.prefixLen || childBand.childDelta === 0) {
        return 'unchanged';
      }

      const nextChildIndex = childIndex + childBand.childDelta;

      if (prevPath.length === 2) {
        return [rootIndex, nextChildIndex] as Path;
      }
      if (prevPath.length === 3) {
        return [rootIndex, nextChildIndex, prevPath[2]] as Path;
      }
      if (prevPath.length === 4) {
        return [rootIndex, nextChildIndex, prevPath[2], prevPath[3]] as Path;
      }

      return [rootIndex, nextChildIndex, ...prevPath.slice(2)] as Path;
    }

    return 'unknown';
  }
  if (prevPath.length === 1 && band.beforeRootKeyAt(rootIndex) !== nodeKey) {
    return 'unknown';
  }
  if (rootIndex < band.prefixLen) {
    return 'unchanged';
  }
  if (band.rootDelta === 0) return 'unchanged';
  const nextRootIndex = rootIndex + band.rootDelta;

  return prevPath.length === 1
    ? ([nextRootIndex] as Path)
    : prevPath.length === 2
      ? ([nextRootIndex, prevPath[1]] as Path)
      : ([nextRootIndex, ...prevPath.slice(1)] as Path);
};

export const syncPliteNodePathBindingsToDOM = <V extends Value>(
  editor: Editor<V>,
  changed?: EditorCommitChanged,
  root?: NamedRootKey,
  commit?: EditorCommit<V>,
  snapshot?: EditorSnapshot<V>
) => {
  const owner = getEditorRuntime(editor);
  const runtimeElementMap = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner);
  const flowElementMap = EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner);

  if (!runtimeElementMap?.size && !flowElementMap?.size) return;

  const domRootRuntime = findEditorDOMRootRuntime(editor);
  const skipObserverMark = Boolean(domRootRuntime);

  const syncAll = () => {
    const shiftBand = computeRootShiftBand(
      commit,
      snapshot,
      root,
      (runtimeElementMap?.size ?? 0) + (flowElementMap?.size ?? 0)
    );
    let snapshotIndex:
      | Readonly<{ pathOf: (key: NodeKey) => Path | null }>
      | undefined = snapshot?.index;
    const resolvePath = (nodeKey: NodeKey): Path | null => {
      if (snapshotIndex === undefined) {
        snapshotIndex = editor.read((state) => state.runtime.snapshot().index);
      }

      return snapshotIndex.pathOf(nodeKey);
    };

    if (runtimeElementMap) {
      for (const [nodeKey, allElements] of runtimeElementMap) {
        if (shiftBand && allElements.size === 1) {
          const single = allElements.values().next().value as HTMLElement;

          if (ELEMENT_TO_EDITOR.get(single) === editor) {
            const prevPath = ELEMENT_TO_PATH.get(single);

            if (prevPath) {
              const fastResult = shiftPathByBand(shiftBand, prevPath, nodeKey);

              if (fastResult === 'unchanged') continue;
              if (fastResult !== 'unknown' && single.isConnected) {
                syncPliteElementPath({
                  editor,
                  element: single,
                  nodeKey,
                  path: fastResult,
                  skipNodeKeyCheck: true,
                  skipObserverMark,
                });
                continue;
              }
            }
          }
        }

        if (changed && !keyMovedAt(changed, nodeKey, root)) {
          continue;
        }

        let path: Path | null | undefined;
        let hasConnected = false;

        for (const element of allElements) {
          if (!element.isConnected) {
            allElements.delete(element);
            continue;
          }
          if (ELEMENT_TO_EDITOR.get(element) !== editor) continue;
          hasConnected = true;

          if (path === undefined) {
            path = resolvePath(nodeKey);
          }

          if (!path) {
            ELEMENT_TO_NODE.delete(element);
            ELEMENT_TO_PATH.delete(element);
            if (!skipObserverMark) {
              markDOMSyncMutationTarget(
                element,
                'attributes',
                'data-editor-path'
              );
            }
            element.removeAttribute('data-editor-path');
            continue;
          }

          syncPliteElementPath({
            editor,
            element,
            nodeKey,
            path,
            skipNodeKeyCheck: Boolean(changed),
            skipObserverMark,
          });
        }

        if (!hasConnected && allElements.size === 0) {
          runtimeElementMap.delete(nodeKey);
        }
      }
    }

    if (flowElementMap) {
      for (const [nodeKey, allElements] of flowElementMap) {
        if (shiftBand && allElements.size === 1) {
          const single = allElements.values().next().value as HTMLElement;

          if (ELEMENT_TO_EDITOR.get(single) === editor) {
            const prevPath =
              ELEMENT_TO_PATH.get(single) ??
              readDOMTextFlowRecordPath(single, nodeKey);

            if (prevPath) {
              const fastResult = shiftPathByBand(shiftBand, prevPath, nodeKey);

              if (fastResult === 'unchanged') continue;
              if (fastResult !== 'unknown' && single.isConnected) {
                syncDOMTextFlowRecordPath(single, nodeKey, fastResult);
                if (single.getAttribute('data-editor-node-key') === nodeKey) {
                  syncPliteElementPath({
                    editor,
                    element: single,
                    nodeKey,
                    path: fastResult,
                    skipNodeKeyCheck: true,
                    skipObserverMark,
                  });
                }
                continue;
              }
            }
          }
        }

        if (changed && !keyMovedAt(changed, nodeKey, root)) {
          continue;
        }

        let path: Path | null | undefined;

        for (const element of allElements) {
          if (!element.isConnected) {
            allElements.delete(element);
            continue;
          }
          if (ELEMENT_TO_EDITOR.get(element) !== editor) continue;

          if (path === undefined) {
            path = resolvePath(nodeKey);
          }

          syncDOMTextFlowRecordPath(element, nodeKey, path);

          if (!path) {
            ELEMENT_TO_PATH.delete(element);
            if (element.getAttribute('data-editor-node-key') === nodeKey) {
              if (!skipObserverMark) {
                markDOMSyncMutationTarget(
                  element,
                  'attributes',
                  'data-editor-path'
                );
              }
              element.removeAttribute('data-editor-path');
            }
            continue;
          }

          if (element.getAttribute('data-editor-node-key') === nodeKey) {
            syncPliteElementPath({
              editor,
              element,
              nodeKey,
              path,
              skipNodeKeyCheck: true,
              skipObserverMark,
            });
          }
        }

        if (allElements.size === 0) {
          flowElementMap.delete(nodeKey);
        }
      }
    }
  };

  if (domRootRuntime) {
    domRootRuntime.runUnobservedDOMMutation(syncAll);
  } else {
    syncAll();
  }
};

export const getPliteNodeElementByPath = (
  editor: Editor,
  path: readonly number[],
  root = findEditorDOMRootRuntime(editor)?.rootRef.current ?? null
) => {
  const nodeKey = editorGetNodeKey(editor, path);
  const owner = getEditorRuntime(editor);

  if (nodeKey) {
    const flowElements = getMountedFlowElements(
      EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner),
      nodeKey
    );
    const flowElement = root
      ? flowElements.find(
          (element) => element.closest('[data-editor="true"]') === root
        )
      : flowElements.length === 1
        ? flowElements[0]
        : null;
    if (flowElement) return flowElement;

    const expectedPathAttr = formatPathAttr(path);
    const runtimeElements = getMountedFlowElements(
      EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner),
      nodeKey
    ).filter(
      (element) => element.getAttribute('data-editor-path') === expectedPathAttr
    );
    const runtimeElement = root
      ? runtimeElements.find(
          (element) => element.closest('[data-editor="true"]') === root
        )
      : runtimeElements.length === 1
        ? runtimeElements[0]
        : null;
    if (runtimeElement) return runtimeElement;
  }

  return null;
};

export const didSyncTextPathToDOM = (editor: Editor, path: readonly number[]) =>
  EDITOR_TO_SYNCED_TEXT_PATHS.get(getEditorRuntime(editor))?.has(
    pathKey(path)
  ) ?? false;

export const getEditorTextRenderRevisionMap = (
  editor: Editor
): ReadonlyMap<NodeKey, number> | undefined =>
  EDITOR_TO_TEXT_RENDER_REVISIONS.get(getEditorRuntime(editor));

export const getDOMTextRenderRevision = (
  editor: Editor,
  nodeKeys: readonly NodeKey[]
) => {
  const revisions = EDITOR_TO_TEXT_RENDER_REVISIONS.get(
    getEditorRuntime(editor)
  );

  return nodeKeys.reduce(
    (revision, nodeKey) => revision + (revisions?.get(nodeKey) ?? 0),
    0
  );
};

const bumpDOMTextRenderRevision = (editor: Editor, nodeKey: NodeKey) => {
  const owner = getEditorRuntime(editor);
  const revisions =
    EDITOR_TO_TEXT_RENDER_REVISIONS.get(owner) ?? new Map<NodeKey, number>();

  revisions.set(nodeKey, (revisions.get(nodeKey) ?? 0) + 1);
  EDITOR_TO_TEXT_RENDER_REVISIONS.set(owner, revisions);
};

export const recordDrawnBlockDirection = (
  editor: Editor,
  nodeKey: NodeKey,
  direction: 'ltr' | 'rtl' | undefined
) => {
  const owner = getEditorRuntime(editor);
  const directions =
    EDITOR_TO_DRAWN_BLOCK_DIRECTIONS.get(owner) ??
    new Map<NodeKey, 'ltr' | 'rtl' | undefined>();

  directions.set(nodeKey, direction);
  EDITOR_TO_DRAWN_BLOCK_DIRECTIONS.set(owner, directions);
};

const readStaleDirectionBlockKey = (
  editor: Editor,
  textPath: Path,
  checkedBlockKeys: Set<NodeKey>
) => {
  for (
    let path = textPath.slice(0, -1) as Path;
    path.length > 0;
    path = path.slice(0, -1) as Path
  ) {
    const node = readRuntimeNode(editor, path);

    if (!node || !NodeApi.isElement(node)) return null;
    if (editorIsInline(editor, node)) continue;

    const nodeKey = editorGetNodeKey(editor, path);

    if (!nodeKey || checkedBlockKeys.has(nodeKey)) return null;

    checkedBlockKeys.add(nodeKey);

    const drawn = EDITOR_TO_DRAWN_BLOCK_DIRECTIONS.get(
      getEditorRuntime(editor)
    );

    return drawn?.has(nodeKey) &&
      drawn.get(nodeKey) !== getTextBlockDirection(editor, node)
      ? nodeKey
      : null;
  }

  return null;
};

/** Remounts a line element from the model after the browser removed DOM that React still owns. */
export const useRebuildLine = (editor: Editor) => {
  const { invalidate } = useRequiredEditorSelectorContext();

  return useCallback(
    (lineKey: NodeKey) => {
      bumpDOMTextRenderRevision(editor, lineKey);
      invalidate([lineKey]);
    },
    [editor, invalidate]
  );
};

const parseDOMPath = (value: string | null): Path | null => {
  if (!value) {
    return null;
  }

  const path = value.split(',').map((part) => Number.parseInt(part, 10));

  return path.every(Number.isFinite) ? path : null;
};

export const getPliteNodePathFromDOMElement = (
  element: Element
): Path | null =>
  isDOMHTMLElement(element)
    ? (ELEMENT_TO_PATH.get(element) ??
      parseDOMPath(element.getAttribute('data-editor-path')))
    : null;

const isRendererOnlyStringShape = (stringElement: Element, text: string) =>
  stringElement.hasAttribute('data-editor-length') ||
  text.endsWith('\n') ||
  stringElement.childNodes.length > 1;

const syncChangedTextToElement = ({
  element,
  nextText,
}: {
  element: HTMLElement;
  nextText: string;
}) => {
  const canUseDOMTextSync =
    element.getAttribute('data-editor-dom-sync') === 'true';
  const strings = element.querySelectorAll('[data-editor-string="true"]');
  const isRetainedTextFlow =
    element.getAttribute('data-editor-text-flow-host') === 'true';

  if (canUseDOMTextSync && isRetainedTextFlow) {
    if (nextText.length === 0) {
      recordDOMTextSyncProfile('skip-empty-retained-flow');
      return false;
    }
    recordDOMTextSyncProfile('retained-flow-owner');
    return true;
  }

  if (
    canUseDOMTextSync &&
    strings.length === 1 &&
    !isRendererOnlyStringShape(strings[0], nextText) &&
    element.textContent?.replace(/\uFEFF/g, '') === nextText
  ) {
    claimCanonicalStringDOM(strings[0]);
    recordDOMTextSyncProfile('already-synced-custom-shell');
    return true;
  }

  if (!canUseDOMTextSync || strings.length !== 1) {
    recordDOMTextSyncProfile('skip-disabled');
    return false;
  }

  const stringElement = strings[0];

  if (isRendererOnlyStringShape(stringElement, nextText)) {
    recordDOMTextSyncProfile('skip-renderer-shape');
    return false;
  }

  if (nextText.length === 0) {
    markDOMSyncMutationTarget(stringElement, 'childList');
    stringElement.textContent = '';
    recordDOMTextSyncProfile('skip-empty-text');
    return false;
  }

  const textNode = Array.from(stringElement.childNodes).find(
    (child) => child.nodeType === Node.TEXT_NODE
  );

  if (textNode) {
    if (textNode.nodeValue === nextText) {
      markDOMSyncMutationTarget(textNode, 'characterData');
      recordDOMTextSyncProfile('already-synced');
      return true;
    }
    markDOMSyncMutationTarget(textNode, 'characterData');
    textNode.nodeValue = nextText;
  } else {
    if (stringElement.textContent === nextText) {
      markDOMSyncMutationTarget(stringElement, 'childList');
      recordDOMTextSyncProfile('already-synced');
      return true;
    }
    markDOMSyncMutationTarget(stringElement, 'childList');
    stringElement.textContent = nextText;
  }

  recordDOMTextSyncProfile('success');
  return true;
};

const getMappedTextElements = (
  runtimeElementMap: Map<NodeKey, Set<HTMLElement>>,
  nodeKey: NodeKey
) => {
  const mappedElements = runtimeElementMap.get(nodeKey);

  if (!mappedElements) return [];

  const elements: HTMLElement[] = [];

  for (const element of mappedElements) {
    if (
      element.isConnected &&
      (element.getAttribute('data-editor-node-key') === nodeKey ||
        element.getAttribute('data-editor-text-flow-host') === 'true')
    ) {
      elements.push(element);
    } else {
      mappedElements.delete(element);
    }
  }

  if (mappedElements.size === 0) runtimeElementMap.delete(nodeKey);

  return elements;
};

const claimCanonicalStringDOM = (stringElement: Element) => {
  markDOMSyncMutationTarget(stringElement, 'childList');

  for (const child of stringElement.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      markDOMSyncMutationTarget(child, 'characterData');
    }
  }
};

const readTextAtPath = (editor: Editor, path: Path) => {
  if (!editorHasPath(editor, path)) return undefined;

  const entry = editor.read((state) => state.nodes.get(path));

  if (!entry) return null;

  const [node] = entry;

  return 'text' in node && typeof node.text === 'string' ? node.text : null;
};

export const syncChangedTextToDOM = <V extends Value>(
  editor: Editor<V>,
  changedTextNodeKeys: readonly NodeKey[]
) => {
  const owner = getEditorRuntime(editor);
  const synced = new Set<string>();
  const invalidatedNodeKeys = new Set<NodeKey>();
  const checkedBlockKeys = new Set<NodeKey>();
  let requiresGlobalRender = false;
  const runtimeElementMap = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner);
  const flowElementMap = EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner);
  const result = () => ({
    changedTextCount: changedTextNodeKeys.length,
    invalidatedNodeKeys: [...invalidatedNodeKeys],
    requiresGlobalRender,
    syncedTextCount: synced.size,
  });
  const publishSyncedPaths = () => {
    EDITOR_TO_SYNCED_TEXT_PATHS.set(owner, synced);
  };

  if (changedTextNodeKeys.length > 0) {
    recordDOMTextSyncProfile('attempt');
  }

  if (!runtimeElementMap && !flowElementMap) {
    recordDOMTextSyncProfile('skip-no-runtime-map');
    publishSyncedPaths();
    return result();
  }

  for (const nodeKey of changedTextNodeKeys) {
    const path = editorGetPathByNodeKey(editor, nodeKey);

    if (!path) {
      recordDOMTextSyncProfile('skip-no-path');
      continue;
    }

    const key = pathKey(path);
    const elements = [
      ...new Set([
        ...getMountedFlowElements(flowElementMap, nodeKey),
        ...(runtimeElementMap
          ? getMappedTextElements(runtimeElementMap, nodeKey)
          : []),
      ]),
    ];

    if (elements.length === 0) {
      recordDOMTextSyncProfile('skip-no-element');
      continue;
    }

    const text = readTextAtPath(editor, path);

    if (text === undefined) {
      recordDOMTextSyncProfile('skip-missing-path');
      continue;
    }

    if (text === null) {
      recordDOMTextSyncProfile('skip-non-text');
      continue;
    }

    let didSyncEveryElement = true;
    let requiresRemount = false;
    for (const element of elements) {
      const runtime = findDOMRootRuntime(element);

      // A leased host's own render queues its write on the lease, so its
      // commit invalidates only that leaf instead of forcing a full render.
      if (
        runtime?.adapter instanceof EditableDOMRuntime &&
        runtime.adapter.compositionLease.protectsDesktopHost(element)
      ) {
        recordDOMTextSyncProfile('skip-composition');
        requiresRemount = true;
        didSyncEveryElement = false;
        continue;
      }
      if (runtime ? runtime.isComposing() : editor.read.view.isComposing()) {
        recordDOMTextSyncProfile('skip-composition');
        requiresGlobalRender = true;
        requiresRemount = true;
        didSyncEveryElement = false;
        continue;
      }
      const canUseDOMTextSync =
        element.getAttribute('data-editor-dom-sync') === 'true';
      if (
        !syncChangedTextToElement({
          element,
          nextText: text,
        })
      ) {
        didSyncEveryElement = false;
        requiresRemount ||= canUseDOMTextSync;
      }
    }

    const staleDirectionBlockKey = readStaleDirectionBlockKey(
      editor,
      path,
      checkedBlockKeys
    );

    if (staleDirectionBlockKey) invalidatedNodeKeys.add(staleDirectionBlockKey);
    if (didSyncEveryElement) {
      synced.add(key);
    } else {
      if (
        requiresRemount &&
        !elements.some((element) =>
          findMountedEditableDOMRuntime(element)?.isCompositionDOMNodeProtected(
            element
          )
        )
      ) {
        bumpDOMTextRenderRevision(editor, nodeKey);
      }
      invalidatedNodeKeys.add(nodeKey);
    }
  }

  publishSyncedPaths();
  return result();
};

const bindPliteNodeElement = ({
  editor,
  node,
  providedEditorNode,
  providedPath,
  nodeKey,
}: {
  editor: Editor;
  node: Node;
  providedEditorNode: Descendant | null;
  providedPath?: Path | null;
  nodeKey: NodeKey;
}) => {
  const path = providedPath ?? editorGetPathByNodeKey(editor, nodeKey);

  if (!path || node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }
  const element = node as HTMLElement;

  let editorNode: Descendant | undefined;

  if (providedPath && providedEditorNode) {
    editorNode = providedEditorNode;
  } else {
    const livePliteNode = editor.read((state) => {
      const candidate = state.nodes.get(path)?.[0];

      return candidate && NodeApi.isDescendant(candidate)
        ? candidate
        : undefined;
    });

    editorNode =
      providedEditorNode === livePliteNode ? providedEditorNode : livePliteNode;
  }

  if (!editorNode) {
    return null;
  }
  const key = getOrCreateDOMNodeKey(editor, nodeKey, editorNode);
  const keyToElement = EDITOR_TO_KEY_TO_ELEMENT.get(editor) ?? new WeakMap();

  if (!EDITOR_TO_KEY_TO_ELEMENT.has(editor)) {
    EDITOR_TO_KEY_TO_ELEMENT.set(editor, keyToElement);
  }

  keyToElement.set(key, element);
  NODE_TO_ELEMENT.set(editorNode, element);
  ELEMENT_TO_NODE.set(element, editorNode);
  const renderBind =
    providedEditorNode && !isTextNode(providedEditorNode)
      ? { node: providedEditorNode }
      : null;
  if (renderBind) {
    ELEMENT_TO_RENDER_BIND.set(element, renderBind);
  }
  ELEMENT_TO_EDITOR.set(element, editor);
  syncPliteElementPath({ editor, element, path, nodeKey });
  const cleanupNodeKeyElement = bindNodeKeyElement(editor, nodeKey, element);

  return () => {
    cleanupNodeKeyElement();

    const ownsElement = ELEMENT_TO_EDITOR.get(element) === editor;
    const currentNode = ELEMENT_TO_NODE.get(element);

    if (keyToElement.get(key) === element) {
      keyToElement.delete(key);
    }
    if (ownsElement && currentNode && currentNode !== editorNode) {
      const currentKey = NODE_TO_KEY.get(currentNode);

      if (currentKey && keyToElement.get(currentKey) === element) {
        keyToElement.delete(currentKey);
      }
      if (NODE_TO_ELEMENT.get(currentNode) === element) {
        NODE_TO_ELEMENT.delete(currentNode);
      }
    }

    if (NODE_TO_ELEMENT.get(editorNode) === element) {
      NODE_TO_ELEMENT.delete(editorNode);
    }

    if (ownsElement || currentNode === editorNode) {
      ELEMENT_TO_NODE.delete(element);
    }
    if (ownsElement) {
      ELEMENT_TO_EDITOR.delete(element);
      ELEMENT_TO_RENDER_BIND.delete(element);
    } else if (
      renderBind &&
      ELEMENT_TO_RENDER_BIND.get(element) === renderBind
    ) {
      ELEMENT_TO_RENDER_BIND.delete(element);
    }

    const currentPath = ELEMENT_TO_PATH.get(element);
    if (currentPath) {
      ELEMENT_TO_PATH.delete(element);
    }

    if (element.getAttribute('data-editor-node-key') === nodeKey) {
      markDOMSyncMutationTarget(element, 'attributes', 'data-editor-path');
      element.removeAttribute('data-editor-path');
      markDOMSyncMutationTarget(element, 'attributes', 'data-editor-node-key');
      element.removeAttribute('data-editor-node-key');
    }
  };
};

export const createPliteNodeFlowRootBinding = ({
  editor,
  node,
  onBindChange,
}: {
  editor: Editor;
  node: HTMLElement;
  onBindChange?: (nodeKey: NodeKey) => void;
}) => {
  const keyToElement = EDITOR_TO_KEY_TO_ELEMENT.get(editor) ?? new WeakMap();
  if (!EDITOR_TO_KEY_TO_ELEMENT.has(editor)) {
    EDITOR_TO_KEY_TO_ELEMENT.set(editor, keyToElement);
  }
  const owner = getEditorRuntime(editor);
  const flowElements =
    EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner) ??
    new Map<NodeKey, Set<HTMLElement>>();

  if (!EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.has(owner)) {
    EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.set(owner, flowElements);
  }

  let boundCount = 0;

  const bind = (nodeKey: NodeKey, editorNode: Descendant) => {
    const key = getOrCreateDOMNodeKey(editor, nodeKey, editorNode);
    keyToElement.set(key, node);
    ELEMENT_TO_EDITOR.set(node, editor);
    const elements = flowElements.get(nodeKey) ?? new Set<HTMLElement>();
    if (!elements.has(node)) {
      boundCount += 1;
    }
    elements.add(node);
    flowElements.set(nodeKey, elements);
    NODE_TO_ELEMENT.set(editorNode, node);
    onBindChange?.(nodeKey);
  };

  return {
    bind,
    bindAll(
      entries: ReadonlyArray<
        Readonly<{
          node: Descendant;
          nodeKey: NodeKey;
        }>
      >
    ) {
      for (const { node: editorNode, nodeKey } of entries) {
        bind(nodeKey, editorNode);
      }
    },
    node,
    release(nodeKey: NodeKey, editorNode: Descendant) {
      const key = EDITOR_TO_RUNTIME_ID_TO_KEY.get(editor)?.get(nodeKey);
      if (key && keyToElement.get(key) === node) {
        keyToElement.delete(key);
      }
      const elements = flowElements.get(nodeKey);
      if (elements?.delete(node)) {
        boundCount = Math.max(0, boundCount - 1);
      }
      if (elements?.size === 0) flowElements.delete(nodeKey);
      if (boundCount === 0) {
        if (ELEMENT_TO_EDITOR.get(node) === editor) {
          ELEMENT_TO_EDITOR.delete(node);
        }
        ELEMENT_TO_NODE.delete(node);
      } else if (ELEMENT_TO_NODE.get(node) === editorNode) {
        ELEMENT_TO_NODE.delete(node);
      }
      if (NODE_TO_ELEMENT.get(editorNode) === node) {
        NODE_TO_ELEMENT.delete(editorNode);
      }
      onBindChange?.(nodeKey);
    },
  };
};

export const getPliteNodeElementByKey = (
  editor: Editor,
  nodeKey: NodeKey,
  root: HTMLElement
) => {
  const owner = getEditorRuntime(editor);
  const isOwnElement = (element: HTMLElement) =>
    ELEMENT_TO_EDITOR.get(element) === editor && root.contains(element);

  for (const element of EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner)?.get(
    nodeKey
  ) ?? []) {
    if (isOwnElement(element)) return element;
  }

  for (const element of EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner)?.get(
    nodeKey
  ) ?? []) {
    if (element.isConnected && isOwnElement(element)) return element;
  }

  return null;
};

export const holdsPliteNodeKeyElement = (
  editor: Editor,
  nodeKey: NodeKey,
  node: Node
) =>
  isDOMElement(node) &&
  [node, ...node.querySelectorAll('[data-editor-node-key]')].some(
    (element) =>
      element.getAttribute('data-editor-node-key') === nodeKey &&
      ELEMENT_TO_EDITOR.get(element as HTMLElement) === editor
  );

export const isPliteNodeFlowRootBound = (
  editor: Editor,
  nodeKey: NodeKey,
  root?: HTMLElement | null
) =>
  getMountedFlowElements(
    EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(getEditorRuntime(editor)),
    nodeKey
  ).some(
    (element) =>
      root === undefined ||
      (!!root && element.closest('[data-editor="true"]') === root)
  );

export const hasMountedUnretainedPliteNodeKey = (
  editor: Editor,
  nodeKeys: readonly NodeKey[],
  root: HTMLElement | null,
  isExternallyRetained: (nodeKey: NodeKey) => boolean
) => {
  if (!root || nodeKeys.length === 0) return false;

  const owner = getEditorRuntime(editor);
  const flowByKey = EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner);
  const runtimeByKey = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner);

  for (const nodeKey of nodeKeys) {
    if (isExternallyRetained(nodeKey)) continue;

    const flowElements = flowByKey?.get(nodeKey);
    let flowRetained = false;

    if (flowElements && flowElements.size > 0) {
      for (const element of flowElements) {
        if (
          element.isConnected &&
          ELEMENT_TO_EDITOR.get(element) === editor &&
          root.contains(element)
        ) {
          flowRetained = true;
          break;
        }
      }
    }
    if (flowRetained) continue;

    const runtimeElements = runtimeByKey?.get(nodeKey);

    if (!runtimeElements || runtimeElements.size === 0) continue;
    for (const element of runtimeElements) {
      if (
        element.isConnected &&
        ELEMENT_TO_EDITOR.get(element) === editor &&
        root.contains(element)
      ) {
        return true;
      }
    }
  }

  return false;
};

/**
 * Return a callback ref that binds a DOM node to a Plite node runtime.
 *
 * Use this from custom renderers or DOM-coverage shells that must keep
 * DOM-to-Plite translation accurate for a known runtime, node, or path.
 */
type PliteNodeRefBindingState = {
  boundDecorationStore: PliteDecorationStore | null;
  boundEditableRuntime: EditableDOMRuntime | null;
  boundEditor: Editor | null;
  boundEditorNode: Descendant | null;
  boundNodeKey: NodeKey | null;
  boundPath: Path | null;
  boundSkipNativeClaim: boolean;
  callback: (nextNode: Node | null) => void;
  cleanup: (() => void) | null;
  decorationStore: PliteDecorationStore | null;
  editableRuntime: EditableDOMRuntime | null;
  editor: Editor | null;
  editorNode: Descendant | null;
  justBoundInRef: boolean;
  node: Node | null;
  nodeKey: NodeKey | null;
  path: Path | null;
  skipNativeClaim: boolean;
};

const bindPliteNodeFromState = (
  state: PliteNodeRefBindingState,
  nextNode: Node | null
) => {
  state.cleanup?.();
  state.cleanup = null;

  const {
    decorationStore,
    editableRuntime,
    editor,
    editorNode: providedEditorNode,
    nodeKey,
    path: providedPath,
    skipNativeClaim,
  } = state;

  state.boundEditor = editor;
  state.boundNodeKey = nodeKey;
  state.boundEditorNode = providedEditorNode;
  state.boundPath = providedPath;
  state.boundDecorationStore = decorationStore;
  state.boundEditableRuntime = editableRuntime;
  state.boundSkipNativeClaim = skipNativeClaim;

  if (!nextNode || !editor || !nodeKey) {
    return;
  }

  const detachNode = bindPliteNodeElement({
    editor,
    node: nextNode,
    providedEditorNode,
    providedPath,
    nodeKey,
  });

  if (!detachNode) return;

  const isHtmlElement = isDOMHTMLElement(nextNode);
  const dataEditorNode = isHtmlElement
    ? nextNode.getAttribute('data-editor-node')
    : null;
  const releaseNativeClaim =
    !skipNativeClaim && dataEditorNode === 'text'
      ? editableRuntime?.externalText.claimNativeProjection(nodeKey)
      : undefined;
  const isElementHost = dataEditorNode === 'element';
  let unsubscribeNodeDecorations: (() => void) | undefined;

  if (isElementHost && decorationStore) {
    const initialDecorations =
      decorationStore.getNodeDecorationsSnapshot(nodeKey);

    if (initialDecorations.length > 0) {
      applyNodeDecorationsToElement(
        nextNode as HTMLElement,
        initialDecorations
      );
    }
    unsubscribeNodeDecorations = decorationStore.subscribeNodeDecorations(
      nodeKey,
      () => {
        applyNodeDecorationsToElement(
          nextNode as HTMLElement,
          decorationStore.getNodeDecorationsSnapshot(nodeKey)
        );
      }
    );
  }
  editableRuntime?.renderContract.noteBind(nodeKey);
  state.cleanup = () => {
    unsubscribeNodeDecorations?.();
    if (isElementHost) {
      clearNodeDecorationsFromElement(nextNode as HTMLElement);
    }
    releaseNativeClaim?.();
    editableRuntime?.restorePrunedLineBeforeUnbind();
    detachNode();
    editableRuntime?.renderContract.noteBind(nodeKey);
  };
  if (releaseNativeClaim) {
    editableRuntime?.externalText.assertNativeProjection(nodeKey);
  }
  editableRuntime?.requestSelectionExportAfterDOMCommit();
};

const createPliteNodeRefBindingState = (
  editor: Editor | null,
  editableRuntime: EditableDOMRuntime | null,
  decorationStore: PliteDecorationStore | null,
  nodeKey: NodeKey | null,
  editorNode: Descendant | null,
  path: Path | null,
  skipNativeClaim: boolean
): PliteNodeRefBindingState => {
  const state: PliteNodeRefBindingState = {
    boundDecorationStore: null,
    boundEditableRuntime: null,
    boundEditor: null,
    boundEditorNode: null,
    boundNodeKey: null,
    boundPath: null,
    boundSkipNativeClaim: false,
    callback: (nextNode: Node | null) => {
      if (state.node === nextNode) return;
      state.node = nextNode;
      if (!nextNode) {
        state.editableRuntime?.importUnreadPressBeforeUnmount(null);
      }
      bindPliteNodeFromState(state, nextNode);
      state.justBoundInRef = nextNode !== null;
    },
    cleanup: null,
    decorationStore,
    editableRuntime,
    editor,
    editorNode,
    justBoundInRef: false,
    node: null,
    nodeKey,
    path,
    skipNativeClaim,
  };

  return state;
};

const syncPliteNodeRefStateAfterRender = (
  current: PliteNodeRefBindingState,
  editor: Editor | null,
  editableRuntime: EditableDOMRuntime | null,
  decorationStore: PliteDecorationStore | null,
  nodeKey: NodeKey | null,
  providedEditorNode: Descendant | null,
  providedPath: Path | null,
  skipNativeClaim: boolean
) => {
  current.editor = editor;
  current.nodeKey = nodeKey;
  current.editorNode = providedEditorNode;
  current.path = providedPath;
  current.decorationStore = decorationStore;
  current.editableRuntime = editableRuntime;
  current.skipNativeClaim = skipNativeClaim;

  if (
    current.justBoundInRef &&
    current.boundEditor === editor &&
    current.boundNodeKey === nodeKey &&
    current.boundEditorNode === providedEditorNode &&
    current.boundPath === providedPath &&
    current.boundDecorationStore === decorationStore &&
    current.boundEditableRuntime === editableRuntime &&
    current.boundSkipNativeClaim === skipNativeClaim
  ) {
    current.justBoundInRef = false;
    return;
  }
  current.justBoundInRef = false;

  const element = current.node;

  if (!element) {
    const { cleanup } = current;

    if (cleanup) {
      cleanup();
      current.cleanup = null;
    }
    return;
  }

  if (
    current.boundEditor !== editor ||
    current.boundNodeKey !== nodeKey ||
    current.boundDecorationStore !== decorationStore ||
    current.boundEditableRuntime !== editableRuntime ||
    current.boundSkipNativeClaim !== skipNativeClaim
  ) {
    bindPliteNodeFromState(current, element);
    return;
  }

  if (
    current.boundEditorNode !== providedEditorNode &&
    editor &&
    nodeKey &&
    isDOMHTMLElement(element)
  ) {
    // Update node weak-maps in place without removing/re-adding DOM attributes
    // or wiping applied NodeDecorations when the same element host re-renders.
    const previousNode = current.boundEditorNode;

    if (previousNode && NODE_TO_ELEMENT.get(previousNode) === element) {
      NODE_TO_ELEMENT.delete(previousNode);
    }
    const livePath = providedPath ?? editorGetPathByNodeKey(editor, nodeKey);
    const nextNode =
      providedEditorNode ??
      (livePath
        ? editor.read((state) => {
            const candidate = state.nodes.get(livePath)?.[0];

            return candidate && NodeApi.isDescendant(candidate)
              ? candidate
              : null;
          })
        : null);

    if (nextNode) {
      const key = getOrCreateDOMNodeKey(editor, nodeKey, nextNode);
      const keyToElement = EDITOR_TO_KEY_TO_ELEMENT.get(editor);

      keyToElement?.set(key, element);
      NODE_TO_ELEMENT.set(nextNode, element);
      ELEMENT_TO_NODE.set(element, nextNode);
      if (!isTextNode(nextNode)) {
        ELEMENT_TO_RENDER_BIND.set(element, { node: nextNode });
      } else {
        ELEMENT_TO_RENDER_BIND.delete(element);
      }
    }
    current.boundEditorNode = providedEditorNode;
    current.boundPath = providedPath;
    editableRuntime?.renderContract.noteBind(nodeKey);
    editableRuntime?.requestSelectionExportAfterDOMCommit();
  }

  if (!editor || !nodeKey || !isDOMHTMLElement(element)) {
    return;
  }

  editableRuntime?.externalText.assertNativeProjection(nodeKey);
  const livePath = providedPath ?? editorGetPathByNodeKey(editor, nodeKey);
  const boundPath = ELEMENT_TO_PATH.get(element);

  if (
    livePath &&
    (!boundPath ||
      pathKey(boundPath) !== pathKey(livePath) ||
      element.getAttribute('data-editor-path') !== livePath.join(','))
  ) {
    syncPliteElementPath({
      editor,
      element,
      path: livePath,
      nodeKey,
    });
  }
  if (
    decorationStore?.hasSources() &&
    element.getAttribute('data-editor-node') === 'element'
  ) {
    reapplyNodeDecorationsAfterRender(
      element,
      decorationStore.getNodeDecorationsSnapshot(nodeKey)
    );
  }
};

const disposePliteNodeRefState = (current: PliteNodeRefBindingState) => {
  const { cleanup } = current;

  if (cleanup) {
    cleanup();
    current.cleanup = null;
  }
};

const usePliteNodeRefBindingCore = (
  editor: Editor | null,
  editableRuntime: EditableDOMRuntime | null,
  decorationStore: PliteDecorationStore | null,
  nodeKey: NodeKey | null,
  providedEditorNode: Descendant | null,
  providedPath: Path | null,
  skipNativeClaim: boolean
) => {
  const [state] = useState<PliteNodeRefBindingState>(() =>
    createPliteNodeRefBindingState(
      editor,
      editableRuntime,
      decorationStore,
      nodeKey,
      providedEditorNode,
      providedPath,
      skipNativeClaim
    )
  );

  useIsomorphicLayoutEffect(() => {
    syncPliteNodeRefStateAfterRender(
      state,
      editor,
      editableRuntime,
      decorationStore,
      nodeKey,
      providedEditorNode,
      providedPath,
      skipNativeClaim
    );
  });

  useIsomorphicLayoutEffect(
    () => () => {
      disposePliteNodeRefState(state);
    },
    [state]
  );

  return state.callback;
};

export const usePliteNodeRefWithEnv = (
  editor: Editor | null,
  editableRuntime: EditableDOMRuntime | null,
  decorationStore: PliteDecorationStore | null,
  nodeKey: NodeKey | null,
  editorNode: Descendant | null,
  path: Path | null
) =>
  usePliteNodeRefBindingCore(
    editor,
    editableRuntime,
    decorationStore,
    nodeKey,
    editorNode,
    path,
    false
  );

export const usePliteNodeRef = (
  nodeKey: NodeKey | null,
  options: {
    editorNode?: Descendant | null;
    path?: Path | null;
    skipNativeClaim?: boolean;
  } = {}
) => {
  const viewContext = useOptionalPliteViewContext();
  const editor = viewContext?.editor ?? null;
  const editableRuntime = useContext(EditableDOMRuntimeContext);
  const decorationStore = viewContext?.decorationManager ?? null;

  return usePliteNodeRefBindingCore(
    editor,
    editableRuntime,
    decorationStore,
    nodeKey,
    options.editorNode ?? null,
    options.path ?? null,
    options.skipNativeClaim ?? false
  );
};

export const usePliteNodeKeyDOMValue = (nodeKey: NodeKey | null) => {
  // Publish hydration-safe local tokens only until React mounts.
  const hydrated = useRootHydrated();

  if (!nodeKey) return undefined;

  return hydrated ? nodeKey : getNodeKeyDOMValue(nodeKey);
};

export type NativeNodeBinder = Readonly<{
  bind: (
    element: HTMLElement,
    editorNode: Descendant,
    path: Path,
    pathAttr: string,
    pathDotKey: string,
    nodeKey: NodeKey
  ) => void;
  unbind: (
    element: HTMLElement,
    editorNode: Descendant,
    pathDotKey: string,
    nodeKey: NodeKey
  ) => void;
  update: (
    element: HTMLElement,
    prevNode: Descendant,
    nextNode: Descendant,
    path: Path,
    pathAttr: string,
    prevPathAttr: string,
    prevPathDotKey: string,
    nextPathDotKey: string,
    nodeKey: NodeKey
  ) => void;
}>;

export const createNativeNodeBinder = (editor: Editor): NativeNodeBinder => {
  let keyToElement = EDITOR_TO_KEY_TO_ELEMENT.get(editor);

  if (!keyToElement) {
    keyToElement = new WeakMap();
    EDITOR_TO_KEY_TO_ELEMENT.set(editor, keyToElement);
  }
  const runtimeElementMap = getNodeKeyElementMap(editor);

  return {
    bind(element, editorNode, path, pathAttr, _pathDotKey, nodeKey) {
      const key = getOrCreateDOMNodeKey(editor, nodeKey, editorNode);

      keyToElement.set(key, element);
      NODE_TO_ELEMENT.set(editorNode, element);
      ELEMENT_TO_NODE.set(element, editorNode);
      if (!isTextNode(editorNode)) {
        ELEMENT_TO_RENDER_BIND.set(element, { node: editorNode });
      }
      ELEMENT_TO_EDITOR.set(element, editor);
      ELEMENT_TO_PATH.set(element, path);
      element.setAttribute('data-editor-path', pathAttr);
      element.setAttribute('data-editor-node-key', nodeKey);

      let keySet = runtimeElementMap.get(nodeKey);

      if (!keySet) {
        keySet = new Set();
        runtimeElementMap.set(nodeKey, keySet);
      }
      keySet.add(element);
    },
    unbind(element, editorNode, _pathDotKey, nodeKey) {
      const key = getOrCreateDOMNodeKey(editor, nodeKey, editorNode);

      if (keyToElement.get(key) === element) {
        keyToElement.delete(key);
      }
      if (NODE_TO_ELEMENT.get(editorNode) === element) {
        NODE_TO_ELEMENT.delete(editorNode);
      }
      if (ELEMENT_TO_NODE.get(element) === editorNode) {
        ELEMENT_TO_NODE.delete(element);
      }
      if (ELEMENT_TO_EDITOR.get(element) === editor) {
        ELEMENT_TO_EDITOR.delete(element);
      }
      ELEMENT_TO_RENDER_BIND.delete(element);
      ELEMENT_TO_PATH.delete(element);

      const keySet = runtimeElementMap.get(nodeKey);

      if (keySet) {
        keySet.delete(element);
        if (keySet.size === 0) runtimeElementMap.delete(nodeKey);
      }
    },
    update(
      element,
      prevNode,
      nextNode,
      path,
      pathAttr,
      prevPathAttr,
      _prevPathDotKey,
      _nextPathDotKey,
      nodeKey
    ) {
      if (prevNode !== nextNode) {
        if (NODE_TO_ELEMENT.get(prevNode) === element) {
          NODE_TO_ELEMENT.delete(prevNode);
        }
        const key = getOrCreateDOMNodeKey(editor, nodeKey, nextNode);

        keyToElement.set(key, element);
        NODE_TO_ELEMENT.set(nextNode, element);
        ELEMENT_TO_NODE.set(element, nextNode);
        if (!isTextNode(nextNode)) {
          ELEMENT_TO_RENDER_BIND.set(element, { node: nextNode });
        }
      }

      if (prevPathAttr !== pathAttr) {
        const boundPath = ELEMENT_TO_PATH.get(element);

        if (
          boundPath &&
          boundPath.length === path.length &&
          boundPath[0] === path[0] &&
          (boundPath.length === 1 ||
            (boundPath.length === 2
              ? boundPath[1] === path[1]
              : formatPathAttr(boundPath) === pathAttr))
        ) {
          return;
        }

        ELEMENT_TO_PATH.set(element, path);

        if (element.getAttribute('data-editor-path') !== pathAttr) {
          markDOMSyncMutationTarget(element, 'attributes', 'data-editor-path');
          element.setAttribute('data-editor-path', pathAttr);
        }
      }
    },
  };
};

export const findDirectRootChildForNodeKey = (
  editor: Editor,
  rootEl: HTMLElement,
  nodeKey: NodeKey
): HTMLElement | null => {
  const elements = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(
    getEditorRuntime(editor)
  )?.get(nodeKey);

  if (!elements) return null;

  for (const el of elements) {
    let cur: HTMLElement | null = el;

    while (cur && cur.parentNode !== rootEl) {
      cur = cur.parentElement;
    }
    if (cur && cur.parentNode === rootEl) {
      return cur;
    }
  }

  return null;
};
