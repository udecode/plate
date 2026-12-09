import { asShadowElement } from '../../internal/shadow-dom';
import {
  findForeignSurfaceRecord,
  isForeignSurfaceHostForRoot,
} from '../foreign-surface';
import {
  closestShadowAware,
  containsShadowAware,
  getSelection,
} from '../utils/dom';
import {
  type DOMSelectionPoints,
  readShadowAwareDOMSelectionPoints,
} from '../utils/selection-writes';
import {
  markDOMTextFlowMutation,
  observeDOMTextFlowRoot,
} from './dom-text-flow-index';

export type DOMIntegrityMutationOwner = 'composition' | 'host' | 'scheduler';

export type DOMIntegrityMutationEvidence = Readonly<{
  path: string | null;
  type: MutationRecord['type'];
}>;

export type DOMIntegrityRepairEvidence = Readonly<{
  mutations: readonly DOMIntegrityMutationEvidence[];
  root: HTMLElement;
}>;

export type DOMIntegrityDiagnostics = Readonly<{
  externalMutations: number;
  ignoredAndroidMutations: number;
  ignoredCanonicalMutations: number;
  ignoredCompositionMutations: number;
  ignoredOwnedMutations: number;
  lastRepair: readonly DOMIntegrityMutationEvidence[];
  loopLimitHits: number;
  maxObservedRepairPasses: number;
  repairPasses: number;
  repairedMutations: number;
}>;

type ScheduleDOMIntegrityTask = (
  callback: () => void,
  options: {
    key: string;
    timing: 'animation-frame' | 'microtask';
  }
) => () => void;

type DOMIntegrityCompositionLine = Readonly<{
  holds: (node: Node) => boolean;
  restored: () => void;
}>;

export type DOMIntegrityObserverOptions = {
  compositionLine?: DOMIntegrityCompositionLine;
  consumeOwnedMutation: (mutation: MutationRecord) => boolean;
  getAndroidMutationHandler: () =>
    | ((mutations: MutationRecord[]) => void)
    | null;
  isAndroidMutationOwned: () => boolean;
  isCanonicalTextMutation: (mutation: MutationRecord) => boolean;
  isComposing: () => boolean;
  isCompositionLeasedMutation?: (mutation: MutationRecord) => boolean;
  maxRepairPassesPerFrame?: number;
  onDOMChange?: () => void;
  onRepair: (evidence: DOMIntegrityRepairEvidence) => void;
  readSelection?: (root: HTMLElement) => DOMSelectionPoints | null;
  resolvePath: (mutation: MutationRecord) => string | null;
  schedule: ScheduleDOMIntegrityTask;
  writeSelection?: (root: HTMLElement, points: DOMSelectionPoints) => boolean;
};

type MutableDiagnostics = {
  -readonly [K in keyof DOMIntegrityDiagnostics]: K extends 'lastRepair'
    ? DOMIntegrityMutationEvidence[]
    : DOMIntegrityDiagnostics[K];
};

const OBSERVER_OPTIONS: MutationObserverInit = {
  attributeOldValue: true,
  attributes: true,
  characterData: true,
  characterDataOldValue: true,
  childList: true,
  subtree: true,
};

const REPAIR_TASK_KEY = 'dom-integrity-repair';
const REPAIR_PASS_RESET_TASK_KEY = 'dom-integrity-repair-pass-reset';
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

const isElement = (node: Node): node is Element =>
  node.nodeType === ELEMENT_NODE;

const nonEditableOwnerOf = (mutation: MutationRecord) => {
  const targetElement = asShadowElement(mutation.target);

  return targetElement
    ? closestShadowAware(targetElement, '[contenteditable="false" i]')
    : null;
};

const isForeignSurfaceMutationIgnored = (
  root: HTMLElement,
  mutation: MutationRecord
): 'ignore' | 'protect' | null => {
  const surface = findForeignSurfaceRecord(mutation.target, root);

  if (surface) {
    if (
      mutation.target === surface.host &&
      mutation.type === 'attributes' &&
      mutation.attributeName !== null &&
      EDITOR_DOM_ATTRIBUTES.has(mutation.attributeName)
    ) {
      return 'protect';
    }

    const ignored = surface.shouldIgnoreMutation
      ? surface.shouldIgnoreMutation(mutation)
      : true;

    return ignored ? 'ignore' : 'protect';
  }

  if (mutation.type === 'childList') {
    const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];

    if (
      changedNodes.length > 0 &&
      changedNodes.every((node) => isForeignSurfaceHostForRoot(root, node))
    ) {
      return 'ignore';
    }
  }

  return null;
};

const isInsideOwnedRoot = (
  root: HTMLElement,
  mutation: MutationRecord,
  batch: MutationRecord[],
  seen = new Set<MutationRecord>()
): boolean => {
  if (seen.has(mutation)) return false;
  seen.add(mutation);

  const foreignDecision = isForeignSurfaceMutationIgnored(root, mutation);

  if (foreignDecision === 'ignore') return false;

  const targetElement = asShadowElement(mutation.target);

  if (foreignDecision !== 'protect') {
    const nonEditableOwner = nonEditableOwnerOf(mutation);

    if (
      nonEditableOwner &&
      nonEditableOwner !== root &&
      containsShadowAware(root, nonEditableOwner)
    ) {
      return false;
    }
  }

  const nestedRoot = targetElement
    ? (closestShadowAware(targetElement, '[data-editor]') as HTMLElement | null)
    : null;

  if (
    nestedRoot &&
    nestedRoot !== root &&
    containsShadowAware(root, nestedRoot)
  ) {
    return false;
  }

  if (mutation.target === root || containsShadowAware(root, mutation.target)) {
    return true;
  }

  const parentMutation = batch.find((candidate) => {
    if (candidate === mutation || candidate.type !== 'childList') return false;

    return [...candidate.addedNodes, ...candidate.removedNodes].some(
      (node) =>
        node === mutation.target || containsShadowAware(node, mutation.target)
    );
  });

  return parentMutation
    ? isInsideOwnedRoot(root, parentMutation, batch, seen)
    : false;
};

const PAGINATION_VIEW_ATTRIBUTES = new Set([
  'data-editor-column-break-before',
  'data-editor-column-span',
  'data-editor-focused',
  'data-editor-grid-cell',
  'data-editor-grid-cell-editing',
  'data-editor-grid-virtualized',
  'data-editor-page-break-start',
  'data-editor-page-col',
  'data-editor-page-gap',
  'data-editor-page-line-break',
  'data-editor-page-placed-insertion',
  'data-editor-paged',
  'data-editor-paged-id',
  'data-editor-pagination-measuring',
  'data-editor-selected',
  'data-editor-selection-mode',
]);

const isRootChromeNode = (node: Node) => {
  const element = asShadowElement(node);

  return (
    !!element &&
    !!closestShadowAware(element, '[data-editor-root-chrome-ignore="true"]')
  );
};

const isRootChromeMutation = (mutation: MutationRecord) => {
  if (
    mutation.type === 'attributes' &&
    mutation.attributeName !== null &&
    PAGINATION_VIEW_ATTRIBUTES.has(mutation.attributeName)
  ) {
    return true;
  }
  if (isRootChromeNode(mutation.target)) return true;
  if (mutation.type !== 'childList') return false;

  const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];

  return changedNodes.length > 0 && changedNodes.every(isRootChromeNode);
};

const EDITOR_DOM_ATTRIBUTES = new Set([
  'contenteditable',
  'data-editor',
  'data-editor-authored-author',
  'data-editor-authored-change',
  'data-editor-content-root-owner-path',
  'data-editor-content-root-owner-root',
  'data-editor-content-root-slot',
  'data-editor-decoration-block',
  'data-editor-decoration-key',
  'data-editor-decoration-offset',
  'data-editor-decoration-replace',
  'data-editor-decoration-side',
  'data-editor-decoration-widget',
  'data-editor-dom-coverage-boundary',
  'data-editor-dom-coverage-edge',
  'data-editor-dom-sync',
  'data-editor-dom-sync-reason',
  'data-editor-drop-cursor',
  'data-editor-external-text',
  'data-editor-external-text-path',
  'data-editor-foreign-surface',
  'data-editor-inactive-selection',
  'data-editor-inactive-selection-caret',
  'data-editor-inline',
  'data-editor-keep-selection-visible',
  'data-editor-leaf',
  'data-editor-leaf-end',
  'data-editor-leaf-start',
  'data-editor-length',
  'data-editor-mark-placeholder',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-page-index',
  'data-editor-page-surface',
  'data-editor-placeholder',
  'data-editor-placeholder-anchor',
  'data-editor-placeholder-container',
  'data-editor-replace-end',
  'data-editor-replace-start',
  'data-editor-root',
  'data-editor-root-chrome',
  'data-editor-root-chrome-ignore',
  'data-editor-spacer',
  'data-editor-string',
  'data-editor-text-flow',
  'data-editor-text-flow-host',
  'data-editor-view-selection',
  'data-editor-viewport-boundary',
  'data-editor-viewport-selection',
  'data-editor-viewport-spacer',
  'data-editor-virtualized',
  'data-editor-virtualized-item-key',
  'data-editor-void',
  'data-editor-zero-width',
]);

const affectsEditorDOMContract = (mutation: MutationRecord) =>
  mutation.type !== 'attributes' ||
  (mutation.attributeName !== null &&
    EDITOR_DOM_ATTRIBUTES.has(mutation.attributeName));

const captureSelection = (
  root: HTMLElement,
  readSelection?: (root: HTMLElement) => DOMSelectionPoints | null
) => {
  const points = readSelection
    ? readSelection(root)
    : readShadowAwareDOMSelectionPoints(
        root,
        getSelection(root.getRootNode() as Document | ShadowRoot)
      );

  if (
    !points ||
    !containsShadowAware(root, points.anchor[0]) ||
    !containsShadowAware(root, points.focus[0])
  ) {
    return null;
  }

  return {
    anchorNode: points.anchor[0],
    anchorOffset: points.anchor[1],
    focusNode: points.focus[0],
    focusOffset: points.focus[1],
  };
};

const maxOffset = (node: Node) =>
  node.nodeType === TEXT_NODE
    ? (node.nodeValue?.length ?? 0)
    : node.childNodes.length;

const restoreSelection = (
  root: HTMLElement,
  snapshot: ReturnType<typeof captureSelection>,
  writeSelection?: (root: HTMLElement, points: DOMSelectionPoints) => boolean
) => {
  if (
    !snapshot ||
    !writeSelection ||
    !containsShadowAware(root, snapshot.anchorNode) ||
    !containsShadowAware(root, snapshot.focusNode)
  ) {
    return;
  }

  writeSelection(root, {
    anchor: [
      snapshot.anchorNode,
      Math.min(snapshot.anchorOffset, maxOffset(snapshot.anchorNode)),
    ],
    focus: [
      snapshot.focusNode,
      Math.min(snapshot.focusOffset, maxOffset(snapshot.focusNode)),
    ],
  });
};

const restoreMutation = (mutation: MutationRecord) => {
  if (mutation.type === 'characterData') {
    mutation.target.nodeValue = mutation.oldValue;
    return;
  }

  if (mutation.type === 'attributes') {
    if (!isElement(mutation.target) || !mutation.attributeName) return;

    if (mutation.oldValue === null) {
      mutation.target.removeAttributeNS(
        mutation.attributeNamespace,
        mutation.attributeName
      );
    } else if (mutation.attributeNamespace) {
      mutation.target.setAttributeNS(
        mutation.attributeNamespace,
        mutation.attributeName,
        mutation.oldValue
      );
    } else {
      mutation.target.setAttribute(mutation.attributeName, mutation.oldValue);
    }
    return;
  }

  for (const node of mutation.removedNodes) {
    if (node.parentNode === mutation.target) continue;

    mutation.target.insertBefore(
      node,
      mutation.nextSibling?.parentNode === mutation.target
        ? mutation.nextSibling
        : null
    );
  }

  for (const node of mutation.addedNodes) {
    if (node.parentNode === mutation.target) {
      // oxlint-disable-next-line unicorn/prefer-dom-node-remove -- MutationRecord exposes Node, which does not implement ChildNode.remove().
      mutation.target.removeChild(node);
    }
  }
};

const isPlaceholderBreak = (node: Node | undefined): node is Element =>
  !!node &&
  isElement(node) &&
  node.localName === 'br' &&
  node.attributes.length === 0;

/**
 * WebKit's composition commit can remove the emptied line it composes in and
 * put a bare `<br>` in its place right after (DeleteSelectionCommand::doApply).
 */
const findCompositionLinePrune = (
  records: readonly MutationRecord[],
  holds: (node: Node) => boolean
) => {
  const index = records.findIndex(
    ({ addedNodes, removedNodes }) =>
      addedNodes.length === 0 &&
      removedNodes.length === 1 &&
      removedNodes[0].parentNode === null &&
      holds(removedNodes[0])
  );
  const removal = records[index];
  const addition = records[index + 1];

  if (
    !removal ||
    !addition ||
    addition.target !== removal.target ||
    addition.removedNodes.length > 0
  ) {
    return null;
  }
  const [placeholder, ...rest] = addition.addedNodes;

  if (
    rest.length > 0 ||
    !isPlaceholderBreak(placeholder) ||
    placeholder.parentNode !== removal.target ||
    (placeholder.previousSibling !== removal.previousSibling &&
      placeholder.nextSibling !== removal.nextSibling)
  ) {
    return null;
  }

  return {
    line: removal.removedNodes[0],
    placeholder,
    records: new Set([removal, addition]),
  };
};

export class DOMIntegrityObserver {
  private cancelRepairPassReset: (() => void) | null = null;

  private cancelScheduledRepair: (() => void) | null = null;

  private connected = false;

  private readonly diagnosticsValue: MutableDiagnostics = {
    externalMutations: 0,
    ignoredAndroidMutations: 0,
    ignoredCanonicalMutations: 0,
    ignoredCompositionMutations: 0,
    ignoredOwnedMutations: 0,
    lastRepair: [],
    loopLimitHits: 0,
    maxObservedRepairPasses: 0,
    repairPasses: 0,
    repairedMutations: 0,
  };

  private deferredHostCommitEvidence: DOMIntegrityMutationEvidence[] = [];

  private heldRecords: MutationRecord[] = [];

  private observer: MutationObserver | null = null;

  private observerDocument: Document | null = null;

  private readonly options: Required<
    Pick<DOMIntegrityObserverOptions, 'maxRepairPassesPerFrame'>
  > &
    Omit<DOMIntegrityObserverOptions, 'maxRepairPassesPerFrame'>;

  private pendingMutations: MutationRecord[] = [];

  private hostCommitPauseDepth = 0;

  private repairPassesInFrame = 0;

  private repairPassResetScheduled = false;

  private repairScheduled = false;

  private ownedDepth = 0;

  private ownedOwner: DOMIntegrityMutationOwner | null = null;

  private root: HTMLElement | null = null;

  constructor(options: DOMIntegrityObserverOptions) {
    this.options = {
      ...options,
      maxRepairPassesPerFrame: options.maxRepairPassesPerFrame ?? 3,
    };

    if (this.options.maxRepairPassesPerFrame < 1) {
      throw new RangeError(
        'DOM integrity maxRepairPassesPerFrame must be at least 1.'
      );
    }
  }

  connect(root: HTMLElement | null) {
    this.connected = true;
    this.setRoot(root);
  }

  destroy() {
    this.connected = false;
    if (this.root) observeDOMTextFlowRoot(this.root, null);
    this.observer?.disconnect();
    this.observer = null;
    this.observerDocument = null;
    this.root = null;
    this.pendingMutations = [];
    this.heldRecords = [];
    this.deferredHostCommitEvidence = [];
    this.cancelRepairPassReset?.();
    this.cancelRepairPassReset = null;
    this.cancelScheduledRepair?.();
    this.cancelScheduledRepair = null;
    this.repairScheduled = false;
    this.repairPassesInFrame = 0;
    this.repairPassResetScheduled = false;
    this.hostCommitPauseDepth = 0;
  }

  diagnostics(): DOMIntegrityDiagnostics {
    return Object.freeze({
      ...this.diagnosticsValue,
      lastRepair: Object.freeze([...this.diagnosticsValue.lastRepair]),
    });
  }

  discardPending(owner: DOMIntegrityMutationOwner) {
    const records = this.restoreCompositionLine(this.takeRecords());

    if (records.length === 0) return;
    if (
      records.some(
        (record) =>
          !isRootChromeMutation(record) &&
          (!this.root ||
            isForeignSurfaceMutationIgnored(this.root, record) !== 'ignore')
      )
    ) {
      this.options.onDOMChange?.();
    }

    for (const mutation of records) {
      const owned = this.options.consumeOwnedMutation(mutation);

      if (
        this.root &&
        (!owned || owner === 'composition') &&
        isInsideOwnedRoot(this.root, mutation, records) &&
        !isRootChromeMutation(mutation)
      ) {
        markDOMTextFlowMutation(this.root, mutation);
      }
    }

    if (owner === 'composition') {
      this.options.getAndroidMutationHandler()?.(records);
      this.diagnosticsValue.ignoredCompositionMutations += records.length;
      return;
    }

    this.diagnosticsValue.ignoredOwnedMutations += records.length;
  }

  pauseForHostCommit() {
    const wasPaused = this.hostCommitPauseDepth > 0;

    this.hostCommitPauseDepth += 1;
    if (wasPaused) return;
    this.flushRecords();
    this.repairNow(false);
    this.observer?.disconnect();
    if (this.root) observeDOMTextFlowRoot(this.root, null);
  }

  resumeAfterHostCommit() {
    if (this.hostCommitPauseDepth === 0) {
      if (!this.connected || !this.root) return;
      if (!this.observer) this.observe();
      if (this.deferredHostCommitEvidence.length > 0) {
        const mutations = this.deferredHostCommitEvidence.splice(0);

        this.options.onRepair({ mutations, root: this.root });
      }
      return;
    }

    this.hostCommitPauseDepth -= 1;
    if (this.hostCommitPauseDepth > 0) return;
    if (!this.connected || !this.root) return;

    this.observe();
    this.options.onDOMChange?.();
    if (this.deferredHostCommitEvidence.length > 0) {
      const mutations = this.deferredHostCommitEvidence.splice(0);

      this.options.onRepair({ mutations, root: this.root });
    }
  }

  isRunningOwned(owner: DOMIntegrityMutationOwner): boolean {
    return this.ownedDepth > 0 && this.ownedOwner === owner;
  }

  runOwned<T>(owner: DOMIntegrityMutationOwner, callback: () => T): T {
    if (this.ownedDepth > 0 && this.ownedOwner === owner) {
      return callback();
    }
    if (owner === 'composition') {
      this.discardPending(owner);
    } else {
      this.flushRecords();
      this.repairNow();
    }

    const previousOwner = this.ownedOwner;
    this.ownedDepth += 1;
    this.ownedOwner = owner;
    try {
      return callback();
    } finally {
      this.ownedDepth -= 1;
      this.ownedOwner = previousOwner;
      this.discardPending(owner);
    }
  }

  runUnobserved<T>(callback: () => T): T {
    this.pauseForHostCommit();

    try {
      return callback();
    } finally {
      this.resumeAfterHostCommit();
    }
  }

  setRoot(root: HTMLElement | null) {
    if (
      this.root === root &&
      this.observer &&
      this.observerDocument === (root?.ownerDocument ?? null)
    ) {
      return;
    }

    if (this.root) observeDOMTextFlowRoot(this.root, null);
    this.observer?.disconnect();
    this.observer = null;
    this.observerDocument = null;
    this.pendingMutations = [];
    this.heldRecords = [];
    this.deferredHostCommitEvidence = [];
    this.cancelRepairPassReset?.();
    this.cancelRepairPassReset = null;
    this.cancelScheduledRepair?.();
    this.cancelScheduledRepair = null;
    this.repairScheduled = false;
    this.repairPassesInFrame = 0;
    this.repairPassResetScheduled = false;
    this.root = root;

    if (this.connected && root && this.hostCommitPauseDepth === 0) {
      this.observe();
    }
  }

  flushRecords() {
    if (this.ownedDepth > 0 && this.ownedOwner) {
      this.discardPending(this.ownedOwner);
      return;
    }

    const records = this.takeRecords();

    if (records.length > 0) this.handleMutations(records);
  }

  restorePrunedCompositionLine() {
    this.heldRecords.push(
      ...this.restoreCompositionLine(this.observer?.takeRecords() ?? [])
    );
  }

  private takeRecords() {
    return this.withHeldRecords(this.observer?.takeRecords() ?? []);
  }

  private withHeldRecords(records: MutationRecord[]) {
    return this.heldRecords.length > 0
      ? [...this.heldRecords.splice(0), ...records]
      : records;
  }

  private restoreCompositionLine(records: MutationRecord[]) {
    const { compositionLine } = this.options;
    const prune =
      compositionLine &&
      findCompositionLinePrune(records, compositionLine.holds);

    if (!compositionLine || !prune) return records;
    prune.placeholder.replaceWith(prune.line);
    this.observer?.takeRecords();
    compositionLine.restored();
    return records.filter((record) => !prune.records.has(record));
  }

  private readonly handleMutations = (mutations: MutationRecord[]) => {
    const { root } = this;
    const records = this.restoreCompositionLine(
      this.withHeldRecords(mutations)
    );

    if (!root || records.length === 0) return;
    if (
      records.some(
        (record) =>
          !isRootChromeMutation(record) &&
          isForeignSurfaceMutationIgnored(root, record) !== 'ignore'
      )
    ) {
      this.options.onDOMChange?.();
    }

    const androidMutationHandler = this.options.getAndroidMutationHandler();
    const androidOwnsMutations = this.options.isAndroidMutationOwned();

    androidMutationHandler?.(records);

    const unauthorized = records.filter((mutation) => {
      if (!isInsideOwnedRoot(root, mutation, records)) return false;
      if (
        this.options.consumeOwnedMutation(mutation) ||
        isRootChromeMutation(mutation)
      ) {
        this.diagnosticsValue.ignoredOwnedMutations += 1;
        return false;
      }
      markDOMTextFlowMutation(root, mutation);
      return affectsEditorDOMContract(mutation);
    });

    if (unauthorized.length === 0) return;

    if (this.options.isComposing()) {
      this.diagnosticsValue.ignoredCompositionMutations += unauthorized.length;
      return;
    }

    const { isCompositionLeasedMutation } = this.options;
    const unleased = isCompositionLeasedMutation
      ? unauthorized.filter(
          (mutation) => !isCompositionLeasedMutation(mutation)
        )
      : unauthorized;

    this.diagnosticsValue.ignoredCompositionMutations +=
      unauthorized.length - unleased.length;
    if (unleased.length === 0) return;

    if (androidOwnsMutations) {
      this.diagnosticsValue.ignoredAndroidMutations += unleased.length;
      return;
    }

    const external = unleased.filter((mutation) => {
      if (
        mutation.type === 'characterData' &&
        this.options.isCanonicalTextMutation(mutation)
      ) {
        this.diagnosticsValue.ignoredCanonicalMutations += 1;
        return false;
      }

      return true;
    });

    if (external.length === 0) return;

    this.diagnosticsValue.externalMutations += external.length;
    this.pendingMutations.push(...external);
    this.scheduleRepair();
  };

  private observe() {
    const { root } = this;
    const MutationObserverConstructor =
      root?.ownerDocument.defaultView?.MutationObserver;

    if (!root || !MutationObserverConstructor) return;

    if (this.observer && this.observerDocument !== root.ownerDocument) {
      this.observer.disconnect();
      this.observer = null;
    }

    this.observer ??= new MutationObserverConstructor(this.handleMutations);
    this.observerDocument = root.ownerDocument;
    this.observer.observe(root, OBSERVER_OPTIONS);
    observeDOMTextFlowRoot(root, () => this.flushRecords());
  }

  private repairNow(notify = true) {
    const { root } = this;

    if (!root || this.pendingMutations.length === 0) return;

    this.cancelScheduledRepair?.();
    this.cancelScheduledRepair = null;
    this.repairScheduled = false;
    const mutations = this.pendingMutations.splice(0).filter((mutation) => {
      if (this.options.consumeOwnedMutation(mutation)) {
        this.diagnosticsValue.ignoredOwnedMutations += 1;
        return false;
      }
      if (this.options.isCompositionLeasedMutation?.(mutation)) {
        this.diagnosticsValue.ignoredCompositionMutations += 1;
        return false;
      }

      if (
        mutation.type === 'characterData' &&
        this.options.isCanonicalTextMutation(mutation)
      ) {
        this.diagnosticsValue.ignoredCanonicalMutations += 1;
        return false;
      }

      return true;
    });

    if (mutations.length === 0) return;

    const evidence = mutations.map((mutation) => ({
      path: this.options.resolvePath(mutation),
      type: mutation.type,
    }));
    const selection = captureSelection(root, this.options.readSelection);

    for (const mutation of mutations.reverse()) restoreMutation(mutation);

    restoreSelection(root, selection, this.options.writeSelection);
    this.repairPassesInFrame += 1;
    this.scheduleRepairPassReset();
    this.diagnosticsValue.repairPasses += 1;
    this.diagnosticsValue.repairedMutations += mutations.length;
    this.diagnosticsValue.maxObservedRepairPasses = Math.max(
      this.diagnosticsValue.maxObservedRepairPasses,
      this.repairPassesInFrame
    );
    this.diagnosticsValue.lastRepair = evidence;
    if (notify) {
      this.options.onRepair({ mutations: evidence, root });
    } else {
      this.deferredHostCommitEvidence.push(...evidence);
    }
  }

  private scheduleRepair() {
    if (this.repairScheduled) return;

    this.repairScheduled = true;
    const atLimit =
      this.repairPassesInFrame >= this.options.maxRepairPassesPerFrame;

    if (atLimit) this.diagnosticsValue.loopLimitHits += 1;

    this.cancelScheduledRepair = this.options.schedule(
      () => {
        this.cancelScheduledRepair = null;
        this.repairScheduled = false;
        if (atLimit) this.repairPassesInFrame = 0;
        this.flushRecords();
        this.repairNow();
        this.discardPending('scheduler');
      },
      {
        key: REPAIR_TASK_KEY,
        timing: atLimit ? 'animation-frame' : 'microtask',
      }
    );
  }

  private scheduleRepairPassReset() {
    if (this.repairPassResetScheduled) return;

    this.repairPassResetScheduled = true;
    this.cancelRepairPassReset = this.options.schedule(
      () => {
        this.cancelRepairPassReset = null;
        this.repairPassResetScheduled = false;
        this.repairPassesInFrame = 0;
      },
      {
        key: REPAIR_PASS_RESET_TASK_KEY,
        timing: 'animation-frame',
      }
    );
  }
}
