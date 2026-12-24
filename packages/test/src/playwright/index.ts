import type { Locator, Page } from '@playwright/test';

import { BROWSER_HANDLE_KEY } from './constants';
import { getExampleRoute } from './example-route';
import { createEditorHarness } from './harness';
import { resolveSurface, type SurfaceTarget } from './surface';
import type {
  OpenExampleOptions,
  ReadyOptions,
  BrowserEditorHarness,
} from './types';
import {
  clearWarmResetPending,
  hasWarmDocumentRoutes,
  isWarmPageTainted,
  isWarmResetPending,
  markWarmResetPending,
} from './warm-pool';

export {
  attachPageScreenshot,
  attachBrowserJsonArtifact,
  attachBrowserSelectionScreenshot,
  type BrowserPageScreenshotOptions,
} from './artifacts';
export {
  assertBrowserCaretVisibleInScrollableParent,
  type CaretVisibilitySnapshot,
} from './caret-visibility';
export { withExclusiveClipboardAccess } from './clipboard';
export { registerWarmNewDocumentScript } from './warm-pool';
export { BROWSER_HANDLE_KEY } from './constants';
export { takeDisplayedSelectionSnapshotForRoot } from './displayed-selection';
export {
  getBrowserEditable,
  locateBrowserBlock,
  locateBrowserText,
} from './dom-locators';
export {
  resetBrowserNativeEventTrace,
  startBrowserNativeEventTrace,
  stopBrowserNativeEventTrace,
  takeBrowserNativeEventTrace,
} from './native-event-trace';
export {
  measureTrustedTyping,
  type TrustedTypingResult,
  type TrustedTypingRow,
} from './interaction-performance';
export {
  getReactRenderProfilerSnapshot,
  installReactRenderProfiler,
  resetReactRenderProfiler,
  type ReactRenderKind,
  type ReactRenderProfilerEvent,
  type ReactRenderProfilerSnapshot,
} from './render-profiler';
export { takeBrowserRenderStateSnapshot } from './render-state';
export { expect, test } from './test';
export {
  DEFAULT_RUNTIME_ERROR_PATTERNS,
  recordBrowserRuntimeErrors,
  type BrowserRuntimeErrorRecorder,
} from './runtime-errors';
export {
  browserStep,
  createBrowserClipboardPasteGauntlet,
  createBrowserCompositionGauntlet,
  createBrowserDropDataGauntlet,
  createBrowserInlineCutTypingGauntlet,
  createBrowserInternalControlGauntlet,
  createBrowserMarkClickTypingGauntlet,
  createBrowserMarkTypingGauntlet,
  createBrowserNavigationTypingGauntlet,
  createBrowserShellActivationGauntlet,
  createBrowserTextInsertionGauntlet,
  createBrowserToolbarMarkClickTypingGauntlet,
} from './scenario';
export {
  createBrowserMixedEditingConformanceGauntlet,
  createBrowserSemanticEditingConformanceGauntlet,
} from './scenario-conformance';
export { createBrowserDestructiveEditingGauntlet } from './scenario-destructive';
export {
  assertNoIllegalKernelTransitions,
  assertBrowserKernelTraceEntry,
  findBrowserKernelTraceEntry,
  getIllegalKernelTransitions,
  matchesBrowserKernelTrace,
} from './scenario-kernel-trace';
export {
  classifyScenarioTransportClaim,
  createScenarioReductionCandidates,
  createScenarioReplay,
  decodeScenarioReplay,
  normalizeScenarioMetadata,
  serializeScenarioStepForReplay,
  summarizeScenarioReductionCandidate,
  summarizeScenarioStep,
} from './scenario-replay';
export {
  createBrowserWarmLoopSteps,
  createBrowserWarmToolbarArrowGauntlet,
} from './scenario-warm';
export { assertBrowserSelectionContract } from './selectionContract';
export {
  takeDOMSelectionSnapshot,
  takeSelectionSnapshot,
} from './selection-snapshots';
export type {
  ClipboardPayloadSnapshot,
  CollapsedModelDOMSelectionExpectation,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  DOMSelectionSnapshotExpectation,
  EditorSnapshot,
  EditorSurfaceOptions,
  FocusOwnerSnapshot,
  HtmlNormalizationOptions,
  OffsetExpectation,
  OpenExampleOptions,
  PlaceholderShape,
  RangeAnchorAssociation,
  ReadyOptions,
  RenderedBlockDOMShapeSnapshot,
  RenderedDOMShapeExpectation,
  SelectionAnchorHandle,
  SelectionCaptureOptions,
  SelectionPoint,
  SelectionRectSnapshot,
  SelectionSnapshot,
  SelectionSnapshotExpectation,
  BrowserClipboardPasteGauntletOptions,
  BrowserClipboardTransport,
  BrowserCompositionGauntletOptions,
  BrowserDestructiveEditingGauntletOptions,
  BrowserDisplayedSelectionSnapshot,
  BrowserDOMPathOptions,
  BrowserDoubleClickDragTextRangeOptions,
  BrowserDragTextRangeOptions,
  BrowserDropDataGauntletOptions,
  BrowserEditorHarness,
  BrowserFillStepOptions,
  BrowserImperativeScenarioContext,
  BrowserImperativeScenarioResult,
  BrowserIllegalKernelTransition,
  BrowserInlineCutTypingGauntletOptions,
  BrowserInternalControlGauntletOptions,
  BrowserKernelCommand,
  BrowserKernelCommandDefinition,
  BrowserKernelEventFamily,
  BrowserKernelEventFrame,
  BrowserKernelInputIntent,
  BrowserKernelMovementOwnershipTrace,
  BrowserKernelOwnership,
  BrowserKernelRepairPolicy,
  BrowserKernelRepairRequest,
  BrowserKernelSelectionChangeOrigin,
  BrowserKernelSelectionPolicy,
  BrowserKernelSelectionSource,
  BrowserKernelSelectionSourceTransition,
  BrowserKernelState,
  BrowserKernelTargetOwner,
  BrowserKernelTraceEntry,
  BrowserKernelTraceExpectation,
  BrowserKernelTransition,
  BrowserMarkClickTypingGauntletOptions,
  BrowserMarkTypingGauntletOptions,
  BrowserMixedEditingConformanceGauntletOptions,
  BrowserNativeEventTraceAnomaly,
  BrowserNativeEventTraceDOMDelta,
  BrowserNativeEventTraceEntry,
  BrowserNativeEventTraceNodeSnapshot,
  BrowserNativeEventTraceOptions,
  BrowserNativeEventTraceRect,
  BrowserNativeEventTraceSelectionSnapshot,
  BrowserNativeEventTraceSnapshot,
  BrowserNativeEventTraceTargetRangeSnapshot,
  BrowserNativeEventTraceTextNodeDelta,
  BrowserNativeEventTraceTextNodeSnapshot,
  BrowserNativeEventTraceType,
  BrowserNativeSelectionSummary,
  BrowserNavigationTypingGauntletOptions,
  BrowserNumberBudget,
  BrowserNormalizedScenarioMetadata,
  BrowserRawViewSelectionOwner,
  BrowserRawViewSelectionPoint,
  BrowserRawViewSelectionSnapshot,
  BrowserRenderStateSnapshot,
  BrowserScenarioMetadata,
  BrowserScenarioReductionCandidate,
  BrowserScenarioReductionCandidateSummary,
  BrowserScenarioReplay,
  BrowserScenarioReplayStep,
  BrowserScenarioResult,
  BrowserScenarioRunOptions,
  BrowserScenarioStep,
  BrowserScenarioStepMetadata,
  BrowserSelectedShellSnapshot,
  BrowserSelectionContractExpectation,
  BrowserSelectionShellsSnapshot,
  BrowserSemanticEditingConformanceGauntletOptions,
  BrowserShellActivationGauntletOptions,
  BrowserShellSummary,
  BrowserTestOptions,
  BrowserTextInsertionGauntletOptions,
  BrowserTextOffsetClickOptions,
  BrowserTextPathRangeClickOptions,
  BrowserToolbarMarkClickTypingGauntletOptions,
  BrowserTraceEntry,
  BrowserTransportClaim,
  BrowserViewSelectionSnapshot,
  BrowserWarmLoopOptions,
  BrowserWarmToolbarArrowGauntletOptions,
  BrowserZeroWidthNodeShape,
} from './types';

/** Create a Playwright harness for opening examples and inspecting editors. */
export const createBrowserEditorHarness = (
  page: Page,
  name: string,
  root: Locator,
  surface: SurfaceTarget = page
): BrowserEditorHarness => createEditorHarness(page, name, surface, {}, root);

/** Open an editor example route with optional harness configuration. */
export const openExample = async (
  page: Page,
  name: string,
  { query, ready, surface }: OpenExampleOptions = {}
) => {
  const { path: examplePath, url: exampleUrl } = getExampleRoute(name, query);
  const currentUrl = page.url();
  const currentPath =
    currentUrl && currentUrl !== 'about:blank'
      ? new URL(currentUrl).pathname
      : null;

  const normalizedReady: ReadyOptions = ready ?? {
    editor: 'visible',
  };
  const rootSelector = surface?.scope
    ? `${surface.scope}[role="textbox"][data-editor="true"], ${surface.scope} [role="textbox"][data-editor="true"]`
    : '[role="textbox"][data-editor="true"]';
  const readyText =
    typeof normalizedReady.text === 'string' ? normalizedReady.text : null;
  const readyTextPattern =
    normalizedReady.text instanceof RegExp
      ? {
          flags: normalizedReady.text.flags,
          source: normalizedReady.text.source,
        }
      : null;
  const readySelector = normalizedReady.selector ?? null;
  const checkSelectionSettled = normalizedReady.selection === 'settled';
  const canVerifyReadyInline =
    !surface?.frame &&
    normalizedReady.editor === 'visible' &&
    !normalizedReady.placeholder &&
    (normalizedReady.text === undefined ||
      readyText !== null ||
      readyTextPattern !== null) &&
    (!normalizedReady.selection || checkSelectionSettled);

  let remountedInPage = false;
  let readyVerifiedInline = false;
  const exampleDir = examplePath.slice(0, examplePath.lastIndexOf('/') + 1);
  const sameExampleDirectory = Boolean(
    currentPath && exampleDir.length > 1 && currentPath.startsWith(exampleDir)
  );
  if (
    !isWarmPageTainted(page) &&
    !hasWarmDocumentRoutes(page) &&
    (sameExampleDirectory || (!query && currentPath === examplePath))
  ) {
    const exampleSlug = examplePath.slice(exampleDir.length);
    const wasResetPending = isWarmResetPending(page);
    if (wasResetPending) {
      clearWarmResetPending(page);
    }
    const remountResult = await page
      .evaluate(
        async ({
          checkReady,
          checkSettled,
          expectedSelector,
          expectedText,
          expectedTextPattern,
          handleKey,
          hasQuery,
          selector,
          slug,
          url,
        }: {
          checkReady: boolean;
          checkSettled: boolean;
          expectedSelector: string | null;
          expectedText: string | null;
          expectedTextPattern: { flags: string; source: string } | null;
          handleKey: string;
          hasQuery: boolean;
          selector: string;
          slug: string;
          url: string;
        }) => {
          const controller = (
            window as {
              __EDITOR_EXAMPLE_RESET__?: {
                exampleId: string;
                mount: (options?: {
                  exampleId?: string;
                  url?: string;
                }) => Promise<void> | void;
                supportsExample?: (id: string) => boolean;
              };
            }
          ).__EDITOR_EXAMPLE_RESET__;
          if (!controller) {
            return { ready: false, remounted: false };
          }
          const supportsTarget =
            typeof controller.supportsExample === 'function'
              ? controller.supportsExample(url) ||
                controller.supportsExample(slug)
              : controller.exampleId === url ||
                (!hasQuery && controller.exampleId === slug);
          if (!supportsTarget) {
            return { ready: false, remounted: false };
          }
          window.getSelection()?.removeAllRanges();
          await controller.mount({ exampleId: slug, url });
          if (!checkReady) {
            return { ready: false, remounted: true };
          }
          const textRegex = expectedTextPattern
            ? new RegExp(expectedTextPattern.source, expectedTextPattern.flags)
            : null;
          const isReady = () => {
            const element = document.querySelector<HTMLElement>(selector);
            if (!element) return false;
            if (
              typeof element.checkVisibility === 'function' &&
              !element.checkVisibility({ checkVisibilityCSS: true })
            ) {
              return false;
            }
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) {
              return false;
            }
            const handle = (element as Record<string, any>)[handleKey];
            if (!handle?.selectRange) {
              return false;
            }
            const textContent = element.textContent ?? '';
            if (expectedText !== null && !textContent.includes(expectedText)) {
              return false;
            }
            if (textRegex !== null && !textRegex.test(textContent)) {
              return false;
            }
            if (
              expectedSelector !== null &&
              !document.querySelector(expectedSelector)
            ) {
              return false;
            }
            if (
              element.getAttribute('data-editor-portals-pending') === 'true'
            ) {
              return false;
            }
            if (checkSettled) {
              const sel = window.getSelection();
              if (
                sel?.rangeCount &&
                sel.anchorNode &&
                sel.focusNode &&
                element.contains(sel.anchorNode) &&
                element.contains(sel.focusNode)
              ) {
                return false;
              }
            }
            const isPlateView =
              element.hasAttribute('data-editor-portals-ready') ||
              element.hasAttribute('data-editor-portals-pending');
            if (!isPlateView) return true;
            const pendingTables = element.querySelectorAll(
              '[data-widget-key][data-node-type="table"] > table[style*="display:contents"], [data-widget-key][data-node-type="table"] > table[style*="display: contents"]'
            );
            for (const table of pendingTables) {
              const portal = table.parentElement?.querySelector(
                ':scope > [data-widget-portal="true"]'
              );
              if (!portal || portal.childElementCount === 0) {
                return false;
              }
            }
            return true;
          };
          if (isReady()) {
            return { ready: true, remounted: true };
          }
          const nextTask = () =>
            new Promise<void>((resolve) => {
              const channel = new MessageChannel();
              channel.port1.addEventListener(
                'message',
                () => {
                  channel.port1.close();
                  channel.port2.close();
                  resolve();
                },
                { once: true }
              );
              channel.port1.start();
              channel.port2.postMessage(null);
            });
          for (let tick = 0; tick < 2; tick += 1) {
            await nextTask();
            if (isReady()) {
              return { ready: true, remounted: true };
            }
          }
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
          });
          return { ready: isReady(), remounted: true };
        },
        {
          checkReady: canVerifyReadyInline,
          checkSettled: checkSelectionSettled,
          expectedSelector: readySelector,
          expectedText: readyText,
          expectedTextPattern: readyTextPattern,
          handleKey: BROWSER_HANDLE_KEY,
          hasQuery: Boolean(query),
          selector: rootSelector,
          slug: exampleSlug,
          url: exampleUrl,
        }
      )
      .catch(() => ({ ready: false, remounted: false }));
    remountedInPage = remountResult.remounted;
    readyVerifiedInline = remountResult.ready;
    if (!remountedInPage && wasResetPending) {
      markWarmResetPending(page);
    }
  }

  if (!remountedInPage) {
    if (query && currentPath === examplePath) {
      await page.goto('about:blank', { waitUntil: 'commit' });
    }

    await page.goto(exampleUrl, {
      waitUntil: 'commit',
    });
  }
  const resolvedSurface = await resolveSurface(page, surface);
  const editor = createEditorHarness(page, name, resolvedSurface, surface);

  if (normalizedReady && !readyVerifiedInline) {
    await editor.ready(normalizedReady);
  }

  return editor;
};
