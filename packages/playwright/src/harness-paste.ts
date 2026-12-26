import { expect, type Locator, type Page, test } from '@playwright/test';

import {
  insertDataThroughHandle,
  pastePayloadThroughEvent,
  withExclusiveClipboardAccess,
  writeClipboardHtml,
  writeClipboardText,
} from './clipboard';
import { getFastPollIntervals } from './constants';
import {
  cleanupPasteTracking,
  preparePasteInPage,
  readPasteStatus,
} from './harness-paste-page';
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

const getPasteLockPollIntervals = () => [2, 5, 10, 20];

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

export const pasteThroughTransport = async ({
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

  // A handler can apply part of a paste and then throw.
  const pageErrors: Error[] = [];
  const onPageError = (error: Error) => pageErrors.push(error);

  page.on('pageerror', onPageError);
  let listenerFired = !checkReached;

  try {
    let before: number | undefined;
    let appliedInLock = false;
    let remainingTimeoutMs = timeoutMs;
    let lastStatus: Awaited<ReturnType<typeof readPasteStatus>> | null = null;

    const waitForApplied = async (beforeCount: number) => {
      try {
        await expect
          .poll(
            async () => {
              const status = await readPasteStatus(
                root,
                beforeCount,
                checkReached
              );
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
          error.message = `${error.message} (before=${String(beforeCount)}, after=${String(lastStatus.after)}, applied=${String(lastStatus.applied)}, reached=${String(lastStatus.reached)}, hasTracker=${String(lastStatus.hasTracker)})`;
        }
        throw error;
      }
    };

    if (transport === 'handle' || transport === 'event') {
      const fused = await preparePasteInPage(root, {
        mode: transport,
        payload,
        watchRoot: checkReached,
      });
      ({ before } = fused);
      if (before === undefined) {
        throw new Error(
          "The page's browser handle does not record pastes. Pair @platejs/playwright with the platejs release of its own version."
        );
      }
      if (!fused.dispatched) {
        await harness.focus();
        if (transport === 'handle') {
          await insertDataThroughHandle(root, payload);
        } else {
          await pastePayloadThroughEvent(root, payload);
        }
      } else {
        lastStatus = {
          after: fused.after,
          applied: fused.applied,
          hasTracker: fused.hasTracker,
          reached: fused.reached,
        };
        if (fused.reached) listenerFired = true;
        if (fused.applied && fused.reached) {
          appliedInLock = true;
        }
      }
    } else {
      if (!fuseNativePrepare) {
        const prepared = await preparePasteInPage(root, {
          mode: 'track',
          watchRoot: checkReached,
        });
        if (!prepared.focused) {
          await harness.focus();
        }
        ({ before } = prepared);
        if (before === undefined) {
          throw new Error(
            "The page's browser handle does not record pastes. Pair @platejs/playwright with the platejs release of its own version."
          );
        }
      }
      await withExclusiveClipboardAccess(async () => {
        const lockStartedAt = Date.now();
        if (fuseNativePrepare) {
          const prepared = await preparePasteInPage(root, {
            mode: 'clipboard',
            payload,
            watchRoot: true,
          });
          if (!prepared.focused) {
            await harness.focus();
          }
          ({ before } = prepared);
          if (before === undefined) {
            throw new Error(
              "The page's browser handle does not record pastes. Pair @platejs/playwright with the platejs release of its own version."
            );
          }
        } else {
          await (payload.html
            ? writeClipboardHtml(surface, payload.html, payload.text)
            : writeClipboardText(surface, payload.text ?? ''));
        }
        await page.keyboard.press('ControlOrMeta+V');
        if (before === undefined) {
          throw new Error(
            "The page's browser handle does not record pastes. Pair @platejs/playwright with the platejs release of its own version."
          );
        }
        const beforeCount = before;
        // Most native pastes apply synchronously during ControlOrMeta+V; check
        // once immediately without expect.poll overhead before falling back.
        const immediate = await readPasteStatus(root, beforeCount, true);
        lastStatus = immediate;
        if (immediate.reached) listenerFired = true;
        if (immediate.applied && immediate.reached) {
          appliedInLock = true;
        } else if (!immediate.reached && !immediate.applied) {
          await expect
            .poll(
              async () => {
                const status = await readPasteStatus(root, beforeCount, true);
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
      if (before === undefined) {
        throw new Error(
          "The page's browser handle does not record pastes. Pair @platejs/playwright with the platejs release of its own version."
        );
      }
      await waitForApplied(before);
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
