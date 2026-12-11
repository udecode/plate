import { type ReactNode, useCallback, useSyncExternalStore } from 'react';

import type { NodeKey, Range } from '..';
import {
  type CompiledNodeDecoration,
  type ContainerBlockDecorations,
  type DecorationContainerKey,
  type DecorationSlice,
  type DecorationSource,
  EMPTY_CONTAINER_BLOCK_DECORATIONS,
  type ResolvedAtomicInterval,
  type ResolvedBlockFold,
  type TextStructuralDecorations,
} from './decoration-source';
import { useOptionalPliteViewContext } from './view-context';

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
  getOwnerSources: () => ReadonlyArray<DecorationSource<any, ReactNode>> | null;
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
  registerSource: (source: DecorationSource<any, ReactNode>) => () => void;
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

const subscribeEmpty = () => () => {};
const getEmptyBlockDecorations = () =>
  EMPTY_CONTAINER_BLOCK_DECORATIONS as ContainerBlockDecorations<ReactNode>;
const getNull = () => null;

export const useOwnerDecorationSources = (): ReadonlyArray<
  DecorationSource<any, ReactNode>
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
