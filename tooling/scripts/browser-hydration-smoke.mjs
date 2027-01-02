// Fast headless Chromium hydration smoke checker for deployed UI routes.
// Verifies HTTP < 400, zero uncaught pageerror exceptions, non-empty mounted
// DOM (rejecting white screens), and absence of Next.js client error fallbacks.

import { connectOrLaunchPlaywrightBrowser } from './shared-playwright-browser.mjs';

const NEXT_CLIENT_ERROR_TEXT =
  'Application error: a client-side exception has occurred';

const normalizeTargets = (targets) =>
  (targets ?? []).map((entry) =>
    typeof entry === 'string'
      ? { id: entry, url: entry }
      : { id: entry.id ?? entry.url, url: entry.url }
  );

const launchHeadlessChromium = async () => {
  const { chromium } = await import('@playwright/test');
  return await connectOrLaunchPlaywrightBrowser(chromium, { headless: true });
};

export const checkBrowserHydration = async (
  targets,
  { launchImpl, settleMs = 750, timeoutMs = 20_000 } = {}
) => {
  const normalized = normalizeTargets(targets);
  if (normalized.length === 0) return [];

  const browser = launchImpl
    ? await launchImpl()
    : await launchHeadlessChromium();
  try {
    return await Promise.all(
      normalized.map(async (target) => {
        const startedAt = Date.now();
        const pageErrors = [];
        const failedRequests = [];
        const seenFailedRequests = new Set();
        const recordFailedRequest = (entry) => {
          if (failedRequests.length >= 5 || seenFailedRequests.has(entry)) {
            return;
          }
          seenFailedRequests.add(entry);
          failedRequests.push(entry);
        };
        let context;
        let status = null;
        let domMounted = false;
        let textLength = 0;

        try {
          context = await browser.newContext();
          const page = await context.newPage();
          page.on('pageerror', (error) => {
            pageErrors.push(
              error instanceof Error ? error.message : String(error)
            );
          });
          page.on('response', (res) => {
            if (res.status() < 400) return;
            const headers = res.headers();
            const contentType = headers['content-type']?.split(';')[0]?.trim();
            recordFailedRequest(
              `${res.status()} ${res.url()}${contentType ? ` (${contentType})` : ''}`
            );
          });
          page.on('requestfailed', (req) => {
            const reason = req.failure()?.errorText ?? 'failed';
            recordFailedRequest(`ERR(${reason}) ${req.url()}`);
          });

          const response = await page.goto(target.url, {
            timeout: timeoutMs,
            waitUntil: 'domcontentloaded',
          });
          status = response ? response.status() : null;

          if (!response || status >= 400) {
            return {
              detail: !response
                ? 'no HTTP response'
                : `HTTP ${status} (expected < 400)`,
              domMounted: false,
              durationMs: Date.now() - startedAt,
              id: target.id,
              ok: false,
              pageErrors,
              status,
              textLength: 0,
              url: target.url,
            };
          }

          try {
            await page.waitForLoadState('networkidle', {
              timeout: Math.min(timeoutMs, 6000),
            });
          } catch {
            // Analytics or live polling can hold connections open; do not fail on networkidle timeout.
          }

          try {
            await page.waitForFunction(
              () => {
                if (!document.body) return false;
                const spaRoot =
                  document.querySelector('#root') ??
                  document.querySelector('#__next');
                if (
                  spaRoot &&
                  spaRoot.children.length === 0 &&
                  (spaRoot.textContent ?? '').trim().length === 0
                ) {
                  return false;
                }
                const textLen = (document.body.innerText ?? '').trim().length;
                const interactiveCount = document.querySelectorAll(
                  'main, [role="main"], form, input, button, h1, h2, a, [contenteditable="true"]'
                ).length;
                return textLen > 0 || interactiveCount > 0;
              },
              undefined,
              { timeout: Math.min(timeoutMs, 10_000) }
            );
          } catch {
            // Timeout means DOM did not mount within budget; read final state below for diagnostics.
          }

          if (settleMs > 0) {
            await page.waitForTimeout(settleMs);
          }

          const snapshot = await page.evaluate((nextErrorText) => {
            const hasBody = Boolean(document.body);
            const spaRoot =
              document.querySelector('#root') ??
              document.querySelector('#__next');
            const emptySpaRoot = Boolean(
              spaRoot &&
              spaRoot.children.length === 0 &&
              (spaRoot.textContent ?? '').trim().length === 0
            );
            const text = (document.body?.innerText ?? '').trim();
            const interactiveCount = document.body
              ? document.querySelectorAll(
                  'main, [role="main"], form, input, button, h1, h2, a, [contenteditable="true"]'
                ).length
              : 0;
            return {
              emptySpaRoot,
              hasBody,
              hasNextClientException: text.includes(nextErrorText),
              interactiveCount,
              textLength: text.length,
            };
          }, NEXT_CLIENT_ERROR_TEXT);

          ({ textLength } = snapshot);
          domMounted =
            snapshot.hasBody &&
            !snapshot.emptySpaRoot &&
            (snapshot.textLength > 0 || snapshot.interactiveCount > 0);

          const reasons = [];
          if (pageErrors.length > 0) {
            reasons.push(`pageerror: ${pageErrors.join(' | ')}`);
          }
          if (snapshot.hasNextClientException) {
            reasons.push('Next.js client-side exception fallback rendered');
          }
          if (!domMounted) {
            reasons.push(
              `empty mounted DOM (white screen; textLength=${snapshot.textLength}, emptySpaRoot=${snapshot.emptySpaRoot})`
            );
          }
          if (reasons.length > 0 && failedRequests.length > 0) {
            reasons.push(`failedRequests: ${failedRequests.join(' | ')}`);
          }

          const ok = reasons.length === 0;
          return {
            detail: ok
              ? `${status} (0 pageerror, domMounted=true, text=${textLength} chars)`
              : reasons.join('; '),
            domMounted,
            durationMs: Date.now() - startedAt,
            failedRequests,
            id: target.id,
            ok,
            pageErrors,
            status,
            textLength,
            url: target.url,
          };
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          return {
            detail:
              pageErrors.length > 0
                ? `${message}; pageerror: ${pageErrors.join(' | ')}`
                : message,
            domMounted,
            durationMs: Date.now() - startedAt,
            id: target.id,
            ok: false,
            pageErrors,
            status,
            textLength,
            url: target.url,
          };
        } finally {
          await context?.close();
        }
      })
    );
  } finally {
    await browser?.close();
  }
};
