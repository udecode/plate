import type { Editor } from '../../core';

// A projected outline shares its host controls, while sibling editor views remain independent.
export const outlineOwners = new WeakMap<Editor, Editor>();
