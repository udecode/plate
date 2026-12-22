import { evaluateBrowserOp } from './browser-ops';
import type { BrowserDisplayedSelectionSnapshot, EditorRoot } from './types';

/** Capture displayed selection overlays for one editor root. */
export const takeDisplayedSelectionSnapshotForRoot = (
  root: EditorRoot
): Promise<BrowserDisplayedSelectionSnapshot> =>
  evaluateBrowserOp(root, { op: 'displayedSelection' });
