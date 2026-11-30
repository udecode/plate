import type { FocusableElement } from 'tabbable';

import type { Editor, Node, Path } from '../../core';

/** A focusable DOM stop and its owning editor node and path. */
export type TabbableEntry = {
  domNode: FocusableElement;
  node: Node;
  path: Path;
};

/** The Tab keydown and the editor of the view Tabbable runs in. */
export type TabbableEventContext = Readonly<{
  editor: Editor;
  event: KeyboardEvent;
}>;

/** Configuration state for `TabbablePlugin`. */
export type TabbablePluginState = {
  /**
   * When true, listens on the editor's `ownerDocument` for unhandled Tab keys
   * fired on entries returned by `insertTabbableEntries` outside the editor.
   *
   * @default false
   */
  globalEventListener: boolean;
  /**
   * Add additional tabbables to the list of tabbables. Useful for adding
   * tabbables that are not contained within the editor. Ignores `isTabbable`.
   *
   * @default () => []
   */
  insertTabbableEntries: (
    context: TabbableEventContext
  ) => Array<{ domNode: FocusableElement; path: Path }>;
  /**
   * Determine whether an element should be included in the tabbable list.
   *
   * @default ({ editor, entry }) => editor.read.schema.isVoid(entry.node)
   */
  isTabbable: (
    context: TabbableEventContext & { entry: TabbableEntry }
  ) => boolean;
  /**
   * Decide whether Tabbable handles an unhandled Tab key pressed in editor
   * text. A Tab pressed on an admitted stop skips `query` and follows the tab
   * order.
   *
   * @default () => true
   */
  query: (context: TabbableEventContext) => boolean;
};
