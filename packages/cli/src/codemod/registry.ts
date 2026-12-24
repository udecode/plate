import { v53ToV54Codemod } from './transforms/v53-to-v54';
import type { CodemodDefinition } from './types';

export const CODEMODS: readonly CodemodDefinition[] = [v53ToV54Codemod];

export const getCodemod = (id: string): CodemodDefinition | undefined =>
  CODEMODS.find((codemod) => codemod.id === id);
