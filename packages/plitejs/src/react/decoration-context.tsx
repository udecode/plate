import { type ReactNode, useCallback, useSyncExternalStore } from 'react';

import type { NodeKey, Range } from '..';
import {
  type CompiledNodeDecoration,
  type ContainerBlockDecorations,
  type DecorationContainerKey,
  type DecorationSlice,
  type DecorationSource,
  EMPTY_CONTAINER_BLOCK_DECORATIONS,
  EMPTY_TEXT_STRUCTURAL_DECORATIONS,
  type ResolvedAtomicInterval,
  type ResolvedBlockFold,
  type TextStructuralDecorations,
} from './decoration-source';
import { useIsomorphicLayoutEffect } from './hooks/use-isomorphic-layout-effect';
import { PliteViewContext, useOptionalPliteViewContext } from './view-context';

export { PliteViewContext as DecorationContext };

export type PliteDecorationStore = Readonly<{
  getAtomicIntervals: () => readonly ResolvedAtomicInterval[];
  getBlockDecorationsSnapshot: (
    containerKey: DecorationContainerKey
  ) => ContainerBlockDecorations<ReactNode>;
  getBlockFolds: () => ReadonlyArray<ResolvedBlockFold<ReactNode>>;
  getNodeDecorationsSnapshot: (
    nodeKey: NodeKey
  ) => readonly CompiledNodeDecoration[];
  getNodeSnapshot: (nodeKey: NodeKey) => readonly DecorationSlice[];
  getOwnerSources: () => ReadonlyArray<
    DecorationSource<unknown, ReactNode>
  > | null;
  getStructuralTextKeys?: () => ReadonlySet<NodeKey>;
  getTextStructuralSnapshot: (
    nodeKey: NodeKey
  ) => TextStructuralDecorations<ReactNode>;
  getVersion: () => number;
  hasNonRootWidgetStructuralDecorations?: (
    options?: Readonly<{
      allowRootBlockWidgets?: boolean;
      allowTextStructural?: boolean;
    }>
  ) => boolean;
  hasReplacedRange: (range: Range) => boolean;
  hasSources: () => boolean;
  hasStructuralDecorations: () => boolean;
  hasTextStructuralDecoration: (nodeKey: NodeKey) => boolean;
  registerMutationBatcher?: (batcher: (run: () => void) => void) => () => void;
  registerSource: (source: DecorationSource<unknown, ReactNode>) => () => void;
  subscribe: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  subscribeAllNodeDecorations?: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  subscribeBlockContainer: (
    containerKey: DecorationContainerKey,
    listener: () => void
  ) => () => void;
  subscribeNodeDecorations: (
    nodeKey: NodeKey,
    listener: () => void
  ) => () => void;
  subscribeNodeKey: (nodeKey: NodeKey, listener: () => void) => () => void;
  subscribeOwnerSources: (listener: () => void) => () => void;
  subscribeStructural: (listener: () => void) => () => void;
  subscribeStructuralPresence: (listener: () => void) => () => void;
  subscribeTextStructural: (
    nodeKey: NodeKey,
    listener: () => void
  ) => () => void;
}>;

export const useDecorationManager = (): PliteDecorationStore | null =>
  useOptionalPliteViewContext()?.decorationManager ?? null;

const EMPTY_DECORATIONS = Object.freeze([]) as readonly DecorationSlice[];
const subscribeEmpty = () => () => {};
const getEmptySnapshot = () => EMPTY_DECORATIONS;
const getEmptyTextStructural = () =>
  EMPTY_TEXT_STRUCTURAL_DECORATIONS as TextStructuralDecorations<ReactNode>;
const getEmptyBlockDecorations = () =>
  EMPTY_CONTAINER_BLOCK_DECORATIONS as ContainerBlockDecorations<ReactNode>;
const getFalse = () => false;
const getNull = () => null;

export const useOwnerDecorationSources = (): ReadonlyArray<
  DecorationSource<unknown, ReactNode>
> | null => {
  const manager = useDecorationManager();
  const subscribe = useCallback(
    (listener: () => void) =>
      manager ? manager.subscribeOwnerSources(listener) : subscribeEmpty(),
    [manager]
  );
  const getSnapshot = useCallback(
    () => (manager ? manager.getOwnerSources() : null),
    [manager]
  );

  return useSyncExternalStore(
    manager ? subscribe : subscribeEmpty,
    manager ? getSnapshot : getNull,
    manager ? getSnapshot : getNull
  );
};

export const usePliteDecorationEntries = (nodeKey: NodeKey | null) => {
  const manager = useDecorationManager();
  const subscribe = useCallback(
    (listener: () => void) =>
      nodeKey && manager
        ? manager.subscribeNodeKey(nodeKey, listener)
        : subscribeEmpty(),
    [manager, nodeKey]
  );
  const getSnapshot = useCallback(
    () =>
      nodeKey && manager ? manager.getNodeSnapshot(nodeKey) : EMPTY_DECORATIONS,
    [manager, nodeKey]
  );

  return useSyncExternalStore(
    manager ? subscribe : subscribeEmpty,
    manager ? getSnapshot : getEmptySnapshot,
    manager ? getSnapshot : getEmptySnapshot
  );
};

export const usePliteTextStructuralDecorations = (nodeKey: NodeKey | null) => {
  const manager = useDecorationManager();
  const subscribe = useCallback(
    (listener: () => void) =>
      nodeKey && manager
        ? manager.subscribeTextStructural(nodeKey, listener)
        : subscribeEmpty(),
    [manager, nodeKey]
  );
  const getSnapshot = useCallback(
    () =>
      nodeKey && manager
        ? manager.getTextStructuralSnapshot(nodeKey)
        : getEmptyTextStructural(),
    [manager, nodeKey]
  );

  return useSyncExternalStore(
    manager ? subscribe : subscribeEmpty,
    manager ? getSnapshot : getEmptyTextStructural,
    manager ? getSnapshot : getEmptyTextStructural
  );
};

export const usePliteContainerBlockDecorations = (
  containerKey: DecorationContainerKey | null
) => {
  const manager = useDecorationManager();
  const subscribe = useCallback(
    (listener: () => void) =>
      containerKey && manager
        ? manager.subscribeBlockContainer(containerKey, listener)
        : subscribeEmpty(),
    [containerKey, manager]
  );
  const getSnapshot = useCallback(
    () =>
      containerKey && manager
        ? manager.getBlockDecorationsSnapshot(containerKey)
        : getEmptyBlockDecorations(),
    [containerKey, manager]
  );

  return useSyncExternalStore(
    manager ? subscribe : subscribeEmpty,
    manager ? getSnapshot : getEmptyBlockDecorations,
    manager ? getSnapshot : getEmptyBlockDecorations
  );
};

export const usePliteHasAnyChildTextStructural = (
  childNodeKeys: readonly NodeKey[]
) => {
  const manager = useDecorationManager();
  const subscribe = useCallback(
    (listener: () => void) =>
      manager
        ? manager.subscribeStructuralPresence(listener)
        : subscribeEmpty(),
    [manager]
  );
  const getSnapshot = useCallback(() => {
    if (!manager || !manager.hasStructuralDecorations()) return false;

    for (const key of childNodeKeys) {
      if (manager.hasTextStructuralDecoration(key)) return true;
    }

    return false;
  }, [childNodeKeys, manager]);

  return useSyncExternalStore(
    manager ? subscribe : subscribeEmpty,
    manager ? getSnapshot : getFalse,
    manager ? getSnapshot : getFalse
  );
};

export const useRegisterPliteDecorationSource = (
  source: DecorationSource<unknown, ReactNode> | null
) => {
  const manager = useDecorationManager();

  useIsomorphicLayoutEffect(
    () => (source ? manager?.registerSource(source) : undefined),
    [manager, source]
  );
};
