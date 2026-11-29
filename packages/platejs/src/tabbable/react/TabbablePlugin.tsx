import type { DefinitionOf } from '../../core';
import { PLUGINS } from '../../core';
import { definePlugin } from '../../react/core';
import { TabbableEffects } from './TabbableEffects.internal';
import type { TabbablePluginState } from './TabbablePluginTypes';

export type {
  TabbableEntry,
  TabbableEventContext,
  TabbablePluginState,
} from './TabbablePluginTypes';

/**
 * Moves focus on unhandled Tab and Shift+Tab keys between editor text, admitted
 * void controls, and optional external entries without intercepting plugin
 * shortcuts or nested editors.
 */
export const TabbablePlugin = definePlugin(PLUGINS.tabbable, {
  initialState: (): TabbablePluginState => ({
    globalEventListener: false,
    insertTabbableEntries: () => [],
    isTabbable: ({ editor, entry }) =>
      editor.read.schema.isVoid(entry.slateNode),
    query: () => true,
  }),
  slots: { afterEditable: TabbableEffects },
});

/** Compiled plugin definition for `TabbablePlugin`. */
export type TabbableDefinition = DefinitionOf<typeof TabbablePlugin>;
