import type { JsonEditorValue } from '../core/change/tokens';
import type { Range } from '../interfaces/range';
import type { Selection as EditorSelection } from '../interfaces/selection';

/** The editable element property `installBrowserHandle()` sets. */
export const BROWSER_HANDLE_KEY = '__EDITOR_BROWSER_HANDLE__';

/**
 * Headless read-only getter contract attached to an editable root under
 * `BROWSER_HANDLE_KEY` when `installBrowserHandle()` is active.
 */
export type BrowserHandleRead = {
  getDOMSelection: () => Range | null;
  getInputState: () => unknown;
  getKernelTrace: () => readonly unknown[];
  getLastCommit: () => unknown;
  getModelSelection: () => EditorSelection;
  getSelection: () => Range | null;
  getValue: () => JsonEditorValue;
};
