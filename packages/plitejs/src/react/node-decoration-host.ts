import { markDOMSyncMutationTarget } from '../dom/internal';
import type { CompiledNodeDecoration } from './decoration-structural';

type TrackedAttribute = {
  baseline: string | null;
  painted: string;
};

type TrackedStyle = {
  baseline: string;
  painted: string;
};

type NodeDecorationHostState = {
  attributes: Map<string, TrackedAttribute>;
  styles: Map<string, TrackedStyle>;
};

const ELEMENT_HOST_STATE = new WeakMap<HTMLElement, NodeDecorationHostState>();

const toCssPropertyName = (key: string): string =>
  key.startsWith('--')
    ? key
    : key.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);

const serializeAttributeValue = (
  value: boolean | number | string | undefined
): string | null => {
  if (value === undefined || value === false) return null;
  if (value === true) return 'true';

  return String(value);
};

const serializeStyleValue = (
  value: number | string | undefined
): string | null => {
  if (value === undefined) return null;

  return typeof value === 'number' ? String(value) : value;
};

const computeComposedTargets = (
  decorations: readonly CompiledNodeDecoration[]
): Readonly<{
  attributes: Map<string, string>;
  styles: Map<string, string>;
}> => {
  const attributes = new Map<string, string>();
  const styles = new Map<string, string>();

  for (const decoration of decorations) {
    const attrs = decoration.attributes;

    for (const [name, raw] of Object.entries(attrs)) {
      if (name === 'style') {
        if (raw && typeof raw === 'object') {
          for (const [styleKey, styleRaw] of Object.entries(
            raw as Readonly<Record<string, number | string | undefined>>
          )) {
            const cssProp = toCssPropertyName(styleKey);
            const serialized = serializeStyleValue(styleRaw);

            if (serialized === null) {
              styles.delete(cssProp);
            } else {
              styles.set(cssProp, serialized);
            }
          }
        }
        continue;
      }

      const serialized = serializeAttributeValue(
        raw as boolean | number | string | undefined
      );

      if (serialized === null) {
        attributes.delete(name);
      } else {
        attributes.set(name, serialized);
      }
    }
  }

  return { attributes, styles };
};

const getOrCreateState = (element: HTMLElement): NodeDecorationHostState => {
  let state = ELEMENT_HOST_STATE.get(element);

  if (!state) {
    state = {
      attributes: new Map(),
      styles: new Map(),
    };
    ELEMENT_HOST_STATE.set(element, state);
  }

  return state;
};

/**
 * Applies composed `#5` `NodeDecoration` attributes and inline styles directly
 * to a bound element host, saving one baseline per `(element, prop)` and
 * restoring baselines when decorations disappear.
 */
export const applyNodeDecorationsToElement = (
  element: HTMLElement,
  decorations: readonly CompiledNodeDecoration[]
) => {
  const existing = ELEMENT_HOST_STATE.get(element);

  if (decorations.length === 0 && !existing) {
    return;
  }

  const state = existing ?? getOrCreateState(element);
  const { attributes: nextAttrs, styles: nextStyles } =
    computeComposedTargets(decorations);

  for (const [name, tracked] of [...state.attributes.entries()]) {
    if (nextAttrs.has(name)) continue;

    markDOMSyncMutationTarget(element, 'attributes', name);
    if (tracked.baseline === null) {
      element.removeAttribute(name);
    } else {
      element.setAttribute(name, tracked.baseline);
    }
    state.attributes.delete(name);
  }

  for (const [name, value] of nextAttrs) {
    const tracked = state.attributes.get(name);

    if (!tracked) {
      state.attributes.set(name, {
        baseline: element.getAttribute(name),
        painted: value,
      });
    } else {
      tracked.painted = value;
    }

    if (element.getAttribute(name) !== value) {
      markDOMSyncMutationTarget(element, 'attributes', name);
      element.setAttribute(name, value);
    }
  }

  for (const [cssProp, tracked] of [...state.styles.entries()]) {
    if (nextStyles.has(cssProp)) continue;

    markDOMSyncMutationTarget(element, 'attributes', 'style');
    if (tracked.baseline === '') {
      element.style.removeProperty(cssProp);
    } else {
      element.style.setProperty(cssProp, tracked.baseline);
    }
    state.styles.delete(cssProp);
  }

  for (const [cssProp, value] of nextStyles) {
    const tracked = state.styles.get(cssProp);

    if (!tracked) {
      state.styles.set(cssProp, {
        baseline: element.style.getPropertyValue(cssProp),
        painted: value,
      });
    } else {
      tracked.painted = value;
    }

    if (element.style.getPropertyValue(cssProp) !== value) {
      markDOMSyncMutationTarget(element, 'attributes', 'style');
      element.style.setProperty(cssProp, value);
    }
  }

  if (state.attributes.size === 0 && state.styles.size === 0) {
    ELEMENT_HOST_STATE.delete(element);
  }
};

/**
 * Re-applies active `#5` `NodeDecoration`s after a React commit on the same
 * host element, capturing any new React-rendered prop value as the updated
 * baseline before re-painting decorated values.
 */
export const reapplyNodeDecorationsAfterRender = (
  element: HTMLElement,
  decorations: readonly CompiledNodeDecoration[]
) => {
  const state = ELEMENT_HOST_STATE.get(element);

  if (state) {
    for (const [name, tracked] of state.attributes) {
      const current = element.getAttribute(name);

      if (current !== tracked.painted) {
        tracked.baseline = current;
      }
    }
    for (const [cssProp, tracked] of state.styles) {
      const current = element.style.getPropertyValue(cssProp);

      if (current !== tracked.painted) {
        tracked.baseline = current;
      }
    }
  }

  if (decorations.length > 0 || state) {
    applyNodeDecorationsToElement(element, decorations);
  }
};

/**
 * Restores all baselines painted by `#5` `NodeDecoration`s on `element` when
 * unbinding, swapping host elements, or unmounting.
 */
export const clearNodeDecorationsFromElement = (element: HTMLElement) => {
  const state = ELEMENT_HOST_STATE.get(element);

  if (!state) return;

  for (const [name, tracked] of state.attributes) {
    markDOMSyncMutationTarget(element, 'attributes', name);
    if (tracked.baseline === null) {
      element.removeAttribute(name);
    } else {
      element.setAttribute(name, tracked.baseline);
    }
  }

  for (const [cssProp, tracked] of state.styles) {
    markDOMSyncMutationTarget(element, 'attributes', 'style');
    if (tracked.baseline === '') {
      element.style.removeProperty(cssProp);
    } else {
      element.style.setProperty(cssProp, tracked.baseline);
    }
  }

  ELEMENT_HOST_STATE.delete(element);
};
