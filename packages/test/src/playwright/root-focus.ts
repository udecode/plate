import type { Locator } from '@playwright/test';

import { evaluateBrowserOp, type RootInteractionState } from './browser-ops';

export type { RootInteractionState };

export const readRootInteractionState = (
  root: Locator
): Promise<RootInteractionState> =>
  evaluateBrowserOp(root, { op: 'interactionState' });

export const hasDOMSelectionInRoot = (root: Locator): Promise<boolean> =>
  evaluateBrowserOp(root, { op: 'hasDOMSelection' });

export const supportsRootScopedSelection = (root: Locator): Promise<boolean> =>
  evaluateBrowserOp(root, { op: 'supportsRootScoped' });
