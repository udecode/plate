import { expect, type Locator, type Page, test } from '@playwright/test';

import {
  copyPayloadThroughNativeEvent,
  copyPayloadThroughEvent,
  cutPayloadThroughNativeEvent,
  cutPayloadThroughEvent,
  insertDataThroughHandle,
  pastePayloadThroughEvent,
  readClipboardHtml,
  readClipboardText,
  readClipboardTypes,
  withExclusiveClipboardAccess,
  writeClipboardHtml,
  writeClipboardText,
} from './clipboard';
import { BROWSER_HANDLE_KEY, getFastPollIntervals } from './constants';
import {
  commitSyntheticCompositionText,
  composeText,
  composeTextDirect,
  enableCompositionKeyEvents,
  startSyntheticComposition,
  updateSyntheticComposition,
} from './ime';
import type { SurfaceTarget } from './surface';
import type {
  BrowserClipboardTransport,
  BrowserEditorHarness,
  BrowserTestOptions,
} from './types';

const CLIPBOARD_TRANSPORTS = new Set<BrowserClipboardTransport>([
  'event',
  'handle',
  'native',
]);

/** Reads the running Playwright project's `use.clipboardTransport`, or undefined outside a test. */
export const readProjectClipboardTransport = ():
  | BrowserClipboardTransport
  | undefined => {
  let info: ReturnType<typeof test.info>;

  try {
    info = test.info();
  } catch {
    return undefined;
  }

  const value = (info.project.use as BrowserTestOptions).clipboardTransport;

  if (value !== undefined && !CLIPBOARD_TRANSPORTS.has(value)) {
    throw new Error(
      `Invalid use.clipboardTransport ${String(value)}: use 'native', 'event' or 'handle'.`
    );
  }

  return value;
};

const PASTE_TRACKER_KEY = '__editorHarnessPasteTracker';
const getPasteLockPollIntervals = () => [2, 5, 10, 20];

const preparePasteTracking = async (
  root: Locator,
  watchRoot: boolean,
  tryFastFocus: boolean,
  writePayload?: { html?: string; text?: string }
) =>
  root.evaluate(
    async (
      element: HTMLElement,
      {
        focusIfNeeded,
        handleKey,
        payload,
        trackerKey,
        watch,
      }: {
        focusIfNeeded: boolean;
        handleKey: string;
        payload?: { html?: string; text?: string };
        trackerKey: string;
        watch: boolean;
      }
    ) => {
      const store = element as Record<string, any>;
      const handle = store[handleKey];

      if (!handle?.clearKernelTrace) {
        throw new Error('This editor surface does not expose clearKernelTrace');
      }

      let focused = false;
      if (focusIfNeeded) {
        const rootNode = element.getRootNode?.() as
          | Document
          | ShadowRoot
          | undefined;
        const active =
          rootNode && 'activeElement' in rootNode
            ? rootNode.activeElement
            : element.ownerDocument?.activeElement;
        const hasFocus =
          active === element ||
          (Boolean(active) &&
            typeof element.contains === 'function' &&
            element.contains(active));
        if (!hasFocus) {
          handle.focus?.();
        }
        const nextActive =
          rootNode && 'activeElement' in rootNode
            ? rootNode.activeElement
            : element.ownerDocument?.activeElement;
        focused =
          nextActive === element ||
          (Boolean(nextActive) &&
            typeof element.contains === 'function' &&
            element.contains(nextActive));
      }

      handle.clearKernelTrace();
      const before = handle.getLastPasteVersion?.();

      if (watch && before !== undefined) {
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

      if (payload) {
        if (payload.html) {
          const plain =
            payload.text ??
            (() => {
              const container = document.createElement('div');
              container.innerHTML = payload.html!;
              return container.textContent ?? '';
            })();
          const item = new ClipboardItem({
            'text/html': new Blob([payload.html], { type: 'text/html' }),
            'text/plain': new Blob([plain], { type: 'text/plain' }),
          });
          await navigator.clipboard.write([item]);
        } else {
          await navigator.clipboard.writeText(payload.text ?? '');
        }
      }

      return { before: before as number | undefined, focused };
    },
    {
      focusIfNeeded: tryFastFocus,
      handleKey: BROWSER_HANDLE_KEY,
      payload: writePayload,
      trackerKey: PASTE_TRACKER_KEY,
      watch: watchRoot,
    }
  );

const cleanupPasteTracking = async (root: Locator) => {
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

const readPasteStatus = async (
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

const pasteThroughTransport = async ({
  getHarness,
  page,
  payload,
  root,
  surface,
  timeoutMs = 2000,
  transport,
}: {
  getHarness: () => BrowserEditorHarness;
  page: Page;
  payload: { html?: string; text?: string };
  root: Locator;
  surface: SurfaceTarget;
  timeoutMs?: number;
  transport: BrowserClipboardTransport | undefined;
}) => {
  if (!transport) {
    throw new Error(
      "Set use.clipboardTransport ('native', 'event' or 'handle') on this Playwright project before pasting."
    );
  }

  try {
    test.info().annotations.push({
      description: transport === 'handle' ? 'handle (stand-in)' : transport,
      type: 'clipboard-transport',
    });
  } catch {
    // Allow driving clipboard paste helpers directly outside a Playwright worker.
  }

  const harness = getHarness();
  const checkReached = transport !== 'handle';
  const fuseNativePrepare = transport === 'native' && surface === page;

  // Clipboard inserts commit under the paste tag, and an applied paste changes
  // the document; a traced insert-data command only shows that the kernel
  // planned one, and a handler can still cancel it or only move the selection.
  let before: number | undefined;
  if (!fuseNativePrepare) {
    const prepared = await preparePasteTracking(root, checkReached, true);
    if (!prepared.focused) {
      await harness.focus();
    }
    ({ before } = prepared);
    if (before === undefined) {
      throw new Error(
        "The page's browser handle does not record pastes. Pair @platejs/test with the platejs release of its own version."
      );
    }
  }
  // A handler can apply part of a paste and then throw.
  const pageErrors: Error[] = [];
  const onPageError = (error: Error) => pageErrors.push(error);

  page.on('pageerror', onPageError);
  let listenerFired = !checkReached;

  try {
    let appliedInLock = false;
    let remainingTimeoutMs = timeoutMs;
    let lastStatus: Awaited<ReturnType<typeof readPasteStatus>> | null = null;

    const waitForApplied = async () => {
      try {
        await expect
          .poll(
            async () => {
              const status = await readPasteStatus(root, before!, checkReached);
              lastStatus = status;
              if (status.reached) listenerFired = true;
              return status.applied && status.reached;
            },
            {
              intervals: getFastPollIntervals(),
              message: `The ${transport} paste did not apply`,
              timeout: Math.max(1, remainingTimeoutMs),
            }
          )
          .toBe(true);
      } catch (error) {
        if (error instanceof Error && lastStatus) {
          error.message = `${error.message} (before=${String(before)}, after=${String(lastStatus.after)}, applied=${String(lastStatus.applied)}, reached=${String(lastStatus.reached)}, hasTracker=${String(lastStatus.hasTracker)})`;
        }
        throw error;
      }
    };

    if (transport === 'handle') {
      await insertDataThroughHandle(root, payload);
    } else if (transport === 'event') {
      await pastePayloadThroughEvent(root, payload);
    } else {
      await withExclusiveClipboardAccess(async () => {
        const lockStartedAt = Date.now();
        if (fuseNativePrepare) {
          const prepared = await preparePasteTracking(
            root,
            true,
            true,
            payload
          );
          if (!prepared.focused) {
            await harness.focus();
          }
          ({ before } = prepared);
          if (before === undefined) {
            throw new Error(
              "The page's browser handle does not record pastes. Pair @platejs/test with the platejs release of its own version."
            );
          }
        } else {
          await (payload.html
            ? writeClipboardHtml(surface, payload.html, payload.text)
            : writeClipboardText(surface, payload.text ?? ''));
        }
        await page.keyboard.press('ControlOrMeta+V');
        // Most native pastes apply synchronously during ControlOrMeta+V; check
        // once immediately without expect.poll overhead before falling back.
        const immediate = await readPasteStatus(root, before!, true);
        lastStatus = immediate;
        if (immediate.reached) listenerFired = true;
        if (immediate.applied && immediate.reached) {
          appliedInLock = true;
        } else if (!immediate.reached && !immediate.applied) {
          await expect
            .poll(
              async () => {
                const status = await readPasteStatus(root, before!, true);
                lastStatus = status;
                if (status.reached) listenerFired = true;
                if (status.applied && status.reached) {
                  appliedInLock = true;
                  return true;
                }
                return status.reached || status.applied;
              },
              {
                intervals: getPasteLockPollIntervals(),
                timeout: Math.min(timeoutMs, 60),
              }
            )
            .toBe(true)
            .catch(() => {});
        }
        remainingTimeoutMs = Math.max(
          1,
          timeoutMs - (Date.now() - lockStartedAt)
        );
      });
    }
    if (!appliedInLock) {
      await waitForApplied();
    }
  } finally {
    page.off('pageerror', onPageError);
    // The capture paste listener uses { once: true }, so once it fires it is
    // already detached; only remove it explicitly on unreached/failed pastes.
    if (!listenerFired) {
      await cleanupPasteTracking(root);
    }
  }

  if (pageErrors.length > 0) {
    throw new Error(`The ${transport} paste threw: ${pageErrors[0].message}`, {
      cause: pageErrors[0],
    });
  }
};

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
  copyNativeEventPayload: async () =>
    withExclusiveClipboardAccess(async () =>
      copyPayloadThroughNativeEvent(root)
    ),
  cutEventPayload: async () => cutPayloadThroughEvent(root),
  cutNativeEventPayload: async () =>
    withExclusiveClipboardAccess(async () =>
      cutPayloadThroughNativeEvent(root)
    ),
  copyPayload: async () =>
    withExclusiveClipboardAccess(async () => {
      await root.press('ControlOrMeta+C');

      let html: string | null = null;
      let text = '';
      let types: string[] = [];

      for (let attempt = 0; attempt < 5; attempt++) {
        const payload = await Promise.all([
          readClipboardHtml(surface),
          readClipboardText(surface),
          readClipboardTypes(surface),
        ]);
        html = payload[0];
        text = payload[1];
        types = payload[2];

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
