import { expect, type Locator, type Page } from '@playwright/test';

import { BROWSER_HANDLE_KEY, FAST_POLL_OPTIONS } from './constants';
import {
  assertLocatorCount,
  assertLocatorCss,
  assertLocatorText,
  assertLocatorVerticalGap,
  assertLocatorVerticalOffset,
  assertNumberBudget,
  assertWindowSelectionText,
} from './harness-scenario-locator-assertions';
import {
  getReactRenderProfilerSnapshot,
  type ReactRenderKind,
} from './render-profiler';
import { hasExpandedSelection } from './selection-handle';
import { assertDOMCaretExpectation } from './selection-snapshots';
import { assertBrowserSelectionContract } from './selectionContract';
import type {
  BrowserEditorHarness,
  BrowserNumberBudget,
  BrowserScenarioStep,
} from './types';

export type LastCommitSummary = {
  changedRoots?: readonly unknown[];
  tags?: readonly string[];
  version?: number;
};

export type SavedAppliedChange = {
  readonly tags: readonly string[] | undefined;
  readonly version: number | undefined;
};

export type ScenarioAssertionContext = {
  capturedNodeKeys: Map<string, string>;
  getHarness: () => BrowserEditorHarness;
  getLastAppliedChange: () => SavedAppliedChange | undefined;
  page: Page;
  root: Locator;
  setLastAppliedChange: (next: SavedAppliedChange | undefined) => void;
};

export const isLaterDocumentCommit = (
  lastCommit: LastCommitSummary | null,
  saved: SavedAppliedChange,
  allowVersionlessMatch: boolean
): boolean => {
  if (
    !Array.isArray(lastCommit?.changedRoots) ||
    lastCommit.changedRoots.length === 0
  ) {
    return false;
  }

  if (saved.version !== undefined && lastCommit.version !== undefined) {
    return lastCommit.version !== saved.version;
  }

  return allowVersionlessMatch;
};

export const tryExecuteScenarioAssertionStep = async (
  step: BrowserScenarioStep,
  {
    capturedNodeKeys,
    getHarness,
    getLastAppliedChange,
    page,
    root,
    setLastAppliedChange,
  }: ScenarioAssertionContext
): Promise<boolean> => {
  switch (step.kind) {
    case 'assertLocatorCount': {
      await assertLocatorCount(page, step);
      return true;
    }
    case 'assertLocatorCss': {
      await assertLocatorCss(page, step);
      return true;
    }
    case 'assertLocatorVerticalGap': {
      await assertLocatorVerticalGap(page, step);
      return true;
    }
    case 'assertLocatorVerticalOffset': {
      await assertLocatorVerticalOffset(page, step);
      return true;
    }
    case 'assertLocatorText': {
      await assertLocatorText(page, step);
      return true;
    }
    case 'assertWindowSelectionText': {
      await assertWindowSelectionText(page, step);
      return true;
    }
    case 'assertModelSelectionExpanded': {
      await expect
        .poll(
          async () => hasExpandedSelection(await getHarness().selection.get()),
          FAST_POLL_OPTIONS
        )
        .toBe(true);
      return true;
    }
    case 'assertCapturedNodeKeyPath': {
      const nodeKey = capturedNodeKeys.get(step.name);

      if (!nodeKey) {
        throw new Error(`No captured node key named "${step.name}"`);
      }

      await expect
        .poll(
          () =>
            root.evaluate(
              (element, { key, nodeKey: innerNodeKey }) => {
                const handle = (element as Record<string, any>)[key];

                if (!handle?.getPathByNodeKey) {
                  throw new Error(
                    'This editor surface does not expose getPathByNodeKey'
                  );
                }

                return handle.getPathByNodeKey(innerNodeKey);
              },
              { key: BROWSER_HANDLE_KEY, nodeKey }
            ),
          FAST_POLL_OPTIONS
        )
        .toEqual(step.path);
      return true;
    }
    case 'assertRenderBudget': {
      const snapshot = await getReactRenderProfilerSnapshot(page);
      const budgetLabel = (label: string) =>
        `${label} ${JSON.stringify({
          byKey: snapshot.byKey,
          byKind: snapshot.byKind,
          events: snapshot.events,
        })}`;

      if (step.budget.total !== undefined) {
        assertNumberBudget(
          snapshot.total,
          step.budget.total,
          budgetLabel('render total')
        );
      }

      for (const [kind, expected] of Object.entries(
        step.budget.byKind ?? {}
      ) as Array<[ReactRenderKind, BrowserNumberBudget]>) {
        assertNumberBudget(
          snapshot.byKind[kind] ?? 0,
          expected,
          budgetLabel(`render kind ${kind}`)
        );
      }
      return true;
    }
    case 'assertDOMCaret': {
      await assertDOMCaretExpectation(root, step);
      return true;
    }
    case 'assertBlockTexts': {
      const blockTexts = await getHarness().get.blockTexts();
      const actualBlockTexts = blockTexts.slice(step.startIndex ?? 0);
      const matches =
        actualBlockTexts.length === step.texts.length &&
        actualBlockTexts.every((text, index) => text === step.texts[index]);

      if (!matches) {
        const [domSelection, inputState, kernelTrace, selection] =
          await Promise.all([
            getHarness().get.domSelection(),
            root.evaluate(
              (element, { key }) => {
                const handle = (element as Record<string, any>)[key];
                return handle?.getInputState?.() ?? null;
              },
              { key: BROWSER_HANDLE_KEY }
            ),
            getHarness().get.kernelTrace(),
            getHarness().selection.get(),
          ]);

        expect(
          actualBlockTexts,
          JSON.stringify({
            actualBlockTexts,
            domSelection,
            expectedBlockTexts: step.texts,
            inputState,
            kernelTrace,
            selection,
          })
        ).toEqual(step.texts);
      }
      return true;
    }
    case 'assertRenderedDOMShape': {
      await getHarness().assert.renderedDOMShape(step.shape);
      return true;
    }
    case 'assertDOMSelection': {
      await getHarness().assert.domSelection(step.selection);
      return true;
    }
    case 'assertFocusOwner': {
      await getHarness().assert.focusOwner(step.focusOwner);
      return true;
    }
    case 'assertKernelTrace': {
      await getHarness().assert.kernelTrace(step.trace);
      return true;
    }
    case 'assertLastCommit': {
      await expect
        .poll(() => getHarness().get.lastCommit(), FAST_POLL_OPTIONS)
        .toBeTruthy();
      return true;
    }
    case 'assertLastCommitIncludesTags': {
      await expect
        .poll(async () => {
          const lastCommit = (await getHarness().get.lastCommit()) as {
            tags?: readonly string[];
          } | null;

          return step.tags.every((tag) => lastCommit?.tags?.includes(tag));
        }, FAST_POLL_OPTIONS)
        .toBe(true);
      return true;
    }
    case 'assertLastCommitTags': {
      await expect
        .poll(async () => {
          const lastCommit =
            (await getHarness().get.lastCommit()) as LastCommitSummary | null;
          let saved = getLastAppliedChange();

          if (
            saved !== undefined &&
            isLaterDocumentCommit(lastCommit, saved, true)
          ) {
            saved = undefined;
            setLastAppliedChange(undefined);
          }

          if (
            Array.isArray(lastCommit?.changedRoots) &&
            lastCommit.changedRoots.length === 0 &&
            saved !== undefined
          ) {
            return saved.tags;
          }

          return lastCommit?.tags;
        }, FAST_POLL_OPTIONS)
        .toEqual(step.tags);
      return true;
    }
    case 'assertModelText': {
      await expect
        .poll(() => getHarness().get.modelText(), FAST_POLL_OPTIONS)
        .toContain(step.text);
      return true;
    }
    case 'assertSelection': {
      await getHarness().assert.selection(step.selection);
      return true;
    }
    case 'assertSelectionContract': {
      await assertBrowserSelectionContract(getHarness(), step.expectation);
      return true;
    }
    case 'assertSelectionLocation': {
      await expect
        .poll(() => getHarness().selection.location(), FAST_POLL_OPTIONS)
        .toMatchObject(step.location);
      return true;
    }
    case 'assertSelectedText': {
      await expect
        .poll(() => getHarness().get.selectedText(), FAST_POLL_OPTIONS)
        .toBe(step.text);
      return true;
    }
    case 'assertText': {
      await getHarness().assert.text(step.text);
      return true;
    }
    default: {
      return false;
    }
  }
};
