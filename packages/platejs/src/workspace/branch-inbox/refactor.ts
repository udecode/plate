import { isRecord } from '../../internal/engine-kit';
import {
  type BranchRootedDocument,
  type DocumentNode,
  type TextLeaf,
  MAX_AST_DEPTH,
  MAX_AST_NODES,
  extractChildRootKeys,
  getNodeId,
  isElementNode,
  isLockedNode,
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

function readTexts(document: BranchRootedDocument): readonly string[] {
  const { children, roots } = normalizeRootedDocument(document);
  const texts: string[] = [];
  let count = 0;
  const walk = (nodes: readonly DocumentNode[], depth: number): void => {
    if (depth > MAX_AST_DEPTH) return;
    for (const node of nodes) {
      count += 1;
      if (count > MAX_AST_NODES) return;
      if (isTextLeaf(node)) texts.push(node.text);
      else if (isElementNode(node)) walk(node.children, depth + 1);
    }
  };
  for (const nodes of [children, ...roots.values()]) walk(nodes, 0);
  return texts;
}

/**
 * Counts deterministic text-leaf edits between `before` and `after` rooted
 * documents so server gates can independently bound atomic workspace refactors.
 */
export function countDocumentTextReplacements(
  before: BranchRootedDocument,
  after: BranchRootedDocument
): number {
  const [short, long] = [readTexts(before), readTexts(after)].sort(
    (a, b) => a.length - b.length
  );
  return long.filter((text, index) => text !== (short[index] ?? '')).length;
}

/** Finds the roots that locked blocks own, also through other roots. */
function findLockedRoots(
  { children, roots }: ReturnType<typeof normalizeRootedDocument>,
  lockedIds: ReadonlySet<unknown>
): ReadonlySet<string> {
  const lockedRoots = new Set<string>();
  const walk = (
    nodes: readonly DocumentNode[],
    isInside: boolean,
    depth: number
  ): void => {
    if (depth > MAX_AST_DEPTH) return;
    for (const node of nodes) {
      if (!isRecord(node)) continue;
      const isLocked = isInside || isLockedNode(node, lockedIds);
      for (const key of isLocked ? extractChildRootKeys(node) : []) {
        if (lockedRoots.has(key)) continue;
        lockedRoots.add(key);
        walk(roots.get(key) ?? [], true, 0);
      }
      if (isElementNode(node)) walk(node.children, isLocked, depth + 1);
    }
  };
  for (const nodes of [children, ...roots.values()]) walk(nodes, false, 0);
  return lockedRoots;
}

/** Replaces the matches in one document. Matches in locked blocks are only counted. */
function refactorDocument(
  { document, lockedBlockIds }: WorkspaceRefactorDocInput,
  matcher: RegExp,
  replacement: string
) {
  const normalized = normalizeRootedDocument(document);
  const lockedIds = new Set(lockedBlockIds);
  const lockedRoots = findLockedRoots(normalized, lockedIds);
  const previews: WorkspaceRefactorMatchPreview[] = [];
  let lockedCount = 0;
  let matchCount = 0;

  const refactorRoot = (
    rootNodes: readonly DocumentNode[],
    rootName: string
  ) => {
    const refactorNodes = (
      nodes: readonly DocumentNode[],
      isInside: boolean,
      blockId: string | undefined,
      depth: number
    ): readonly DocumentNode[] => {
      if (depth > MAX_AST_DEPTH) return nodes;
      const next: DocumentNode[] = [];
      let run: TextLeaf[] = [];
      const finishRun = () => {
        if (isInside) {
          lockedCount += countTextRunMatches(run, matcher);
          next.push(...run);
        } else {
          const replaced = replaceAcrossTextRun(
            run,
            matcher,
            replacement,
            rootName,
            blockId,
            previews
          );
          matchCount += replaced.matchCount;
          next.push(...replaced.nextLeaves);
        }
        run = [];
      };
      for (const node of nodes) {
        if (isTextLeaf(node)) {
          run.push(node);
          continue;
        }
        finishRun();
        if (isElementNode(node)) {
          const children = refactorNodes(
            node.children,
            isInside || isLockedNode(node, lockedIds),
            getNodeId(node) ?? blockId,
            depth + 1
          );
          next.push({ ...node, children });
        } else if (node) next.push(node);
      }
      finishRun();
      return next;
    };
    return refactorNodes(rootNodes, lockedRoots.has(rootName), undefined, 0);
  };

  const children = refactorRoot(normalized.children, 'primary');
  const roots = Object.fromEntries(
    Array.from(normalized.roots, ([name, nodes]) => [
      name,
      refactorRoot(nodes, name),
    ])
  );
  const nextDocument: BranchRootedDocument = normalized.fields
    ? {
        ...normalized.fields,
        children,
        ...(normalized.roots.size > 0 && { roots }),
      }
    : children;
  return { lockedCount, matchCount, nextDocument, previews };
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
  const { maxReplacements: max = Number.NaN } = query;
  const maxReplacements =
    Number.isFinite(max) && max >= 0 ? max : DEFAULT_MAX_REFACTOR_REPLACEMENTS;

  const plans: WorkspaceRefactorDocPlan[] = [];
  const skipped: WorkspaceRefactorSkip[] = [];
  let totalMatches = 0;
  let totalSkippedLockedMatches = 0;
  for (const doc of docs) {
    const { docId, title } = doc;
    const path = normalizePath(doc.path);
    const skip = (reason: WorkspaceRefactorSkipReason, skippedCount: number) =>
      skipped.push({ docId, path, reason, skippedCount, title });
    const reason =
      (doc.cloudSafePrivate && 'cloud-safe-private') ||
      (doc.locked && 'locked-doc') ||
      (doc.readOnly && 'read-only');
    if (reason) {
      skip(reason, 0);
      continue;
    }
    const { lockedCount, matchCount, nextDocument, previews } =
      refactorDocument(doc, compiled.regex, query.replace);
    totalMatches += matchCount;
    totalSkippedLockedMatches += lockedCount;
    if (lockedCount > 0) skip('locked-block', lockedCount);
    if (matchCount === 0) continue;
    plans.push({
      docId,
      lockedSkippedMatches: lockedCount,
      matchCount,
      nextDocument,
      path,
      previews,
      title,
    });
  }

  const totals = { skipped, totalMatches, totalSkippedLockedMatches };
  if (totalMatches <= maxReplacements) {
    return { docs: plans, ok: true, ...totals };
  }
  return {
    docs: [],
    error: `Workspace refactor matched ${totalMatches} occurrences, exceeding maxReplacements (${maxReplacements}).`,
    ok: false,
    ...totals,
    violationCode: 'refactor-limit-exceeded',
  };
}
