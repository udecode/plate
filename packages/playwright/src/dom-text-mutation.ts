import { expect, type Locator } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import {
  BROWSER_HANDLE_KEY,
  getFastPollIntervals,
  READY_TIMEOUT_MS,
} from './constants';

export const mutateTextDOM = async (
  root: Locator,
  step: {
    data?: string | null;
    inputType?: string;
    path: number[];
    selectionOffset?: number;
    text: string;
  }
) => {
  await root.evaluate(
    (
      element: HTMLElement,
      payload: {
        data: string | null;
        inputType: string;
        key: string;
        path: number[];
        selectionOffset: number;
        text: string;
      }
    ) => {
      const handle = (element as Record<string, any>)[payload.key];
      const nodeKey = handle?.getNodeKey?.(payload.path);
      const textElement =
        (nodeKey
          ? element.querySelector(
              `[data-editor-node="text"][data-editor-node-key="${nodeKey}"]`
            )
          : null) ??
        element.querySelector(
          `[data-editor-node="text"][data-editor-path="${payload.path.join(',')}"]`
        );
      const textHost =
        textElement?.querySelector(
          '[data-editor-string], [data-editor-zero-width]'
        ) ?? textElement;
      if (!textHost) {
        throw new Error(`Missing DOM text host for ${payload.path.join('.')}`);
      }
      const textNode = document
        .createTreeWalker(textHost, NodeFilter.SHOW_TEXT)
        .nextNode();
      if (!(textNode instanceof Text)) {
        throw new Error(`Missing DOM text node for ${payload.path.join('.')}`);
      }
      if (payload.selectionOffset > payload.text.length) {
        throw new Error(
          `DOM text mutation selection offset ${payload.selectionOffset} exceeds text length ${payload.text.length}`
        );
      }
      textNode.nodeValue = payload.text;
      element.focus({ preventScroll: true });

      const range = document.createRange();
      const selection = window.getSelection();
      range.setStart(textNode, payload.selectionOffset);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);

      let event: Event;
      try {
        event = new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          data: payload.data,
          inputType: payload.inputType,
        });
      } catch {
        event = new Event('input', { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          data: { value: payload.data },
          inputType: { value: payload.inputType },
        });
      }
      element.dispatchEvent(event);
    },
    {
      data: step.data ?? null,
      inputType: step.inputType ?? 'insertText',
      key: BROWSER_HANDLE_KEY,
      path: step.path,
      selectionOffset: step.selectionOffset ?? step.text.length,
      text: step.text,
    }
  );

  await waitForPendingNativeTextInputRepair(root);
};

export const waitForPendingNativeTextInputRepair = async (
  root: Locator,
  { timeoutMs = READY_TIMEOUT_MS }: { timeoutMs?: number } = {}
) => {
  try {
    await expect
      .poll(
        () =>
          root.evaluate(
            (element: HTMLElement, { key }: { key: string }) => {
              const handle = (element as Record<string, any>)[key];
              handle?.clearSettledPendingNativeTextInputRepair?.();
              const state = handle?.getInputState?.() as
                | { pendingNativeTextInputRepairPathKey?: string | null }
                | null
                | undefined;
              return state?.pendingNativeTextInputRepairPathKey ?? null;
            },
            { key: BROWSER_HANDLE_KEY }
          ),
        { intervals: getFastPollIntervals(), timeout: timeoutMs }
      )
      .toBe(null);
  } catch {
    const [domRaw, actual] = await Promise.all([
      evaluateBrowserOp(root, { op: 'domSelection' }).catch(() => null),
      root
        .evaluate(
          (element: HTMLElement, { key }: { key: string }) => {
            const handle = (element as Record<string, any>)[key];
            const clearSettled =
              handle?.clearSettledPendingNativeTextInputRepair?.() ?? null;
            const state = handle?.getInputState?.() as
              | { pendingNativeTextInputRepairPathKey?: string | null }
              | null
              | undefined;
            const kernelTrace = handle?.getKernelTrace?.() ?? [];
            return {
              clearSettled,
              domResolved: handle?.getDOMSelection?.() ?? null,
              inputState: state ?? null,
              kernelTrace: kernelTrace.slice(-8),
              model: handle?.getSelection?.() ?? null,
              pendingPath: state?.pendingNativeTextInputRepairPathKey ?? null,
              repairTrace: kernelTrace
                .filter(
                  (entry: { eventFamily?: unknown }) =>
                    entry?.eventFamily === 'repair'
                )
                .slice(-8),
            };
          },
          { key: BROWSER_HANDLE_KEY }
        )
        .catch(() => null),
    ]);

    throw new Error(
      `Expected pending native text input repair to settle but received ${JSON.stringify(
        actual
          ? {
              ...actual,
              domRaw: domRaw
                ? {
                    ...domRaw,
                    anchorNodeText:
                      domRaw.anchorNodeText?.replace(/\uFEFF/g, '') ?? null,
                    focusNodeText:
                      domRaw.focusNodeText?.replace(/\uFEFF/g, '') ?? null,
                  }
                : null,
            }
          : null
      )}`
    );
  }
};
