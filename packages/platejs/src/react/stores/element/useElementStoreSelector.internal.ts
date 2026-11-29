import React from 'react';

import { sameResult } from '../../../facade';
import { useIsomorphicLayoutEffect } from '../../internal/react-helpers';
import type {
  ElementStoreState,
  useElementStoreContext,
} from './useElementStore';

export const MISSING_ELEMENT_STORE_VALUE = Symbol(
  'missing-element-store-value'
);

export function useElementStoreSelector<K extends 'element' | 'path', T>(
  context: ReturnType<typeof useElementStoreContext>,
  key: K,
  selector: (input: ElementStoreState[K]) => T,
  equalityFn: (left: T, right: T) => boolean = sameResult
): T | typeof MISSING_ELEMENT_STORE_VALUE {
  const committedRef = React.useRef<{
    hasCommitted: boolean;
    input: ElementStoreState[K] | null;
    key: K;
    runtime: NonNullable<typeof context>['runtime'] | null;
  }>({
    hasCommitted: false,
    input: null,
    key,
    runtime: null,
  });
  const cacheRef = React.useRef<{
    hasValue: boolean;
    input: ElementStoreState[K] | null;
    key: K;
    runtime: NonNullable<typeof context>['runtime'] | null;
    selector: typeof selector | null;
    value: T | typeof MISSING_ELEMENT_STORE_VALUE;
  }>({
    hasValue: false,
    input: null,
    key,
    runtime: null,
    selector: null,
    value: MISSING_ELEMENT_STORE_VALUE,
  });
  const subscribe = React.useCallback(
    (onStoreChange: () => void) =>
      context?.runtime.subscribe(() => {
        const committed = committedRef.current;

        if (
          committed.hasCommitted &&
          committed.runtime === context.runtime &&
          committed.key === key &&
          Object.is(committed.input, context.runtime.getState()[key] ?? null)
        ) {
          return;
        }

        onStoreChange();
      }) ?? (() => {}),
    [context, key]
  );
  const getSnapshot = React.useCallback(():
    | T
    | typeof MISSING_ELEMENT_STORE_VALUE => {
    const runtime = context?.runtime ?? null;
    const cache = cacheRef.current;

    if (cache.runtime !== runtime || cache.key !== key) {
      cache.hasValue = false;
      cache.input = null;
      cache.key = key;
      cache.runtime = runtime;
      cache.selector = null;
      cache.value = MISSING_ELEMENT_STORE_VALUE;
    }

    const input = runtime?.getState()[key] ?? null;

    if (!input) {
      cache.hasValue = false;
      cache.input = null;
      cache.value = MISSING_ELEMENT_STORE_VALUE;

      return MISSING_ELEMENT_STORE_VALUE;
    }
    if (
      cache.hasValue &&
      cache.input === input &&
      cache.selector === selector
    ) {
      return cache.value;
    }

    const nextValue = selector(input);

    cache.input = input;
    cache.selector = selector;

    if (cache.hasValue && equalityFn(cache.value as T, nextValue)) {
      return cache.value;
    }

    cache.hasValue = true;
    cache.value = nextValue;

    return nextValue;
  }, [context, equalityFn, key, selector]);

  const snapshot = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot
  );
  const renderedInput = context?.runtime.getState()[key] ?? null;

  useIsomorphicLayoutEffect(() => {
    committedRef.current = {
      hasCommitted: true,
      input: renderedInput,
      key,
      runtime: context?.runtime ?? null,
    };
  }, [context, key, renderedInput]);

  return snapshot;
}
