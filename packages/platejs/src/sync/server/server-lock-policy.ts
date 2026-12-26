import {
  applyStep,
  contributionFacet,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  facet,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  type Path,
  type Step,
} from '../../core';
import {
  isFunction,
  isObj,
  isPlainObj,
  isString,
} from '../../core/plugin-utils';
import { normalizeRoot } from '../../core/step-validate';
import { getRootBlocks } from './room-guards';
import type { SyncServerOptions } from './server-types';
import type { SyncGrant, SyncServerRoomOptions } from './types';

const SERVER_LOCK_EXEMPTION_TAG = Symbol.for(
  'platejs.vnext.lock.writeExemption'
);

interface ServerLockExemptionSpec {
  readonly [SERVER_LOCK_EXEMPTION_TAG]?: true;
  readonly allow?: (ctx: {
    readonly element: ElementNode;
    readonly modifications: Readonly<Record<string, unknown>>;
    readonly path: Path;
    readonly root?: string;
  }) => boolean;
  readonly properties?: readonly string[];
}

const isServerNodeLocked = (node: Descendant | null | undefined): boolean =>
  Boolean(
    node &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );

const serverTreeHasLocked = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (node) =>
      isElementNode(node) &&
      (isServerNodeLocked(node) || serverTreeHasLocked(node.children))
  );

const hasLockedChildren = (
  node: Descendant | null | undefined,
  fromIndex = 0
): boolean =>
  Boolean(
    node &&
    isElementNode(node) &&
    serverTreeHasLocked(
      fromIndex > 0 ? node.children.slice(fromIndex) : node.children
    )
  );

function isServerNamedRootLocked(
  doc: DocumentValue,
  rootName: string | undefined,
  visited = new Set<string>()
): boolean {
  if (!rootName || rootName === 'main' || visited.has(rootName)) return false;
  visited.add(rootName);

  const searchNodes = (
    nodes: readonly Descendant[],
    ancestorLocked: boolean,
    ownerRoot?: string
  ): boolean =>
    nodes.some((node) => {
      if (!isElementNode(node)) return false;
      const lockedHere = ancestorLocked || isServerNodeLocked(node);
      const cr = (node as { readonly childRoots?: unknown }).childRoots;
      if (
        isPlainObj(cr) &&
        Object.values(cr).some(
          (refKey) =>
            refKey === rootName &&
            (lockedHere ||
              Boolean(
                ownerRoot && isServerNamedRootLocked(doc, ownerRoot, visited)
              ))
        )
      ) {
        return true;
      }
      return (
        node.children.length > 0 &&
        searchNodes(node.children, lockedHere, ownerRoot)
      );
    });

  if (searchNodes(doc.children, false)) return true;
  return Boolean(
    doc.roots &&
    Object.entries(doc.roots).some(
      ([rKey, rNodes]) =>
        Array.isArray(rNodes) && searchNodes(rNodes, false, rKey)
    )
  );
}

function hasServerLockedAncestor(
  doc: DocumentValue,
  path: Path,
  root: string | undefined,
  strictlyAbove = false
): boolean {
  const docRoot = normalizeRoot(root);
  if (docRoot && isServerNamedRootLocked(doc, docRoot)) return true;
  const limit = strictlyAbove ? path.length - 1 : path.length;
  for (let depth = 1; depth <= limit; depth += 1) {
    if (isServerNodeLocked(getNodeAtDoc(doc, path.slice(0, depth), docRoot))) {
      return true;
    }
  }
  return false;
}

const touchedPropKeys = (step: Extract<Step, { readonly kind: 'setProps' }>) =>
  new Set([...Object.keys(step.next), ...Object.keys(step.prev ?? {})]);

const isServerLockPropTouched = (step: Step): boolean =>
  step.kind === 'setProps' &&
  (Object.hasOwn(step.next, 'locked') ||
    Object.hasOwn(step.prev ?? {}, 'locked'));

const isServerLockPropOnlyStep = (
  step: Step
): step is Extract<Step, { readonly kind: 'setProps' }> => {
  if (step.kind !== 'setProps') return false;
  const keys = touchedPropKeys(step);
  return keys.size === 1 && keys.has('locked');
};

function isServerSetPropsExempt(
  step: Extract<Step, { readonly kind: 'setProps' }>,
  targetNode: Descendant | null | undefined,
  exemptions: readonly ServerLockExemptionSpec[]
): boolean {
  if (!targetNode || !isElementNode(targetNode) || !exemptions.length) {
    return false;
  }
  const touched = touchedPropKeys(step);
  if (!touched.size || touched.has('locked')) return false;
  return exemptions.some((ex) => {
    if (isFunction(ex.allow)) {
      try {
        if (
          ex.allow({
            element: targetNode,
            modifications: step.next,
            path: step.path,
            root: step.root,
          })
        ) {
          return true;
        }
      } catch {
        // Ignore failing exemption predicates.
      }
    }
    if (Array.isArray(ex.properties) && ex.properties.length > 0) {
      const allowed = new Set(ex.properties);
      return [...touched].every((k) => allowed.has(k));
    }
    return false;
  });
}

function isServerNodePendingAuthoredInsert(
  node: Descendant | null | undefined
): boolean {
  if (!node || !isElementNode(node)) return false;
  const hasInsertMark = (target: Descendant): boolean => {
    const rec = target as Readonly<Record<string, unknown>>;
    if (
      Array.isArray(rec.authored) &&
      rec.authored.some(
        (entry) =>
          isObj(entry) &&
          (entry.kind === 'insert' || entry.kind === 'block-insert')
      )
    ) {
      return true;
    }
    return Object.entries(rec).some(
      ([key, val]) =>
        key.startsWith('suggestion_') && isObj(val) && val.type === 'insert'
    );
  };
  if (hasInsertMark(node)) return true;
  let sawText = false;
  let allTextInserted = true;
  const walk = (children: readonly Descendant[]): void => {
    for (const child of children) {
      if (isTextNode(child)) {
        if (!child.text.length) continue;
        sawText = true;
        if (!hasInsertMark(child)) allTextInserted = false;
      } else if (isElementNode(child) && !hasInsertMark(child)) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return sawText && allTextInserted;
}

const isSuggestionOnLocked = (doc: DocumentValue, rec: unknown): boolean =>
  isPlainObj(rec) &&
  Array.isArray(rec.path) &&
  hasServerLockedAncestor(
    doc,
    rec.path as Path,
    isString(rec.root) ? rec.root : undefined
  );

const LOCK_DENY = {
  allow: false,
  code: 'block-locked',
  reason: 'policy',
} as const;

function evaluateServerLockPeerAdmission(
  ctx: {
    readonly before: DocumentValue;
    readonly grant?: SyncGrant;
    readonly steps: readonly Step[];
  },
  exemptions: readonly ServerLockExemptionSpec[]
): {
  readonly allow: false;
  readonly code: string;
  readonly reason: string;
} | null {
  const { before, grant, steps } = ctx;
  const isSuggest = grant?.access === 'suggest';
  const nonSelectionSteps = steps.filter((s) => s.kind !== 'setSelection');
  if (!nonSelectionSteps.length) return null;

  // Suggest peers may never lock/unlock, insert locked nodes, or forge locked props.
  if (isSuggest) {
    for (const step of nonSelectionSteps) {
      if (
        isServerLockPropTouched(step) ||
        (step.kind === 'spliceChildren' && serverTreeHasLocked(step.insert))
      ) {
        return LOCK_DENY;
      }
      if (step.kind === 'recordOp' && step.collection === 'suggestions') {
        const nextRec = isObj(step.next) ? step.next : null;
        const propsObj =
          nextRec &&
          (nextRec.props ??
            nextRec.nextProps ??
            nextRec.format ??
            nextRec.after);
        if (
          isSuggestionOnLocked(before, nextRec) ||
          (isObj(propsObj) && Object.hasOwn(propsObj, 'locked'))
        ) {
          return LOCK_DENY;
        }
      }
    }
  }

  const isPureLockToggle =
    !isSuggest && nonSelectionSteps.every(isServerLockPropOnlyStep);

  let curDoc = before;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.kind === 'setSelection') continue;

    if (isPureLockToggle && isServerLockPropOnlyStep(step)) {
      const docRoot = normalizeRoot(step.root);
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot, true) ||
        (step.next.locked === true &&
          isServerNodePendingAuthoredInsert(
            getNodeAtDoc(curDoc, step.path, docRoot)
          ))
      ) {
        return LOCK_DENY;
      }
    } else if (isServerLockPropTouched(step)) {
      return LOCK_DENY;
    } else if (step.kind === 'moveNode') {
      const fromRoot = normalizeRoot(step.fromRoot);
      const toRoot = normalizeRoot(step.toRoot);
      const toParent = step.to.slice(0, -1);
      if (
        hasServerLockedAncestor(curDoc, step.from, fromRoot) ||
        hasServerLockedAncestor(before, step.from, fromRoot) ||
        hasLockedChildren(getNodeAtDoc(curDoc, step.from, fromRoot)) ||
        (toRoot && isServerNamedRootLocked(curDoc, toRoot)) ||
        (toParent.length > 0 &&
          hasServerLockedAncestor(curDoc, toParent, toRoot))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'rootOp') {
      const docRoot = normalizeRoot(step.root);
      if (
        (docRoot && isServerNamedRootLocked(curDoc, docRoot)) ||
        serverTreeHasLocked(getRootBlocks(curDoc, docRoot))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'recordOp') {
      if (
        step.collection === 'suggestions' &&
        [
          step.next,
          before.records?.suggestions?.[step.id],
          curDoc.records?.suggestions?.[step.id],
        ].some((rec) => isSuggestionOnLocked(curDoc, rec))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'setProps') {
      const docRoot = normalizeRoot(step.root);
      const targetNode = getNodeAtDoc(curDoc, step.path, docRoot);
      const isIdOnly =
        Object.keys(step.next).length === 1 &&
        Object.hasOwn(step.next, 'id') &&
        (!step.prev || Object.keys(step.prev).every((k) => k === 'id'));
      if (
        !isIdOnly &&
        !isServerSetPropsExempt(step, targetNode, exemptions) &&
        (hasServerLockedAncestor(curDoc, step.path, docRoot) ||
          hasLockedChildren(targetNode))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'spliceChildren') {
      const docRoot = normalizeRoot(step.root);
      if (
        (docRoot && isServerNamedRootLocked(curDoc, docRoot)) ||
        (step.path.length > 0 &&
          hasServerLockedAncestor(curDoc, step.path, docRoot)) ||
        serverTreeHasLocked(step.removed) ||
        step.removed.some((_, r) =>
          hasServerLockedAncestor(
            curDoc,
            [...step.path, step.index + r],
            docRoot
          )
        )
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'joinNodes') {
      const docRoot = normalizeRoot(step.root);
      const prevIdx = (step.path.at(-1) ?? 0) - 1;
      const prevPath =
        prevIdx >= 0 ? [...step.path.slice(0, -1), prevIdx] : null;
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot) ||
        (prevPath && hasServerLockedAncestor(curDoc, prevPath, docRoot)) ||
        hasLockedChildren(getNodeAtDoc(curDoc, step.path, docRoot))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'splitNode') {
      const docRoot = normalizeRoot(step.root);
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot) ||
        hasLockedChildren(
          getNodeAtDoc(curDoc, step.path, docRoot),
          step.position
        )
      ) {
        return LOCK_DENY;
      }
    } else if ('path' in step && Array.isArray(step.path)) {
      const docRoot = normalizeRoot(
        'root' in step && isString(step.root) ? step.root : undefined
      );
      if (hasServerLockedAncestor(curDoc, step.path, docRoot)) return LOCK_DENY;
    }

    if (i + 1 < steps.length) curDoc = applyStep(curDoc, step);
  }

  return null;
}

export function composeLockPolicyAdmitHook(
  editorFactory: SyncServerOptions['editor'],
  userAdmitHook: SyncServerRoomOptions['admit']
): SyncServerRoomOptions['admit'] {
  if (!editorFactory) return userAdmitHook;

  let lockPolicyConfig: {
    readonly enabled: boolean;
    readonly exemptions: readonly ServerLockExemptionSpec[];
  } | null = null;

  const getLockPolicyConfig = () => {
    if (lockPolicyConfig) return lockPolicyConfig;
    try {
      const probe = editorFactory();
      const hasLock = hasPlugin(probe, 'lock');
      const exemptions: ServerLockExemptionSpec[] = [];
      if (hasLock) {
        for (const item of facet(probe, contributionFacet)) {
          const val = item.value;
          if (
            isObj(val) &&
            (item.id === 'lock.writeExemption' ||
              (val as ServerLockExemptionSpec)[SERVER_LOCK_EXEMPTION_TAG] ===
                true)
          ) {
            exemptions.push(val);
          }
        }
      }
      probe.destroy();
      lockPolicyConfig = { enabled: hasLock, exemptions };
    } catch {
      lockPolicyConfig = { enabled: false, exemptions: [] };
    }
    return lockPolicyConfig;
  };

  return (ctx) => {
    if (
      ctx.source !== 'server' &&
      !ctx.envelope?.encryptedPayload &&
      Array.isArray(ctx.steps) &&
      ctx.steps.length > 0
    ) {
      const cfg = getLockPolicyConfig();
      if (cfg.enabled) {
        const refused = evaluateServerLockPeerAdmission(
          {
            before: ctx.before,
            ...(ctx.grant && { grant: ctx.grant }),
            steps: ctx.steps,
          },
          cfg.exemptions
        );
        if (refused) return refused;
      }
    }
    return userAdmitHook ? userAdmitHook(ctx) : { allow: true as const };
  };
}
