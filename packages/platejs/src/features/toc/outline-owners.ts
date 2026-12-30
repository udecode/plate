import type { Editor, ViewScope } from '../../core';

// A projected outline shares its host controls, while sibling editor views remain independent.
export const outlineOwners = new WeakMap<
  Editor | ViewScope,
  Editor | ViewScope
>();
