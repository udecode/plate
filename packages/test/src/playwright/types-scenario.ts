import type { ReactRenderKind } from './render-profiler';
import type {
  BrowserNumberBudget,
  BrowserSelectionContractExpectation,
  BrowserTraceEntry,
  DOMSelectionLocationExpectation,
  DOMSelectionSnapshotExpectation,
  FocusOwnerSnapshot,
  RenderedDOMShapeExpectation,
  SelectionPoint,
  SelectionSnapshot,
  SelectionSnapshotExpectation,
} from './types-core';
import type { AtLeastOne, BrowserKernelTraceExpectation } from './types-kernel';

/** Scenario metadata supplied by a browser scenario step. */
export type BrowserScenarioMetadata = {
  capabilities?: readonly string[];
  platform?: string;
  transport?: string;
};

/** Transport capability claim attached to a scenario step. */
export type BrowserTransportClaim =
  | 'desktop-native-clipboard'
  | 'desktop-native-ime-composition'
  | 'desktop-native-keyboard'
  | 'desktop-semantic-handle'
  | 'mixed-native-and-semantic'
  | 'mobile-semantic-handle'
  | 'mobile-synthetic-composition'
  | 'playwright-mobile-keyboard'
  | 'playwright-mobile-viewport'
  | 'synthetic-composition'
  | 'synthetic-datatransfer'
  | 'unspecified';

/** Normalized scenario metadata after transport classification. */
export type BrowserNormalizedScenarioMetadata = {
  capabilities: string[];
  claim: BrowserTransportClaim;
  platform: string | null;
  transport: string | null;
};

/** Metadata attached to one executable scenario step. */
export type BrowserScenarioStepMetadata = {
  iteration?: number;
  warmLoop?: string;
};

type BrowserWindowSelectionTextExpectation =
  | { contains: string; notEmpty?: boolean; text?: string }
  | { contains?: string; notEmpty: true; text?: string }
  | { contains?: string; notEmpty?: boolean; text: string };

type BrowserLocatorCountExpectation =
  | { count: number; max?: never; min?: never }
  | ({ count?: never } & AtLeastOne<{ max: number; min: number }>);

/** Executable browser scenario step. */
export type BrowserScenarioStep = (
  | {
      change: Record<string, unknown>;
      kind: 'applyChange';
      label?: string;
      tag?: string | string[];
    }
  | {
      kind: 'applyValueChange';
      label?: string;
      tag?: string | string[];
      value: Record<string, unknown>;
    }
  | ({
      kind: 'assertLocatorCount';
      label?: string;
      selector: string;
    } & BrowserLocatorCountExpectation)
  | ({
      index?: number;
      kind: 'assertLocatorCss';
      label?: string;
      property: string;
      selector: string;
    } & AtLeastOne<{ notValue: string; value: string }>)
  | ({
      afterSelector: string;
      beforeSelector: string;
      kind: 'assertLocatorVerticalGap';
      label?: string;
    } & AtLeastOne<{ max: number; min: number }>)
  | ({
      innerSelector: string;
      kind: 'assertLocatorVerticalOffset';
      label?: string;
      selector: string;
    } & AtLeastOne<{ max: number; min: number }>)
  | {
      kind: 'assertModelSelectionExpanded';
      label?: string;
    }
  | {
      kind: 'assertCapturedNodeKeyPath';
      label?: string;
      name: string;
      path: number[] | null;
    }
  | {
      budget: AtLeastOne<{
        byKind: AtLeastOne<Record<ReactRenderKind, BrowserNumberBudget>>;
        total: BrowserNumberBudget;
      }>;
      kind: 'assertRenderBudget';
      label?: string;
    }
  | ({
      kind: 'assertWindowSelectionText';
      label?: string;
    } & BrowserWindowSelectionTextExpectation)
  | {
      kind: 'assertDOMSelection';
      label?: string;
      selection: DOMSelectionSnapshotExpectation;
    }
  | {
      focusOwner: FocusOwnerSnapshot['kind'];
      kind: 'assertFocusOwner';
      label?: string;
    }
  | {
      kind: 'assertKernelTrace';
      label?: string;
      trace: BrowserKernelTraceExpectation;
    }
  | {
      kind: 'assertSelection';
      label?: string;
      selection: SelectionSnapshotExpectation;
    }
  | {
      expectation: BrowserSelectionContractExpectation;
      kind: 'assertSelectionContract';
      label?: string;
    }
  | {
      kind: 'assertSelectionLocation';
      label?: string;
      location: DOMSelectionLocationExpectation;
    }
  | { kind: 'assertModelText'; label?: string; text: string }
  | ({
      kind: 'assertLocatorText';
      label?: string;
      selector: string;
    } & AtLeastOne<{ contains: string; text: string }>)
  | { kind: 'assertSelectedText'; label?: string; text: string }
  | { kind: 'assertText'; label?: string; text: string }
  | {
      buttonName: string;
      expectedSelection: SelectionSnapshotExpectation;
      kind: 'activateShell';
      label?: string;
    }
  | { kind: 'assertLastCommit'; label?: string }
  | {
      kind: 'assertLastCommitIncludesTags';
      label?: string;
      tags: readonly [string, ...string[]];
    }
  | { kind: 'assertLastCommitTags'; label?: string; tags: readonly string[] }
  | { kind: 'clickTestId'; label?: string; testId: string }
  | { kind: 'clickSelector'; label?: string; selector: string }
  | { kind: 'captureNodeKey'; label?: string; name: string; path: number[] }
  | {
      committedText?: string;
      kind: 'composeText';
      label?: string;
      steps?: readonly string[];
      text: string;
      transport?: 'native' | 'synthetic';
    }
  | {
      kind: 'assertDOMCaret';
      label?: string;
      offset: number;
      text: string;
    }
  | {
      kind: 'assertBlockTexts';
      label?: string;
      startIndex?: number;
      texts: readonly string[];
    }
  | {
      kind: 'assertRenderedDOMShape';
      label?: string;
      shape: RenderedDOMShapeExpectation;
    }
  | {
      kind: 'clickTextOffset';
      label?: string;
      offset: number;
      path: number[];
    }
  | {
      kind: 'doubleClickTextOffset';
      label?: string;
      offset: number;
      path: number[];
      selectedText?: string;
    }
  | { kind: 'deleteBackward'; label?: string }
  | { kind: 'deleteForward'; label?: string }
  | {
      endXOffset?: number;
      index?: number;
      kind: 'dragTextSelection';
      label?: string;
      selector: string;
      startXOffset?: number;
      steps?: number;
      yOffset?: number;
    }
  | { html: string; kind: 'dropHtml'; label?: string; text?: string }
  | { kind: 'fillControl'; label?: string; selector: string; value: string }
  | { kind: 'focus'; label?: string }
  | { kind: 'insertText'; label?: string; text: string }
  | {
      data?: string;
      inputType?: string;
      kind: 'mutateTextDOM';
      label?: string;
      path: number[];
      selectionOffset?: number;
      text: string;
    }
  | { html: string; kind: 'pasteHtml'; label?: string; text?: string }
  | { kind: 'pasteText'; label?: string; text: string }
  | { key: string; kind: 'press'; label?: string }
  | { kind: 'rootClick'; label?: string }
  | { kind: 'rootMouseDown'; label?: string }
  | { kind: 'resetRenderProfiler'; label?: string }
  | { kind: 'select'; label?: string; selection: SelectionSnapshot }
  | { kind: 'selectDOM'; label?: string; selection: SelectionSnapshot }
  | { kind: 'selectAll'; label?: string }
  | { kind: 'settle'; label?: string; timeoutMs?: number }
  | { kind: 'snapshot'; label: string }
  | {
      caretAfterType: { offset: number; text: string };
      caretAfterUndo: { offset: number; text: string };
      expectedModelTextAfterType: string;
      expectedModelTextAfterUndo: string;
      kind: 'typeThenUndo';
      label?: string;
      text: string;
    }
  | { kind: 'type'; label?: string; text: string }
  | { expectedModelTextBefore?: string; kind: 'undo'; label?: string }
) &
  BrowserScenarioStepMetadata;

/** Result returned by a browser scenario run. */
export type BrowserScenarioResult = {
  metadata: BrowserNormalizedScenarioMetadata;
  name: string;
  replay: BrowserScenarioReplay;
  reductionCandidates: BrowserScenarioReductionCandidateSummary[];
  trace: BrowserTraceEntry[];
};

/** Options for running a browser scenario step list. */
export type BrowserScenarioRunOptions = {
  metadata?: BrowserScenarioMetadata;
  runtimeErrors?:
    | false
    | {
        patterns?: readonly string[];
      };
  tracePath?: string;
};

/** Candidate produced while reducing a failing scenario. */
export type BrowserScenarioReductionCandidate = {
  kind: 'iteration' | 'prefix' | 'single-step' | 'suffix';
  label: string;
  removedRange: { end: number; start: number };
  removedSteps: readonly BrowserScenarioStep[];
  steps: readonly BrowserScenarioStep[];
};

/** Human-readable summary of a scenario reduction candidate. */
export type BrowserScenarioReductionCandidateSummary = Omit<
  BrowserScenarioReductionCandidate,
  'removedSteps' | 'steps'
> & {
  removedStepLabels: string[];
  removedStepSummaries: string[];
  replay: BrowserScenarioReplay;
  stepLabels: string[];
  stepSummaries: string[];
};

/** Serialized scenario step used for replay artifacts. */
export type BrowserScenarioReplayStep = {
  iteration?: number;
  kind: BrowserScenarioStep['kind'];
  label: string;
  replayable: true;
  summary: string;
  value: BrowserScenarioStep;
  warmLoop?: string;
};

/** Replay artifact for reproducing a browser scenario. */
export type BrowserScenarioReplay = {
  replayable: true;
  steps: BrowserScenarioReplayStep[];
};

/** Options for one serializable internal-control fill step. */
export type BrowserFillStepOptions = {
  label?: string;
  target: string;
  value: string;
};

/** Explicitly non-replayable result from an imperative browser experiment. */
export type BrowserImperativeScenarioResult = Readonly<{
  kind: 'imperative-scenario';
  name: string;
  reducible: false;
  releaseGateCapable: false;
  replayable: false;
  steps: readonly BrowserTraceEntry[];
}>;

/** Controlled executor exposed inside an imperative browser experiment. */
export type BrowserImperativeScenarioContext = Readonly<{
  step: (label: string, action: () => Promise<void> | void) => Promise<void>;
}>;

/** Options for navigation-plus-typing gauntlet generation. */
export type BrowserNavigationTypingGauntletOptions = {
  insertedText: string;
  movedSelection: SelectionSnapshot;
  startSelection: SelectionSnapshot;
  textAfterInsert: string;
};

/** Options for clipboard paste gauntlet generation. */
export type BrowserClipboardPasteGauntletOptions = {
  html: string;
  plainText?: string;
  textAfterPaste: string;
};

/** Options for drag/drop data gauntlet generation. */
export type BrowserDropDataGauntletOptions = {
  html: string;
  plainText?: string;
  textAfterDrop: string;
};

/** Options for inline cut-and-type gauntlet generation. */
export type BrowserInlineCutTypingGauntletOptions = {
  domShape?: {
    afterCut?: RenderedDOMShapeExpectation;
    afterTyping?: RenderedDOMShapeExpectation;
  };
  replacementText: string;
  selection: SelectionSnapshot;
  textAfterTyping: string;
};

/** Options for internal native-control gauntlet generation. */
export type BrowserInternalControlGauntletOptions = {
  controlSelector: string;
  controlValue: string;
  followUpText: string;
  outerSelection: SelectionSnapshot;
  textAfterFollowUp: string;
};

/** Options for composition/IME gauntlet generation. */
export type BrowserCompositionGauntletOptions = {
  committedText?: string;
  selection?: SelectionSnapshot;
  steps?: readonly string[];
  text: string;
  textAfterComposition: string;
  transport?: 'native' | 'synthetic';
};

/** Options for text insertion gauntlet generation. */
export type BrowserTextInsertionGauntletOptions = {
  insertedText: string;
  textAfterInsert: string;
};

/** Options for shell activation gauntlet generation. */
export type BrowserShellActivationGauntletOptions = {
  buttonName: string;
  expectedSelection: SelectionSnapshotExpectation;
};

/** Options for mark typing gauntlet generation. */
export type BrowserMarkTypingGauntletOptions = {
  hotkey: string;
  insertedText: string;
  selection: SelectionSnapshot;
  textAfterInsert: string;
};

/** Options for mark-click typing gauntlet generation. */
export type BrowserMarkClickTypingGauntletOptions = {
  clickPoint: SelectionPoint;
  domCaretAfterInsert?: {
    offset: number;
    text: string;
  };
  hotkey: string;
  insertedText: string;
  markSelection: SelectionSnapshot;
  selectionAfterInsert?: SelectionSnapshotExpectation;
  selectionTransport?: 'dom' | 'model';
  textAfterInsert: string;
};

/** Options for toolbar mark-click typing gauntlet generation. */
export type BrowserToolbarMarkClickTypingGauntletOptions = Omit<
  BrowserMarkClickTypingGauntletOptions,
  'hotkey'
> & {
  markButtonTestId: string;
  selectionTransport?: 'dom' | 'model';
};

/** Options for warm-loop browser behavior packets. */
export type BrowserWarmLoopOptions = {
  createIteration: (iteration: number) => BrowserScenarioStep[];
  iterations?: number;
  label?: string;
};

type BrowserWarmToolbarArrowIterationOverride = Partial<
  Pick<
    BrowserWarmToolbarArrowGauntletOptions,
    | 'markDOMSelection'
    | 'markSelection'
    | 'selectionAfterArrowLeft'
    | 'selectionAfterCollapse'
  >
>;

/** Options for warm toolbar-arrow gauntlet generation. */
export type BrowserWarmToolbarArrowGauntletOptions = {
  domCaretAfterInsert?: {
    offset: number;
    text: string;
  };
  insertedText: string;
  markDOMSelection: DOMSelectionSnapshotExpectation;
  markButtonTestId: string;
  markSelection: SelectionSnapshot;
  selectedText: string;
  selectionAfterArrowLeft: SelectionSnapshotExpectation;
  selectionAfterCollapse: SelectionSnapshotExpectation;
  selectionAfterInsert: SelectionSnapshotExpectation;
  textAfterInsert: string;
  warmIterationOverrides?: readonly BrowserWarmToolbarArrowIterationOverride[];
  warmIterations?: number;
};

/** Options for mixed editing conformance gauntlet generation. */
export type BrowserMixedEditingConformanceGauntletOptions = {
  deleteKey: 'Backspace' | 'Delete';
  domCaretAfterDelete?: {
    offset: number;
    text: string;
  };
  domCaretAfterFollowUp?: {
    offset: number;
    text: string;
  };
  domShape?: {
    afterDelete?: RenderedDOMShapeExpectation;
    afterFollowUp?: RenderedDOMShapeExpectation;
    afterInsert?: RenderedDOMShapeExpectation;
  };
  insertedText: string;
  navigationKeys: readonly string[];
  selectionAfterDelete: SelectionSnapshotExpectation;
  selectionAfterFollowUp: SelectionSnapshotExpectation;
  selectionAfterInsert: SelectionSnapshotExpectation;
  selectionAfterNavigation: SelectionSnapshotExpectation;
  startSelection: SelectionSnapshot;
  textAfterDelete: string;
  textAfterFollowUp: string;
  textAfterInsert: string;
  toolbarButtonTestId: string;
  toolbarSelection: SelectionSnapshot;
  toolbarSelectionAfterCommand: SelectionSnapshotExpectation;
};

/** Options for destructive editing gauntlet generation. */
export type BrowserDestructiveEditingGauntletOptions = {
  deleteAfterPasteKey?: 'Backspace' | 'Delete';
  domShape?: {
    afterDeleteAfterPaste?: RenderedDOMShapeExpectation;
    afterFollowUp?: RenderedDOMShapeExpectation;
    afterPaste?: RenderedDOMShapeExpectation;
    afterWordDeleteFollowUp?: RenderedDOMShapeExpectation;
    afterWordDeleteIterations?: readonly RenderedDOMShapeExpectation[];
  };
  followUpText: string;
  pasteSelection: SelectionSnapshot;
  pastedText: string;
  selectionAfterDeleteAfterPaste?: SelectionSnapshotExpectation;
  selectionAfterFollowUp?: SelectionSnapshotExpectation;
  selectionAfterPaste?: SelectionSnapshotExpectation;
  tailBlockTextsAfterWordDelete: readonly string[];
  textAfterDeleteAfterPaste: string;
  textAfterFollowUp: string;
  textAfterPaste: string;
  wordDeleteIterations?: number;
  wordDeleteKey?: string;
  wordDeleteSelection: SelectionSnapshot;
};

/** Options for semantic editing conformance gauntlet generation. */
export type BrowserSemanticEditingConformanceGauntletOptions = {
  insertedText: string;
  selectionAfterDelete: SelectionSnapshotExpectation;
  selectionAfterFollowUp: SelectionSnapshotExpectation;
  selectionAfterInsert: SelectionSnapshotExpectation;
  startSelection: SelectionSnapshot;
  textAfterDelete: string;
  textAfterFollowUp: string;
  textAfterInsert: string;
  toolbarButtonTestId: string;
  toolbarSelection: SelectionSnapshot;
  toolbarSelectionAfterCommand: SelectionSnapshotExpectation;
};
