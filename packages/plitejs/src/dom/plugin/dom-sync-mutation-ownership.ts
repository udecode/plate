import { invalidateDOMSelectionRecordLiveForTextNode } from '../utils/selection-writes';
import type { DOMPhaseScheduler } from './dom-phase-scheduler';

type DOMSyncMutationToken = {
  key: string;
  target: Node;
};

const DOM_SYNC_MUTATION_OWNER_BY_ROOT = new WeakMap<
  HTMLElement,
  DOMSyncMutationOwnership
>();
const DOM_SYNC_TEXT_MARK_WATCHERS = new WeakMap<
  HTMLElement,
  (target: Node) => void
>();
const ELEMENT_NODE = 1;

const asElement = (node: Node): Element | null =>
  node.nodeType === ELEMENT_NODE ? (node as Element) : node.parentElement;

let connectedOwnerCount = 0;
let pausedOwnerCount = 0;

const findDOMSyncMutationOwner = (
  node: Node
): DOMSyncMutationOwnership | null => {
  let element = asElement(node);

  while (element) {
    const owner = DOM_SYNC_MUTATION_OWNER_BY_ROOT.get(element as HTMLElement);

    if (owner) return owner;

    const parent = element.parentElement;

    if (parent) {
      element = parent;
      continue;
    }

    const rootNode =
      typeof element.getRootNode === 'function' ? element.getRootNode() : null;

    element =
      rootNode && 'host' in rootNode ? (rootNode.host as Element) : null;
  }

  return null;
};

const mutationKey = (
  type: MutationRecord['type'],
  attributeName: string | null = null
) => `${type}:${attributeName ?? ''}`;

export class DOMSyncMutationOwnership {
  private cancelExpiry: (() => void) | null = null;

  private connected = false;

  private hostCommitPauseDepth = 0;

  private markingPauseDepth = 0;

  private readonly pendingTokens = new Set<DOMSyncMutationToken>();

  private root: HTMLElement | null = null;

  private tokensByTarget = new WeakMap<
    Node,
    Map<string, Set<DOMSyncMutationToken>>
  >();

  private readonly schedule: DOMPhaseScheduler['schedule'];

  constructor(schedule: DOMPhaseScheduler['schedule']) {
    this.schedule = schedule;
  }

  connect(root: HTMLElement | null) {
    if (!this.connected) {
      this.connected = true;
      connectedOwnerCount += 1;
      if (this.markingPauseDepth > 0) pausedOwnerCount += 1;
    }
    if (this.root !== root) {
      this.setRoot(root);
    } else if (root) {
      DOM_SYNC_MUTATION_OWNER_BY_ROOT.set(root, this);
    }
  }

  consume(mutation: MutationRecord) {
    const tokens = this.getTokens(mutation);
    const token = tokens?.values().next().value;

    if (!token) return false;

    this.deleteToken(token);
    return true;
  }

  destroy() {
    if (this.connected) {
      this.connected = false;
      connectedOwnerCount -= 1;
      if (this.markingPauseDepth > 0) pausedOwnerCount -= 1;
    }
    if (this.hostCommitPauseDepth > 0) {
      this.markingPauseDepth = Math.max(
        0,
        this.markingPauseDepth - this.hostCommitPauseDepth
      );
      this.hostCommitPauseDepth = 0;
    }
    this.unregisterRoot();
    this.clear();
    this.root = null;
  }

  has(mutation: MutationRecord) {
    return (this.getTokens(mutation)?.size ?? 0) > 0;
  }

  mark(
    target: Node,
    type: MutationRecord['type'],
    attributeName: string | null = null
  ) {
    if (!this.connected) return;
    if (type === 'characterData' && this.root) {
      DOM_SYNC_TEXT_MARK_WATCHERS.get(this.root)?.(target);
    }
    if (this.markingPauseDepth > 0) return;

    const key = mutationKey(type, attributeName);
    const targetTokens =
      this.tokensByTarget.get(target) ??
      new Map<string, Set<DOMSyncMutationToken>>();
    const tokens = targetTokens.get(key) ?? new Set<DOMSyncMutationToken>();
    const token = { key, target };

    tokens.add(token);
    this.pendingTokens.add(token);
    targetTokens.set(key, tokens);
    this.tokensByTarget.set(target, targetTokens);
    if (this.cancelExpiry) return;

    this.cancelExpiry = this.schedule(
      'model',
      'expire-dom-sync-mutation-ownership',
      () => {
        this.clear();
      },
      { timing: 'timeout' }
    );
  }

  setRoot(root: HTMLElement | null) {
    if (this.root === root) return;

    this.unregisterRoot();
    this.clear();
    this.root = root;
    if (this.connected && root) {
      DOM_SYNC_MUTATION_OWNER_BY_ROOT.set(root, this);
    }
  }

  pauseForHostCommit() {
    const wasPaused = this.markingPauseDepth > 0;

    this.hostCommitPauseDepth += 1;
    this.markingPauseDepth += 1;
    if (!wasPaused && this.connected) pausedOwnerCount += 1;
  }

  resumeAfterHostCommit() {
    if (this.hostCommitPauseDepth === 0) return;

    this.hostCommitPauseDepth -= 1;
    this.markingPauseDepth = Math.max(0, this.markingPauseDepth - 1);
    if (this.markingPauseDepth === 0 && this.connected) {
      pausedOwnerCount -= 1;
    }
  }

  runUnmarked<T>(callback: () => T): T {
    const wasPaused = this.markingPauseDepth > 0;

    this.markingPauseDepth += 1;
    if (!wasPaused && this.connected) pausedOwnerCount += 1;

    try {
      return callback();
    } finally {
      this.markingPauseDepth -= 1;
      if (this.markingPauseDepth === 0 && this.connected) {
        pausedOwnerCount -= 1;
      }
    }
  }

  private clear() {
    this.cancelExpiry?.();
    this.cancelExpiry = null;
    this.pendingTokens.clear();
    this.tokensByTarget = new WeakMap();
  }

  private deleteToken(token: DOMSyncMutationToken) {
    const targetTokens = this.tokensByTarget.get(token.target);
    const tokens = targetTokens?.get(token.key);

    tokens?.delete(token);
    this.pendingTokens.delete(token);
    if (tokens?.size === 0) targetTokens?.delete(token.key);
    if (targetTokens?.size === 0) {
      this.tokensByTarget.delete(token.target);
    }
    if (this.pendingTokens.size === 0) {
      this.cancelExpiry?.();
      this.cancelExpiry = null;
    }
  }

  private getTokens(mutation: MutationRecord) {
    return this.tokensByTarget
      .get(mutation.target)
      ?.get(mutationKey(mutation.type, mutation.attributeName));
  }

  private unregisterRoot() {
    if (this.root && DOM_SYNC_MUTATION_OWNER_BY_ROOT.get(this.root) === this) {
      DOM_SYNC_MUTATION_OWNER_BY_ROOT.delete(this.root);
    }
  }
}

export const markDOMSyncMutationTarget = (
  target: Node,
  type: MutationRecord['type'],
  attributeName: string | null = null
) => {
  if (type === 'characterData') {
    invalidateDOMSelectionRecordLiveForTextNode(target);
  }
  if (
    connectedOwnerCount === 0 ||
    (type !== 'characterData' && pausedOwnerCount === connectedOwnerCount)
  ) {
    return;
  }
  findDOMSyncMutationOwner(target)?.mark(target, type, attributeName);
};

export const watchDOMSyncTextMarks = (
  root: HTMLElement,
  watcher: (target: Node) => void
) => {
  DOM_SYNC_TEXT_MARK_WATCHERS.set(root, watcher);

  return () => {
    if (DOM_SYNC_TEXT_MARK_WATCHERS.get(root) === watcher) {
      DOM_SYNC_TEXT_MARK_WATCHERS.delete(root);
    }
  };
};

export const isDOMSyncMutation = (mutation: MutationRecord) =>
  findDOMSyncMutationOwner(mutation.target)?.has(mutation) ?? false;
