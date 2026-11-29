import {
  type DOMRootFactOverrides,
  type DOMRootQuirk,
  isGeckoDOMHost,
  type ResolvedDOMRootFacts,
  resolveDOMRootFacts as resolveHeadlessDOMRootFacts,
  resolveDOMSourceFacts,
} from '../../internal/dom-host-engine';

export type { DOMRootFactOverrides, DOMRootQuirk, ResolvedDOMRootFacts };
export { isGeckoDOMHost };

export const resolveDOMRootFacts = (
  root: Document | ShadowRoot,
  testOverrides?: DOMRootFactOverrides
): ResolvedDOMRootFacts => resolveHeadlessDOMRootFacts(root, testOverrides);

/**
 * Returns whether an event, node, window, or document belongs to an Apple
 * platform, where `mod` is Command.
 */
export const usesAppleDOMHotkeys = (event: unknown) =>
  resolveDOMSourceFacts(event)?.platform === 'apple';

/** @internal */
export const isAndroidDOMHost = (source: unknown) =>
  resolveDOMSourceFacts(source)?.platform === 'android';

/** @internal */
export const isBlinkDOMHost = (source: unknown) =>
  resolveDOMSourceFacts(source)?.engine === 'blink';

/** @internal */
export const isWebKitDOMHost = (source: unknown) =>
  resolveDOMSourceFacts(source)?.engine === 'webkit';

/** @internal */
export const supportsDOMBeforeInput = (source: unknown) =>
  resolveDOMSourceFacts(source)?.beforeInput ?? false;

/** @internal */
export const getDOMHostLanguage = (source: unknown) =>
  resolveDOMSourceFacts(source)?.language ?? '';

/** @internal */
export const hasDOMHostQuirk = (source: unknown, quirk: DOMRootQuirk) =>
  resolveDOMSourceFacts(source)?.quirks.has(quirk) ?? false;

// Check if DOM is available as React does internally.
// https://github.com/facebook/react/blob/master/packages/shared/ExecutionEnvironment.js
/** True when the current environment exposes the browser DOM APIs Plite needs. */
export const CAN_USE_DOM = !!(
  typeof window !== 'undefined' &&
  window.document !== undefined &&
  'createElement' in window.document
);
