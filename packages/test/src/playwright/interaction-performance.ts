import type { Locator, Page } from '@playwright/test';

import { BROWSER_HANDLE_KEY } from './constants';
import {
  type InternalTrustedTypingRow,
  type TrustedTypingProbe,
  type TrustedTypingResult,
  type TrustedTypingRow,
  installTrustedTypingProbe,
} from './interaction-performance-probe';

export type {
  TrustedTypingResult,
  TrustedTypingRow,
} from './interaction-performance-probe';

const TRACE_KEY_PREFIX = '__EDITOR_TRUSTED_TYPING_TRACE__';
let traceSequence = 0;

// Playwright serializes this function into the page, so it uses nothing from module scope.
const installTrustedTypingTrace = (
  element: Element,
  { probeKey, traceKey }: { probeKey: string; traceKey: string }
): void => {
  const target = globalThis as Record<string, unknown>;
  const probe = target[probeKey] as TrustedTypingProbe | undefined;

  delete target[probeKey];

  if (!probe) {
    throw new Error('Trusted typing probe was not installed.');
  }

  const rows: InternalTrustedTypingRow[] = [];
  const longTasks: number[] = [];
  let pendingWaiter: (() => void) | null = null;

  const markReadyIfExact = (row: InternalTrustedTypingRow) => {
    if (row.paintScheduled || row.paint !== undefined) return;
    if (probe.insertionIsExact(row)) {
      row.domReady = performance.now();
      row.paintScheduled = true;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          row.paintScheduled = false;
          if (probe.insertionIsExact(row)) {
            row.paint = performance.now();
            pendingWaiter?.();
          } else {
            row.domReady = undefined;
            if (pendingWaiter) {
              requestAnimationFrame(() => {
                pendingWaiter?.();
              });
            }
          }
        });
      });
    }
  };

  const onKeyDown = (event: Event) => {
    const keydown = performance.now();
    const keyboardEvent = event as KeyboardEvent;

    if (Array.from(keyboardEvent.key).length !== 1) return;
    const traceStartFrameId = probe.getLatestTraceFrameId();

    const selection = probe.getSelection();
    const isCollapsedSelection =
      selection != null &&
      selection.anchor.root === selection.focus.root &&
      probe.pathsEqual(selection.anchor.path, selection.focus.path) &&
      selection.anchor.offset === selection.focus.offset;
    const path = isCollapsedSelection ? selection.anchor.path : undefined;
    const offset = isCollapsedSelection ? selection.anchor.offset : undefined;
    const start =
      path && offset != null ? probe.toBlockPoint({ offset, path }) : undefined;
    const beforeText = start ? probe.readModelBlock(start.block) : null;
    const row: InternalTrustedTypingRow = {
      block: start?.block,
      blockOffset: start?.offset,
      expectedText:
        beforeText != null && start
          ? beforeText.slice(0, start.offset) +
            keyboardEvent.key +
            beforeText.slice(start.offset)
          : undefined,
      key: keyboardEvent.key,
      keydown,
      offset,
      path: path ? [...path] : undefined,
      root: probe.getSelectionRoot(),
      traceStartFrameId,
      trustedKey: keyboardEvent.isTrusted,
    };

    rows.push(row);
  };

  const findPendingRow = (field: keyof TrustedTypingRow) =>
    rows.findLast((row) => row[field] === undefined);

  const onBeforeInput = (event: Event) => {
    const row = findPendingRow('beforeInput');

    if (!row) return;
    const inputEvent = event as InputEvent;
    row.beforeInput = performance.now();
    row.beforeInputDataMatched =
      inputEvent.inputType === 'insertText' && inputEvent.data === row.key;
    const selection = probe.getSelection();

    row.modelSelectionMatched =
      row.path != null &&
      row.offset != null &&
      selection != null &&
      selection.anchor.root === row.root &&
      selection.focus.root === row.root &&
      probe.pathsEqual(selection.anchor.path, row.path) &&
      probe.pathsEqual(selection.focus.path, row.path) &&
      selection.anchor.offset === row.offset &&
      selection.focus.offset === row.offset;
    const targetRanges = inputEvent.getTargetRanges?.() ?? [];
    const targetRange = targetRanges.length === 1 ? targetRanges[0] : null;
    const targetStart = targetRange
      ? probe.resolveDOMPoint(
          targetRange.startContainer,
          targetRange.startOffset
        )
      : null;
    const targetEnd = targetRange
      ? probe.resolveDOMPoint(targetRange.endContainer, targetRange.endOffset)
      : null;

    row.nativeTargetRangeMatched =
      row.path != null &&
      row.offset != null &&
      targetStart != null &&
      targetEnd != null &&
      probe.pathsEqual(targetStart.path, row.path) &&
      probe.pathsEqual(targetEnd.path, row.path) &&
      targetStart.offset === row.offset &&
      targetEnd.offset === row.offset;
    row.trustedBeforeInput = event.isTrusted;
    queueMicrotask(() => {
      markReadyIfExact(row);
    });
  };

  const onInput = (event: Event) => {
    const row = findPendingRow('input');

    if (!row) return;
    const inputEvent = event as InputEvent;
    row.input = performance.now();
    row.inputDataMatched =
      inputEvent.inputType === 'insertText' && inputEvent.data === row.key;
    row.trustedInput = event.isTrusted;
  };

  const mutationObserver = new MutationObserver(() => {
    rows.forEach(markReadyIfExact);
  });
  let longTaskObserver: PerformanceObserver | null = null;
  let longTasksSupported = false;

  element.addEventListener('keydown', onKeyDown, true);
  element.addEventListener('beforeinput', onBeforeInput, true);
  element.addEventListener('input', onInput, true);
  mutationObserver.observe(element, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  if (
    typeof PerformanceObserver !== 'undefined' &&
    PerformanceObserver.supportedEntryTypes.includes('longtask')
  ) {
    try {
      longTaskObserver = new PerformanceObserver((list) => {
        longTasks.push(...list.getEntries().map((entry) => entry.duration));
      });
      longTaskObserver.observe({ entryTypes: ['longtask'] });
      longTasksSupported = true;
    } catch {
      longTaskObserver?.disconnect();
      longTaskObserver = null;
    }
  }

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;

    cleanedUp = true;
    element.removeEventListener('keydown', onKeyDown, true);
    element.removeEventListener('beforeinput', onBeforeInput, true);
    element.removeEventListener('input', onInput, true);
    mutationObserver.disconnect();
    if (longTaskObserver) {
      longTasks.push(
        ...longTaskObserver.takeRecords().map((entry) => entry.duration)
      );
    }
    longTaskObserver?.disconnect();
  };

  target[traceKey] = {
    cleanup,
    finish: () => {
      cleanup();

      return {
        longTasks,
        longTasksSupported,
        rows: rows.map(
          ({
            expectedText: _expectedText,
            observedDOMText: _observedDOMText,
            paintScheduled: _paintScheduled,
            traceStartFrameId: _traceStartFrameId,
            ...row
          }) => row
        ),
      };
    },
    hasFinalPaint: () => rows.length > 0 && rows.at(-1)?.paint !== undefined,
    waitForLatestReady: (expectedRowCount: number, expectedKey: string) =>
      new Promise<void>((resolve, reject) => {
        const startedAt = performance.now();
        let settled = false;
        let fallbackFrame = 0;
        const done = (error?: Error) => {
          if (settled) return;
          settled = true;
          pendingWaiter = null;
          if (fallbackFrame) cancelAnimationFrame(fallbackFrame);
          clearTimeout(deadlineTimer);
          if (error) reject(error);
          else resolve();
        };
        const failWithTimeout = () => {
          const row = rows[expectedRowCount - 1];
          const renderProfile =
            target.__EDITOR_REACT_RENDER_PROFILER_SNAPSHOT__ as
              | (() => unknown)
              | undefined;

          done(
            new Error(
              `Trusted typing row did not become exact: ${JSON.stringify({
                domTextHosts: probe.describeDOMTextHosts(),
                kernelTrace: probe.getRecentKernelTrace(8),
                renderProfile: renderProfile?.(),
                row,
              })}`
            )
          );
        };
        const deadlineTimer = setTimeout(failWithTimeout, 1000);
        const check = () => {
          if (settled) return;
          const row = rows[expectedRowCount - 1];

          if (rows.length === expectedRowCount && row?.key === expectedKey) {
            markReadyIfExact(row);
          }
          if (row?.key === expectedKey && row.paint !== undefined) {
            done();
            return;
          }
          if (performance.now() - startedAt >= 1000) {
            failWithTimeout();
            return;
          }
          if (!row?.paintScheduled) {
            fallbackFrame = requestAnimationFrame(check);
          }
        };

        pendingWaiter = check;
        check();
      }),
  };
};

/** Measure trusted keydown, exact DOM readiness, paint, and long tasks. */
export const measureTrustedTyping = async ({
  delay = 0,
  page,
  root,
  text,
}: {
  delay?: number;
  page: Page;
  root: Locator;
  text: string;
}): Promise<TrustedTypingResult> => {
  const sequence = (traceSequence += 1) - 1;
  const traceKey = `${TRACE_KEY_PREFIX}:${sequence}`;
  const probeKey = `${TRACE_KEY_PREFIX}:probe:${sequence}`;
  let finished = false;

  try {
    await root.evaluate(installTrustedTypingProbe, {
      handleKey: BROWSER_HANDLE_KEY,
      probeKey,
    });
    await root.evaluate(installTrustedTypingTrace, { probeKey, traceKey });

    for (const [index, key] of Array.from(text).entries()) {
      await page.keyboard.type(key, { delay });
      await root.evaluate(
        (
          _element,
          {
            expectedKey,
            expectedRowCount,
            traceKey: innerTraceKey2,
          }: {
            expectedKey: string;
            expectedRowCount: number;
            traceKey: string;
          }
        ) => {
          const trace = (globalThis as Record<string, unknown>)[
            innerTraceKey2
          ] as {
            waitForLatestReady(
              expectedRowCount: number,
              expectedKey: string
            ): Promise<void>;
          };

          return trace.waitForLatestReady(expectedRowCount, expectedKey);
        },
        { expectedKey: key, expectedRowCount: index + 1, traceKey }
      );
    }

    const result = await root.evaluate(async (_element, innerTraceKey3) => {
      const target = globalThis as Record<string, unknown>;
      const trace = target[innerTraceKey3] as {
        finish(): TrustedTypingResult;
        hasFinalPaint?(): boolean;
      };
      if (!trace.hasFinalPaint?.()) {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        });
      }
      const value = trace.finish();
      delete target[innerTraceKey3];
      return value;
    }, traceKey);
    finished = true;
    return result;
  } finally {
    if (!finished) {
      await root
        .evaluate(
          (
            _element,
            {
              probeKey: innerProbeKey,
              traceKey: innerTraceKey,
            }: { probeKey: string; traceKey: string }
          ) => {
            const target = globalThis as Record<string, unknown>;
            const trace = target[innerTraceKey] as
              | { cleanup(): void }
              | undefined;

            trace?.cleanup();
            delete target[innerTraceKey];
            delete target[innerProbeKey];
          },
          { probeKey, traceKey }
        )
        .catch(() => {});
    }
  }
};
