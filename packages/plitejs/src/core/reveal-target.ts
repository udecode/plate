import type { AnyEditor, NodeKey } from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import { definePluginPoint } from './plugin-point';
import { getPluginContributions } from './plugin-registry';

/**
 * Handler contributed by collapsible plugins to reveal a hidden `target` inside
 * `view` without coupling Find, TOC, or review callers to concrete plugin types.
 */
export type RevealTargetHandler = (
  view: AnyEditor,
  target: Location | NodeKey
) => boolean;

/** Plugin point for view-scoped, model-driven reveal of hidden or collapsed targets. */
export const revealTarget =
  definePluginPoint<RevealTargetHandler>('reveal-target');

/**
 * Invoke every installed `revealTarget` plugin contribution for `target` on `view`.
 * Returns `true` when at least one contribution revealed hidden content.
 */
export const revealEditorTarget = (
  view: AnyEditor,
  target: Location | NodeKey
): boolean => {
  let revealed = false;

  for (const handler of getPluginContributions(view, revealTarget)) {
    if (handler(view, target)) {
      revealed = true;
    }
  }

  return revealed;
};
