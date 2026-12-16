import {
  definePlugin,
  type Descendant,
  type Editor,
  isElementNode,
  type Path,
} from '../../../core';
import { toReactPlugin } from '../../react';

/** Focusable DOM element compatible with `tabbable`'s `FocusableElement`. */
export type TabbableFocusableElement = HTMLElement | SVGElement;

/** A focusable DOM stop and its owning editor node and path. */
export type TabbableEntry = {
  domNode: TabbableFocusableElement;
  node: Descendant;
  path: Path;
};

/** The Tab keydown and the editor of the view Tabbable runs in. */
export type TabbableEventContext = Readonly<{
  editor: Editor;
  event: KeyboardEvent;
}>;

/** Configuration state for `TabbablePlugin`. */
export type TabbablePluginState = {
  globalEventListener: boolean;
  insertTabbableEntries: (
    context: TabbableEventContext
  ) => Array<{ domNode: TabbableFocusableElement; path: Path }>;
  isTabbable: (
    context: TabbableEventContext & { entry: TabbableEntry }
  ) => boolean;
  query: (context: TabbableEventContext) => boolean;
};

/**
 * Moves focus on unhandled Tab and Shift+Tab keys between editor text, admitted
 * void controls, and optional external entries without intercepting plugin
 * shortcuts or nested editors.
 */
export const TabbablePlugin = toReactPlugin(
  definePlugin({
    key: 'tabbable',
    stateFields: (): TabbablePluginState => ({
      globalEventListener: false,
      insertTabbableEntries: () => [],
      isTabbable: ({ editor, entry }) =>
        isElementNode(entry.node) &&
        Boolean(editor.read.schema?.isVoid?.(entry.node.type)),
      query: () => true,
    }),
  })
);

/** Compiled plugin definition for `TabbablePlugin`. */
export type TabbableDefinition = typeof TabbablePlugin;
