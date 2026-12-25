import type { ReactRenderKind } from './render-profiler';
import type {
  BrowserNumberBudget,
  BrowserSelectionContractExpectation,
  BrowserTraceEntry,
  DOMSelectionLocationExpectation,
  DOMSelectionSnapshotExpectation,
  FocusOwnerSnapshot,
  RenderedDOMShapeExpectation,
  SelectionSnapshot,
  SelectionSnapshotExpectation,
} from './types-core';
import type { AtLeastOne, BrowserKernelTraceExpectation } from './types-kernel';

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
  | { kind: 'assertModelSelectionExpanded'; label?: string }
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
  | { kind: 'assertDOMCaret'; label?: string; offset: number; text: string }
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
  | { kind: 'clickTextOffset'; label?: string; offset: number; path: number[] }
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

export type BrowserImperativeScenarioContext = Readonly<{
  step: (label: string, action: () => Promise<void> | void) => Promise<void>;
}>;
