import { expect } from '@playwright/test';

import {
  assertCaretVisibleInScrollableParent,
  assertNoVisibleCaretInRoot,
} from './caret-visibility';
import { FAST_POLL_OPTIONS as FAST_POLL } from './constants';
import { takeDisplayedSelectionSnapshotForRoot } from './displayed-selection';
import {
  assertNoUnexpectedZeroWidthBreaks,
  assertRenderedBlockText,
  assertRenderedDOMShape,
} from './dom-shape';
import { getBlockTexts } from './dom-text';
import { findBrowserKernelTraceEntry } from './scenario-kernel-trace';
import { getFocusOwnerSnapshot } from './selection-geometry';
import {
  assertCollapsedModelDOMSelectionExpectation,
  assertDOMCaretExpectation,
  assertDOMSelectionExpectation,
  assertSelectionExpectation,
  takeDOMSelectionLocationSnapshotForRoot,
} from './selection-snapshots';
import type {
  CollapsedModelDOMSelectionExpectation,
  EditorRoot,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshotExpectation,
  FocusOwnerSnapshot,
  HtmlNormalizationOptions,
  PlaceholderShape,
  RenderedDOMShapeExpectation,
  SelectionSnapshotExpectation,
  BrowserEditorHarness,
  BrowserKernelTraceExpectation,
} from './types';

export const createEditorAssertions = (
  root: EditorRoot,
  get: BrowserEditorHarness['get']
): Omit<BrowserEditorHarness['assert'], 'placeholderVisible' | 'text'> => {
  const htmlEquals = async (
    expectedHtml: string,
    options: HtmlNormalizationOptions = {}
  ) => {
    const normalizedOptions = {
      ignoreClasses: options.ignoreClasses ?? false,
      ignoreDir: options.ignoreDir ?? false,
      ignoreInlineStyles: options.ignoreInlineStyles ?? false,
    };
    const lastPair: { current: { actual: string; expected: string } | null } = {
      current: null,
    };
    try {
      await expect
        .poll(async () => {
          const pair = await root.evaluate(
            (
              el: HTMLElement,
              {
                expectedMarkup,
                opts,
              }: {
                expectedMarkup: string;
                opts: {
                  ignoreClasses: boolean;
                  ignoreDir: boolean;
                  ignoreInlineStyles: boolean;
                };
              }
            ) => {
              const normalize = (markup: string) => {
                const container = el.ownerDocument.createElement('div');
                container.innerHTML = markup;
                if (
                  opts.ignoreClasses ||
                  opts.ignoreInlineStyles ||
                  opts.ignoreDir
                ) {
                  for (const innerElement of Array.from(
                    container.querySelectorAll('*')
                  )) {
                    if (opts.ignoreClasses) {
                      innerElement.removeAttribute('class');
                    }
                    if (opts.ignoreInlineStyles) {
                      innerElement.removeAttribute('style');
                    }
                    if (opts.ignoreDir) {
                      innerElement.removeAttribute('dir');
                    }
                  }
                }
                return container.innerHTML;
              };
              return {
                actual: normalize(el.innerHTML),
                expected: normalize(expectedMarkup),
              };
            },
            { expectedMarkup: expectedHtml, opts: normalizedOptions }
          );
          lastPair.current = pair;
          return pair.actual === pair.expected;
        }, FAST_POLL)
        .toBe(true);
    } catch (error) {
      if (lastPair.current) {
        expect(lastPair.current.actual).toEqual(lastPair.current.expected);
      }
      throw error;
    }
  };

  return {
    modelBlockText: async (index: number, text: string | null) => {
      await expect.poll(() => get.modelBlockText(index), FAST_POLL).toBe(text);
    },
    modelBlockTexts: async (texts: string[]) => {
      await expect.poll(() => get.modelBlockTexts(), FAST_POLL).toEqual(texts);
    },
    blockTexts: async (texts: string[]) => {
      await expect.poll(() => getBlockTexts(root), FAST_POLL).toEqual(texts);
    },
    html: async (
      expectedHtml: string,
      options: HtmlNormalizationOptions = {}
    ) => {
      await htmlEquals(expectedHtml, options);
    },
    htmlContains: async (expectedFragment: string) => {
      await expect
        .poll(() => root.evaluate((el: HTMLElement) => el.innerHTML), FAST_POLL)
        .toContain(expectedFragment);
    },
    htmlEquals,
    focusOwner: async (expected: FocusOwnerSnapshot['kind']) => {
      await expect
        .poll(async () => {
          const snapshot = await getFocusOwnerSnapshot(root);

          return snapshot.kind;
        }, FAST_POLL)
        .toBe(expected);
    },
    kernelTrace: async (expected: BrowserKernelTraceExpectation) => {
      await expect
        .poll(
          async () =>
            Boolean(
              findBrowserKernelTraceEntry(await get.kernelTrace(), expected)
            ),
          FAST_POLL
        )
        .toBe(true);
    },
    selection: async (expected: SelectionSnapshotExpectation) => {
      await assertSelectionExpectation(root, expected);
    },
    collapsedModelDOMSelection: async (
      expected: CollapsedModelDOMSelectionExpectation
    ) => {
      await assertCollapsedModelDOMSelectionExpectation(root, expected);
    },
    noDoubleSelectionHighlight: async () => {
      await expect
        .poll(async () => {
          const snapshot = await takeDisplayedSelectionSnapshotForRoot(root);

          return snapshot.doubleHighlighted;
        }, FAST_POLL)
        .toBe(false);
    },
    caretVisibleInScrollableParent: async () => {
      await assertCaretVisibleInScrollableParent(root);
    },
    noVisibleCaretInRoot: async () => {
      await assertNoVisibleCaretInRoot(root);
    },
    domSelection: async (expected: DOMSelectionSnapshotExpectation) => {
      await assertDOMSelectionExpectation(root, expected);
    },
    domCaret: async (expected: { offset: number; text: string }) => {
      await assertDOMCaretExpectation(root, expected);
    },
    domSelectionTarget: async (
      expected: Partial<DOMSelectionLocationSnapshot>
    ) => {
      await expect
        .poll(() => takeDOMSelectionLocationSnapshotForRoot(root), FAST_POLL)
        .toMatchObject(expected);
    },
    noUnexpectedZeroWidthBreaks: async (blockIndex = 0) => {
      await assertNoUnexpectedZeroWidthBreaks(root, blockIndex);
    },
    placeholderShape: async (
      expected: PlaceholderShape,
      selector = '[data-editor-zero-width]'
    ) => {
      await expect
        .poll(() => get.placeholderShape(selector), FAST_POLL)
        .toEqual(expected);
    },
    renderedBlockText: async (blockIndex: number, text: string) => {
      await assertRenderedBlockText(root, blockIndex, text);
    },
    renderedDOMShape: async (expected: RenderedDOMShapeExpectation) => {
      await assertRenderedDOMShape(
        root,
        expected,
        takeDOMSelectionLocationSnapshotForRoot
      );
    },
  };
};
