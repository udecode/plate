import { isRecord } from '../values';
import {
  type BranchRootedDocument,
  MAX_AST_DEPTH,
  MAX_AST_NODES,
  extractChildRootKeys,
  getNodeId,
  isElementNode,
  isTextLeaf,
  normalizeRootedDocument,
} from './document';
import {
  type WorkspaceRefactorMatchPreview,
  type WorkspaceRefactorQuery,
  compileSafeRefactorMatcher,
  countTextRunMatches,
  replaceAcrossTextRun,
} from './refactor-matcher';
import { normalizePath } from './review';

export type {
  WorkspaceRefactorMatchPreview,
  WorkspaceRefactorQuery,
} from './refactor-matcher';

/** Interface defining workspace refactor doc input in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorDocInput {
  readonly cloudSafePrivate?: boolean;
  readonly docId: string;
  readonly document: BranchRootedDocument;
  readonly locked?: boolean;
  readonly lockedBlockIds?: readonly string[];
  readonly path: string;
  readonly readOnly?: boolean;
  readonly title: string;
}

/** Allowed workspace refactor skip reason values ('cloud-safe-private' | 'locked-block' | 'locked-doc' | 'read-only') in the workspace branch review inbox and diff summary engine. */
export type WorkspaceRefactorSkipReason =
  | 'cloud-safe-private'
  | 'locked-block'
  | 'locked-doc'
  | 'read-only';

/** Interface defining workspace refactor doc plan in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorDocPlan {
  readonly docId: string;
  readonly lockedSkippedMatches: number;
  readonly matchCount: number;
  readonly nextDocument: BranchRootedDocument;
  readonly path: string;
  readonly previews: readonly WorkspaceRefactorMatchPreview[];
  readonly title: string;
}

/** Interface defining workspace refactor skip in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorSkip {
  readonly docId: string;
  readonly path: string;
  readonly reason: WorkspaceRefactorSkipReason;
  readonly skippedCount: number;
  readonly title: string;
}

/** Interface defining workspace refactor plan in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorPlan {
  readonly docs: readonly WorkspaceRefactorDocPlan[];
  readonly error?: string;
  readonly ok: boolean;
  readonly skipped: readonly WorkspaceRefactorSkip[];
  readonly totalMatches: number;
  readonly totalSkippedLockedMatches: number;
  readonly violationCode?: 'invalid-query' | 'refactor-limit-exceeded';
}

const DEFAULT_MAX_REFACTOR_REPLACEMENTS = 2000;

/**
 * Counts deterministic text-leaf edits between `before` and `after` rooted
 * documents so server gates can independently bound atomic workspace refactors.
 */
export function countDocumentTextReplacements(
  before: BranchRootedDocument,
  after: BranchRootedDocument
): number {
  const collectLeaves = (doc: BranchRootedDocument): string[] => {
    const normalized = normalizeRootedDocument(doc);
    const texts: string[] = [];
    let count = 0;
    const walk = (
      nodes: ReadonlyArray<Record<string, unknown>>,
      depth: number
    ): void => {
      if (depth > MAX_AST_DEPTH || count > MAX_AST_NODES) return;
      for (const node of nodes) {
        count += 1;
        if (count > MAX_AST_NODES) return;
        if (isTextLeaf(node)) {
          texts.push(node.text);
        } else if (isElementNode(node)) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(normalized.children, 0);
    for (const rootNodes of normalized.roots.values()) {
      walk(rootNodes, 0);
    }
    return texts;
  };

  const beforeLeaves = collectLeaves(before);
  const afterLeaves = collectLeaves(after);
  const maxLen = Math.max(beforeLeaves.length, afterLeaves.length);
  let changed = 0;
  for (let i = 0; i < maxLen; i += 1) {
    if ((beforeLeaves[i] ?? '') !== (afterLeaves[i] ?? '')) {
      changed += 1;
    }
  }
  return changed;
}

/**
 * Plans an atomic workspace-wide find/replace across Plate documents.
 * Skips `CloudSafe`-private, locked, and read-only documents as well as any
 * locked block subtree (including transitive `childRoots`) without leaking
 * private text. Fails closed atomically if `maxReplacements` is exceeded.
 */
export function planWorkspaceRefactor(
  docs: readonly WorkspaceRefactorDocInput[],
  query: WorkspaceRefactorQuery
): WorkspaceRefactorPlan {
  const compiled = compileSafeRefactorMatcher(query);
  if (!compiled.ok) {
    return {
      docs: [],
      error: compiled.error,
      ok: false,
      skipped: [],
      totalMatches: 0,
      totalSkippedLockedMatches: 0,
      violationCode: 'invalid-query',
    };
  }

  const maxReplacements =
    query.maxReplacements !== undefined &&
    Number.isFinite(query.maxReplacements) &&
    query.maxReplacements >= 0
      ? query.maxReplacements
      : DEFAULT_MAX_REFACTOR_REPLACEMENTS;

  const matcher = compiled.regex;
  const docPlans: WorkspaceRefactorDocPlan[] = [];
  const skipped: WorkspaceRefactorSkip[] = [];
  let totalMatches = 0;
  let totalSkippedLockedMatches = 0;

  for (const docInput of docs) {
    const normalizedPath = normalizePath(docInput.path);
    const docSkipReason: WorkspaceRefactorSkipReason | null =
      docInput.cloudSafePrivate === true
        ? 'cloud-safe-private'
        : docInput.locked === true
          ? 'locked-doc'
          : docInput.readOnly === true
            ? 'read-only'
            : null;
    if (docSkipReason !== null) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: docSkipReason,
        skippedCount: 0,
        title: docInput.title,
      });
      continue;
    }

    const extraLockedIds = new Set(docInput.lockedBlockIds);
    const normalized = normalizeRootedDocument(docInput.document);
    const previews: WorkspaceRefactorMatchPreview[] = [];
    let docMatchCount = 0;
    let docLockedSkipped = 0;

    // Pre-mark roots owned by locked ancestors so childRoots inside locked
    // blocks are never mutated either.
    const lockedRootNames = new Set<string>();
    const markLockedRoots = (
      nodes: ReadonlyArray<Record<string, unknown>>,
      ancestorLocked: boolean,
      depth: number
    ): void => {
      if (depth > MAX_AST_DEPTH) return;
      for (const node of nodes) {
        if (!isRecord(node)) continue;
        const id = getNodeId(node);
        const lockedHere =
          ancestorLocked ||
          node.locked === true ||
          (id !== null && extraLockedIds.has(id));
        if (lockedHere) {
          for (const rk of extractChildRootKeys(node)) {
            lockedRootNames.add(rk);
          }
        }
        if (isElementNode(node)) {
          markLockedRoots(node.children, lockedHere, depth + 1);
        }
      }
    };
    markLockedRoots(normalized.children, false, 0);
    for (const [rootName, rootNodes] of normalized.roots.entries()) {
      markLockedRoots(rootNodes, lockedRootNames.has(rootName), 0);
    }

    const transformList = (
      nodes: ReadonlyArray<Record<string, unknown>>,
      rootName: string,
      ancestorLocked: boolean,
      parentBlockId: string | undefined,
      depth: number
    ): ReadonlyArray<Record<string, unknown>> => {
      if (depth > MAX_AST_DEPTH) return nodes;
      const out: Array<Record<string, unknown>> = [];
      let i = 0;
      while (i < nodes.length) {
        const node = nodes[i];
        if (!node) {
          i += 1;
          continue;
        }
        if (isTextLeaf(node)) {
          const run: Array<Record<string, unknown> & { text: string }> = [];
          while (i < nodes.length && isTextLeaf(nodes[i])) {
            run.push(nodes[i] as Record<string, unknown> & { text: string });
            i += 1;
          }
          if (ancestorLocked) {
            docLockedSkipped += countTextRunMatches(run, matcher);
            for (const leaf of run) out.push(leaf);
          } else {
            const res = replaceAcrossTextRun(
              run,
              matcher,
              query.replace,
              rootName,
              parentBlockId,
              previews
            );
            docMatchCount += res.matchCount;
            for (const leaf of res.nextLeaves) out.push(leaf);
          }
          continue;
        }

        i += 1;
        if (!isRecord(node)) {
          out.push(node);
          continue;
        }
        const id = getNodeId(node);
        const lockedHere =
          ancestorLocked ||
          node.locked === true ||
          (id !== null && extraLockedIds.has(id));
        if (isElementNode(node)) {
          const nextChildren = transformList(
            node.children,
            rootName,
            lockedHere,
            id ?? parentBlockId,
            depth + 1
          );
          out.push(
            nextChildren === node.children
              ? node
              : { ...node, children: nextChildren }
          );
        } else {
          out.push(node);
        }
      }
      return out;
    };

    const nextChildren = transformList(
      normalized.children,
      'primary',
      false,
      undefined,
      0
    );
    const nextRootsRecord: Record<
      string,
      ReadonlyArray<Record<string, unknown>>
    > = {};
    for (const [rootName, rootNodes] of normalized.roots.entries()) {
      nextRootsRecord[rootName] = transformList(
        rootNodes,
        rootName,
        lockedRootNames.has(rootName),
        undefined,
        0
      );
    }

    totalMatches += docMatchCount;
    totalSkippedLockedMatches += docLockedSkipped;

    if (docLockedSkipped > 0) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'locked-block',
        skippedCount: docLockedSkipped,
        title: docInput.title,
      });
    }

    if (docMatchCount > 0) {
      const nextDocument: BranchRootedDocument = normalized.isObjectForm
        ? {
            ...(docInput.document as Record<string, unknown>),
            children: nextChildren,
            ...(normalized.roots.size > 0 ? { roots: nextRootsRecord } : {}),
          }
        : nextChildren;
      docPlans.push({
        docId: docInput.docId,
        lockedSkippedMatches: docLockedSkipped,
        matchCount: docMatchCount,
        nextDocument,
        path: normalizedPath,
        previews,
        title: docInput.title,
      });
    }
  }

  if (totalMatches > maxReplacements) {
    return {
      docs: [],
      error: `Workspace refactor matched ${totalMatches} occurrences, exceeding maxReplacements (${maxReplacements}).`,
      ok: false,
      skipped,
      totalMatches,
      totalSkippedLockedMatches,
      violationCode: 'refactor-limit-exceeded',
    };
  }

  return {
    docs: docPlans,
    ok: true,
    skipped,
    totalMatches,
    totalSkippedLockedMatches,
  };
}
