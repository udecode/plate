import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';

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
  getTextStructuralSnapshot: (
    nodeKey: NodeKey
  ) => TextStructuralDecorations<ReactNode>;
  getVersion: () => number;
  hasReplacedRange: (range: Range) => boolean;
  hasSources: () => boolean;
  hasStructuralDecorations: () => boolean;
  hasTextStructuralDecoration: (nodeKey: NodeKey) => boolean;
  registerSource: (source: DecorationSource<unknown, ReactNode>) => () => void;
  subscribe: (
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
  subscribeStructural: (listener: () => void) => () => void;
  subscribeStructuralPresence: (listener: () => void) => () => void;
  subscribeTextStructural: (
    nodeKey: NodeKey,
    listener: () => void
  ) => () => void;
}>;

export const DecorationContext = createContext<PliteDecorationStore | null>(
  null
);

export type PliteDecorationRegistrar = (
  source: DecorationSource<unknown, ReactNode>
) => () => void;

export const DecorationRegistrationContext =
  createContext<PliteDecorationRegistrar | null>(null);

/** Source definitions of the nearest mounted view, for the content roots it mounts. */
export const DecorationSourcesContext = createContext<ReadonlyArray<
  DecorationSource<unknown, ReactNode>
> | null>(null);

const EMPTY_DECORATIONS = Object.freeze([]) as readonly DecorationSlice[];
const subscribeEmpty = () => () => {};
const getEmptySnapshot = () => EMPTY_DECORATIONS;
const getEmptyTextStructural = () =>
  EMPTY_TEXT_STRUCTURAL_DECORATIONS as TextStructuralDecorations<ReactNode>;
const getEmptyBlockDecorations = () =>
  EMPTY_CONTAINER_BLOCK_DECORATIONS as ContainerBlockDecorations<ReactNode>;
const getFalse = () => false;

export const usePliteDecorationEntries = (nodeKey: NodeKey | null) => {
  const manager = useContext(DecorationContext);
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
  const manager = useContext(DecorationContext);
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
  const manager = useContext(DecorationContext);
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
  const manager = useContext(DecorationContext);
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
  const manager = useContext(DecorationContext);
  const explicitRegister = useContext(DecorationRegistrationContext);

  useIsomorphicLayoutEffect(
    () =>
      source
        ? explicitRegister
          ? explicitRegister(source)
          : manager?.registerSource(source)
        : undefined,
    [explicitRegister, manager, source]
  );
};
