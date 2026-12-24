import { expect, type Locator, type Page } from '@playwright/test';

import {
  BROWSER_HANDLE_KEY,
  FAST_POLL_OPTIONS,
  getFastPollIntervals,
} from './constants';
import { dropHtml } from './dom-text';
import {
  clickLocatorFast,
  clickTextOffset,
  mutateTextDOM,
} from './dom-text-actions';
import {
  isLaterDocumentCommit,
  type LastCommitSummary,
  type SavedAppliedChange,
  tryExecuteScenarioAssertionStep,
} from './harness-scenario-assertions';
import { resetReactRenderProfiler } from './render-profiler';
import { dragTextSelection } from './selection-actions';
import { assertDOMCaretExpectation } from './selection-snapshots';
import type { SurfaceTarget } from './surface';
import type { BrowserEditorHarness, BrowserScenarioStep } from './types';

export {
  isLaterDocumentCommit,
  type LastCommitSummary,
  type SavedAppliedChange,
};

export type ScenarioStepContext = {
  capturedNodeKeys: Map<string, string>;
  getHarness: () => BrowserEditorHarness;
  getLastAppliedChange: () => SavedAppliedChange | undefined;
  page: Page;
  root: Locator;
  setLastAppliedChange: (next: SavedAppliedChange | undefined) => void;
  surface: SurfaceTarget;
  undoWithScenarioTransport: () => Promise<void>;
};

export const DOC_MUTATING_SCENARIO_STEPS = new Set([
  'applyChange',
  'composeText',
  'deleteBackward',
  'deleteForward',
  'dropHtml',
  'insertText',
  'mutateTextDOM',
  'pasteHtml',
  'pasteText',
  'type',
  'typeThenUndo',
  'undo',
]);

export const READ_ONLY_SCENARIO_STEPS = new Set([
  'captureNodeKey',
  'resetRenderProfiler',
  'settle',
  'snapshot',
]);

export const formatThrownValue = (value: unknown): string => {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;

  try {
    return JSON.stringify(value) ?? 'Unknown error';
  } catch {
    return 'Unserializable error';
  }
};

export const executeScenarioStep = async (
  step: BrowserScenarioStep,
  ctx: ScenarioStepContext
) => {
  if (await tryExecuteScenarioAssertionStep(step, ctx)) {
    return;
  }

  const {
    capturedNodeKeys,
    getHarness,
    page,
    root,
    setLastAppliedChange,
    surface,
    undoWithScenarioTransport,
  } = ctx;

  switch (step.kind) {
    case 'applyChange': {
      await root.evaluate(
        (
          element: HTMLElement,
          {
            change,
            key,
            tag,
          }: {
            change: Record<string, unknown>;
            key: string;
            tag?: string | string[];
          }
        ) => {
          const handle = (element as Record<string, any>)[key];

          if (!handle?.applyChange) {
            throw new Error('This editor surface does not expose applyChange');
          }

          handle.applyChange(
            change,
            tag === undefined ? undefined : { tags: tag }
          );
        },
        {
          change: step.change,
          key: BROWSER_HANDLE_KEY,
          tag: step.tag,
        }
      );
      break;
    }
    case 'applyValueChange': {
      const saved = await root.evaluate(
        (
          element: HTMLElement,
          {
            key,
            tag,
            value,
          }: {
            key: string;
            tag?: string | string[];
            value: Record<string, unknown>;
          }
        ) => {
          const handle = (element as Record<string, any>)[key];

          if (!handle?.applyValueChange) {
            throw new Error(
              'This editor surface does not expose applyValueChange'
            );
          }

          handle.applyValueChange(
            value,
            tag === undefined ? undefined : { tags: tag }
          );
          const commit = handle.getLastCommit?.() as {
            tags?: readonly string[];
            version?: number;
          } | null;

          return commit
            ? { tags: commit.tags, version: commit.version }
            : undefined;
        },
        {
          key: BROWSER_HANDLE_KEY,
          tag: step.tag,
          value: step.value,
        }
      );
      setLastAppliedChange(saved);
      break;
    }
    case 'activateShell': {
      const shell = page.getByRole('button', {
        name: step.buttonName,
      });

      await shell.focus();
      await expect(shell).toBeFocused();
      await shell.press('Enter');
      await expect(shell).toHaveCount(0);
      await expect
        .poll(
          () =>
            root.evaluate(
              (element: HTMLElement, { key }: { key: string }) => {
                const handle = (element as Record<string, any>)[key];

                return handle?.getSelection ? handle.getSelection() : null;
              },
              { key: BROWSER_HANDLE_KEY }
            ),
          FAST_POLL_OPTIONS
        )
        .toEqual(step.expectedSelection);
      break;
    }
    case 'clickTestId': {
      await clickLocatorFast(page.getByTestId(step.testId));
      break;
    }
    case 'clickSelector': {
      await clickLocatorFast(page.locator(step.selector).first());
      break;
    }
    case 'captureNodeKey': {
      const nodeKey = await root.evaluate(
        (
          element: HTMLElement,
          { key, path }: { key: string; path: number[] }
        ) => {
          const handle = (element as Record<string, any>)[key];

          if (!handle?.getNodeKey) {
            throw new Error('This editor surface does not expose getNodeKey');
          }

          return handle.getNodeKey(path);
        },
        { key: BROWSER_HANDLE_KEY, path: step.path }
      );

      if (!nodeKey) {
        throw new Error(
          `Could not capture node key for ${step.path.join('.')}`
        );
      }

      capturedNodeKeys.set(step.name, nodeKey);
      break;
    }
    case 'composeText': {
      await getHarness().ime.compose({
        committedText: step.committedText,
        steps: step.steps,
        text: step.text,
        transport: step.transport,
      });
      break;
    }
    case 'deleteBackward': {
      await getHarness().deleteBackward();
      break;
    }
    case 'deleteForward': {
      await getHarness().deleteForward();
      break;
    }
    case 'dragTextSelection': {
      await dragTextSelection(page, step);
      break;
    }
    case 'clickTextOffset': {
      await clickTextOffset(root, step.path, step.offset);
      break;
    }
    case 'doubleClickTextOffset': {
      if (step.selectedText === undefined) {
        await clickTextOffset(root, step.path, step.offset, {
          clickCount: 2,
        });
      } else {
        const retryDelayMs = 650;
        let lastError: unknown = null;

        for (let attempt = 0; attempt < 3; attempt++) {
          await clickTextOffset(root, step.path, step.offset, {
            clickCount: 2,
          });

          try {
            await expect
              .poll(() => getHarness().get.selectedText(), {
                intervals: getFastPollIntervals(),
                timeout: 1500,
              })
              .toBe(step.selectedText);
            lastError = null;
            break;
          } catch (error) {
            lastError = error;

            // Firefox can fold rapid repeated double-click attempts into one
            // multi-click gesture. Wait past that window before retrying.
            if (attempt < 2) {
              await root.page().waitForTimeout(retryDelayMs);
            }
          }
        }

        if (lastError) {
          const [
            displayedSelection,
            windowSelectionText,
            selectedText,
            selection,
            domSelection,
          ] = await Promise.all([
            getHarness().selection.displayed(),
            page.evaluate(() => window.getSelection()?.toString() ?? ''),
            getHarness().get.selectedText(),
            getHarness().selection.get(),
            getHarness().get.domSelection(),
          ]);

          throw new Error(
            `Double-click text selection did not settle on ${JSON.stringify(
              step.selectedText
            )}.\nSelected text: ${JSON.stringify(
              selectedText
            )}\nWindow selection text: ${JSON.stringify(
              windowSelectionText
            )}\nSelection: ${JSON.stringify(
              selection
            )}\nDOM selection: ${JSON.stringify(
              domSelection
            )}\nDisplayed selection: ${JSON.stringify(
              displayedSelection
            )}\n${formatThrownValue(lastError)}`
          );
        }
      }
      break;
    }
    case 'dropHtml': {
      await dropHtml(surface, root, step.html, step.text);
      break;
    }
    case 'fillControl': {
      const control = page.locator(step.selector).first();

      await control.fill(step.value);
      await expect(control).toHaveValue(step.value);
      break;
    }
    case 'focus': {
      await getHarness().focus();
      break;
    }
    case 'insertText': {
      await getHarness().insertText(step.text);
      break;
    }
    case 'mutateTextDOM': {
      await mutateTextDOM(root, step);
      break;
    }
    case 'pasteHtml': {
      await getHarness().clipboard.pasteHtml(step.html, step.text);
      break;
    }
    case 'pasteText': {
      await getHarness().clipboard.pasteText(step.text);
      break;
    }
    case 'press': {
      await getHarness().press(step.key);
      break;
    }
    case 'rootClick': {
      await getHarness().click();
      break;
    }
    case 'rootMouseDown': {
      await root.dispatchEvent('mousedown');
      break;
    }
    case 'resetRenderProfiler': {
      await resetReactRenderProfiler(page);
      break;
    }
    case 'select': {
      await getHarness().selection.select(step.selection);
      break;
    }
    case 'selectDOM': {
      await getHarness().selection.selectDOM(step.selection);
      break;
    }
    case 'selectAll': {
      await getHarness().selection.selectAll();
      break;
    }
    case 'settle': {
      const timeoutMs = step.timeoutMs ?? 25;
      await page.evaluate(
        (ms) =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              if (ms > 0) setTimeout(resolve, ms);
              else resolve();
            });
          }),
        timeoutMs
      );
      break;
    }
    case 'snapshot': {
      break;
    }
    case 'typeThenUndo': {
      await getHarness().type(step.text);
      await assertDOMCaretExpectation(root, step.caretAfterType);
      await expect
        .poll(() => getHarness().get.modelText(), FAST_POLL_OPTIONS)
        .toContain(step.expectedModelTextAfterType);

      await undoWithScenarioTransport();
      await assertDOMCaretExpectation(root, step.caretAfterUndo);
      await expect
        .poll(() => getHarness().get.modelText(), FAST_POLL_OPTIONS)
        .toContain(step.expectedModelTextAfterUndo);
      break;
    }
    case 'type': {
      await getHarness().type(step.text);
      break;
    }
    case 'undo': {
      if (step.expectedModelTextBefore) {
        await expect
          .poll(() => getHarness().get.modelText(), FAST_POLL_OPTIONS)
          .toContain(step.expectedModelTextBefore);
      }
      await undoWithScenarioTransport();
      break;
    }
    default: {
      const unsupportedStep = step as { kind?: unknown };

      throw new TypeError(
        `Unsupported browser scenario step: ${JSON.stringify(
          unsupportedStep.kind
        )}`
      );
    }
  }
};
