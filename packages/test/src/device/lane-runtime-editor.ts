import { expect } from '@playwright/test';

import { READY_TIMEOUT_MS } from '../playwright/constants';
import { createEditorGet, snapshotEditor } from '../playwright/editor-reads';
import { createEditorAssertions } from '../playwright/harness-assertions';
import { hasSelectionHandle } from '../playwright/selection-handle';
import { takeSelectionSnapshotForRoot } from '../playwright/selection-snapshots';
import type {
  BrowserEditorHarness,
  EditorRoot,
  SelectionPoint,
} from '../playwright/types';
import { readEditorPointRect, resolveEditorTextPoint } from './lane-dom';
import type {
  DevicePage,
  DevicePoint,
  DeviceQuery,
  DeviceRectSnapshot,
  DeviceScreen,
} from './lane-types';

const EDITOR_ROOT = '[data-editor="true"][contenteditable="true"]';

export type DeviceEditorHarness = Pick<
  BrowserEditorHarness,
  'assert' | 'get' | 'snapshot'
> & {
  childRoot: (key: string) => DeviceEditorHarness;
  rectAt: (point: SelectionPoint) => Promise<DeviceRectSnapshot | null>;
  selection: Pick<BrowserEditorHarness['selection'], 'get'>;
  touch: {
    doubleTap: (point: SelectionPoint) => Promise<void>;
    press: (point: SelectionPoint, ms?: number) => Promise<void>;
    pressPastEnd: (path: number[], ms?: number) => Promise<void>;
    tap: (point: SelectionPoint) => Promise<void>;
  };
};

type EditorHarnessContext = {
  contentTouch: (
    label: string,
    css: DevicePoint,
    act: (point: DevicePoint) => Promise<void>
  ) => Promise<void>;
  ios: boolean;
  page: DevicePage;
  screen: DeviceScreen;
};

export const createDeviceEditorHarness = (
  context: EditorHarnessContext,
  query: DeviceQuery,
  name = ''
): DeviceEditorHarness => {
  const { contentTouch, ios, page, screen } = context;
  const editorRoot = page.find(query);
  const get = createEditorGet(editorRoot);

  const touchText = async (
    verb: string,
    path: number[],
    target: number | 'past-end',
    act: (point: DevicePoint) => Promise<void>
  ) => {
    const at = `${name}${path.join(',')}`;

    await screen.settle();

    const css = await resolveEditorTextPoint(editorRoot, path, target, ios);

    if (!css) throw new Error(`No rendered text at ${at}.`);
    await contentTouch(`${verb} ${at}:${target}`, css, act);
  };

  return {
    assert: {
      ...createEditorAssertions(editorRoot, get),
      placeholderVisible: async (visible = true) => {
        await expect
          .poll(() =>
            editorRoot.evaluate((element) => {
              const placeholder = element.querySelector(
                '[data-editor-placeholder="true"]'
              );
              const rect = placeholder?.getBoundingClientRect();

              return (
                !!rect &&
                rect.width > 0 &&
                rect.height > 0 &&
                getComputedStyle(placeholder as Element).visibility !== 'hidden'
              );
            }, undefined)
          )
          .toBe(visible);
      },
      text: async (text) => {
        await expect
          .poll(() => get.text())
          .toEqual(
            typeof text === 'string'
              ? expect.stringContaining(text)
              : expect.stringMatching(text)
          );
      },
    },
    childRoot: (key) =>
      createDeviceEditorHarness(
        context,
        {
          css: `[data-editor="true"][data-editor-root="${key}"]`,
          within: query,
        },
        `${key} `
      ),
    get,
    rectAt: (point) => readEditorPointRect(editorRoot, point),
    selection: { get: () => takeSelectionSnapshotForRoot(editorRoot) },
    snapshot: () => snapshotEditor(editorRoot),
    touch: {
      doubleTap: (point) =>
        touchText('double-tap', point.path, point.offset, screen.doubleTap),
      press: (point, ms = 600) =>
        touchText('press', point.path, point.offset, (css) =>
          screen.press(css, ms)
        ),
      pressPastEnd: (path, ms = 600) =>
        touchText('press', path, 'past-end', (css) => screen.press(css, ms)),
      tap: (point) => touchText('tap', point.path, point.offset, screen.tap),
    },
  };
};

export const openDeviceEditor = async (
  context: EditorHarnessContext & {
    leavePage: () => Promise<void>;
    startTrace: (target: EditorRoot) => Promise<void>;
  },
  url: string,
  timeout = READY_TIMEOUT_MS
): Promise<DeviceEditorHarness> => {
  const { leavePage, page, screen, startTrace } = context;

  await leavePage();
  await page.open(url);

  const query = { css: EDITOR_ROOT };
  const body = page.find({ css: 'body' });
  const editorRoot = page.find(query);

  await expect
    .poll(
      async () =>
        (await body.evaluate(
          (element, selector) =>
            (element.querySelector(selector)?.getClientRects().length ?? 0) > 0,
          EDITOR_ROOT
        )) && (await hasSelectionHandle(editorRoot)),
      {
        message: 'The editor never showed with its browser handle installed.',
        timeout,
      }
    )
    .toBe(true);
  await screen.afterLoad();
  await startTrace(editorRoot);
  return createDeviceEditorHarness(context, query);
};
