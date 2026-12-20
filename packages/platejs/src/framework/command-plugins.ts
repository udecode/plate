import { affinityCommands } from './affinity';
import {
  joinKeepsPrefixOccupant,
  overrideCommands,
  removeEmpty,
} from './override';
import { definePlugin } from './plugin-definition';

/** Applies mark boundary rules to arrow movement, typing, and deletion. */
export const AffinityPlugin =
  /*#__PURE__*/
  definePlugin('affinity', {
    commands: affinityCommands,
  });

/** Applies block editing rules to Enter, deletion, and empty-node normalization. */
export const OverridePlugin =
  /*#__PURE__*/
  definePlugin('override', {
    api: () => ({ joinKeepsPrefixOccupant }),
    commands: overrideCommands,
    corrections: [{ correct: removeEmpty }],
  });
