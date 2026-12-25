import type { CDPSession, Page } from '@playwright/test';

import type { WarmOpSlot, WarmPageEntry } from './warm-pool-instrument';

export const warmEntriesByPage = new WeakMap<Page, WarmPageEntry>();

export const isWarmPageTainted = (page: Page): boolean =>
  Boolean(warmEntriesByPage.get(page)?.tainted);

export const hasWarmDocumentRoutes = (page: Page): boolean =>
  Boolean(warmEntriesByPage.get(page)?.hasDocumentPageRoutes);

export const isWarmResetPending = (page: Page): boolean =>
  Boolean(warmEntriesByPage.get(page)?.resetPending);

export const markWarmResetPending = (page: Page): void => {
  const entry = warmEntriesByPage.get(page);
  if (entry) entry.resetPending = true;
};

export const clearWarmResetPending = (page: Page): void => {
  const entry = warmEntriesByPage.get(page);
  if (entry) entry.resetPending = false;
};

export const getWarmCdpSession = (page: Page): CDPSession | null =>
  warmEntriesByPage.get(page)?.cdpSession ?? null;

export const isWarmTrackedPage = (page: Page): boolean =>
  warmEntriesByPage.has(page);

export const isWarmOpInstalled = (page: Page, slot: WarmOpSlot): boolean =>
  Boolean(warmEntriesByPage.get(page)?.installedOpSlots.has(slot));

export const markWarmOpInstalled = (page: Page, slot: WarmOpSlot): void => {
  warmEntriesByPage.get(page)?.installedOpSlots.add(slot);
};

export const registerWarmNewDocumentScript = async (
  page: Page,
  source: string
): Promise<boolean> => {
  const entry = warmEntriesByPage.get(page);
  if (!entry?.cdpSession) return false;
  const currentUrl = page.url();
  if (currentUrl && currentUrl !== 'about:blank') {
    entry.pendingNewDocumentScripts.push(source);
    return true;
  }
  try {
    const result = (await entry.cdpSession.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source }
    )) as { identifier?: string };
    if (typeof result?.identifier === 'string') {
      entry.transientNewDocumentScriptIds.push(result.identifier);
      return true;
    }
  } catch {
    return false;
  }
  return false;
};
