import {
  type Editor,
  getViewPlacementGeneration,
  hasPeerViews,
  holdsViewCaret,
  keepViewBookmark,
  type Selection,
  wasViewPlacedSince,
} from '../core';
import {
  type DOMSelectionPoints,
  type DOMSelectionRecord,
  forgetDOMSelectionRecord,
  forgetDOMSelectionRecordWithin,
  getSelectionForEditable,
  getTreeForEditable,
  readDOMSelectionPoints,
  readDOMSelectionRecord,
  recordDOMSelection,
  sameDOMSelectionPoints,
} from './selection-writes';

type TreeSelection = DOMSelectionPoints | 'no-ranges' | 'no-selection';

type Observation = Readonly<{
  points: TreeSelection | 'unread';
  receipt: number;
  textsAtArrival: readonly [string | null, string | null] | null;
}>;

type Gesture = {
  exportsOnClose: boolean;
  readonly input: 'key' | 'press';
  receipt: number;
  released: boolean;
  settled: boolean;
  readonly shownAtOpen: TreeSelection;
};

export type ViewSelectionImportDecision =
  | Readonly<{
      commit: () => void;
      selection?: Selection;
      verdict: 'claim';
    }>
  | Readonly<{ commit: () => void; verdict: 'sync' }>
  | Readonly<{ verdict: 'kept' }>
  | Readonly<{ verdict: 'veto' }>;

const LONE_DECISION: ViewSelectionImportDecision = {
  commit: () => {},
  verdict: 'sync',
};

const RELEASE_EVENTS = [
  'dragend',
  'keyup',
  'mouseup',
  'pointercancel',
  'pointerup',
  'touchcancel',
  'touchend',
] as const;

const MUTATION_OPTIONS: MutationObserverInit = {
  characterData: true,
  characterDataOldValue: true,
  childList: true,
  subtree: true,
};

function isPoints(value: Observation['points']): value is DOMSelectionPoints {
  return typeof value === 'object';
}

function sameTreeSelection(
  a: Observation['points'],
  b: Observation['points']
): boolean {
  return isPoints(a) && isPoints(b) ? sameDOMSelectionPoints(a, b) : a === b;
}

function sameAsRecord(
  selection: TreeSelection,
  record: DOMSelectionRecord | null
): boolean {
  if (!record) return false;
  return isPoints(selection)
    ? record.points !== null && sameDOMSelectionPoints(selection, record.points)
    : selection === 'no-ranges' && record.points === null;
}

function textOf(node: Node): string | null {
  return node.nodeType === 3 ? (node as CharacterData).data : null;
}

function textsOf(
  selection: TreeSelection
): readonly [string | null, string | null] | null {
  return isPoints(selection)
    ? [textOf(selection.anchor[0]), textOf(selection.focus[0])]
    : null;
}

function longestCommonPrefixLength(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

function childIndex(child: Node): number {
  let idx = 0;
  for (let n = child.previousSibling; n; n = n.previousSibling) {
    idx += 1;
  }
  return idx;
}

function endpointMovedBy(
  record: MutationRecord,
  [node, offset]: readonly [Node, number]
): boolean {
  if (record.type === 'characterData') {
    if (record.target !== node) return false;
    const old = record.oldValue ?? '';
    const { data } = node as CharacterData;
    return (
      (old.length !== data.length &&
        offset > longestCommonPrefixLength(old, data)) ||
      (offset === 0 && old !== '')
    );
  }
  if (record.target === node) {
    const prev = record.previousSibling;
    const index = prev?.parentNode === node ? childIndex(prev) + 1 : 0;
    return (
      offset > index || (offset === index && record.removedNodes.length > 0)
    );
  }
  if (record.removedNodes.length > 0 && record.addedNodes.length > 0) {
    for (const added of record.addedNodes as unknown as Iterable<Node>) {
      if (added === node || (added.nodeType === 1 && added.contains(node))) {
        return true;
      }
    }
  }
  return false;
}

export class ViewSelectionClaims {
  private attached = false;
  private cancelSettle: (() => void) | null = null;
  private destroyed = false;
  private detachListeners: (() => void) | null = null;
  private gesture: Gesture | null = null;
  private observation: Observation | null = null;
  private observer: MutationObserver | null = null;
  private overwrittenPress: Readonly<{
    modelSel: Selection;
    receipt: number;
  }> | null = null;
  private pointerPressed = false;
  private readonly editable: HTMLElement;
  private readonly editor: Editor;
  private readonly exportSelection: () => void;

  constructor(
    editor: Editor,
    editable: HTMLElement,
    exportSelection: () => void
  ) {
    this.editor = editor;
    this.editable = editable;
    this.exportSelection = exportSelection;
  }

  destroy(): void {
    this.destroyed = true;
    this.detach();
    forgetDOMSelectionRecordWithin(
      getTreeForEditable(this.editable),
      this.editable
    );
  }

  ensureAttached(): void {
    if (this.destroyed) return;
    if (!hasPeerViews(this.editor)) {
      if (this.attached) this.detach();
      return;
    }
    if (this.attached) return;
    this.attached = true;

    const doc = this.editable.ownerDocument;
    const win = doc.defaultView;

    const ObserverCtor = win?.MutationObserver ?? globalThis.MutationObserver;
    if (typeof ObserverCtor === 'function') {
      const obs = new ObserverCtor((records) => {
        this.processMutationRecords(records);
      });
      obs.observe(this.editable, MUTATION_OPTIONS);
      this.observer = obs;
    }

    for (const type of RELEASE_EVENTS) {
      doc.addEventListener(type, this.onRelease, true);
    }
    doc.addEventListener('visibilitychange', this.onRelease, true);
    win?.addEventListener('blur', this.onRelease, true);

    this.detachListeners = () => {
      for (const type of RELEASE_EVENTS) {
        doc.removeEventListener(type, this.onRelease, true);
      }
      doc.removeEventListener('visibilitychange', this.onRelease, true);
      win?.removeEventListener('blur', this.onRelease, true);
    };
  }

  isPointerPressed(): boolean {
    return this.pointerPressed || this.gesture?.input === 'press';
  }

  captureUnclaimedPress(
    resolveModelSelection: (points: DOMSelectionPoints) => Selection | null
  ): boolean {
    if (this.destroyed || !hasPeerViews(this.editor)) return false;
    if (holdsViewCaret(this.editor)) return false;
    const { gesture } = this;
    if (!gesture || gesture.input !== 'press' || gesture.released) return false;
    if (wasViewPlacedSince(this.editor, gesture.receipt)) return false;
    const live = this.readTreeSelection();
    const candidate = isPoints(live)
      ? live
      : this.observation && isPoints(this.observation.points)
        ? this.observation.points
        : null;
    if (!candidate || !this.editable.contains(candidate.anchor[0])) {
      return false;
    }
    const modelSel = resolveModelSelection(candidate);
    if (!modelSel) return false;
    this.overwrittenPress = { modelSel, receipt: gesture.receipt };
    return true;
  }

  onPointerDown(): void {
    if (!hasPeerViews(this.editor)) return;
    this.ensureAttached();
    this.pointerPressed = true;
    this.openGesture('press');
  }

  onMouseDown(): void {
    if (!hasPeerViews(this.editor)) return;
    this.ensureAttached();
    if (this.pointerPressed) {
      this.pointerPressed = false;
      this.followPressPlacement();
      return;
    }
    this.openGesture('press');
  }

  observeSelection(): void {
    if (!hasPeerViews(this.editor)) return;
    this.ensureAttached();
    this.flushMutations();

    const tree = getTreeForEditable(this.editable);
    const shown = this.readTreeSelection();
    if (sameAsRecord(shown, readDOMSelectionRecord(tree))) return;
    if (this.observation && sameTreeSelection(shown, this.observation.points)) {
      return;
    }

    const receipt =
      this.gesture?.receipt ?? getViewPlacementGeneration(this.editor);
    this.observation = {
      points: shown,
      receipt,
      textsAtArrival: textsOf(shown),
    };
  }

  onOwnCaretPreserved(): void {
    if (!hasPeerViews(this.editor)) return;
    const receipt = getViewPlacementGeneration(this.editor);
    this.overwrittenPress = null;
    if (this.gesture) {
      this.gesture.receipt = receipt;
      this.gesture.exportsOnClose = false;
    }
    if (this.observation?.points === 'unread') {
      this.observation = { ...this.observation, receipt };
    }
  }

  openKeyGesture(): void {
    if (!hasPeerViews(this.editor)) return;
    this.ensureAttached();
    this.openGesture('key');
  }

  decide(
    resolveModelSelection: (points: DOMSelectionPoints) => Selection | null
  ): ViewSelectionImportDecision {
    if (!hasPeerViews(this.editor)) return LONE_DECISION;
    this.ensureAttached();
    this.flushMutations();

    const tree = getTreeForEditable(this.editable);
    const shown = this.readTreeSelection();
    const record = readDOMSelectionRecord(tree);
    const shownIsRecord = sameAsRecord(shown, record);

    const arrived =
      !shownIsRecord &&
      (!this.observation || this.observation.points === 'unread');
    if (arrived) {
      const receipt =
        this.gesture?.receipt ?? getViewPlacementGeneration(this.editor);
      this.observation = {
        points: shown,
        receipt,
        textsAtArrival: textsOf(shown),
      };
    }

    const { observation } = this;
    const holder = holdsViewCaret(this.editor);

    const drop = (verdict: 'kept' | 'veto', rejudged = false) => {
      if (this.gesture && !rejudged && verdict === 'veto') {
        this.gesture.exportsOnClose = true;
      }
      this.consume(shown);
      return { verdict } as const;
    };

    const current =
      arrived ||
      Boolean(
        observation &&
        (observation.points === 'unread'
          ? isPoints(shown) && !shownIsRecord
          : sameTreeSelection(shown, observation.points))
      );

    if (shownIsRecord && !(holder && record?.source === 'write')) {
      const overwritten = this.overwrittenPress;
      if (!holder && record?.source === 'write' && overwritten) {
        this.overwrittenPress = null;
        if (!wasViewPlacedSince(this.editor, overwritten.receipt)) {
          return {
            commit: () => {
              if (this.gesture) {
                this.gesture.receipt = getViewPlacementGeneration(this.editor);
                this.gesture.exportsOnClose = false;
              }
              this.consume(this.readTreeSelection());
            },
            selection: overwritten.modelSel,
            verdict: 'claim',
          };
        }
        keepViewBookmark(
          this.editor,
          overwritten.modelSel,
          overwritten.receipt
        );
        return drop('kept');
      }
      return drop('veto', record?.source === 'judged');
    }

    if (holder) {
      if (observation && wasViewPlacedSince(this.editor, observation.receipt)) {
        return drop('veto');
      }
      return {
        commit: () => {
          if (this.gesture) {
            this.gesture.receipt = getViewPlacementGeneration(this.editor);
            this.gesture.exportsOnClose = false;
          }
          this.consume(shown);
        },
        verdict: 'sync',
      };
    }

    if (
      observation &&
      isPoints(shown) &&
      this.editable.contains(shown.anchor[0])
    ) {
      if (current && !wasViewPlacedSince(this.editor, observation.receipt)) {
        return {
          commit: () => {
            if (this.gesture) {
              this.gesture.receipt = getViewPlacementGeneration(this.editor);
              this.gesture.exportsOnClose = false;
            }
            this.consume(shown);
          },
          verdict: 'claim',
        };
      }

      if (wasViewPlacedSince(this.editor, observation.receipt)) {
        const { textsAtArrival } = observation;
        const targetPoints = current ? shown : observation.points;
        const textStable =
          isPoints(targetPoints) &&
          (!textsAtArrival ||
            (textOf(targetPoints.anchor[0]) === textsAtArrival[0] &&
              textOf(targetPoints.focus[0]) === textsAtArrival[1]));
        if (textStable && isPoints(targetPoints)) {
          const modelSel = resolveModelSelection(targetPoints);
          if (modelSel) {
            keepViewBookmark(this.editor, modelSel, observation.receipt);
            return drop('kept');
          }
        }
      }
      return drop('veto');
    }

    return { verdict: 'veto' };
  }

  private detach(): void {
    this.attached = false;
    this.observer?.disconnect();
    this.observer = null;
    this.detachListeners?.();
    this.detachListeners = null;
    this.cancelSettle?.();
    this.cancelSettle = null;
    this.gesture = null;
    this.observation = null;
    this.overwrittenPress = null;
    this.pointerPressed = false;
  }

  private isFocusedHolder(): boolean {
    const doc = this.editable.ownerDocument;
    const rootNode = this.editable.getRootNode();
    const active =
      rootNode.nodeType === 11
        ? (rootNode as ShadowRoot).activeElement
        : doc.activeElement;
    const focused =
      active !== null &&
      (active === this.editable || this.editable.contains(active));
    return focused && holdsViewCaret(this.editor);
  }

  private readTreeSelection(): TreeSelection {
    const domSel = getSelectionForEditable(this.editable);
    if (!domSel) return 'no-selection';
    return readDOMSelectionPoints(domSel) ?? 'no-ranges';
  }

  private flushMutations(): void {
    if (!this.observer) return;
    const pending = this.observer.takeRecords();
    if (pending.length > 0) {
      this.processMutationRecords(pending);
    }
  }

  private processMutationRecords(records: readonly MutationRecord[]): void {
    if (records.length === 0 || this.destroyed || !hasPeerViews(this.editor)) {
      return;
    }
    if (!this.gesture && this.isFocusedHolder()) return;

    const shown = this.readTreeSelection();
    if (
      isPoints(shown) &&
      records.some(
        (record) =>
          endpointMovedBy(record, shown.anchor) ||
          endpointMovedBy(record, shown.focus)
      )
    ) {
      recordDOMSelection(getTreeForEditable(this.editable), shown, 'moved');
    }
  }

  private openGesture(input: 'key' | 'press'): void {
    const tree = getTreeForEditable(this.editable);
    const receipt = getViewPlacementGeneration(this.editor);
    this.cancelSettle?.();
    this.cancelSettle = null;
    this.overwrittenPress = null;
    this.gesture = {
      exportsOnClose: false,
      input,
      receipt,
      released: false,
      settled: false,
      shownAtOpen: this.readTreeSelection(),
    };
    forgetDOMSelectionRecord(tree);
    this.observation = { points: 'unread', receipt, textsAtArrival: null };
  }

  private followPressPlacement(): void {
    const { gesture, observation } = this;
    if (gesture?.input !== 'press' || !holdsViewCaret(this.editor)) return;
    const receipt = getViewPlacementGeneration(this.editor);
    if (
      observation?.points === 'unread' &&
      observation.receipt === gesture.receipt
    ) {
      this.observation = { ...observation, receipt };
    }
    gesture.receipt = receipt;
  }

  private readonly onRelease = (event: Event): void => {
    const { gesture } = this;
    if (!gesture || gesture.released) return;

    let shouldRelease = false;
    switch (event.type) {
      case 'blur': {
        shouldRelease = event.target === event.currentTarget;
        break;
      }
      case 'keyup': {
        shouldRelease = gesture.input === 'key';
        break;
      }
      case 'visibilitychange': {
        shouldRelease =
          this.editable.ownerDocument.visibilityState === 'hidden';
        break;
      }
      default: {
        shouldRelease = gesture.input === 'press';
        break;
      }
    }
    if (!shouldRelease) return;

    gesture.released = true;
    this.pointerPressed = false;
    const win = this.editable.ownerDocument.defaultView;
    if (typeof win?.requestAnimationFrame === 'function') {
      const rafId = win.requestAnimationFrame(() => {
        this.cancelSettle = null;
        this.settle(gesture);
      });
      this.cancelSettle = () => win.cancelAnimationFrame(rafId);
    } else {
      const timer = setTimeout(() => {
        this.cancelSettle = null;
        this.settle(gesture);
      }, 0);
      this.cancelSettle = () => clearTimeout(timer);
    }
  };

  private settle(g: Gesture): void {
    if (this.gesture !== g || this.destroyed) return;
    g.settled = true;
    this.flushMutations();
    const tree = getTreeForEditable(this.editable);
    const shown = this.readTreeSelection();
    const nothingToJudge = this.observation
      ? this.observation.points === 'unread' &&
        sameTreeSelection(shown, g.shownAtOpen)
      : sameAsRecord(shown, readDOMSelectionRecord(tree));
    if (nothingToJudge || !this.observation) {
      this.close(g);
    }
  }

  private close(g: Gesture): void {
    this.gesture = null;
    this.overwrittenPress = null;
    if (this.observation?.points === 'unread') {
      this.observation = null;
    }
    if (g.exportsOnClose) {
      this.exportSelection();
    }
  }

  private consume(shown: TreeSelection): void {
    this.observation = null;
    if (isPoints(shown) && this.editable.contains(shown.anchor[0])) {
      recordDOMSelection(getTreeForEditable(this.editable), shown, 'judged');
    }
    if (this.gesture?.settled) {
      this.close(this.gesture);
    }
  }
}
