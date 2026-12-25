import { expect, type Locator, type Page } from '@playwright/test';

import { FAST_POLL_OPTIONS } from './constants';
import { dropHtml } from './dom-text';
import {
  clickLocatorFast,
  clickTextOffset,
  mutateTextDOM,
} from './dom-text-actions';
import {
  activateShellStep,
  captureNodeKeyStep,
  evaluateEditorHandle,
  executeDoubleClickTextOffset,
  formatThrownValue,
} from './harness-scenario-actions';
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
  formatThrownValue,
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

export const executeScenarioStep = async (
  step: BrowserScenarioStep,
  ctx: ScenarioStepContext
) => {
  if (await tryExecuteScenarioAssertionStep(step, ctx)) return;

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
      await evaluateEditorHandle<void>(
        root,
        'applyChange',
        step.tag === undefined
          ? [step.change]
          : [step.change, { tags: step.tag }]
      );
      break;
    }
    case 'applyValueChange': {
      setLastAppliedChange(
        await evaluateEditorHandle<SavedAppliedChange | undefined>(
          root,
          'applyValueChange',
          step.tag === undefined
            ? [step.value]
            : [step.value, { tags: step.tag }],
          { returnLastCommit: true }
        )
      );
      break;
    }
    case 'activateShell': {
      await activateShellStep(page, root, step);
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
      await captureNodeKeyStep(root, capturedNodeKeys, step);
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
      await executeDoubleClickTextOffset(page, root, getHarness, step);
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
      await page.evaluate(
        (ms) =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              if (ms > 0) setTimeout(resolve, ms);
              else resolve();
            });
          }),
        step.timeoutMs ?? 25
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
        `Unsupported browser scenario step: ${JSON.stringify(unsupportedStep.kind)}`
      );
    }
  }
};
