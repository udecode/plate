import {
  type BranchRootedDocument,
  DEFAULT_MAX_REFACTOR_REPLACEMENTS,
  MAX_AST_DEPTH,
  MAX_PREVIEWS_PER_DOC,
  type WorkspaceRefactorDocInput,
  type WorkspaceRefactorDocPlan,
  type WorkspaceRefactorMatchPreview,
  type WorkspaceRefactorPlan,
  type WorkspaceRefactorQuery,
  type WorkspaceRefactorSkip,
  extractChildRootKeys,
  getNodeId,
  isElementNode,
  isPlainRecord,
  isTextLeaf,
  normalizePath,
  normalizeRootedDocument,
} from './branch-inbox-01';
import {
  type TextRunSpan,
  compileSafeRefactorMatcher,
} from './branch-inbox-02';

function replaceAcrossTextRun(
  leaves: ReadonlyArray<Record<string, unknown> & { text: string }>,
  matcher: RegExp,
  replacement: string,
  rootName: string,
  blockId: string | undefined,
  previews: WorkspaceRefactorMatchPreview[]
): {
  readonly matchCount: number;
  readonly nextLeaves: ReadonlyArray<Record<string, unknown>>;
} {
  let fullText = '';
  const spans: TextRunSpan[] = [];
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    if (!leaf) continue;
    const start = fullText.length;
    fullText += leaf.text;
    spans.push({ end: fullText.length, leafIndex: i, start });
  }

  matcher.lastIndex = 0;
  const matches: Array<{
    readonly end: number;
    readonly matched: string;
    readonly start: number;
  }> = [];
  let m: RegExpExecArray | null;
  while ((m = matcher.exec(fullText)) !== null) {
    if (m[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    matches.push({ end: m.index + m[0].length, matched: m[0], start: m.index });
  }

  if (matches.length === 0) {
    return { matchCount: 0, nextLeaves: leaves };
  }

  for (const hit of matches) {
    if (previews.length < MAX_PREVIEWS_PER_DOC) {
      const ctxStart = Math.max(0, hit.start - 24);
      const ctxEnd = Math.min(fullText.length, hit.end + 24);
      const beforeSnippet = fullText.slice(ctxStart, ctxEnd);
      const afterSnippet =
        fullText.slice(ctxStart, hit.start) +
        replacement +
        fullText.slice(hit.end, ctxEnd);
      previews.push({
        afterSnippet,
        beforeSnippet,
        ...(blockId ? { blockId } : {}),
        matchedText: hit.matched,
        rootName,
      });
    }
  }

  // Reconstruct leaves: for each match, the first touched leaf receives the
  // literal replacement string (preserving its marks); subsequent segments
  // inside the match range are trimmed cleanly.
  const nextTexts = leaves.map((leaf) => leaf.text);
  for (let mi = matches.length - 1; mi >= 0; mi -= 1) {
    const hit = matches[mi];
    if (!hit) continue;
    let placed = false;
    for (const span of spans) {
      if (span.end <= hit.start || span.start >= hit.end) continue;
      const localStart = Math.max(0, hit.start - span.start);
      const localEnd = Math.min(span.end - span.start, hit.end - span.start);
      const current = nextTexts[span.leafIndex];
      if (current === undefined) continue;
      const insert = placed ? '' : replacement;
      nextTexts[span.leafIndex] =
        current.slice(0, localStart) + insert + current.slice(localEnd);
      placed = true;
    }
  }

  const nextLeaves: Array<Record<string, unknown>> = [];
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const text = nextTexts[i];
    if (!leaf || text === undefined) continue;
    if (text.length === 0 && leaves.length > 1) continue;
    nextLeaves.push({ ...leaf, text });
  }
  const firstLeaf = leaves[0];
  if (nextLeaves.length === 0 && firstLeaf) {
    nextLeaves.push({ ...firstLeaf, text: '' });
  }

  return { matchCount: matches.length, nextLeaves };
}

function countTextRunMatches(
  leaves: ReadonlyArray<Record<string, unknown> & { text: string }>,
  matcher: RegExp
): number {
  let fullText = '';
  for (const leaf of leaves) {
    fullText += leaf.text;
  }
  matcher.lastIndex = 0;
  let count = 0;
  let m: RegExpExecArray | null;
  while ((m = matcher.exec(fullText)) !== null) {
    if (m[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    count += 1;
  }
  return count;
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
    if (docInput.cloudSafePrivate === true) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'cloud-safe-private',
        skippedCount: 0,
        title: docInput.title,
      });
      continue;
    }
    if (docInput.locked === true) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'locked-doc',
        skippedCount: 0,
        title: docInput.title,
      });
      continue;
    }
    if (docInput.readOnly === true) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'read-only',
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
        if (!isPlainRecord(node)) continue;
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
        if (!isPlainRecord(node)) {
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
