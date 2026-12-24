import type { Page } from '@playwright/test';

import {
  invokeCachedPageBrowserOp,
  invokeCachedRootBrowserOp,
  runEditorBrowserOp,
} from './browser-ops-core';
import {
  invokeCachedPageInspectOp,
  invokeCachedRootInspectOp,
  runEditorInspectOp,
} from './browser-ops-inspect';
import type {
  BrowserOpPayload,
  BrowserOpResultMap,
  CoreBrowserOpArg,
  InspectBrowserOpArg,
} from './browser-ops-types';
import { BROWSER_HANDLE_KEY } from './constants';
import type { EditorRoot } from './types';
import {
  isWarmOpInstalled,
  isWarmTrackedPage,
  markWarmOpInstalled,
  type WarmOpSlot,
} from './warm-pool';

export { runEditorBrowserOp } from './browser-ops-core';
export type {
  RootInteractionState,
  SelectionSyncState,
} from './browser-ops-types';

const INSPECT_OPS = new Set<string>([
  'blockTexts',
  'clickTextOffsetPoint',
  'clickTextPathRangePoint',
  'displayedSelection',
  'placeholderShape',
  'renderedBlocks',
  'scrollAndCheckMaterialized',
  'snapshot',
]);

const nonWarmOpState = new WeakMap<
  Page,
  { slots: Set<WarmOpSlot>; url: string }
>();

const safePageUrl = (page: Page): string | null => {
  const candidate = page as { url?: () => string };
  if (typeof candidate.url !== 'function') return null;
  try {
    return candidate.url();
  } catch {
    return null;
  }
};

const isOpInstalled = (page: Page | null, slot: WarmOpSlot): boolean => {
  if (!page) return false;
  if (isWarmTrackedPage(page)) {
    return isWarmOpInstalled(page, slot);
  }
  const url = safePageUrl(page);
  if (url === null) return false;
  const state = nonWarmOpState.get(page);
  return state?.url === url && state.slots.has(slot);
};

const markOpInstalled = (page: Page | null, slot: WarmOpSlot): void => {
  if (!page) return;
  if (isWarmTrackedPage(page)) {
    markWarmOpInstalled(page, slot);
    return;
  }
  const url = safePageUrl(page);
  if (url === null) return;
  const state = nonWarmOpState.get(page);
  if (state && state.url === url) {
    state.slots.add(slot);
  } else {
    nonWarmOpState.set(page, { slots: new Set([slot]), url });
  }
};

const getRootPage = (root: EditorRoot): Page | null => {
  const candidate = root as { page?: () => Page };
  return typeof candidate.page === 'function' ? candidate.page() : null;
};

export const evaluateBrowserOp = async <Op extends BrowserOpPayload>(
  root: EditorRoot,
  payload: Op
): Promise<BrowserOpResultMap[Op['op']]> => {
  const arg = {
    ...payload,
    key: BROWSER_HANDLE_KEY,
  };
  const page = getRootPage(root);

  if (INSPECT_OPS.has(payload.op)) {
    const inspectArg = arg as InspectBrowserOpArg;
    if (isOpInstalled(page, 'inspect')) {
      const cached = await root.evaluate(invokeCachedRootInspectOp, inspectArg);
      if (cached.hit) {
        return cached.value as BrowserOpResultMap[Op['op']];
      }
    }
    const value = await root.evaluate(runEditorInspectOp, inspectArg);
    markOpInstalled(page, 'inspect');
    return value as BrowserOpResultMap[Op['op']];
  }

  const coreArg = arg as CoreBrowserOpArg;
  if (isOpInstalled(page, 'core')) {
    const cached = await root.evaluate(invokeCachedRootBrowserOp, coreArg);
    if (cached.hit) {
      return cached.value as BrowserOpResultMap[Op['op']];
    }
  }
  const value = await root.evaluate(runEditorBrowserOp, coreArg);
  markOpInstalled(page, 'core');
  return value as BrowserOpResultMap[Op['op']];
};

export const evaluatePageBrowserOp = async <Op extends BrowserOpPayload>(
  page: Page,
  payload: Op
): Promise<BrowserOpResultMap[Op['op']] | null> => {
  const arg = {
    ...payload,
    key: BROWSER_HANDLE_KEY,
  };

  if (INSPECT_OPS.has(payload.op)) {
    const inspectArg = arg as InspectBrowserOpArg;
    if (isOpInstalled(page, 'inspect')) {
      const cached = await page.evaluate(invokeCachedPageInspectOp, inspectArg);
      if (cached.hit) {
        return cached.value as BrowserOpResultMap[Op['op']] | null;
      }
    }
    const value = await page.evaluate(runEditorInspectOp, inspectArg);
    markOpInstalled(page, 'inspect');
    return value as BrowserOpResultMap[Op['op']] | null;
  }

  const coreArg = arg as CoreBrowserOpArg;
  if (isOpInstalled(page, 'core')) {
    const cached = await page.evaluate(invokeCachedPageBrowserOp, coreArg);
    if (cached.hit) {
      return cached.value as BrowserOpResultMap[Op['op']] | null;
    }
  }
  const value = await page.evaluate(runEditorBrowserOp, coreArg);
  markOpInstalled(page, 'core');
  return value as BrowserOpResultMap[Op['op']] | null;
};
