import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import {
  DOC_MUTATING_SCENARIO_STEPS,
  executeScenarioStep,
  formatThrownValue,
  isLaterDocumentCommit,
  type LastCommitSummary,
  READ_ONLY_SCENARIO_STEPS,
  type SavedAppliedChange,
} from './harness-scenario-steps';
import { recordBrowserRuntimeErrors } from './runtime-errors';
import {
  createScenarioReductionCandidates,
  createScenarioReplay,
  normalizeScenarioMetadata,
  summarizeScenarioReductionCandidate,
} from './scenario-replay';
import type { SurfaceTarget } from './surface';
import type { BrowserEditorHarness, BrowserTraceEntry } from './types';

const EMPTY_TRACE_SNAPSHOT = {
  blockTexts: [],
  domSelection: null,
  focusOwner: {
    isContentEditable: false,
    kind: 'none' as const,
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
        await executeScenarioStep(step, {
          capturedNodeKeys,
          getHarness,
          getLastAppliedChange: () => lastAppliedChange,
          page,
          root,
          setLastAppliedChange: (next) => {
            lastAppliedChange = next;
          },
          surface,
          undoWithScenarioTransport,
        });

        if (
          lastAppliedChange !== undefined &&
          step.kind !== 'applyValueChange' &&
          step.kind !== 'assertLastCommitTags'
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
                snapshot: EMPTY_TRACE_SNAPSHOT,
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
