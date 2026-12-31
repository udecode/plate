import {
  type Block,
  blockOf,
  blocksIn,
  chainAt,
  contributionFacet,
  type Doc,
  type Receipt,
  type Editor,
  type EditorState,
  elementOf,
  type ElementNode,
  ends,
  facet,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  selectionOf,
  type Selection,
  span,
  type Span,
  type Step,
  type Transaction,
} from '../../core';
import { hostOf, type PluginHost } from '../../core/reader';
import { elementsIn } from '../../lib/splices';

/** Document location specifier accepted when querying or toggling block locks. */
export type LockLocation = NodeKey | Point | Selection | Span | string | null;

/** Options targeting a specific document location for a lock command. */
export type LockTargetOptions = Readonly<{
  at?: LockLocation;
}>;

/** Refusal payload describing why a write was blocked by a lock. */
export type LockRefusal = Readonly<{
  blockingKeys?: readonly string[];
  reason: 'block-locked' | (string & {});
  root?: string;
}>;

/** Event emitted when a transaction is refused due to a locked target. */
export interface LockRefusalEvent {
  readonly blockingKeys?: readonly string[];
  readonly reason: string;
  readonly root?: string;
}

/** Configuration options for the block and root lock plugin. */
export interface LockPluginOptions {
  readonly initialLockedKeys?: readonly NodeKey[];
  readonly initialLockedRoots?: readonly string[];
}

export const LOCK_WRITE_EXEMPTION_TAG = Symbol.for(
  'platejs.vnext.lock.writeExemption'
);
export const LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID = 'lock.writeExemption';

/** Plugin contribution authorizing specific tagged transactions to write inside locked nodes. */
export interface LockWriteExemptionSpec {
  readonly [LOCK_WRITE_EXEMPTION_TAG]?: true;
  readonly allow?: (ctx: {
    readonly editor?: Editor;
    readonly element: ElementNode;
    readonly modifications: Readonly<Record<string, unknown>>;
    readonly root?: string;
  }) => boolean;
  readonly id: string;
  readonly properties?: readonly string[];
}

export interface LockRuntime {
  allowUnlockDepth: number;
  readonly lockedKeys: Set<NodeKey>;
  readonly lockedRoots: Set<string>;
  readonly refusalListeners: Set<(event: LockRefusalEvent) => void>;
}

const LOCK_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<PluginHost['stores'], LockRuntime>();

export function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

export function normalizeRoot(root?: string | null): string {
  return root && root.length > 0 ? root : 'main';
}

export function isNodeLockedProp(node: NodeJSON | null | undefined): boolean {
  return isElementNode(node) && node.locked === true;
}

export function getOrCreateLockRuntime(
  editor: Editor,
  options?: LockPluginOptions
): LockRuntime {
  let rt = LOCK_RUNTIMES.get(hostOf(editor).stores);
  if (!rt) {
    rt = {
      allowUnlockDepth: 0,
      lockedKeys: new Set(options?.initialLockedKeys),
      lockedRoots: new Set(
        (options?.initialLockedRoots ?? []).map((r) => normalizeRoot(r))
      ),
      refusalListeners: new Set(),
    };
    LOCK_RUNTIMES.set(hostOf(editor).stores, rt);
  }
  return rt;
}

export function getLockRuntime(editor: Editor): LockRuntime | undefined {
  return LOCK_RUNTIMES.get(hostOf(editor).stores);
}

export function notifyLockRefusal(
  rt: LockRuntime | undefined,
  event: LockRefusalEvent
): void {
  if (!rt) return;
  for (const listener of rt.refusalListeners) {
    try {
      listener(event);
    } catch {
      // Listener errors cannot change admission decisions.
    }
  }
}

export function isRootLockedInRuntime(
  rt: LockRuntime | undefined,
  root?: string
): boolean {
  if (!rt) return false;
  const norm = normalizeRoot(root);
  return (
    rt.lockedRoots.has(norm) || (norm !== 'main' && rt.lockedRoots.has('main'))
  );
}

export function isBlockOwnLocked(
  rt: LockRuntime | undefined,
  block: Block
): boolean {
  return isNodeLockedProp(block.node) || Boolean(rt?.lockedKeys.has(block.key));
}

export function mapPosToStart(
  pos: number,
  root: string | undefined,
  steps: readonly Step[],
  inverse: readonly Step[],
  stepIndex: number,
  startSize: number
): number {
  let cur = pos;
  for (let j = stepIndex - 1; j >= 0; j -= 1) {
    const step = steps[j];
    const inv = inverse[steps.length - 1 - j];
    if (!step || !inv) continue;
    if (step.kind === 'replace' && inv.kind === 'replace') {
      const s = ends(step.range);
      const iv = ends(inv.range);
      if (s.root !== root) continue;
      if (cur >= iv.to) cur += s.to - s.from - (iv.to - iv.from);
      else if (cur > s.from) cur = s.from;
    } else if (step.kind === 'split' && step.at.root === root) {
      if (cur >= step.at.pos + 2 * step.depth) cur -= 2 * step.depth;
      else if (cur > step.at.pos) cur = step.at.pos;
    } else if (step.kind === 'join' && step.at.root === root) {
      if (cur >= step.at.pos) cur += 2 * step.depth;
    } else if (step.kind === 'wrap' && inv.kind === 'unwrap') {
      const s = ends(step.range);
      const iv = ends(inv.range);
      if (s.root !== root) continue;
      if (cur >= iv.to) cur -= 2;
      else if (cur > iv.from) cur -= 1;
    } else if (step.kind === 'unwrap' && inv.kind === 'wrap') {
      const s = ends(step.range);
      if (s.root !== root) continue;
      if (cur >= s.to - 2) cur += 2;
      else if (cur >= s.from) cur += 1;
    }
  }
  return Math.max(0, Math.min(cur, startSize));
}

function findNamedRootHost(state: EditorState, rootName: string): Block | null {
  const roots: Array<string | undefined> = [undefined];
  for (const r of state.doc.roots()) {
    if (r && r !== rootName) roots.push(r);
  }
  for (const r of roots) {
    const size = state.doc.size(r);
    if (size <= 0) continue;
    for (const [key, , node] of state.doc.nodes(span(0, size, r))) {
      if (!isElementNode(node)) continue;
      const cr = (node as { readonly childRoots?: unknown }).childRoots;
      if (
        cr &&
        typeof cr === 'object' &&
        Object.values(cr as Record<string, unknown>).includes(rootName)
      ) {
        return elementOf(state, key);
      }
    }
  }
  return null;
}

export function isPointLockedInState(
  state: EditorState,
  rt: LockRuntime | undefined,
  at: Point
): boolean {
  if (isRootLockedInRuntime(rt, at.root)) return true;
  if (at.root) {
    let curRoot: string | undefined = at.root;
    const seen = new Set<string>();
    while (curRoot && !seen.has(curRoot)) {
      seen.add(curRoot);
      const hostBlk = findNamedRootHost(state, curRoot);
      if (!hostBlk) break;
      if (isBlockOwnLocked(rt, hostBlk)) return true;
      for (const anc of chainAt(state, point(hostBlk.start, hostBlk.root))) {
        if (isBlockOwnLocked(rt, anc)) return true;
      }
      curRoot = hostBlk.root;
      if (isRootLockedInRuntime(rt, curRoot)) return true;
    }
  }
  const size = state.doc.size(at.root);
  if (at.pos < 0 || at.pos > size) return false;
  for (const anc of chainAt(state, at)) {
    if (isBlockOwnLocked(rt, anc)) return true;
  }
  return false;
}

const inlineLocks = new WeakMap<Doc, boolean>();
function docHasInlineLockedProp(doc: Doc, before?: Doc) {
  const known = inlineLocks.get(doc);
  if (known !== undefined) return known;
  for (const root of [undefined, ...doc.roots()]) {
    const ranges = before
      ? doc.splices(before, root)
      : [[0, 0, 0, undefined] as const];
    for (const { 2: start, 3: end } of ranges) {
      for (const [, node] of elementsIn(doc, root, before, start, end)) {
        if (node.locked === true) {
          inlineLocks.set(doc, true);
          return true;
        }
      }
    }
  }
  inlineLocks.set(doc, false);
  return false;
}

export function advanceLocks({ before, after }: Receipt) {
  if (before.doc !== after.doc && inlineLocks.get(before.doc) === false) {
    docHasInlineLockedProp(after.doc, before.doc);
  }
}

export function isSpanLockedInState(
  state: EditorState,
  rt: LockRuntime | undefined,
  target: Span
): boolean {
  const { from, to, root } = ends(target);
  if (isRootLockedInRuntime(rt, root)) return true;
  if (
    !rt?.lockedKeys.size &&
    (!root || !rt?.lockedRoots.size) &&
    !docHasInlineLockedProp(state.doc)
  ) {
    return false;
  }
  const size = state.doc.size(root);
  const clampedFrom = Math.max(0, Math.min(from, size));
  const clampedTo = Math.max(clampedFrom, Math.min(to, size));
  if (isPointLockedInState(state, rt, point(clampedFrom, root))) return true;
  if (
    clampedTo !== clampedFrom &&
    isPointLockedInState(state, rt, point(clampedTo, root))
  ) {
    return true;
  }
  for (const [key, , node] of state.doc.nodes(
    span(clampedFrom, clampedTo, root)
  )) {
    if (isNodeLockedProp(node) || rt?.lockedKeys.has(key)) return true;
  }
  return false;
}

export function collectExemptions(
  editor: Editor
): readonly LockWriteExemptionSpec[] {
  const out: LockWriteExemptionSpec[] = [];
  for (const entry of facet(editor, contributionFacet)) {
    if (
      entry.id === LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID &&
      entry.value &&
      typeof entry.value === 'object'
    ) {
      out.push(entry.value as LockWriteExemptionSpec);
    }
  }
  return out;
}

export function resolveTargetBlocks(
  target: Editor | Transaction,
  at?: LockLocation
): readonly Block[] {
  const { state } = target;
  if (at === null) return [];
  if (typeof at === 'string') {
    const blk = elementOf(state, at as NodeKey);
    return blk ? [blk] : [];
  }
  if (at && typeof at === 'object') {
    if ('kind' in at) {
      if (at.kind === 'node') {
        return at.keys.flatMap((k) => elementOf(state, k) ?? []);
      }
      const range = rangeOf(at);
      return range ? blocksIn(state, range) : [];
    }
    if ('anchor' in at && 'focus' in at) {
      return blocksIn(state, at);
    }
    if ('pos' in at) {
      const blk = blockOf(state, at);
      return blk ? [blk] : [];
    }
  }
  const sel = selectionOf(state);
  if (sel?.kind === 'node') {
    return sel.keys.flatMap((k) => elementOf(state, k) ?? []);
  }
  const range = rangeOf(sel);
  if (range) return blocksIn(state, range);
  const blk = blockOf(state);
  return blk ? [blk] : [];
}

export function stripLockedFromNodes(
  nodes: readonly NodeJSON[]
): readonly NodeJSON[] {
  return nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const { locked: _locked, children, ...rest } = node;
    return {
      ...rest,
      children: stripLockedFromNodes(children),
    };
  });
}
