import type { Page } from '@playwright/test';

import { CORE_BROWSER_OP_SLOT, runEditorBrowserOp } from './browser-ops-core';
import {
  INSPECT_BROWSER_OP_SLOT,
  runEditorInspectOp,
} from './browser-ops-inspect';
import type {
  BrowserOpArg,
  BrowserOpPayload,
  BrowserOpResultMap,
  CachedBrowserOpResult,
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

const invokeCachedRootOp = (
  element: HTMLElement,
  { arg, slotKey }: { arg: BrowserOpArg; slotKey: string }
): CachedBrowserOpResult => {
  const host = (element.ownerDocument.defaultView ?? globalThis) as Record<
    string,
    unknown
  >;
  const fn = host[slotKey];
  return typeof fn === 'function'
    ? { hit: true, value: fn(element, arg) }
    : { hit: false };
};

const invokeCachedPageOp = ({
  arg,
  slotKey,
}: {
  arg: BrowserOpArg;
  slotKey: string;
}): CachedBrowserOpResult => {
  const fn = (globalThis as Record<string, unknown>)[slotKey];
  return typeof fn === 'function'
    ? { hit: true, value: fn(arg) }
    : { hit: false };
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
  const isInspect = INSPECT_OPS.has(payload.op);
  const slot: WarmOpSlot = isInspect ? 'inspect' : 'core';
  const slotKey = isInspect ? INSPECT_BROWSER_OP_SLOT : CORE_BROWSER_OP_SLOT;

  if (isOpInstalled(page, slot)) {
    const cached = await root.evaluate(invokeCachedRootOp, { arg, slotKey });
    if (cached.hit) {
      return cached.value as BrowserOpResultMap[Op['op']];
    }
  }

  const value = isInspect
    ? await root.evaluate(runEditorInspectOp, arg as InspectBrowserOpArg)
    : await root.evaluate(runEditorBrowserOp, arg as CoreBrowserOpArg);
  markOpInstalled(page, slot);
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
  const isInspect = INSPECT_OPS.has(payload.op);
  const slot: WarmOpSlot = isInspect ? 'inspect' : 'core';
  const slotKey = isInspect ? INSPECT_BROWSER_OP_SLOT : CORE_BROWSER_OP_SLOT;

  if (isOpInstalled(page, slot)) {
    const cached = await page.evaluate(invokeCachedPageOp, { arg, slotKey });
    if (cached.hit) {
      return cached.value as BrowserOpResultMap[Op['op']] | null;
    }
  }

  const value = isInspect
    ? await page.evaluate(runEditorInspectOp, arg as InspectBrowserOpArg)
    : await page.evaluate(runEditorBrowserOp, arg as CoreBrowserOpArg);
  markOpInstalled(page, slot);
  return value as BrowserOpResultMap[Op['op']] | null;
};
