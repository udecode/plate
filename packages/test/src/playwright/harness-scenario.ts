import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, type Locator, type Page } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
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
  getReactRenderProfilerSnapshot,
  resetReactRenderProfiler,
  type ReactRenderKind,
} from './render-profiler';
import { recordBrowserRuntimeErrors } from './runtime-errors';
import {
  createScenarioReductionCandidates,
  createScenarioReplay,
  normalizeScenarioMetadata,
  summarizeScenarioReductionCandidate,
} from './scenario-replay';
import { dragTextSelection } from './selection-actions';
import { hasExpandedSelection } from './selection-handle';
import { assertDOMCaretExpectation } from './selection-snapshots';
import { assertBrowserSelectionContract } from './selectionContract';
import type { SurfaceTarget } from './surface';
import type {
  BrowserEditorHarness,
  BrowserNumberBudget,
  BrowserTraceEntry,
} from './types';

const formatThrownValue = (value: unknown): string => {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;

  try {
    return JSON.stringify(value) ?? 'Unknown error';
  } catch {
    return 'Unserializable error';
  }
};

const assertNumberBudget = (
  actual: number,
  expected: BrowserNumberBudget,
  label: string
) => {
  if (typeof expected === 'number') {
    expect(actual, label).toBe(expected);
    return;
  }

  if (
    expected.exact === undefined &&
    expected.min === undefined &&
    expected.max === undefined
  ) {
    throw new TypeError(`${label} budget must contain an expectation.`);
  }

  if (expected.exact !== undefined) {
    expect(actual, label).toBe(expected.exact);
  }
  if (expected.min !== undefined) {
    expect(actual, label).toBeGreaterThanOrEqual(expected.min);
  }
  if (expected.max !== undefined) {
    expect(actual, label).toBeLessThanOrEqual(expected.max);
  }
};

type LastCommitSummary = {
  changedRoots?: readonly unknown[];
  tags?: readonly string[];
  version?: number;
};

type SavedAppliedChange = {
  readonly tags: readonly string[] | undefined;
  readonly version: number | undefined;
};

const DOC_MUTATING_SCENARIO_STEPS = new Set([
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

const READ_ONLY_SCENARIO_STEPS = new Set([
  'captureNodeKey',
  'resetRenderProfiler',
  'settle',
  'snapshot',
]);

const isLaterDocumentCommit = (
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

export const createEditorHarnessScenario = ({
  getHarness,
  page,
  root,
  surface,
}: {
  getHarness: () => BrowserEditorHarness;
  page: Page;
  root: Locator;
  surface: SurfaceTarget;
}): BrowserEditorHarness['scenario'] => ({
  runImperative: async (scenarioName, run) => {
    if (scenarioName.length === 0) {
      throw new Error('Imperative browser scenario name cannot be empty.');
    }

    const steps: BrowserTraceEntry[] = [];

    await run(
      Object.freeze({
        step: async (label, action) => {
          if (label.length === 0) {
            throw new Error(
              'Imperative browser scenario step label cannot be empty.'
            );
          }

          await action();
          steps.push(await getHarness().trace.snapshot(label, steps.length));
        },
      })
    );

    return Object.freeze({
      kind: 'imperative-scenario',
      name: scenarioName,
      reducible: false,
      releaseGateCapable: false,
      replayable: false,
      steps: Object.freeze(steps),
    });
  },
  run: async (scenarioName, steps, options = {}) => {
    const replay = createScenarioReplay(steps);
    const reductionCandidates = createScenarioReductionCandidates(steps).map(
      summarizeScenarioReductionCandidate
    );
    const trace: BrowserTraceEntry[] = [];
    const capturedNodeKeys = new Map<string, string>();
    const runtimeErrors =
      options.runtimeErrors === false
        ? null
        : recordBrowserRuntimeErrors(page, options.runtimeErrors);
    let cachedUndoHotkey: string | null = null;
    let lastAppliedChange: SavedAppliedChange | undefined;
    const undoWithScenarioTransport = async () => {
      if (options.metadata?.platform === 'mobile') {
        await getHarness().undo();
        return;
      }

      cachedUndoHotkey ??= await page.evaluate(() =>
        /Mac|iPad|iPhone|iPod/.test(navigator.platform) ||
        navigator.userAgent.includes('Mac OS X')
          ? 'Meta+Z'
          : 'Control+Z'
      );

      await getHarness().press(cachedUndoHotkey);
    };

    try {
      for (const [stepIndex, step] of steps.entries()) {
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
                  throw new Error(
                    'This editor surface does not expose applyChange'
                  );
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
            lastAppliedChange = await root.evaluate(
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

                      return handle?.getSelection
                        ? handle.getSelection()
                        : null;
                    },
                    { key: BROWSER_HANDLE_KEY }
                  ),
                FAST_POLL_OPTIONS
              )
              .toEqual(step.expectedSelection);
            break;
          }
          case 'assertLocatorCount': {
            const locator = page.locator(step.selector);

            if (step.count !== undefined) {
              await expect(locator).toHaveCount(step.count);
              break;
            }

            await expect
              .poll(async () => {
                const count = await locator.count();

                if (step.min !== undefined && count < step.min) {
                  return false;
                }
                if (step.max !== undefined && count > step.max) {
                  return false;
                }

                return true;
              }, FAST_POLL_OPTIONS)
              .toBe(true);
            break;
          }
          case 'assertLocatorCss': {
            const locator = page.locator(step.selector).nth(step.index ?? 0);

            if (step.value !== undefined) {
              await expect(locator).toHaveCSS(step.property, step.value);
            }
            if (step.notValue !== undefined) {
              await expect(locator).not.toHaveCSS(step.property, step.notValue);
            }
            break;
          }
          case 'assertLocatorVerticalGap': {
            const gap = await page
              .locator(step.beforeSelector)
              .first()
              .evaluate(
                (
                  before: Element,
                  {
                    afterSelector,
                  }: {
                    afterSelector: string;
                  }
                ) => {
                  const after = before.ownerDocument
                    .querySelector(afterSelector)
                    ?.getBoundingClientRect();

                  if (!after) {
                    throw new Error(`Missing after element: ${afterSelector}`);
                  }

                  return after.top - before.getBoundingClientRect().bottom;
                },
                { afterSelector: step.afterSelector }
              );

            if (step.max !== undefined) {
              assertNumberBudget(
                gap,
                step.min === undefined
                  ? { max: step.max }
                  : { max: step.max, min: step.min },
                'locator vertical gap'
              );
            } else if (step.min !== undefined) {
              assertNumberBudget(
                gap,
                { min: step.min },
                'locator vertical gap'
              );
            } else {
              throw new TypeError(
                'locator vertical gap must contain an expectation.'
              );
            }
            break;
          }
          case 'assertLocatorVerticalOffset': {
            const offset = await page
              .locator(step.selector)
              .first()
              .evaluate(
                (
                  element: Element,
                  {
                    innerSelector,
                  }: {
                    innerSelector: string;
                  }
                ) => {
                  const inner = element
                    .querySelector(innerSelector)
                    ?.getBoundingClientRect();

                  if (!inner) {
                    throw new Error(`Missing inner element: ${innerSelector}`);
                  }

                  return inner.top - element.getBoundingClientRect().top;
                },
                { innerSelector: step.innerSelector }
              );

            if (step.max !== undefined) {
              assertNumberBudget(
                offset,
                step.min === undefined
                  ? { max: step.max }
                  : { max: step.max, min: step.min },
                'locator vertical offset'
              );
            } else if (step.min !== undefined) {
              assertNumberBudget(
                offset,
                { min: step.min },
                'locator vertical offset'
              );
            } else {
              throw new TypeError(
                'locator vertical offset must contain an expectation.'
              );
            }
            break;
          }
          case 'assertModelSelectionExpanded': {
            await expect
              .poll(
                async () =>
                  hasExpandedSelection(await getHarness().selection.get()),
                FAST_POLL_OPTIONS
              )
              .toBe(true);
            break;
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
                    (
                      element: HTMLElement,
                      {
                        key,
                        nodeKey: innerNodeKey,
                      }: { key: string; nodeKey: string }
                    ) => {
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
            break;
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
            break;
          }
          case 'assertWindowSelectionText': {
            const text = await page.evaluate(
              () => window.getSelection()?.toString() ?? ''
            );

            if (step.notEmpty) {
              expect(text).not.toBe('');
            }
            if (step.text !== undefined) {
              expect(text).toBe(step.text);
            }
            if (step.contains !== undefined) {
              expect(text).toContain(step.contains);
            }
            break;
          }
          case 'assertDOMCaret': {
            await assertDOMCaretExpectation(root, step);
            break;
          }
          case 'assertBlockTexts': {
            const blockTexts = await getHarness().get.blockTexts();
            const actualBlockTexts = blockTexts.slice(step.startIndex ?? 0);
            const matches =
              actualBlockTexts.length === step.texts.length &&
              actualBlockTexts.every(
                (text, index) => text === step.texts[index]
              );

            if (!matches) {
              const [domSelection, inputState, kernelTrace, selection] =
                await Promise.all([
                  getHarness().get.domSelection(),
                  root.evaluate(
                    (element: HTMLElement, { key }: { key: string }) => {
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
            break;
          }
          case 'assertRenderedDOMShape': {
            await getHarness().assert.renderedDOMShape(step.shape);
            break;
          }
          case 'assertDOMSelection': {
            await getHarness().assert.domSelection(step.selection);
            break;
          }
          case 'assertFocusOwner': {
            await getHarness().assert.focusOwner(step.focusOwner);
            break;
          }
          case 'assertKernelTrace': {
            await getHarness().assert.kernelTrace(step.trace);
            break;
          }
          case 'assertLastCommit': {
            await expect
              .poll(() => getHarness().get.lastCommit(), FAST_POLL_OPTIONS)
              .toBeTruthy();
            break;
          }
          case 'assertLastCommitIncludesTags': {
            await expect
              .poll(async () => {
                const lastCommit = (await getHarness().get.lastCommit()) as {
                  tags?: readonly string[];
                } | null;

                return step.tags.every((tag) =>
                  lastCommit?.tags?.includes(tag)
                );
              }, FAST_POLL_OPTIONS)
              .toBe(true);
            break;
          }
          case 'assertLastCommitTags': {
            await expect
              .poll(async () => {
                const lastCommit =
                  (await getHarness().get.lastCommit()) as LastCommitSummary | null;

                if (
                  lastAppliedChange !== undefined &&
                  isLaterDocumentCommit(lastCommit, lastAppliedChange, true)
                ) {
                  lastAppliedChange = undefined;
                }

                if (
                  Array.isArray(lastCommit?.changedRoots) &&
                  lastCommit.changedRoots.length === 0 &&
                  lastAppliedChange !== undefined
                ) {
                  return lastAppliedChange.tags;
                }

                return lastCommit?.tags;
              }, FAST_POLL_OPTIONS)
              .toEqual(step.tags);
            break;
          }
          case 'assertModelText': {
            await expect
              .poll(() => getHarness().get.modelText(), FAST_POLL_OPTIONS)
              .toContain(step.text);
            break;
          }
          case 'assertLocatorText': {
            const locator = page.locator(step.selector).first();
            const getText = async () =>
              ((await locator.textContent()) ?? '').replace(/\uFEFF/g, '');

            if (step.text !== undefined) {
              await expect.poll(getText, FAST_POLL_OPTIONS).toBe(step.text);
            }
            if (step.contains !== undefined) {
              await expect
                .poll(getText, FAST_POLL_OPTIONS)
                .toContain(step.contains);
            }
            break;
          }
          case 'assertSelection': {
            await getHarness().assert.selection(step.selection);
            break;
          }
          case 'assertSelectionContract': {
            await assertBrowserSelectionContract(
              getHarness(),
              step.expectation
            );
            break;
          }
          case 'assertSelectionLocation': {
            await expect
              .poll(() => getHarness().selection.location(), FAST_POLL_OPTIONS)
              .toMatchObject(step.location);
            break;
          }
          case 'assertSelectedText': {
            await expect
              .poll(() => getHarness().get.selectedText(), FAST_POLL_OPTIONS)
              .toBe(step.text);
            break;
          }
          case 'assertText': {
            await getHarness().assert.text(step.text);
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
                  throw new Error(
                    'This editor surface does not expose getNodeKey'
                  );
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

                  // Firefox can fold rapid repeated double-click attempts
                  // into one multi-click gesture. Wait past that window
                  // before retrying the proof gesture.
                  if (attempt < 2) {
                    await root.page().waitForTimeout(retryDelayMs);
                  }
                }
              }

              if (lastError) {
                const displayedSelection =
                  await getHarness().selection.displayed();
                const windowSelectionText = await page.evaluate(
                  () => window.getSelection()?.toString() ?? ''
                );
                const selectedText = await getHarness().get.selectedText();
                const selection = await getHarness().selection.get();
                const domSelection = await getHarness().get.domSelection();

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

        if (
          lastAppliedChange !== undefined &&
          step.kind !== 'applyValueChange'
        ) {
          if (DOC_MUTATING_SCENARIO_STEPS.has(step.kind)) {
            lastAppliedChange = undefined;
          } else {
            const currentCommit =
              (await getHarness().get.lastCommit()) as LastCommitSummary | null;
            const isReadOnlyStep =
              step.kind.startsWith('assert') ||
              READ_ONLY_SCENARIO_STEPS.has(step.kind);

            if (
              isLaterDocumentCommit(
                currentCommit,
                lastAppliedChange,
                !isReadOnlyStep
              )
            ) {
              lastAppliedChange = undefined;
            }
          }
        }

        runtimeErrors?.assertNone();
        const isLastStep = stepIndex === steps.length - 1;
        const captureFullTrace = process.env.PLATE_SCENARIO_WRITE_TRACE === '1';
        const needsSnapshot =
          isLastStep || step.kind === 'snapshot' || captureFullTrace;
        const label = step.label ?? step.kind;

        trace.push(
          needsSnapshot
            ? {
                label,
                snapshot: await evaluateBrowserOp(root, {
                  includeRenderedBlocks: isLastStep || step.kind === 'snapshot',
                  op: 'snapshot',
                }),
                stepIndex,
              }
            : {
                label,
                snapshot: {
                  blockTexts: [],
                  domSelection: null,
                  focusOwner: {
                    isContentEditable: false,
                    kind: 'none',
                    role: null,
                    tagName: null,
                    testId: null,
                  },
                  kernelTrace: [],
                  lastCommit: null,
                  placeholderShape: null,
                  renderedBlocks: [],
                  selectedText: '',
                  selection: null,
                  text: '',
                },
                stepIndex,
              }
        );
      }

      const result = {
        metadata: normalizeScenarioMetadata(options.metadata),
        name: scenarioName,
        replay,
        reductionCandidates,
        trace,
      };

      if (options.tracePath && process.env.PLATE_SCENARIO_WRITE_TRACE === '1') {
        mkdirSync(dirname(options.tracePath), { recursive: true });
        writeFileSync(options.tracePath, JSON.stringify(result));
      }

      return result;
    } catch (error) {
      if (options.tracePath) {
        try {
          mkdirSync(dirname(options.tracePath), { recursive: true });
          writeFileSync(
            options.tracePath,
            JSON.stringify({
              error: formatThrownValue(error),
              metadata: normalizeScenarioMetadata(options.metadata),
              name: scenarioName,
              replay,
              reductionCandidates,
              trace,
            })
          );
        } catch {
          // Preserve the original scenario failure.
        }
      }
      throw error;
    } finally {
      runtimeErrors?.stop();
    }
  },
});
