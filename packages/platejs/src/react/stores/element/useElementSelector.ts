import type { Element } from '../../../facade';
import type { ElementDescriptor, ElementForDescriptor } from './useElement';
import { useElementStoreContext } from './useElementStore';
import {
  MISSING_ELEMENT_STORE_VALUE,
  useElementStoreSelector,
} from './useElementStoreSelector.internal';

type UseElementSelectorOptions<T> = {
  equalityFn?: (a: T, b: T) => boolean;
};

type ElementSelector<N extends Element, T> = (state: N) => T;

/** Derive a value from the nearest element payload, skipping path-only updates. */
export function useElementSelector<T>(
  selector: ElementSelector<Element, T>,
  options?: UseElementSelectorOptions<T>
): T;
/** Derive a value from the plugin's scoped element with exact schema inference. */
export function useElementSelector<const TPlugin extends ElementDescriptor, T>(
  plugin: TPlugin,
  selector: ElementSelector<ElementForDescriptor<TPlugin>, T>,
  options?: UseElementSelectorOptions<T>
): T;
export function useElementSelector<T>(
  pluginOrSelector: ElementDescriptor | ElementSelector<Element, T>,
  selectorOrOptions?:
    | ElementSelector<Element, T>
    | UseElementSelectorOptions<T>,
  pluginOptions: UseElementSelectorOptions<T> = {}
): T {
  const plugin =
    typeof pluginOrSelector === 'function' ? undefined : pluginOrSelector;
  const selector = (
    typeof pluginOrSelector === 'function'
      ? pluginOrSelector
      : selectorOrOptions
  ) as ElementSelector<Element, T>;
  const options = (
    typeof pluginOrSelector === 'function' ? selectorOrOptions : pluginOptions
  ) as UseElementSelectorOptions<T> | undefined;
  const context = useElementStoreContext(plugin?.name);
  const snapshot = useElementStoreSelector(
    context,
    'element',
    selector,
    options?.equalityFn
  );

  if (snapshot === MISSING_ELEMENT_STORE_VALUE) {
    throw new Error(
      `useElementSelector(${plugin?.name ?? 'nearest'}) must be used inside the matching element provider.`
    );
  }

  return snapshot;
}
