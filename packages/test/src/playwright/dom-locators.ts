import type { Locator } from '@playwright/test';

import { getDefined } from '../internal/getDefined';
import type { SurfaceTarget } from './surface';
import type { EditorSurfaceOptions } from './types';

/** Locate the first editor root for a Playwright page or frame surface. */
export const getBrowserEditable = (
  surface: SurfaceTarget,
  options: EditorSurfaceOptions = {}
) => {
  const scopeSelector = options.scope ?? (options.frame ? 'body' : undefined);
  const scope = scopeSelector ? surface.locator(scopeSelector) : surface;

  return scope.locator('[role="textbox"], textarea').first();
};

const DIRECT_SLOT_SELECTOR = [
  ':scope > [data-editor-node="element"]',
  ':scope > [data-editor-widget="element"]',
  ':scope > [data-widget-content="true"] > [data-editor-node="element"]',
  ':scope > [data-widget-content="true"] > [data-editor-widget="element"]',
  ':scope > [data-editor-content-host="true"] > [data-widget-content="true"] > [data-editor-node="element"]',
  ':scope > [data-editor-content-host="true"] > [data-widget-content="true"] > [data-editor-widget="element"]',
].join(', ');

const UNWRAP_SLOT_XPATH =
  'xpath=self::*[@data-editor-node="element"] | ./*[@data-widget-portal]//*[@data-editor-node="element"] | self::*[@data-editor-widget="element" and not(./*[@data-widget-portal]//*[@data-editor-node="element"])]';

/** Locate a rendered block element by editor model path. */
export const locateBrowserBlock = (root: Locator, path: number[]) => {
  if (path.length === 0) {
    throw new Error('Block path cannot be empty');
  }

  let locator = root
    .locator(DIRECT_SLOT_SELECTOR)
    .nth(path[0])
    .locator(UNWRAP_SLOT_XPATH)
    .first();

  for (const segment of path.slice(1)) {
    locator = locator
      .locator(DIRECT_SLOT_SELECTOR)
      .nth(segment)
      .locator(UNWRAP_SLOT_XPATH)
      .first();
  }

  return locator;
};

/** Locate a rendered text element by editor model path. */
export const locateBrowserText = (root: Locator, path: number[]) => {
  if (path.length === 0) {
    throw new Error('Text path cannot be empty');
  }

  const textIndex = getDefined(path.at(-1));
  const parentPath = path.slice(0, -1);
  const parent =
    parentPath.length > 0 ? locateBrowserBlock(root, parentPath) : root;

  return parent.locator('[data-editor-node="text"]').nth(textIndex);
};
