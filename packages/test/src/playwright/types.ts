import type { Locator, Page } from '@playwright/test';

import type {
  BrowserDOMPathOptions,
  BrowserDisplayedSelectionSnapshot,
  BrowserDoubleClickDragTextRangeOptions,
  BrowserDragTextRangeOptions,
  BrowserTextOffsetClickOptions,
  BrowserTextPathRangeClickOptions,
  BrowserTraceEntry,
  ClipboardPayloadSnapshot,
  CollapsedModelDOMSelectionExpectation,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  DOMSelectionSnapshotExpectation,
  EditorSnapshot,
  FocusOwnerSnapshot,
  HtmlNormalizationOptions,
  PlaceholderShape,
  ReadyOptions,
  RenderedBlockDOMShapeSnapshot,
  RenderedDOMShapeExpectation,
  SelectionAnchorHandle,
  SelectionCaptureOptions,
  SelectionPoint,
  SelectionRectSnapshot,
  SelectionSnapshot,
  SelectionSnapshotExpectation,
} from './types-core';
import type {
  BrowserKernelTraceEntry,
  BrowserKernelTraceExpectation,
} from './types-kernel';
import type {
  BrowserImperativeScenarioContext,
  BrowserImperativeScenarioResult,
  BrowserScenarioResult,
  BrowserScenarioRunOptions,
  BrowserScenarioStep,
} from './types-scenario';

export type {
  BrowserClipboardTransport,
  BrowserDOMPathOptions,
  BrowserDisplayedSelectionSnapshot,
  BrowserDoubleClickDragTextRangeOptions,
  BrowserDragTextRangeOptions,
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
  BrowserNumberBudget,
  BrowserRawViewSelectionOwner,
  BrowserRawViewSelectionPoint,
  BrowserRawViewSelectionSnapshot,
  BrowserRenderStateSnapshot,
  BrowserSelectedShellSnapshot,
  BrowserSelectionContractExpectation,
  BrowserSelectionShellsSnapshot,
  BrowserShellSummary,
  BrowserTestOptions,
  BrowserTextOffsetClickOptions,
  BrowserTextPathRangeClickOptions,
  BrowserTraceEntry,
  BrowserViewSelectionSnapshot,
  BrowserZeroWidthNodeShape,
  ClipboardPayloadSnapshot,
  CollapsedModelDOMSelectionExpectation,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  DOMSelectionSnapshotExpectation,
  EditorRoot,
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
} from './types-core';

export type {
  BrowserIllegalKernelTransition,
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
} from './types-kernel';

export type {
  BrowserClipboardPasteGauntletOptions,
  BrowserCompositionGauntletOptions,
  BrowserDestructiveEditingGauntletOptions,
  BrowserDropDataGauntletOptions,
  BrowserFillStepOptions,
  BrowserImperativeScenarioContext,
  BrowserImperativeScenarioResult,
  BrowserInlineCutTypingGauntletOptions,
  BrowserInternalControlGauntletOptions,
  BrowserMarkClickTypingGauntletOptions,
  BrowserMarkTypingGauntletOptions,
  BrowserMixedEditingConformanceGauntletOptions,
  BrowserNavigationTypingGauntletOptions,
  BrowserNormalizedScenarioMetadata,
  BrowserScenarioMetadata,
  BrowserScenarioReductionCandidate,
  BrowserScenarioReductionCandidateSummary,
  BrowserScenarioReplay,
  BrowserScenarioReplayStep,
  BrowserScenarioResult,
  BrowserScenarioRunOptions,
  BrowserScenarioStep,
  BrowserScenarioStepMetadata,
  BrowserSemanticEditingConformanceGauntletOptions,
  BrowserShellActivationGauntletOptions,
  BrowserTextInsertionGauntletOptions,
  BrowserToolbarMarkClickTypingGauntletOptions,
  BrowserTransportClaim,
  BrowserWarmLoopOptions,
  BrowserWarmToolbarArrowGauntletOptions,
} from './types-scenario';

/** Browser editor harness returned by `createBrowserEditorHarness`. */
export type BrowserEditorHarness = {
  name: string;
  page: Page;
  root: Locator;
  rootAt: (selector: string) => BrowserEditorHarness;
  get: {
    modelText: () => Promise<string>;
    modelBlockText: (index: number) => Promise<string | null>;
    modelBlockTexts: () => Promise<string[]>;
    modelValue: () => Promise<unknown>;
    text: () => Promise<string>;
    blockTexts: () => Promise<string[]>;
    renderedDOMShape: () => Promise<RenderedBlockDOMShapeSnapshot[]>;
    selectedText: () => Promise<string>;
    displayedSelection: () => Promise<BrowserDisplayedSelectionSnapshot>;
    html: () => Promise<string>;
    selection: () => Promise<SelectionSnapshot | null>;
    domSelection: () => Promise<DOMSelectionSnapshot | null>;
    focusOwner: () => Promise<FocusOwnerSnapshot>;
    kernelTrace: () => Promise<BrowserKernelTraceEntry[]>;
    history: () => Promise<unknown>;
    lastCommit: () => Promise<unknown>;
    /** `undefined` when the page's handle records no paste versions. */
    lastPasteVersion: () => Promise<number | null | undefined>;
    placeholderShape: (selector?: string) => Promise<PlaceholderShape | null>;
  };
  selection: {
    select: (selection: SelectionSnapshot) => Promise<void>;
    selectDOM: (selection: SelectionSnapshot) => Promise<void>;
    dragTextRange: (options: BrowserDragTextRangeOptions) => Promise<void>;
    doubleClickDragTextRange: (
      options: BrowserDoubleClickDragTextRangeOptions
    ) => Promise<void>;
    collapse: (point: SelectionPoint) => Promise<void>;
    anchor: (
      options?: SelectionCaptureOptions
    ) => Promise<SelectionAnchorHandle>;
    resolve: (
      handle: SelectionAnchorHandle
    ) => Promise<SelectionSnapshot | null>;
    restore: (handle: SelectionAnchorHandle) => Promise<void>;
    release: (
      handle: SelectionAnchorHandle
    ) => Promise<SelectionSnapshot | null>;
    selectAll: () => Promise<void>;
    get: () => Promise<SelectionSnapshot | null>;
    displayed: () => Promise<BrowserDisplayedSelectionSnapshot>;
    dom: () => Promise<DOMSelectionSnapshot | null>;
    location: () => Promise<DOMSelectionLocationSnapshot | null>;
    importDOM: () => Promise<SelectionSnapshot | null>;
    rect: () => Promise<SelectionRectSnapshot | null>;
  };
  dom: {
    clickTextOffset: (options: BrowserTextOffsetClickOptions) => Promise<void>;
    clickTextRange: (
      options: BrowserTextPathRangeClickOptions
    ) => Promise<void>;
    collapseAtTextPath: (
      point: SelectionPoint,
      options?: BrowserDOMPathOptions
    ) => Promise<void>;
    waitForPendingNativeTextInputRepair: (options?: {
      timeoutMs?: number;
    }) => Promise<void>;
    waitForTextPath: (
      path: number[],
      options?: BrowserDOMPathOptions
    ) => Promise<void>;
  };
  locator: {
    block: (path: number[]) => Locator;
    text: (path: number[]) => Locator;
  };
  ready: (options: ReadyOptions) => Promise<void>;
  snapshot: () => Promise<EditorSnapshot>;
  focus: () => Promise<void>;
  click: () => Promise<void>;
  type: (text: string) => Promise<void>;
  press: (key: string) => Promise<void>;
  insertText: (text: string) => Promise<void>;
  insertBreak: () => Promise<void>;
  deleteSlice: () => Promise<void>;
  deleteBackward: () => Promise<void>;
  deleteForward: () => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  selectAll: () => Promise<void>;
  assert: {
    text: (text: RegExp | string) => Promise<void>;
    modelBlockText: (index: number, text: string | null) => Promise<void>;
    modelBlockTexts: (texts: string[]) => Promise<void>;
    blockTexts: (texts: string[]) => Promise<void>;
    html: (
      expectedHtml: string,
      options?: HtmlNormalizationOptions
    ) => Promise<void>;
    htmlContains: (expectedFragment: string) => Promise<void>;
    htmlEquals: (
      expectedHtml: string,
      options?: HtmlNormalizationOptions
    ) => Promise<void>;
    focusOwner: (expected: FocusOwnerSnapshot['kind']) => Promise<void>;
    kernelTrace: (expected: BrowserKernelTraceExpectation) => Promise<void>;
    selection: (expected: SelectionSnapshotExpectation) => Promise<void>;
    collapsedModelDOMSelection: (
      expected: CollapsedModelDOMSelectionExpectation
    ) => Promise<void>;
    noDoubleSelectionHighlight: () => Promise<void>;
    caretVisibleInScrollableParent: () => Promise<void>;
    noVisibleCaretInRoot: () => Promise<void>;
    domSelection: (expected: DOMSelectionSnapshotExpectation) => Promise<void>;
    domCaret: (expected: { offset: number; text: string }) => Promise<void>;
    domSelectionTarget: (
      expected: Partial<DOMSelectionLocationSnapshot>
    ) => Promise<void>;
    noUnexpectedZeroWidthBreaks: (blockIndex?: number) => Promise<void>;
    placeholderShape: (
      expected: PlaceholderShape,
      selector?: string
    ) => Promise<void>;
    placeholderVisible: (visible?: boolean) => Promise<void>;
    renderedBlockText: (blockIndex: number, text: string) => Promise<void>;
    renderedDOMShape: (expected: RenderedDOMShapeExpectation) => Promise<void>;
  };
  clipboard: {
    copy: () => Promise<void>;
    copyEventPayload: () => Promise<ClipboardPayloadSnapshot>;
    copyNativeEventPayload: () => Promise<ClipboardPayloadSnapshot>;
    cutEventPayload: () => Promise<ClipboardPayloadSnapshot>;
    cutNativeEventPayload: () => Promise<ClipboardPayloadSnapshot>;
    copyPayload: () => Promise<ClipboardPayloadSnapshot>;
    readText: () => Promise<string>;
    readHtml: () => Promise<string | null>;
    pasteEventPayload: (payload: {
      html?: string | null;
      fragment?: string | null;
      text: string;
    }) => Promise<void>;
    pasteNativeText: (text: string) => Promise<void>;
    /**
     * Paste through the project's `clipboardTransport`, failing when no paste
     * commit that changes the document follows or the page throws during it,
     * so a paste the editor refuses fails; send that one through
     * `pasteEventPayload`. Clears the kernel trace first, so the trace
     * afterwards holds only this paste.
     */
    pasteText: (
      text: string,
      options?: { timeoutMs?: number }
    ) => Promise<void>;
    /** Paste HTML like `pasteText`, with `plainText` as the text flavor. */
    pasteHtml: (
      html: string,
      plainText?: string,
      options?: { timeoutMs?: number }
    ) => Promise<void>;
    assert: {
      textContains: (expected: string) => Promise<void>;
      htmlContains: (expected: string) => Promise<void>;
      htmlEquals: (expected: string) => Promise<void>;
      types: (expected: string[]) => Promise<void>;
    };
  };
  ime: {
    enableKeyEvents: () => Promise<void>;
    startSynthetic: (options?: { text?: string }) => Promise<void>;
    updateSynthetic: (options: { text: string }) => Promise<void>;
    commitSynthetic: (options: { text: string }) => Promise<void>;
    compose: (options: {
      /** Runs after the last composition step, before the commit. */
      beforeCommit?: () => Promise<void>;
      text: string;
      steps?: readonly string[];
      committedText?: string;
      transport?: 'native' | 'preedit' | 'synthetic';
    }) => Promise<void>;
    composeDirect: (options: { text: string }) => Promise<void>;
  };
  scenario: {
    /** Run arbitrary browser work with editor-scoped trace snapshots. */
    runImperative: (
      name: string,
      run: (context: BrowserImperativeScenarioContext) => Promise<void> | void
    ) => Promise<BrowserImperativeScenarioResult>;
    run: (
      name: string,
      steps: readonly BrowserScenarioStep[],
      options?: BrowserScenarioRunOptions
    ) => Promise<BrowserScenarioResult>;
  };
  trace: {
    snapshot: (
      label: string,
      stepIndex?: number | null
    ) => Promise<BrowserTraceEntry>;
  };
};
