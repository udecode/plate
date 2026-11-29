import type { DefinitionOf } from '../../core';
import { PLUGINS } from '../../core';
import { definePlugin } from '../../react/core';
import { TabbableEffects } from './TabbableEffects.internal';
import type { TabbablePluginState } from './TabbablePluginTypes';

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

export type TabbableDefinition = DefinitionOf<typeof TabbablePlugin>;
