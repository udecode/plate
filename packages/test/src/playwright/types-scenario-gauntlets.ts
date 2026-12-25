import type {
  DOMSelectionSnapshotExpectation,
  RenderedDOMShapeExpectation,
  SelectionPoint,
  SelectionSnapshot,
  SelectionSnapshotExpectation,
} from './types-core';
import type { BrowserScenarioStep } from './types-scenario-steps';

type DOMCaretExpectation = {
  offset: number;
  text: string;
};

type BrowserHtmlDataGauntletOptions = {
  html: string;
  plainText?: string;
};

export type BrowserNavigationTypingGauntletOptions = {
  insertedText: string;
  movedSelection: SelectionSnapshot;
  startSelection: SelectionSnapshot;
  textAfterInsert: string;
};

export type BrowserClipboardPasteGauntletOptions =
  BrowserHtmlDataGauntletOptions & {
    textAfterPaste: string;
  };

export type BrowserDropDataGauntletOptions = BrowserHtmlDataGauntletOptions & {
  textAfterDrop: string;
};

export type BrowserInlineCutTypingGauntletOptions = {
  domShape?: {
    afterCut?: RenderedDOMShapeExpectation;
    afterTyping?: RenderedDOMShapeExpectation;
  };
  replacementText: string;
  selection: SelectionSnapshot;
  textAfterTyping: string;
};

export type BrowserInternalControlGauntletOptions = {
  controlSelector: string;
  controlValue: string;
  followUpText: string;
  outerSelection: SelectionSnapshot;
  textAfterFollowUp: string;
};

export type BrowserCompositionGauntletOptions = {
  committedText?: string;
  selection?: SelectionSnapshot;
  steps?: readonly string[];
  text: string;
  textAfterComposition: string;
  transport?: 'native' | 'synthetic';
};

export type BrowserTextInsertionGauntletOptions = {
  insertedText: string;
  textAfterInsert: string;
};

export type BrowserShellActivationGauntletOptions = {
  buttonName: string;
  expectedSelection: SelectionSnapshotExpectation;
};

export type BrowserMarkTypingGauntletOptions = {
  hotkey: string;
  insertedText: string;
  selection: SelectionSnapshot;
  textAfterInsert: string;
};

export type BrowserMarkClickTypingGauntletOptions = {
  clickPoint: SelectionPoint;
  domCaretAfterInsert?: DOMCaretExpectation;
  hotkey: string;
  insertedText: string;
  markSelection: SelectionSnapshot;
  selectionAfterInsert?: SelectionSnapshotExpectation;
  selectionTransport?: 'dom' | 'model';
  textAfterInsert: string;
};

export type BrowserToolbarMarkClickTypingGauntletOptions = Omit<
  BrowserMarkClickTypingGauntletOptions,
  'hotkey'
> & {
  markButtonTestId: string;
};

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

export type BrowserWarmToolbarArrowGauntletOptions = {
  domCaretAfterInsert?: DOMCaretExpectation;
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

export type BrowserMixedEditingConformanceGauntletOptions =
  BrowserSemanticEditingConformanceGauntletOptions & {
    deleteKey: 'Backspace' | 'Delete';
    domCaretAfterDelete?: DOMCaretExpectation;
    domCaretAfterFollowUp?: DOMCaretExpectation;
    domShape?: {
      afterDelete?: RenderedDOMShapeExpectation;
      afterFollowUp?: RenderedDOMShapeExpectation;
      afterInsert?: RenderedDOMShapeExpectation;
    };
    navigationKeys: readonly string[];
    selectionAfterNavigation: SelectionSnapshotExpectation;
  };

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
