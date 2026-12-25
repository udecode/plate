import type { Locator } from '@playwright/test';

import { BROWSER_HANDLE_KEY } from './constants';
import { dispatchPasteEvents, htmlToPlainText } from './dom-eval-helpers';
import { composePageEvaluator } from './page-evaluator';

const PASTE_TRACKER_KEY = '__editorHarnessPasteTracker';

export type PasteInPageMode = 'clipboard' | 'event' | 'handle' | 'track';

type PreparePasteArg = {
  handleKey: string;
  innerMode: PasteInPageMode;
  innerPayload?: { html?: string; text?: string };
  trackerKey: string;
  watch: boolean;
};

const evaluatePreparePaste = composePageEvaluator<
  {
    dispatchPaste: typeof dispatchPasteEvents;
    toPlain: typeof htmlToPlainText;
  },
  [HTMLElement, PreparePasteArg],
  Promise<{
    after: unknown;
    applied: boolean;
    before: number | undefined;
    dispatched: boolean;
    focused: boolean;
    hasTracker: boolean;
    reached: boolean;
  }>
>(
  'evaluatePreparePaste',
  { dispatchPaste: dispatchPasteEvents, toPlain: htmlToPlainText },
  async (
    deps,
    element,
    { handleKey, innerMode, innerPayload, trackerKey, watch }
  ) => {
    const store = element as Record<string, any>;
    const handle = store[handleKey];

    if (!handle?.clearKernelTrace) {
      throw new Error('This editor surface does not expose clearKernelTrace');
    }

    const rootNode = element.getRootNode?.() as
      | Document
      | ShadowRoot
      | undefined;
    const readFocused = () => {
      const active =
        rootNode && 'activeElement' in rootNode
          ? rootNode.activeElement
          : element.ownerDocument?.activeElement;
      return (
        active === element ||
        (Boolean(active) &&
          typeof element.contains === 'function' &&
          element.contains(active))
      );
    };
    if (!readFocused()) handle.focus?.();
    const focused = readFocused();

    handle.clearKernelTrace();
    const before = handle.getLastPasteVersion?.() as number | undefined;
    if (before === undefined) {
      return {
        after: undefined,
        applied: false,
        before: undefined,
        dispatched: false,
        focused,
        hasTracker: false,
        reached: false,
      };
    }

    if (watch) {
      const previous = store[trackerKey] as
        | { onPaste?: EventListener }
        | undefined;
      if (previous?.onPaste) {
        element.removeEventListener('paste', previous.onPaste, {
          capture: true,
        });
      }
      const state = {
        onPaste: () => {
          state.reached = true;
        },
        reached: false,
      };
      store[trackerKey] = state;
      element.addEventListener('paste', state.onPaste, {
        capture: true,
        once: true,
      });
    }

    const plain = deps.toPlain(
      element.ownerDocument,
      innerPayload?.html,
      innerPayload?.text
    );

    if (innerMode === 'clipboard' && innerPayload) {
      if (innerPayload.html) {
        const item = new ClipboardItem({
          'text/html': new Blob([innerPayload.html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        });
        await navigator.clipboard.write([item]);
      } else {
        await navigator.clipboard.writeText(innerPayload.text ?? '');
      }
    }

    if (
      (innerMode !== 'event' && innerMode !== 'handle') ||
      !focused ||
      !innerPayload
    ) {
      return {
        after: before,
        applied: false,
        before,
        dispatched: false,
        focused,
        hasTracker: Boolean(store[trackerKey]),
        reached: !watch,
      };
    }

    if (innerMode === 'handle') {
      if (!handle.insertData) {
        throw new Error('This editor surface does not expose insertData');
      }
      handle.insertData({
        html: innerPayload.html ?? undefined,
        text: plain,
      });
    } else {
      await deps.dispatchPaste(element, { html: innerPayload.html, plain });
    }

    const after = handle.getLastPasteVersion?.();
    const applied = typeof after === 'number' && after !== before;
    const reached = !watch || store[trackerKey]?.reached === true;

    return {
      after,
      applied,
      before,
      dispatched: true,
      focused: true,
      hasTracker: Boolean(store[trackerKey]),
      reached,
    };
  }
);

export const preparePasteInPage = (
  root: Locator,
  {
    mode,
    payload,
    watchRoot,
  }: {
    mode: PasteInPageMode;
    payload?: { html?: string; text?: string };
    watchRoot: boolean;
  }
) =>
  root.evaluate(evaluatePreparePaste, {
    handleKey: BROWSER_HANDLE_KEY,
    innerMode: mode,
    innerPayload: payload,
    trackerKey: PASTE_TRACKER_KEY,
    watch: watchRoot,
  });

export const cleanupPasteTracking = async (root: Locator) => {
  await root
    .evaluate(
      (element: HTMLElement, { trackerKey }: { trackerKey: string }) => {
        const store = element as Record<string, any>;
        const state = store[trackerKey] as
          | { onPaste?: EventListener }
          | undefined;
        if (state?.onPaste) {
          element.removeEventListener('paste', state.onPaste, {
            capture: true,
          });
        }
        delete store[trackerKey];
      },
      { trackerKey: PASTE_TRACKER_KEY },
      { timeout: 500 }
    )
    .catch(() => {});
};

export const readPasteStatus = async (
  root: Locator,
  before: number,
  checkReached: boolean
) =>
  root.evaluate(
    (
      element: HTMLElement,
      {
        beforeVersion,
        checkRoot,
        handleKey,
        trackerKey,
      }: {
        beforeVersion: number;
        checkRoot: boolean;
        handleKey: string;
        trackerKey: string;
      }
    ) => {
      const store = element as Record<string, any>;
      const handle = store[handleKey];
      const after = handle?.getLastPasteVersion?.();
      const applied = typeof after === 'number' && after !== beforeVersion;
      const reached = !checkRoot || store[trackerKey]?.reached === true;
      return {
        after,
        applied,
        hasTracker: Boolean(store[trackerKey]),
        reached,
      };
    },
    {
      beforeVersion: before,
      checkRoot: checkReached,
      handleKey: BROWSER_HANDLE_KEY,
      trackerKey: PASTE_TRACKER_KEY,
    }
  );
