import {
  type CitationDocumentLike,
  type CitationDocumentNode,
  type CitationGroundingReport,
  compareCodePoints,
  type CorpusSourceDocument,
  DEFAULT_INLINE_TYPES,
  DEFAULT_MAX_NODES,
  DEFAULT_VOID_CHIP_TYPES,
  extractInlineTextFromNode,
  type GroundingCorpus,
  type GroundingFinding,
  type GroundingOptions,
  hasAuthoredDeleteMark,
  isValidCitationKeys,
} from './citations-01';
import { indexDocumentCitations } from './citations-03';
import {
  extractQuantitativeTokens,
  matchNormalizedQuote,
  verifyQuantitativeAlignment,
} from './citations-04';

function extractCorpusDocumentText(
  source: CorpusSourceDocument,
  blockId: string | undefined,
  includeDeleted: boolean,
  targetRoot?: string
): { foundBlock: boolean; text: string } {
  const selectDocumentRoots = (
    doc: CitationDocumentLike
  ): ReadonlyArray<readonly CitationDocumentNode[]> | null => {
    if (targetRoot && targetRoot !== 'main') {
      const rn =
        doc.roots && Object.hasOwn(doc.roots, targetRoot)
          ? doc.roots[targetRoot]
          : undefined;
      return Array.isArray(rn) ? [rn] : null;
    }
    if (targetRoot === 'main') {
      return Array.isArray(doc.children) ? [doc.children] : null;
    }
    const lists: Array<readonly CitationDocumentNode[]> = [];
    if (Array.isArray(doc.children)) lists.push(doc.children);
    if (doc.roots) {
      for (const rn of Object.values(doc.roots)) {
        if (Array.isArray(rn)) lists.push(rn);
      }
    }
    return lists;
  };

  if (blockId) {
    if (source.document) {
      const roots = selectDocumentRoots(source.document);
      if (!roots) return { foundBlock: false, text: '' };
      const search = (
        nodes: readonly CitationDocumentNode[]
      ): CitationDocumentNode | null => {
        for (const n of nodes) {
          if (!n || typeof n !== 'object') continue;
          if (!includeDeleted && hasAuthoredDeleteMark(n)) continue;
          if (n.id === blockId) return n;
          if (Array.isArray(n.children)) {
            const nested = search(n.children);
            if (nested) return nested;
          }
        }
        return null;
      };
      let found: CitationDocumentNode | null = null;
      for (const list of roots) {
        found = search(list);
        if (found) break;
      }
      if (!found) return { foundBlock: false, text: '' };
      return {
        foundBlock: true,
        text: extractInlineTextFromNode(
          found,
          includeDeleted,
          DEFAULT_VOID_CHIP_TYPES
        ),
      };
    }
    if (targetRoot && targetRoot !== 'main') {
      return { foundBlock: false, text: '' };
    }
    if (source.blocks) {
      const found = source.blocks.find((b) => b.id === blockId);
      if (!found) return { foundBlock: false, text: '' };
      return { foundBlock: true, text: found.text };
    }
    if (source.liveText !== undefined) {
      return { foundBlock: true, text: source.liveText };
    }
    return { foundBlock: false, text: '' };
  }

  if (source.document) {
    const roots = selectDocumentRoots(source.document);
    if (!roots) return { foundBlock: false, text: '' };
    const lines: string[] = [];
    const collect = (nodes: readonly CitationDocumentNode[]) => {
      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        if (!includeDeleted && hasAuthoredDeleteMark(n)) continue;
        const txt = extractInlineTextFromNode(
          n,
          includeDeleted,
          DEFAULT_VOID_CHIP_TYPES
        );
        if (txt.trim().length > 0) lines.push(txt);
      }
    };
    for (const list of roots) collect(list);
    return { foundBlock: true, text: lines.join('\n') };
  }
  if (targetRoot && targetRoot !== 'main') {
    return { foundBlock: false, text: '' };
  }
  if (source.liveText !== undefined) {
    return { foundBlock: true, text: source.liveText };
  }
  if (source.blocks) {
    return {
      foundBlock: true,
      text: source.blocks.map((b) => b.text).join('\n'),
    };
  }
  return { foundBlock: false, text: '' };
}

/**
 * Evaluate corpus grounding across `main` and all named `roots` for:
 * - `reference` nodes (sole span-verified diligence evidence pins)
 * - `citation` nodes (local cross-refs and bibliography attribution checks)
 */
export function evaluateCitationGrounding(
  document: CitationDocumentLike,
  corpus: GroundingCorpus,
  options: GroundingOptions = {}
): CitationGroundingReport {
  const citationType = options.citationType ?? 'citation';
  const referenceType = options.referenceType ?? 'reference';
  const includeDeleted = options.includeDeleted === true;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const opaqueUnavailable = options.opaqueUnavailable === true;
  const requireNumeric = options.requireNumericGrounding !== false;
  const requireSpanQuote = options.requireSpanQuote === true;

  const inlineTypes = new Set(DEFAULT_INLINE_TYPES);
  inlineTypes.add(citationType);
  inlineTypes.add(referenceType);
  if (options.inlineTypes) {
    for (const t of options.inlineTypes) inlineTypes.add(t);
  }

  const voidChipTypes = new Set(DEFAULT_VOID_CHIP_TYPES);
  voidChipTypes.add(citationType);
  voidChipTypes.add(referenceType);

  const index = indexDocumentCitations(document, corpus.bibliography ?? [], {
    citationType,
    includeDeleted,
    maxNodes,
    roots: 'all',
  });

  const findings: GroundingFinding[] = [];
  let visited = 0;
  let truncated = index.truncated === true;

  const evaluateReferencePin = (
    child: CitationDocumentNode,
    rootName: string,
    childPath: readonly number[],
    inTableCell: boolean,
    blockId: string | undefined,
    claimText: string
  ) => {
    const ref = typeof child.ref === 'string' ? child.ref.trim() : '';
    const targetBlockId =
      typeof child.blockId === 'string' ? child.blockId.trim() : undefined;
    const targetRoot =
      typeof child.root === 'string' && child.root.trim().length > 0
        ? child.root.trim()
        : typeof child.targetRoot === 'string' &&
            child.targetRoot.trim().length > 0
          ? child.targetRoot.trim()
          : undefined;
    const pinnedQuote =
      typeof child.quote === 'string' ? child.quote : undefined;
    const pinnedRevision =
      typeof child.revision === 'string' ? child.revision : undefined;

    const isAllowed =
      !corpus.allowlistedDocIds || corpus.allowlistedDocIds.has(ref);
    const source = isAllowed ? corpus.documents.get(ref) : undefined;

    if (!ref || !isAllowed || !source) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        ...(pinnedQuote ? { pinnedQuote } : {}),
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : !isAllowed
            ? 'source-not-allowlisted'
            : 'source-not-found',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'fabricated',
        targetRef: ref || '(empty)',
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    if (source.partialVisibility === true) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        ...(pinnedQuote ? { pinnedQuote } : {}),
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : 'partial-visibility',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'unverified',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    if (!pinnedQuote || pinnedQuote.trim().length === 0) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: requireSpanQuote ? 'missing-span-quote' : 'unpinned-reference',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: requireSpanQuote ? 'unverified' : 'unpinned',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    const extracted = extractCorpusDocumentText(
      source,
      targetBlockId,
      includeDeleted,
      targetRoot
    );
    if (!extracted.foundBlock) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        pinnedQuote,
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : 'target-block-not-found',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'drifted',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    const quoteMatches = matchNormalizedQuote(extracted.text, pinnedQuote);
    if (!quoteMatches) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        pinnedQuote,
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: 'quote-not-found-in-span',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: 'quote-mismatch',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    if (requireNumeric) {
      const mismatched = verifyQuantitativeAlignment(claimText, pinnedQuote);
      if (mismatched.length > 0) {
        findings.push({
          ...(targetBlockId ? { blockId: targetBlockId } : {}),
          claimText,
          detail: `Quantitative mismatch against cited span: ${mismatched.join(', ')}`,
          inDiligenceTable: inTableCell,
          kind: 'reference',
          mismatchedTokens: mismatched,
          path: childPath,
          pinnedQuote,
          ...(pinnedRevision ? { pinnedRevision } : {}),
          reason: 'numeric-mismatch',
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: 'numeric-mismatch',
          targetRef: ref,
          ...(targetRoot ? { targetRoot } : {}),
        });
        return;
      }
    }

    if (pinnedRevision && source.revision !== pinnedRevision) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        pinnedQuote,
        pinnedRevision,
        reason: 'revision-changed',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: 'drifted',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    findings.push({
      ...(targetBlockId ? { blockId: targetBlockId } : {}),
      claimText,
      inDiligenceTable: inTableCell,
      kind: 'reference',
      path: childPath,
      pinnedQuote,
      ...(pinnedRevision ? { pinnedRevision } : {}),
      root: rootName,
      ...(blockId ? { sourceBlockId: blockId } : {}),
      status: 'verified',
      targetRef: ref,
      ...(targetRoot ? { targetRoot } : {}),
    });
  };

  const evaluateCitationPin = (
    child: CitationDocumentNode,
    rootName: string,
    childPath: readonly number[],
    inTableCell: boolean,
    blockId: string | undefined
  ) => {
    if (!isValidCitationKeys(child.keys)) {
      findings.push({
        inDiligenceTable: inTableCell,
        kind: 'citation',
        path: childPath,
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : 'invalid-citation-keys',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'fabricated',
        targetRef:
          Array.isArray(child.keys) && typeof child.keys[0] === 'string'
            ? child.keys[0]
            : '(invalid)',
      });
      return;
    }
    for (const key of child.keys) {
      const hasTarget = index.targets.has(key);
      const hasBib = index.bibliography.has(key);
      const bibAllowed =
        !corpus.allowlistedBibKeys || corpus.allowlistedBibKeys.has(key);

      if (hasTarget && !hasBib) {
        findings.push({
          inDiligenceTable: inTableCell,
          kind: 'citation',
          path: childPath,
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: 'cross-ref',
          targetRef: key,
        });
      } else if (hasBib && !hasTarget && bibAllowed) {
        findings.push({
          inDiligenceTable: inTableCell,
          kind: 'citation',
          path: childPath,
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: 'attribution-verified',
          targetRef: key,
        });
      } else {
        findings.push({
          inDiligenceTable: inTableCell,
          kind: 'citation',
          path: childPath,
          reason: opaqueUnavailable
            ? 'citation-source-unavailable'
            : hasTarget && hasBib
              ? 'label-bib-collision'
              : 'citation-key-not-allowlisted',
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: opaqueUnavailable ? 'unavailable' : 'fabricated',
          targetRef: key,
        });
      }
    }
  };

  type CollectedInlinePin = {
    clauseBefore: string;
    kind: 'citation' | 'reference';
    node: CitationDocumentNode;
    path: readonly number[];
  };

  const walkNode = (
    node: CitationDocumentNode,
    rootName: string,
    path: readonly number[],
    inTableCell: boolean,
    enclosingBlockId?: string
  ) => {
    if (visited >= maxNodes) {
      truncated = true;
      return;
    }
    visited += 1;
    if (!node || typeof node !== 'object') return;
    if (!includeDeleted && hasAuthoredDeleteMark(node)) return;

    const nextInCell =
      inTableCell ||
      node.type === 'tableCell' ||
      node.type === 'tableHeaderCell' ||
      node.type === 'td' ||
      node.type === 'th';
    const ownId = typeof node.id === 'string' ? node.id : enclosingBlockId;

    if (node.type === referenceType) {
      evaluateReferencePin(node, rootName, path, nextInCell, ownId, '');
      return;
    }
    if (node.type === citationType) {
      evaluateCitationPin(node, rootName, path, nextInCell, ownId);
      return;
    }

    if (!Array.isArray(node.children)) return;

    // Collect inline text and inline pins directly owned by this block (recursing into
    // inline wrappers such as `a`, `link`, `kbd`, `span`), while recursing child blocks
    // independently so every reference/citation anywhere in the tree is visited exactly once.
    const collectedPins: CollectedInlinePin[] = [];
    let fullInlineText = '';
    let clauseBuffer = '';

    const scanChildren = (
      children: readonly CitationDocumentNode[],
      parentPath: readonly number[],
      insideInlineWrapper: boolean
    ) => {
      for (let idx = 0; idx < children.length; idx += 1) {
        if (visited >= maxNodes) {
          truncated = true;
          break;
        }
        const child = children[idx];
        if (!child || typeof child !== 'object') continue;
        if (!includeDeleted && hasAuthoredDeleteMark(child)) continue;

        const childPath = [...parentPath, idx];

        if (typeof child.text === 'string') {
          visited += 1;
          fullInlineText += child.text;
          clauseBuffer += child.text;
          continue;
        }

        if (child.type === referenceType) {
          visited += 1;
          collectedPins.push({
            clauseBefore: clauseBuffer,
            kind: 'reference',
            node: child,
            path: childPath,
          });
          clauseBuffer = '';
          continue;
        }

        if (child.type === citationType) {
          visited += 1;
          collectedPins.push({
            clauseBefore: clauseBuffer,
            kind: 'citation',
            node: child,
            path: childPath,
          });
          continue;
        }

        if (typeof child.type === 'string' && voidChipTypes.has(child.type)) {
          visited += 1;
          continue;
        }

        const isInlineContainer =
          insideInlineWrapper ||
          (typeof child.type === 'string' && inlineTypes.has(child.type));

        if (isInlineContainer && Array.isArray(child.children)) {
          visited += 1;
          scanChildren(child.children, childPath, true);
          continue;
        }

        // Nested child block: flush current clause separator and walk child block independently
        if (clauseBuffer.length > 0) clauseBuffer += '\n';
        if (fullInlineText.length > 0) fullInlineText += '\n';
        walkNode(child, rootName, childPath, nextInCell, ownId);
      }
    };

    scanChildren(node.children, path, false);

    if (collectedPins.length > 0) {
      const trailingClause = clauseBuffer.trim();
      const hasTrailingQuant =
        trailingClause.length > 0 &&
        extractQuantitativeTokens(trailingClause).length > 0;
      const lastRefIdx = (() => {
        for (let j = collectedPins.length - 1; j >= 0; j -= 1) {
          if (collectedPins[j]?.kind === 'reference') return j;
        }
        return -1;
      })();

      for (let i = 0; i < collectedPins.length; i += 1) {
        const pin = collectedPins[i];
        if (!pin) continue;
        if (pin.kind === 'citation') {
          evaluateCitationPin(pin.node, rootName, pin.path, nextInCell, ownId);
        } else {
          let claimText = nextInCell
            ? fullInlineText
            : pin.clauseBefore.trim() || fullInlineText;
          if (!nextInCell && i === lastRefIdx && hasTrailingQuant) {
            claimText = claimText
              ? `${claimText} ${trailingClause}`
              : trailingClause;
          }
          evaluateReferencePin(
            pin.node,
            rootName,
            pin.path,
            nextInCell,
            ownId,
            claimText
          );
        }
      }
    }
  };

  if (Array.isArray(document.children)) {
    for (let idx = 0; idx < document.children.length; idx += 1) {
      if (visited >= maxNodes) {
        truncated = true;
        break;
      }
      const child = document.children[idx];
      if (child) walkNode(child, 'main', [idx], false);
    }
  }
  if (document.roots && typeof document.roots === 'object') {
    for (const rootName of Object.keys(document.roots).sort(
      compareCodePoints
    )) {
      if (visited >= maxNodes) {
        truncated = true;
        break;
      }
      const rn = Object.hasOwn(document.roots, rootName)
        ? document.roots[rootName]
        : undefined;
      if (Array.isArray(rn)) {
        for (let idx = 0; idx < rn.length; idx += 1) {
          if (visited >= maxNodes) {
            truncated = true;
            break;
          }
          const child = rn[idx];
          if (child) walkNode(child, rootName, [idx], false);
        }
      }
    }
  }

  if (truncated) {
    findings.push({
      inDiligenceTable: false,
      kind: 'reference',
      path: [],
      reason: 'grounding-node-limit-exceeded',
      root: 'main',
      status: 'unverified',
      targetRef: '(truncated)',
    });
  }

  let groundedCount = 0;
  let ungroundedCount = 0;
  for (const f of findings) {
    if (
      f.status === 'verified' ||
      f.status === 'attribution-verified' ||
      f.status === 'cross-ref'
    ) {
      groundedCount += 1;
    } else if (f.status !== 'unpinned') {
      ungroundedCount += 1;
    }
  }

  return {
    findings,
    groundedCount,
    ok: ungroundedCount === 0 && !truncated,
    ...(truncated ? { truncated: true } : {}),
    ungroundedCount,
  };
}
