import type { Locator } from '@playwright/test';

import { BROWSER_HANDLE_KEY } from './constants';
import { dispatchPasteEvents, htmlToPlainText } from './dom-eval-helpers';
import { composePageEvaluator } from './page-evaluator';
import type { ClipboardPayloadSnapshot } from './types';

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const dispatchClipboardTransferEvent = async (
  root: Locator,
  eventName: 'copy' | 'cut'
): Promise<ClipboardPayloadSnapshot> =>
  root.evaluate((element: HTMLElement, type: 'copy' | 'cut') => {
    const data = new DataTransfer();
    const event = new ClipboardEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    element.dispatchEvent(event);
    return {
      fragment: data.getData('application/x-editor-fragment') || null,
      html: data.getData('text/html') || null,
      markdown: data.getData('text/markdown') || null,
      text: data.getData('text/plain'),
      types: Array.from(data.types),
    };
  }, eventName);

export const copyPayloadThroughEvent = (
  root: Locator
): Promise<ClipboardPayloadSnapshot> =>
  dispatchClipboardTransferEvent(root, 'copy');

export const cutPayloadThroughEvent = (
  root: Locator
): Promise<ClipboardPayloadSnapshot> =>
  dispatchClipboardTransferEvent(root, 'cut');

export const captureNativeClipboardPayload = async (
  root: Locator,
  eventName: 'copy' | 'cut',
  runPress: (press: () => Promise<void>) => Promise<void> = (press) => press()
): Promise<ClipboardPayloadSnapshot> => {
  const snapshotKey = `__EDITOR_NATIVE_CLIPBOARD_PAYLOAD_${eventName}_${Date.now()}_${Math.random()}`;
  let cleaned = false;

  const rootAlreadyFocused = await root.evaluate(
    (
      element: HTMLElement,
      { eventName: innerEventName, snapshotKey: innerSnapshotKey }
    ) => {
      const ownerWindow = element.ownerDocument.defaultView;
      if (!ownerWindow) {
        throw new Error('The editor surface has no owner window');
      }
      const snapshots = ownerWindow as unknown as Record<string, unknown>;
      const capture: {
        listener: EventListener;
        payload: ClipboardPayloadSnapshot | null;
      } = { listener: () => {}, payload: null };

      capture.listener = (event) => {
        const data = (event as ClipboardEvent).clipboardData;
        capture.payload = data
          ? {
              fragment: data.getData('application/x-editor-fragment') || null,
              html: data.getData('text/html') || null,
              markdown: data.getData('text/markdown') || null,
              text: data.getData('text/plain'),
              types: Array.from(data.types),
            }
          : { fragment: null, html: null, markdown: null, text: '', types: [] };
      };
      snapshots[innerSnapshotKey] = capture;
      ownerWindow.addEventListener(innerEventName, capture.listener, {
        once: true,
      });
      const active = element.ownerDocument.activeElement;
      return Boolean(
        active && (active === element || element.contains(active))
      );
    },
    { eventName, snapshotKey }
  );

  try {
    const shortcut =
      eventName === 'copy' ? 'ControlOrMeta+C' : 'ControlOrMeta+X';
    await runPress(() =>
      rootAlreadyFocused
        ? root.page().keyboard.press(shortcut)
        : root.press(shortcut)
    );

    const retryDelays = [2, 5, 10, 20];
    for (let attempt = 0; attempt < 50; attempt++) {
      const payload = await root.evaluate((element: HTMLElement, key) => {
        const ownerWindow = element.ownerDocument.defaultView;
        if (!ownerWindow) return null;
        const snapshots = ownerWindow as unknown as Record<
          string,
          { payload?: ClipboardPayloadSnapshot | null } | undefined
        >;
        const capture = snapshots[key];
        if (capture?.payload) {
          delete snapshots[key];
          return capture.payload;
        }
        return null;
      }, snapshotKey);

      if (payload) {
        cleaned = true;
        return payload;
      }
      await sleep(retryDelays[Math.min(attempt, retryDelays.length - 1)]);
    }

    throw new Error(`No native ${eventName} event reached the editor window`);
  } finally {
    if (!cleaned) {
      await root.evaluate(
        (
          element: HTMLElement,
          { eventName: innerEventName2, snapshotKey: innerSnapshotKey2 }
        ) => {
          const ownerWindow = element.ownerDocument.defaultView;
          if (!ownerWindow) return;
          const snapshots = ownerWindow as unknown as Record<string, unknown>;
          const capture = snapshots[innerSnapshotKey2] as
            | { listener?: EventListener }
            | undefined;
          if (capture?.listener) {
            ownerWindow.removeEventListener(innerEventName2, capture.listener);
          }
          delete snapshots[innerSnapshotKey2];
        },
        { eventName, snapshotKey }
      );
    }
  }
};

type PasteEventArg = {
  fragment?: string | null;
  html?: string | null;
  text?: string;
};

const evaluatePasteEvent = composePageEvaluator<
  {
    dispatchPaste: typeof dispatchPasteEvents;
    toPlain: typeof htmlToPlainText;
  },
  [HTMLElement, PasteEventArg],
  Promise<void>
>(
  'evaluatePasteEvent',
  { dispatchPaste: dispatchPasteEvents, toPlain: htmlToPlainText },
  async (deps, element, nextPayload) => {
    await deps.dispatchPaste(element, {
      fragment: nextPayload.fragment,
      html: nextPayload.html,
      plain: deps.toPlain(
        element.ownerDocument,
        nextPayload.html,
        nextPayload.text
      ),
    });
  }
);

export const pastePayloadThroughEvent = (
  root: Locator,
  payload: PasteEventArg
) => root.evaluate(evaluatePasteEvent, payload);

const evaluateInsertData = composePageEvaluator<
  { toPlain: typeof htmlToPlainText },
  [HTMLElement, PasteEventArg & { key: string }],
  void
>(
  'evaluateInsertData',
  { toPlain: htmlToPlainText },
  (deps, element, nextPayload) => {
    const handle = (element as Record<string, any>)[nextPayload.key];
    if (!handle?.insertData) {
      throw new Error('This editor surface does not expose insertData');
    }
    handle.insertData({
      fragment: nextPayload.fragment ?? undefined,
      html: nextPayload.html ?? undefined,
      text: deps.toPlain(
        element.ownerDocument,
        nextPayload.html,
        nextPayload.text
      ),
    });
  }
);

export const insertDataThroughHandle = (
  root: Locator,
  payload: PasteEventArg
) => root.evaluate(evaluateInsertData, { ...payload, key: BROWSER_HANDLE_KEY });

export const clearKernelTraceThroughHandle = async (root: Locator) =>
  root.evaluate((element: HTMLElement, key: string) => {
    const handle = (element as Record<string, any>)[key];
    if (!handle?.clearKernelTrace) {
      throw new Error('This editor surface does not expose clearKernelTrace');
    }
    handle.clearKernelTrace();
  }, BROWSER_HANDLE_KEY);
