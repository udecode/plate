import { expect, type Locator, type Page } from '@playwright/test';

import {
  copyPayloadThroughEvent,
  copyPayloadThroughNativeEvent,
  cutPayloadThroughEvent,
  cutPayloadThroughNativeEvent,
  pastePayloadThroughEvent,
  readClipboardHtml,
  readClipboardPayload,
  readClipboardText,
  withExclusiveClipboardAccess,
  writeClipboardText,
} from './clipboard';
import { pasteThroughTransport } from './harness-paste';
import {
  commitSyntheticCompositionText,
  composeText,
  composeTextDirect,
  enableCompositionKeyEvents,
  startSyntheticComposition,
  updateSyntheticComposition,
} from './ime';
import type { SurfaceTarget } from './surface';
import type { BrowserClipboardTransport, BrowserEditorHarness } from './types';

export { readProjectClipboardTransport } from './harness-paste';

export const createEditorHarnessClipboard = ({
  clipboardTransport,
  getHarness,
  page,
  root,
  surface,
}: {
  clipboardTransport: BrowserClipboardTransport | undefined;
  getHarness: () => BrowserEditorHarness;
  page: Page;
  root: Locator;
  surface: SurfaceTarget;
}): BrowserEditorHarness['clipboard'] => ({
  copy: async () => {
    await withExclusiveClipboardAccess(async () => {
      await getHarness().selection.selectAll();
      await root.press('ControlOrMeta+C');
    });
  },
  readText: async () =>
    withExclusiveClipboardAccess(async () => readClipboardText(surface)),
  readHtml: async () =>
    withExclusiveClipboardAccess(async () => readClipboardHtml(surface)),
  copyEventPayload: async () => copyPayloadThroughEvent(root),
  copyNativeEventPayload: async () => copyPayloadThroughNativeEvent(root),
  cutEventPayload: async () => cutPayloadThroughEvent(root),
  cutNativeEventPayload: async () => cutPayloadThroughNativeEvent(root),
  copyPayload: async () =>
    withExclusiveClipboardAccess(async () => {
      await root.press('ControlOrMeta+C');

      let html: string | null = null;
      let text = '';
      let types: string[] = [];

      for (let attempt = 0; attempt < 5; attempt++) {
        ({ html, text, types } = await readClipboardPayload(surface));

        if (html || text || types.length > 0) {
          break;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
      }

      if (!html && !text && types.length === 0) {
        throw new Error('Clipboard stayed empty after copy shortcut');
      }

      return {
        html,
        text,
        types,
      };
    }),
  pasteEventPayload: async (payload: {
    html?: string | null;
    fragment?: string | null;
    text: string;
  }) => {
    await pastePayloadThroughEvent(root, payload);
  },
  pasteNativeText: async (text: string) => {
    await withExclusiveClipboardAccess(async () => {
      await writeClipboardText(surface, text);
      await page.keyboard.press('ControlOrMeta+V');
      await page.waitForTimeout(50);
    });
  },
  pasteText: async (text: string, options?: { timeoutMs?: number }) => {
    await pasteThroughTransport({
      getHarness,
      page,
      payload: { text },
      root,
      surface,
      timeoutMs: options?.timeoutMs,
      transport: clipboardTransport,
    });
  },
  pasteHtml: async (
    html: string,
    plainText?: string,
    options?: { timeoutMs?: number }
  ) => {
    await pasteThroughTransport({
      getHarness,
      page,
      payload: {
        html,
        text: plainText,
      },
      root,
      surface,
      timeoutMs: options?.timeoutMs,
      transport: clipboardTransport,
    });
  },
  assert: {
    textContains: async (expected: string) => {
      const payload = await getHarness().clipboard.copyPayload();
      expect(payload.text).toContain(expected);
    },
    htmlContains: async (expected: string) => {
      const payload = await getHarness().clipboard.copyPayload();
      expect(payload.html).toContain(expected);
    },
    htmlEquals: async (expected: string) => {
      const payload = await getHarness().clipboard.copyPayload();
      expect(payload.html).toBe(expected);
    },
    types: async (expected: string[]) => {
      const payload = await getHarness().clipboard.copyPayload();
      expect(payload.types).toEqual(expect.arrayContaining(expected));
    },
  },
});

export const createEditorHarnessIme = ({
  page,
  surface,
}: {
  page: Page;
  surface: SurfaceTarget;
}): BrowserEditorHarness['ime'] => ({
  enableKeyEvents: async () => {
    await enableCompositionKeyEvents(surface);
  },
  startSynthetic: async ({ text = '' } = {}) => {
    await enableCompositionKeyEvents(surface);
    await startSyntheticComposition(surface, text);
  },
  updateSynthetic: async ({ text }) => {
    await updateSyntheticComposition(surface, text);
  },
  commitSynthetic: async ({ text }) => {
    await commitSyntheticCompositionText(surface, text);
  },
  compose: async ({
    beforeCommit,
    text,
    steps = [text],
    committedText = text,
    transport,
  }) => {
    await enableCompositionKeyEvents(surface);
    await composeText(page, surface, steps, committedText, {
      beforeCommit,
      transport,
    });
  },
  composeDirect: async ({ text }) => {
    await composeTextDirect(page, text);
  },
});
